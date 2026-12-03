package dev.mediaflow.api.comment;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import dev.mediaflow.api.social.Notifications;
import dev.mediaflow.api.video.VideoVisibility;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Service
class CommentService {
    private static final String SELECT = """
            SELECT c.seq, c.id, c.account_id, c.parent_id, c.content, c.created_at, c.reply_count, a.username,
                   h.comment_id IS NOT NULL AS creator_hearted
            FROM video_comments c JOIN accounts a ON c.account_id = a.id
              LEFT JOIN creator_comment_hearts h ON h.comment_id = c.id
            WHERE c.video_id = ?
            """;

    private final JdbcClient db;
    private final RequestKeys keys;
    private final Notifications notifications;

    CommentService(JdbcClient db, RequestKeys keys, Notifications notifications) {
        this.db = db;
        this.keys = keys;
        this.notifications = notifications;
    }

    @Transactional(readOnly = true)
    public Page read(String viewer, String videoId, String parentId, String cursor, int limit) {
        if (limit < 1 || limit > 50) throw ApiFailure.invalid("Limit must be between 1 and 50.");
        Long boundary = cursor == null ? null : parseCursor(cursor);
        long count = publicCount(videoId, viewer, false);
        if (parentId != null) checkParent(videoId, parentId, true);

        String parent = parentId == null ? " AND c.parent_id IS NULL" : " AND c.parent_id = ?";
        var statement = db.sql(SELECT + parent + " AND (c.content IS NOT NULL OR c.reply_count > 0)"
                + (boundary == null ? "" : " AND c.seq < ?") + " ORDER BY c.seq DESC LIMIT ?").param(videoId);
        if (parentId != null) statement.param(parentId);
        if (boundary != null) statement.param(boundary);
        List<Row> rows = statement.param(limit + 1).query(this::map).list();
        boolean hasMore = rows.size() > limit;
        var entries = hasMore ? rows.subList(0, limit) : rows;
        return new Page(entries.stream().map(row -> row.forViewer(viewer)).toList(),
                hasMore ? String.valueOf(entries.getLast().seq()) : null, count);
    }

    @Transactional
    public Created create(String owner, String videoId, String key, String content, String parentId) {
        return create(owner, videoId, key, content, parentId, false);
    }

    @Transactional
    public Created studioReply(String owner, String videoId, String key, String content, String parentId) {
        if (parentId == null) throw ApiFailure.invalid("Choose a comment to reply to.");
        return create(owner, videoId, key, content, parentId, true);
    }

    private Created create(String owner, String videoId, String key, String content, String parentId, boolean studio) {
        AccountProfiles.requireActiveOwner(db, owner);
        if (parentId != null && !canonicalId(parentId)) throw ApiFailure.invalid("The parent comment ID is invalid.");
        String text = content == null ? "" : content.strip();
        if (text.isEmpty() || text.codePointCount(0, text.length()) > 500) {
            throw ApiFailure.invalid("A comment must contain 1 to 500 characters.");
        }
        long count = studio ? ownedCount(videoId, owner, true) : publicCount(videoId, owner, true);
        var reservation = keys.reserve(owner, "create_comment", key, videoId + "\n" + parentId + "\n" + text);
        if (reservation.created()) {
            String parentAuthor = parentId == null ? null : checkParent(videoId, parentId, false).owner();
            db.sql("INSERT INTO video_comments (id, video_id, account_id, parent_id, content) VALUES (?, ?, ?, ?, ?)")
                    .params(reservation.id(), videoId, owner, parentId, text).update();
            changeCounts(videoId, parentId, " + 1");
            notifications.comment(owner, videoId, reservation.id(), parentAuthor, text);
            count++;
        }
        return new Created(find(videoId, reservation.id()).forViewer(owner), count);
    }

    @Transactional
    public Count delete(String owner, String videoId, String id) {
        long count = publicCount(videoId, owner, true);
        Row row = find(videoId, id);
        if (!row.owner().equals(owner)) throw ApiFailure.missing();
        return remove(videoId, row, count);
    }

    @Transactional
    public Count studioDelete(String owner, String videoId, String id) {
        long count = ownedCount(videoId, owner, false);
        return remove(videoId, find(videoId, id), count);
    }

