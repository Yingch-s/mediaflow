package dev.mediaflow.api.social;

import com.fasterxml.jackson.annotation.JsonInclude;
import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;

@Service
class DirectMessages {
    private static final String PEER = "CASE WHEN t.first_id = m.owner_id THEN t.second_id ELSE t.first_id END";
    private static final String VISIBLE = " AND NOT m.hidden AND (t.last_seq > 0 OR t.initiator_id = m.owner_id OR t.state = 'ACTIVE')"
            + " AND (t.state <> 'REJECTED' OR t.initiator_id = m.owner_id)";
    private static final String UNREAD = "(SELECT COUNT(*) FROM chat_messages u WHERE u.thread_id = t.id AND u.seq > m.read_through AND u.sender_id <> m.owner_id)";
    private static final String INBOX = """
            SELECT t.id, p.id, p.username, COALESCE(p.display_name, p.username), p.avatar_revision, m.pinned, m.muted,
                   t.state, t.initiator_id, t.last_seq, latest.content, latest.created_at,
            """ + UNREAD + " AS unread_count, p.inactive FROM chat_members m JOIN chat_threads t ON t.id = m.thread_id"
            + " JOIN accounts p ON p.id = " + PEER + " LEFT JOIN chat_messages latest ON latest.seq = t.last_seq AND latest.seq > m.hidden_through"
            + " WHERE m.owner_id = ?";
    private static final String MESSAGES = """
            SELECT m.seq,m.sender_id,m.content,m.created_at,a.id,a.file_name,a.media_type,a.size_bytes
            FROM chat_messages m LEFT JOIN chat_attachments a ON a.message_seq=m.seq
            WHERE m.thread_id=?
            """;
    private final JdbcClient db;
    private final RequestKeys keys;
    private final ChatAttachments attachments;

