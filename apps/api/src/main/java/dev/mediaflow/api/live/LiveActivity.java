package dev.mediaflow.api.live;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

@Service
class LiveActivity {
    private static final String COMMENTS = """
            SELECT c.seq,c.client_id,c.content,c.created_at,a.id,a.username,COALESCE(a.display_name,a.username),a.avatar_revision
            FROM live_comments c JOIN accounts a ON a.id=c.author_id WHERE c.room_id=:room
            """;
    private final JdbcClient db;
    private final LiveRooms rooms;

    LiveActivity(JdbcClient db, LiveRooms rooms) {
        this.db = db;
        this.rooms = rooms;
    }

    @Transactional(readOnly = true)
    public CommentPage comments(String room, String viewer, Long after, Long before, int size) {
        rooms.visible(room, viewer);
        if (size < 1 || size > 50 || (after != null && before != null)
                || (before != null && before < 1) || (after != null && after < 0)) throw ApiFailure.invalid("Invalid comment page.");
        String direction = after == null ? "DESC" : "ASC";
        String boundary = before != null ? " AND c.seq<:boundary" : after != null ? " AND c.seq>:boundary" : "";
        var select = db.sql(COMMENTS + boundary + " ORDER BY c.seq " + direction + " LIMIT :size")
                .param("room", room).param("size", size + 1);
        if (before != null || after != null) select.param("boundary", before == null ? after : before);
        var result = select.query(this::comment).list();
        var items = new ArrayList<>(result.subList(0, Math.min(size, result.size())));
        if (after == null) Collections.reverse(items);
        return new CommentPage(items, result.size() > size);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Comment post(String room, String viewer, Message input) {
        AccountProfiles.requireActiveOwner(db, viewer);
        String content = LiveRooms.required(input.content(), 150, "Comment");
        String clientId = input.clientId();
        if (clientId == null || !clientId.matches("[A-Za-z0-9._:-]{1,100}")) throw ApiFailure.invalid("Provide a client comment ID.");
        db.sql("SELECT id FROM live_rooms WHERE id=? FOR SHARE").param(room).query(String.class).optional()
                .orElseThrow(ApiFailure::missing);
        var state = rooms.visible(room, viewer);
        if (!state.allowComments() || !"LIVE".equals(state.status())) throw ApiFailure.conflict("comments_closed", "Comments are closed.");
        db.sql("""
                INSERT INTO live_comments (room_id,author_id,client_id,content) VALUES (?,?,?,?)
                ON DUPLICATE KEY UPDATE seq=live_comments.seq
                """).params(room, viewer, clientId, content).update();
        var result = db.sql(COMMENTS + " AND c.author_id=:author AND c.client_id=:client")
                .param("room", room).param("author", viewer).param("client", clientId).query(this::comment).single();
        if (!result.content().equals(content)) throw ApiFailure.conflict("comment_changed", "This comment ID was already used.");
        return result;
    }

    @Transactional(readOnly = true)
    public Analytics analytics(String room, String owner) {
        var details = rooms.visible(room, owner);
        if (!details.isOwner()) throw ApiFailure.missing();
        if (!"ENDED".equals(details.status())) throw ApiFailure.conflict("live_active", "Analytics are available after the live room ends.");
        long seconds = details.startedAt() == null ? 0 : Duration.between(details.startedAt(), details.endedAt()).toSeconds();
        var watch = db.sql("""
                SELECT COUNT(DISTINCT COALESCE(viewer_id,id)), COALESCE(SUM(watched_ms),0)
                FROM live_view_sessions WHERE room_id=? AND last_sample_at IS NOT NULL
                """).param(room).query((row, ignored) -> new Watch(row.getLong(1), row.getLong(2))).single();
        return db.sql("""
                SELECT r.reconnect_count,(SELECT COUNT(*) FROM live_comments c WHERE c.room_id=r.id)
                FROM live_rooms r WHERE r.id=?
                """).param(room).query((row, ignored) -> new Analytics(room, seconds, watch.viewers(), watch.millis() / 1000.0,
                        watch.viewers() == 0 ? 0 : watch.millis() / (1000.0 * watch.viewers()),
                        seconds == 0 ? 0 : watch.millis() / (1000.0 * seconds), details.peakViewerCount(),
                        details.likeCount(), row.getLong(2), row.getInt(1), details.endReason())).single();
    }

    private Comment comment(ResultSet row, int ignored) throws SQLException {
        String authorId = row.getString(5);
        return new Comment(row.getLong(1), row.getString(3), row.getString(2), LiveRooms.instant(row, 4),
                new LiveRooms.Host(authorId, row.getString(6), row.getString(7), AccountProfiles.avatarUrl(authorId, row.getString(8))));
    }

    record Message(String content, String clientId) {}
    record Comment(long id, String content, String clientId, Instant createdAt, LiveRooms.Host author) {}
    record CommentPage(List<Comment> items, boolean hasMore) {}
    record Analytics(String liveId, long durationSeconds, long uniqueViewers, double totalWatchSeconds, double averageWatchSeconds,
                     double averageViewers, int peakViewers, long likeCount, long commentCount, int reconnectCount, String endReason) {}
    private record Watch(long viewers, long millis) {}
}