    @Transactional
    public Heart studioHeart(String owner, String videoId, String id, boolean enabled) {
        ownedCount(videoId, owner, false);
        if (find(videoId, id).content() == null) throw ApiFailure.missing();
        if (enabled) {
            db.sql("""
                    INSERT INTO creator_comment_hearts (comment_id) VALUES (?)
                    ON DUPLICATE KEY UPDATE comment_id = creator_comment_hearts.comment_id
                    """).param(id).update();
        } else {
            db.sql("DELETE FROM creator_comment_hearts WHERE comment_id = ?").param(id).update();
        }
        return new Heart(enabled);
    }

    private Count remove(String videoId, Row row, long count) {
        if (row.content() != null) {
            db.sql("UPDATE video_comments SET content = NULL WHERE id = ?").param(row.id()).update();
            db.sql("DELETE FROM creator_comment_hearts WHERE comment_id = ?").param(row.id()).update();
            changeCounts(videoId, row.parentId(), " - 1");
            count--;
        }
        return new Count(count);
    }

    private long ownedCount(String videoId, String owner, boolean published) {
        String query = "SELECT comment_count FROM videos WHERE id = ? AND owner_id = ?"
                + (published ? " AND published_at IS NOT NULL" : "") + " FOR UPDATE";
        return db.sql(query).params(videoId, owner).query(Long.class).optional().orElseThrow(ApiFailure::missing);
    }

    private long publicCount(String videoId, String viewer, boolean lock) {
        String query = "SELECT comment_count FROM videos v WHERE id = ? AND published_at IS NOT NULL" + VideoVisibility.VIEWER;
        return db.sql(lock ? query + " FOR UPDATE" : query).params(videoId, viewer, viewer)
                .query(Long.class).optional().orElseThrow(ApiFailure::missing);
    }

    private Row checkParent(String videoId, String parentId, boolean allowDeleted) {
        var row = find(videoId, parentId);
        if (row.parentId() != null || (row.content() == null && (!allowDeleted || row.replyCount() == 0))) {
            throw ApiFailure.missing();
        }
        return row;
    }

    private Row find(String videoId, String id) {
        return db.sql(SELECT + " AND c.id = ?").params(videoId, id).query(this::map)
                .optional().orElseThrow(ApiFailure::missing);
    }

    private Row map(ResultSet row, int index) throws SQLException {
        return new Row(row.getLong("seq"), row.getString("id"), row.getString("account_id"),
                row.getString("parent_id"), row.getString("content"), row.getTimestamp("created_at").toInstant(),
                row.getLong("reply_count"), row.getString("username"), row.getBoolean("creator_hearted"));
    }

    private void changeCounts(String videoId, String parentId, String delta) {
        db.sql("UPDATE videos SET comment_count = comment_count" + delta + " WHERE id = ?").param(videoId).update();
        if (parentId != null) {
            db.sql("UPDATE video_comments SET reply_count = reply_count" + delta + " WHERE id = ?").param(parentId).update();
        }
    }

    static long parseCursor(String value) {
        try {
            long cursor = Long.parseLong(value);
            if (cursor > 0 && String.valueOf(cursor).equals(value)) return cursor;
        } catch (NumberFormatException ignored) {
            // Reject malformed and out-of-range cursors through the same API error.
        }
        throw ApiFailure.invalid("The comment cursor is invalid.");
    }

    static boolean canonicalId(String value) {
        try {
            return UUID.fromString(value).toString().equals(value);
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    }

    private record Row(long seq, String id, String owner, String parentId, String content,
                       Instant createdAt, long replyCount, String username, boolean creatorHearted) {
        Comment forViewer(String viewer) {
            boolean deleted = content == null;
            return new Comment(id, parentId, content, deleted ? null : username, createdAt, replyCount,
                    deleted, !deleted && owner.equals(viewer), !deleted && creatorHearted);
        }
    }

    record Comment(String id, String parentId, String content, String username, Instant createdAt,
                   long replyCount, boolean deleted, boolean canDelete, boolean heartedByCreator) {}
    record Page(List<Comment> items, String nextCursor, long commentCount) {}
    record Created(Comment comment, long commentCount) {}
    record Count(long commentCount) {}
    record Heart(boolean heartedByCreator) {}
}