    DirectMessages(JdbcClient db, RequestKeys keys, ChatAttachments attachments) {
        this.db = db;
        this.keys = keys;
        this.attachments = attachments;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Conversation open(String owner, String peer) {
        if (owner.equals(peer)) throw ApiFailure.invalid("Choose another account to start a conversation.");
        if (!validAccount(peer)) throw ApiFailure.missing();
        String first = owner.compareTo(peer) < 0 ? owner : peer;
        String second = first.equals(owner) ? peer : owner;
        AccountProfiles.requireActiveOwner(db, first);
        AccountProfiles.requireActiveOwner(db, second);
        boolean mutual = mutual(first, second);
        db.sql("""
                INSERT INTO chat_threads (first_id, second_id, initiator_id, state) VALUES (?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE id = chat_threads.id
                """).params(first, second, owner, mutual ? "ACTIVE" : "PENDING").update();
        var thread = db.sql("SELECT id, state, initiator_id, last_seq, first_id, second_id FROM chat_threads WHERE first_id = ? AND second_id = ? FOR UPDATE")
                .params(first, second).query(this::mapThread).single();
        if (thread.state().equals("REJECTED") && thread.initiator().equals(owner)) throw locked();
        boolean bothOpenedEmpty = thread.last() == 0 && !thread.initiator().equals(owner);
        if (thread.state().equals("REJECTED") || (thread.state().equals("PENDING") && (mutual || bothOpenedEmpty))) activate(thread.id());
        db.sql("""
                INSERT INTO chat_members (owner_id, thread_id) VALUES (?, ?), (?, ?)
                ON DUPLICATE KEY UPDATE thread_id = chat_members.thread_id
                """).params(first, thread.id(), second, thread.id()).update();
        db.sql("UPDATE chat_members SET hidden = FALSE WHERE owner_id = ? AND thread_id = ?").params(owner, thread.id()).update();
        return conversation(owner, thread.id());
    }

    ConversationPage inbox(String owner, Long cursor, int limit) {
        var args = new ArrayList<Object>(List.of(owner));
        if (cursor != null) args.add(cursor);
        args.add(limit + 1);
        var result = db.sql(INBOX + VISIBLE + (cursor == null ? "" : " AND t.id < ?") + " ORDER BY t.id DESC LIMIT ?")
                .params(args).query((row, index) -> mapConversation(row, owner)).list();
        boolean more = result.size() > limit;
        return new ConversationPage(more ? result.subList(0, limit) : result, more ? result.get(limit - 1).id() : null);
    }

    @Transactional(readOnly = true)
    public Conversation details(String owner, long id) {
        requireReadable(thread(owner, id, false), owner);
        return conversation(owner, id);
    }

    long unread(String owner) {
        return db.sql("SELECT COALESCE(SUM(CASE WHEN t.state = 'PENDING' AND t.initiator_id <> m.owner_id THEN 1 ELSE " + UNREAD + " END), 0)"
                        + " FROM chat_members m JOIN chat_threads t ON t.id = m.thread_id WHERE m.owner_id = ? AND NOT m.muted" + VISIBLE)
                .param(owner).query(Long.class).single();
    }

    @Transactional(readOnly = true)
    public MessagePage messages(String owner, long id, Long before, Long after, int limit) {
        var thread = thread(owner, id, false);
        requireReadable(thread, owner);
        long hidden = db.sql("SELECT hidden_through FROM chat_members WHERE owner_id = ? AND thread_id = ?")
                .params(owner, id).query(Long.class).optional().orElseThrow(ApiFailure::missing);
        var args = new ArrayList<Object>(List.of(id, after == null ? hidden : Math.max(hidden, after)));
        if (before != null) args.add(before);
        args.add(limit + 1);
        var page = db.sql(MESSAGES + " AND m.seq > ?"
                        + (before == null ? "" : " AND m.seq < ?") + (after == null ? " ORDER BY m.seq DESC" : " ORDER BY m.seq ASC")
                        + " LIMIT ?").params(args).query((row, index) -> mapMessage(row, owner)).list();
        boolean more = page.size() > limit;
        var items = new ArrayList<>(page.subList(0, Math.min(limit, page.size())));
        if (after == null) Collections.reverse(items);
        return new MessagePage(items, more && after == null ? items.getFirst().id() : null, more);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public ChatAttachments.Grant reserveAttachment(String owner, long id, String key, ChatAttachments.Draft draft) {
        // Serializes the pending attachment quota across all conversations for this account.
        db.sql("SELECT id FROM accounts WHERE id=? AND NOT inactive FOR UPDATE")
                .param(owner).query(String.class).optional().orElseThrow(ApiFailure::missing);
        var thread = thread(owner, id, true);
        requireAvailablePeer(thread, owner);
        if (!thread.state().equals("ACTIVE")) throw locked();
        return attachments.reserve(owner, id, key, draft);
    }

    @Transactional(readOnly = true)
    public ChatAttachments.Download downloadAttachment(String owner, long id, UUID attachment) {
        requireReadable(thread(owner, id, false), owner);
        return attachments.lookup(owner, id, attachment.toString());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Message send(String owner, long id, String key, String raw, UUID attachment) {
        AccountProfiles.requireActiveOwner(db, owner);
        String text = raw == null ? "" : raw.strip();
        if ((attachment == null && text.isEmpty()) || text.codePointCount(0, text.length()) > 1000 || text.indexOf('\0') >= 0) {
            throw ApiFailure.invalid("A message must contain one to 1000 characters.");
        }
        if (text.startsWith("__img__:") || text.startsWith("__vid__:")) throw ApiFailure.invalid("Send text or share a MediaFlow video.");
        var thread = thread(owner, id, true);
        String payload = attachment == null ? text : "\0" + attachment + "\n" + text;
        var reservation = keys.reserve(owner, "chat_message", key, id + "\n" + payload);
        if (!reservation.created()) return find(id, reservation.id(), owner);
        requireAvailablePeer(thread, owner);
        if (thread.state().equals("REJECTED") || attachment != null && !thread.state().equals("ACTIVE")) throw locked();
        if (thread.state().equals("PENDING")) {
            if (mutual(thread.first(), thread.second())) activate(id);
            else if (!thread.initiator().equals(owner) || thread.last() > 0) throw locked();
        }
        var verified = attachment == null ? null : attachments.verify(owner, id, attachment.toString());
        db.sql("INSERT INTO chat_messages (message_id, thread_id, sender_id, content) VALUES (?, ?, ?, ?)")
                .params(reservation.id(), id, owner, verified != null && text.isEmpty() ? verified.label() : text).update();
        var message = find(id, reservation.id(), owner);
        if (verified != null) attachments.attach(verified, message.id());
        db.sql("UPDATE chat_threads SET last_seq = ? WHERE id = ?").params(message.id(), id).update();
        db.sql("UPDATE chat_members SET hidden = FALSE WHERE thread_id = ?").param(id).update();
        return verified == null ? message : new Message(message.id(), message.senderId(), message.content(), message.createdAt(),
                message.mine(), verified.file());
    }

    private void requireAvailablePeer(ThreadState thread, String owner) {
        String peer = thread.first().equals(owner) ? thread.second() : thread.first();
        db.sql("SELECT id FROM accounts WHERE id=? AND NOT inactive").param(peer).query(String.class).optional()
                .orElseThrow(() -> ApiFailure.conflict("account_unavailable", "This conversation cannot receive new messages."));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void read(String owner, long id, Long through) {
        var thread = thread(owner, id, true);
        requireReadable(thread, owner);
        long boundary = through == null ? thread.last() : Math.min(through, thread.last());
        db.sql("UPDATE chat_members SET read_through = GREATEST(read_through, ?) WHERE owner_id = ? AND thread_id = ?")
                .params(boundary, owner, id).update();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Conversation preference(String owner, long id, String field, boolean value) {
        var thread = thread(owner, id, true);
        requireReadable(thread, owner);
        String column = switch (field) {
            case "mute", "unmute" -> "muted";
            case "pin", "unpin" -> "pinned";
            default -> throw ApiFailure.invalid("Unknown conversation preference.");
        };
        db.sql("UPDATE chat_members SET " + column + " = ? WHERE owner_id = ? AND thread_id = ?").params(value, owner, id).update();
        return conversation(owner, id);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void decide(String owner, long id, boolean accepted) {
        var thread = thread(owner, id, true);
        if (thread.initiator().equals(owner) || thread.last() == 0) throw locked();
        if (accepted && thread.state().equals("ACTIVE")) return;
        if (!accepted && thread.state().equals("REJECTED")) return;
        if (!thread.state().equals("PENDING")) throw locked();
        if (accepted) activate(id);
        else db.sql("UPDATE chat_threads SET state = 'REJECTED' WHERE id = ?").param(id).update();
        if (!accepted) hide(owner, thread);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void delete(String owner, long id) {
        var thread = thread(owner, id, true);
        requireReadable(thread, owner);
        hide(owner, thread);
    }

    private void hide(String owner, ThreadState thread) {
        db.sql("UPDATE chat_members SET hidden = TRUE, hidden_through = ?, read_through = ?, pinned = FALSE WHERE owner_id = ? AND thread_id = ?")
                .params(thread.last(), thread.last(), owner, thread.id()).update();
    }

    private ThreadState thread(String owner, long id, boolean lock) {
        return db.sql("SELECT id, state, initiator_id, last_seq, first_id, second_id FROM chat_threads WHERE id = ?"
                        + " AND (first_id = ? OR second_id = ?)" + (lock ? " FOR UPDATE" : ""))
                .params(id, owner, owner).query(this::mapThread).optional().orElseThrow(ApiFailure::missing);
    }

    private ThreadState mapThread(ResultSet row, int index) throws SQLException {
        return new ThreadState(row.getLong(1), row.getString(2), row.getString(3), row.getLong(4), row.getString(5), row.getString(6));
    }

    private void activate(long id) { db.sql("UPDATE chat_threads SET state = 'ACTIVE' WHERE id = ?").param(id).update(); }

    private static void requireReadable(ThreadState thread, String owner) {
        if (!thread.initiator().equals(owner) && (thread.last() == 0 && thread.state().equals("PENDING") || thread.state().equals("REJECTED"))) {
            throw ApiFailure.missing();
        }
    }

    private boolean mutual(String first, String second) {
        return db.sql("""
                SELECT EXISTS (SELECT 1 FROM account_follows WHERE follower_id = ? AND author_id = ?)
                   AND EXISTS (SELECT 1 FROM account_follows WHERE follower_id = ? AND author_id = ?)
                """).params(first, second, second, first).query(Boolean.class).single();
    }

    private Conversation conversation(String owner, long id) {
        return db.sql(INBOX + " AND t.id = ?").params(owner, id).query((row, index) -> mapConversation(row, owner))
                .optional().orElseThrow(ApiFailure::missing);
    }

    private Conversation mapConversation(ResultSet row, String owner) throws SQLException {
        String peer = row.getString(2);
        String state = row.getString(8);
        boolean initiator = owner.equals(row.getString(9));
        long last = row.getLong(10);
        boolean request = state.equals("PENDING") && !initiator && last > 0;
        boolean active = state.equals("ACTIVE") && !row.getBoolean(14);
        boolean firstText = state.equals("PENDING") && initiator && last == 0 && !row.getBoolean(14);
        Timestamp activity = row.getTimestamp(12);
        return new Conversation(row.getLong(1), peer, row.getString(3), row.getString(4), AccountProfiles.avatarUrl(peer, row.getString(5)),
                row.getBoolean(6), row.getBoolean(7), request, request, active || firstText, active,
                row.getString(11), activity == null ? null : activity.toInstant(), row.getLong(13));
    }

    private Message find(long id, String messageId, String owner) {
        return db.sql(MESSAGES + " AND m.message_id = ?")
                .params(id, messageId).query((row, index) -> mapMessage(row, owner)).optional().orElseThrow(ApiFailure::missing);
    }

    private Message mapMessage(ResultSet row, String owner) throws SQLException {
        String sender = row.getString(2);
        String attachment = row.getString(5);
        var file = attachment == null ? null : new ChatAttachments.File(attachment, row.getString(6), row.getString(7), row.getInt(8));
        return new Message(row.getLong(1), sender, row.getString(3), row.getTimestamp(4).toInstant(), owner.equals(sender), file);
    }

    private static boolean validAccount(String value) {
        try { return UUID.fromString(value).toString().equals(value); }
        catch (IllegalArgumentException invalid) { return false; }
    }

    private static ApiFailure locked() { return new ApiFailure(HttpStatus.FORBIDDEN, "chat_locked", "This conversation cannot accept a message yet."); }

    private record ThreadState(long id, String state, String initiator, long last, String first, String second) {}
    record Message(long id, String senderId, String content, Instant createdAt, boolean mine,
                   @JsonInclude(JsonInclude.Include.NON_NULL) ChatAttachments.File attachment) {}
    record MessagePage(List<Message> items, Long nextCursor, boolean hasMore) {}
    record Conversation(long id, String peerUserId, String peerUsername, String peerDisplayName, String peerAvatarUrl, boolean pinned,
                        boolean muted, boolean messageRequest, boolean canAcceptMessageRequest, boolean canSendMessage, boolean canSendAttachment, String lastMessage,
                        Instant lastMessageAt, long unreadCount) {}
    record ConversationPage(List<Conversation> items, Long nextCursor) {}
}
