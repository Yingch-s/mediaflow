package dev.mediaflow.api.analytics;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.video.VideoVisibility;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;

@Service
class PlaybackTelemetry {
    private static final int MAX_MS = 3_600_000;
    private static final int SHARDS = 16;
    private static final Set<String> SOURCES = Set.of("foryou", "following", "friends", "profile", "search",
            "explore", "topic", "share", "direct", "other");
    private static final Set<String> SHARE_METHODS = Set.of("copy", "message");

    private final JdbcClient db;
    private final Clock clock;

    PlaybackTelemetry(JdbcClient db, Clock clock) {
        this.db = db;
        this.clock = clock;
    }

    @Transactional
    public void playback(String videoId, String viewer, Sample sample) {
        UUID playback = eventId(sample.playbackId());
        if (sample.source() == null || !SOURCES.contains(sample.source()) || sample.watchedMs() < 1
                || sample.watchedMs() > MAX_MS || sample.durationMs() != null && (sample.durationMs() < 1 || sample.durationMs() > MAX_MS)) {
            throw ApiFailure.invalid("Invalid playback sample.");
        }
        var audience = visibleAudience(videoId, viewer);
        if (!audience.mediaKind().equals("VIDEO")) throw ApiFailure.missing();
        if (audience.owner().equals(viewer)) return;
        int duration = sample.durationMs() == null ? 0 : sample.durationMs();
        int watched = duration == 0 ? sample.watchedMs() : Math.min(sample.watchedMs(), duration);
        int minimum = duration > 0 && duration <= 2000 ? Math.min(duration, 500) : 2000;
        if (watched < minimum) return;
        boolean completed = sample.ended() && duration > 0 && watched * 10 >= duration * 9;
        db.sql("""
                INSERT INTO video_play_sessions (video_id, playback_id, play_day, source, audience)
                VALUES (?, UUID_TO_BIN(?), ?, ?, ?)
                ON DUPLICATE KEY UPDATE playback_id = video_play_sessions.playback_id
                """).params(videoId, playback.toString(), LocalDate.now(clock.withZone(ZoneOffset.UTC)), sample.source(), audience.kind()).update();
        var old = db.sql("""
                SELECT play_day, source, audience, watched_ms, completed FROM video_play_sessions
                WHERE video_id = ? AND playback_id = UUID_TO_BIN(?) FOR UPDATE
                """).params(videoId, playback.toString()).query((row, index) -> new Stored(row.getDate(1).toLocalDate(),
                row.getString(2), row.getString(3), row.getInt(4), row.getBoolean(5))).single();
        int addition = Math.max(watched - old.watchedMs(), 0);
        boolean completion = completed && !old.completed();
        if (addition == 0 && !completion) return;
        db.sql("""
                UPDATE video_play_sessions SET watched_ms = GREATEST(watched_ms, ?), completed = completed OR ?
                WHERE video_id = ? AND playback_id = UUID_TO_BIN(?)
                """).params(watched, completed, videoId, playback.toString()).update();
        db.sql("""
                INSERT INTO video_daily_playback (video_id, play_day, source, audience, shard, plays, watched_ms, completed)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?) AS incoming
                ON DUPLICATE KEY UPDATE plays = video_daily_playback.plays + incoming.plays,
                    watched_ms = video_daily_playback.watched_ms + incoming.watched_ms,
                    completed = video_daily_playback.completed + incoming.completed
                """).params(videoId, old.day(), old.source(), old.audience(), Math.floorMod(playback.hashCode(), SHARDS),
                old.watchedMs() == 0 ? 1 : 0, addition, completion ? 1 : 0).update();
    }

    @Transactional
    public void share(String videoId, String viewer, Share sample) {
        UUID id = eventId(sample.shareId());
        if (sample.method() == null || !SHARE_METHODS.contains(sample.method())) throw ApiFailure.invalid("Unknown share method.");
        visibleAudience(videoId, viewer);
        db.sql("""
                INSERT INTO video_analytics_shares (video_id, share_id, share_day, method)
                VALUES (?, UUID_TO_BIN(?), ?, ?)
                ON DUPLICATE KEY UPDATE share_id = video_analytics_shares.share_id
                """).params(videoId, id.toString(), LocalDate.now(clock.withZone(ZoneOffset.UTC)), sample.method()).update();
    }

    private Audience visibleAudience(String videoId, String viewer) {
        return db.sql("""
                SELECT v.owner_id, EXISTS (SELECT 1 FROM account_follows f WHERE f.author_id = v.owner_id AND f.follower_id = ?), v.media_kind
                FROM videos v WHERE v.id = ? AND v.published_at IS NOT NULL
                """ + VideoVisibility.VIEWER).params(viewer, videoId, viewer, viewer)
                .query((row, index) -> new Audience(row.getString(1), viewer == null ? "guest"
                        : row.getBoolean(2) ? "follower" : "other", row.getString(3))).optional().orElseThrow(ApiFailure::missing);
    }

    private static UUID eventId(String text) {
        if (text != null) {
            try {
                UUID id = UUID.fromString(text);
                if (id.toString().equals(text)) return id;
            } catch (IllegalArgumentException invalid) {
                // Malformed and noncanonical event identifiers have the same error.
            }
        }
        throw ApiFailure.invalid("Invalid telemetry event ID.");
    }

    record Sample(String playbackId, int watchedMs, Integer durationMs, boolean ended, String source) {}
    record Share(String shareId, String method) {}
    private record Audience(String owner, String kind, String mediaKind) {}
    private record Stored(LocalDate day, String source, String audience, int watchedMs, boolean completed) {}
}
