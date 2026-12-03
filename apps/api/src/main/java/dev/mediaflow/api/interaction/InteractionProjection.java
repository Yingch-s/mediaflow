package dev.mediaflow.api.interaction;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.Set;

@Service
class InteractionProjection {
    private static final String RECONCILE_COLUMNS = """
            v.id, %s AS likes, %s AS bookmarks,
            (SELECT COUNT(*) FROM video_interactions i WHERE i.video_id = v.id AND i.kind = 'LIKE') AS real_likes,
            (SELECT COUNT(*) FROM video_interactions i WHERE i.video_id = v.id AND i.kind = 'BOOKMARK') AS real_bookmarks
            """.formatted(InteractionTotals.LIKES, InteractionTotals.BOOKMARKS).strip();
    private final JdbcClient db;

    InteractionProjection(JdbcClient db) {
        this.db = db;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Fold fold(String videoId, Set<String> eventIds) {
        if (!hasEvent(videoId, eventIds) || !lock(videoId) || !hasEvent(videoId, eventIds)) return null;
        Fold batch = db.sql("""
                SELECT COUNT(*), COALESCE(SUM(like_delta), 0), COALESCE(SUM(bookmark_delta), 0), MIN(created_at)
                FROM interaction_outbox WHERE video_id = ?
                """).param(videoId).query((row, index) -> new Fold(row.getInt(1), row.getLong(2),
                        row.getLong(3), row.getTimestamp(4).toInstant())).single();
        if (batch.likes() != 0 || batch.bookmarks() != 0) {
            int applied = db.sql("""
                    UPDATE videos SET like_count = CAST(like_count AS SIGNED) + ?,
                                      bookmark_count = CAST(bookmark_count AS SIGNED) + ?
                    WHERE id = ?
                      AND CAST(like_count AS SIGNED) + ? >= 0
                      AND CAST(bookmark_count AS SIGNED) + ? >= 0
                    """).params(batch.likes(), batch.bookmarks(), videoId, batch.likes(), batch.bookmarks()).update();
            if (applied == 0) {
                throw new IllegalStateException("Interaction totals require reconciliation for " + videoId);
            }
        }
        clear(videoId);
        return batch;
    }

    List<Check> scan(String after) {
        return db.sql("SELECT " + RECONCILE_COLUMNS + " FROM videos v WHERE v.id > ? ORDER BY v.id LIMIT 64")
                .param(after).query((row, index) -> new Check(row.getString(1), row.getLong(2), row.getLong(3),
                        row.getLong(4), row.getLong(5))).list();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public boolean reconcile(String videoId) {
        if (!lock(videoId)) return false;
        var counts = db.sql("SELECT " + RECONCILE_COLUMNS + " FROM videos v WHERE v.id = ?")
                .param(videoId).query((row, index) -> new Check(row.getString(1), row.getLong(2),
                        row.getLong(3), row.getLong(4), row.getLong(5))).single();
        if (!counts.drifted()) return false;
        db.sql("UPDATE videos SET like_count = ?, bookmark_count = ? WHERE id = ?")
                .params(counts.actualLikes(), counts.actualBookmarks(), videoId).update();
        clear(videoId);
        return true;
    }

    private boolean hasEvent(String videoId, Set<String> ids) {
        return db.sql("SELECT 1 FROM interaction_outbox WHERE video_id = :video AND event_id IN (:ids) LIMIT 1")
                .param("video", videoId).param("ids", ids).query(Integer.class).optional().isPresent();
    }

    private boolean lock(String videoId) {
        return db.sql("SELECT id FROM videos WHERE id = ? FOR UPDATE").param(videoId)
                .query(String.class).optional().isPresent();
    }

    private void clear(String videoId) {
        db.sql("DELETE FROM interaction_outbox WHERE video_id = ?").param(videoId).update();
    }

    record Fold(int shards, long likes, long bookmarks, Instant oldest) {}
    record Check(String videoId, long likes, long bookmarks, long actualLikes, long actualBookmarks) {
        boolean drifted() {
            return likes != actualLikes || bookmarks != actualBookmarks;
        }
    }
}
