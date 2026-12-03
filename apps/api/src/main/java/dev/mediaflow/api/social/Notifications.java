package dev.mediaflow.api.social;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.video.VideoVisibility;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

@Service
public class Notifications {
    private static final Pattern MENTION = Pattern.compile("(?<![\\p{L}\\p{N}._-])@([a-z0-9][a-z0-9._-]{1,23})(?![a-z0-9._-])", Pattern.CASE_INSENSITIVE);
    private static final String TABLES = """
            FROM account_notifications n JOIN accounts a ON a.id = n.actor_id
            LEFT JOIN videos v ON v.id = n.video_id LEFT JOIN accounts uploader ON uploader.id = v.owner_id
            LEFT JOIN video_comments c ON c.id = n.comment_id
            WHERE n.recipient_id = ? AND (n.comment_id IS NULL OR c.content IS NOT NULL)
            """;
    private static final String ACTIVITY = " AND n.kind NOT IN ('MEDIA_READY','MEDIA_FAILED') AND (n.video_id IS NULL OR (v.published_at IS NOT NULL"
            + VideoVisibility.VIEWER + "))";
    private final JdbcClient db;

    Notifications(JdbcClient db) { this.db = db; }

    public void add(String recipient, String actor, String kind, String subject, String video, String comment) {
        if (recipient.equals(actor)) return;
        insert(recipient, actor, kind, subject, video, comment);
    }

    public void remove(String recipient, String actor, String kind, String subject) {
        db.sql("DELETE FROM account_notifications WHERE recipient_id = ? AND actor_id = ? AND kind = ? AND subject_id = ?")
                .params(recipient, actor, kind, subject).update();
    }

    public void like(String actor, String video, boolean enabled) {
        String owner = owner(video);
        if (enabled) add(owner, actor, "VIDEO_LIKE", video, video, null);
        else remove(owner, actor, "VIDEO_LIKE", video);
    }

    public void comment(String actor, String video, String id, String parentAuthor, String text) {
        String owner = owner(video);
        if (!owner.equals(parentAuthor)) add(owner, actor, "VIDEO_COMMENT", id, video, id);
        if (parentAuthor != null) add(parentAuthor, actor, "COMMENT_REPLY", id, video, id);
        var mentioned = MENTION.matcher(text).results().limit(8).map(match -> match.group(1).toLowerCase(Locale.ROOT)).distinct().toList();
        if (mentioned.isEmpty()) return;
        var recipients = db.sql("SELECT DISTINCT account_id FROM account_handles WHERE handle IN (:handles)")
                .param("handles", mentioned).query(String.class).list();
        for (String recipient : recipients) {
            if (!recipient.equals(owner) && !recipient.equals(parentAuthor)) add(recipient, actor, "MENTION", id, video, id);
        }
    }

    public void media(String video, String job, boolean ready) {
        String owner = owner(video);
        insert(owner, owner, ready ? "MEDIA_READY" : "MEDIA_FAILED", job, video, null);
    }

    private String owner(String video) {
        return db.sql("SELECT owner_id FROM videos WHERE id = ?").param(video).query(String.class).single();
    }

    private void insert(String recipient, String actor, String kind, String subject, String video, String comment) {
        db.sql("""
                INSERT INTO account_notifications (recipient_id, actor_id, kind, subject_id, video_id, comment_id)
                VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE seq = account_notifications.seq
                """).params(recipient, actor, kind, subject, video, comment).update();
    }

    Page activity(String owner, String filter, Long cursor, int limit) {
        String kinds = switch (filter) {
            case "all" -> "";
            case "likes" -> " AND n.kind = 'VIDEO_LIKE'";
            case "comments" -> " AND n.kind IN ('VIDEO_COMMENT','COMMENT_REPLY')";
            case "mentions" -> " AND n.kind = 'MENTION'";
            case "followers" -> " AND n.kind IN ('FOLLOW','FOLLOW_REQUEST','FOLLOW_APPROVED')";
            default -> throw ApiFailure.invalid("Unknown notification filter.");
        };
        var args = new ArrayList<Object>(List.of(owner, owner, owner, owner));
        String boundary = cursor == null ? "" : " AND n.seq < ?";
        if (cursor != null) args.add(cursor);
        args.add(limit + 1);
        var items = db.sql("""
                SELECT n.seq, n.kind, n.created_at, n.read_at, a.id, a.username, COALESCE(a.display_name, a.username), a.avatar_revision,
                       v.id, uploader.username, c.content,
                       EXISTS (SELECT 1 FROM account_follows WHERE follower_id = ? AND author_id = a.id)
                """ + TABLES + ACTIVITY + kinds + boundary + " ORDER BY n.seq DESC LIMIT ?")
                .params(args).query(this::map).list();
        boolean next = items.size() > limit;
        String systemPreview = filter.equals("all") && cursor == null ? db.sql("""
                SELECT v.title FROM account_notifications n JOIN videos v ON v.id = n.video_id
                WHERE n.recipient_id = ? AND n.kind IN ('MEDIA_READY','MEDIA_FAILED') ORDER BY n.seq DESC LIMIT 1
                """).param(owner).query(String.class).optional().orElse("") : "";
        return new Page(next ? items.subList(0, limit) : items, next ? items.get(limit - 1).id() : null, systemPreview);
    }

    List<SystemItem> system(String owner) {
        return db.sql("""
                SELECT n.seq, n.kind, n.created_at, v.title FROM account_notifications n
                  JOIN videos v ON v.id = n.video_id WHERE n.recipient_id = ? AND n.kind IN ('MEDIA_READY','MEDIA_FAILED')
                ORDER BY n.seq DESC LIMIT 50
                """).param(owner).query((row, index) -> new SystemItem(row.getLong(1), "system",
                row.getString(2).equals("MEDIA_READY") ? "视频处理完成" : "视频处理失败", row.getString(4),
                row.getTimestamp(3).toInstant())).list();
    }

    long unread(String owner) {
        return db.sql("SELECT COUNT(*) " + TABLES + ACTIVITY + " AND n.read_at IS NULL")
                .params(owner, owner, owner).query(Long.class).single();
    }

    void read(String owner, List<Long> ids) {
        if (ids == null || ids.isEmpty() || ids.size() > 50 || ids.stream().anyMatch(id -> id == null || id < 1)) {
            throw ApiFailure.invalid("Choose one to 50 notification IDs.");
        }
        db.sql("UPDATE account_notifications SET read_at = CURRENT_TIMESTAMP(6) WHERE recipient_id = :owner AND seq IN (:ids) AND read_at IS NULL")
                .param("owner", owner).param("ids", ids).update();
    }

    private Item map(ResultSet row, int index) throws SQLException {
        String actor = row.getString(5);
        return new Item(row.getLong(1), row.getString(2), row.getTimestamp(3).toInstant(), row.getTimestamp(4) != null,
                new Actor(actor, row.getString(6), row.getString(7), AccountProfiles.avatarUrl(actor, row.getString(8))),
                row.getString(9), row.getString(10), row.getString(11), row.getBoolean(12));
    }

    record Actor(String id, String username, String displayName, String avatarUrl) {}
    record Item(long id, String type, Instant createdAt, boolean read, Actor actor, String videoPublicId,
                String videoAuthorUsername, String preview, boolean viewerFollowsActor) {}
    record Page(List<Item> items, Long nextCursor, String systemInboxPreview) {}
    record SystemItem(long id, String category, String title, String body, Instant createdAt) {}
}
