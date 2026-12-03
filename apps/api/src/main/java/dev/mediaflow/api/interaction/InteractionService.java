package dev.mediaflow.api.interaction;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.social.Notifications;
import dev.mediaflow.api.video.VideoVisibility;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

@Service
class InteractionService {
    private final JdbcClient db;
    private final boolean async;
    private final Notifications notifications;

    InteractionService(JdbcClient db, Environment environment, Notifications notifications,
                       @Value("${mediaflow.interactions.async-enabled}") boolean async) {
        this.db = db;
        this.notifications = notifications;
        this.async = async && environment.matchesProfiles("!benchmark");
    }

    State state(String accountId, String videoId) {
        return db.sql("""
                SELECT %s AS like_count, %s AS bookmark_count,
                       EXISTS (SELECT 1 FROM video_interactions
                               WHERE video_id = v.id AND account_id = ? AND kind = 'LIKE') AS liked,
                       EXISTS (SELECT 1 FROM video_interactions
                               WHERE video_id = v.id AND account_id = ? AND kind = 'BOOKMARK') AS bookmarked
                FROM videos v
                WHERE v.id = ? AND v.published_at IS NOT NULL
                """.formatted(InteractionTotals.LIKES, InteractionTotals.BOOKMARKS) + VideoVisibility.VIEWER)
                .params(accountId, accountId, videoId, accountId, accountId)
                .query((row, index) -> new State(row.getBoolean("liked"), row.getBoolean("bookmarked"),
                        row.getLong("like_count"), row.getLong("bookmark_count")))
                .optional()
                .orElseThrow(ApiFailure::missing);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public State set(String accountId, String videoId, Kind kind, boolean enabled) {
        AccountProfiles.requireActiveOwner(db, accountId);
        // Shared publication guard permits independent interaction writes on the same video.
        String lock = async ? " FOR SHARE" : " FOR UPDATE";
        db.sql("SELECT id FROM videos v WHERE id = ? AND published_at IS NOT NULL" + VideoVisibility.VIEWER + lock)
                .params(videoId, accountId, accountId).query(String.class).optional().orElseThrow(ApiFailure::missing);

        if (async) {
            if (mutate(accountId, videoId, kind, enabled)) {
                enqueue(accountId, videoId, kind, enabled);
                if (kind == Kind.LIKE) notifications.like(accountId, videoId, enabled);
            }
            return state(accountId, videoId);
        }

        State before = state(accountId, videoId);
        boolean previous = kind == Kind.LIKE ? before.liked() : before.bookmarked();
        if (previous == enabled) return before;

        mutate(accountId, videoId, kind, enabled);
        if (kind == Kind.LIKE) notifications.like(accountId, videoId, enabled);
        long difference = enabled ? 1 : -1;
        State after = kind == Kind.LIKE
                ? new State(enabled, before.bookmarked(), before.likeCount() + difference, before.bookmarkCount())
                : new State(before.liked(), enabled, before.likeCount(), before.bookmarkCount() + difference);
        // Finish any outstanding asynchronous changes when switching back to synchronous mode.
        db.sql("UPDATE videos SET like_count = ?, bookmark_count = ? WHERE id = ?")
                .params(after.likeCount(), after.bookmarkCount(), videoId).update();
        db.sql("DELETE FROM interaction_outbox WHERE video_id = ?").param(videoId).update();
        return after;
    }

    private boolean mutate(String accountId, String videoId, Kind kind, boolean enabled) {
        String change = enabled ? "INSERT INTO video_interactions (video_id, account_id, kind) VALUES (?, ?, ?)"
                : "DELETE FROM video_interactions WHERE video_id = ? AND account_id = ? AND kind = ?";
        try {
            return db.sql(change).params(videoId, accountId, kind.name()).update() == 1;
        } catch (DuplicateKeyException duplicate) {
            return false;
        }
    }

    private void enqueue(String accountId, String videoId, Kind kind, boolean enabled) {
        int shard = Math.floorMod(accountId.hashCode() * 31 + kind.ordinal(), 32);
        int delta = enabled ? 1 : -1;
        int likes = kind == Kind.LIKE ? delta : 0;
        int bookmarks = kind == Kind.BOOKMARK ? delta : 0;
        db.sql("""
                INSERT INTO interaction_outbox (video_id, shard, event_id, like_delta, bookmark_delta)
                VALUES (?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE like_delta = like_delta + ?, bookmark_delta = bookmark_delta + ?
                """).params(videoId, shard, UUID.randomUUID().toString(), likes, bookmarks, likes, bookmarks).update();
    }

    enum Kind { LIKE, BOOKMARK }

    record State(boolean liked, boolean bookmarked, long likeCount, long bookmarkCount) {}
}
