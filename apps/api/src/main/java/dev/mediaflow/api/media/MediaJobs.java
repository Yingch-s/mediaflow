package dev.mediaflow.api.media;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.social.Notifications;
import dev.mediaflow.api.upload.AccountMediaPurge;
import dev.mediaflow.contracts.media.MediaEvents;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.temporal.ChronoUnit;
import java.util.Set;
import java.util.UUID;

@Service
public class MediaJobs {
    private static final Set<String> ERRORS = Set.of(
            "invalid_media", "source_missing", "media_limit", "transcode_failed", "transcode_timeout");
    private final JdbcClient db;
    private final JsonMapper json;
    private final Clock clock;
    private final MediaJobMetrics metrics;
    private final Notifications notifications;
    private final boolean enabled;

    MediaJobs(JdbcClient db, JsonMapper json, Clock clock, MediaJobMetrics metrics, Notifications notifications,
              @Value("${mediaflow.transcode.enabled}") boolean enabled, Environment environment) {
        this.db = db;
        this.json = json;
        this.clock = clock;
        this.metrics = metrics;
        this.notifications = notifications;
        this.enabled = enabled && environment.matchesProfiles("!benchmark");
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void sourceAttached(String videoId, String sourceKey, String sourceVersion) {
        if (enabled) enqueue(videoId, sourceKey, sourceVersion);
    }

    MediaJobStatus status(String owner, String videoId) {
        return db.sql("SELECT " + MediaJobStatus.COLUMNS
                        + " FROM media_jobs j JOIN videos v ON v.id = j.video_id WHERE v.id = ? AND v.owner_id = ?")
                .params(videoId, owner)
                .query((row, index) -> MediaJobStatus.read(row, 1)).optional().orElseThrow(ApiFailure::missing);
    }

    @Transactional
    public MediaJobStatus retry(String owner, String videoId) {
        var source = db.sql("SELECT source_key, source_version FROM videos WHERE id = ? AND owner_id = ? AND media_kind = 'VIDEO' FOR UPDATE")
                .params(videoId, owner)
                .query((row, index) -> new Source(row.getString(1), row.getString(2)))
                .optional().orElseThrow(ApiFailure::missing);
        if (!enabled) throw new ApiFailure(HttpStatus.SERVICE_UNAVAILABLE, "processing_disabled",
                "Media processing is unavailable in this deployment.");
        if (source.key() == null) throw ApiFailure.conflict("upload_required", "Confirm the upload first.");

        var state = db.sql("SELECT status FROM media_jobs WHERE video_id = ? FOR UPDATE")
                .param(videoId).query(String.class).optional();
        if (state.isEmpty() || "FAILED".equals(state.get())) {
            db.sql("DELETE FROM media_jobs WHERE video_id = ?").param(videoId).update();
            enqueue(videoId, source.key(), source.version());
        }
        return status(owner, videoId);
    }

    private void enqueue(String videoId, String key, String version) {
        UUID job = UUID.randomUUID();
        var now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        db.sql("""
                INSERT INTO media_jobs (video_id, job_id, status, queued_at) VALUES (?, ?, 'QUEUED', ?)
                """).params(videoId, job.toString(), Timestamp.from(now)).update();
        String message = json.writeValueAsString(MediaEvents.Request.create(job, UUID.fromString(videoId), key, version, now));
        db.sql("""
                INSERT INTO media_outbox (event_id, video_id, event_json, created_at) VALUES (?, ?, ?, ?)
                """).params(job.toString(), videoId, message, Timestamp.from(now)).update();
    }

    @Transactional
    public void apply(MediaEvents.Update event) {
        if (event == null) throw new IllegalArgumentException("Missing media status event.");
        var state = event.payload();
        if (event.schemaVersion() != MediaEvents.VERSION || !MediaEvents.UPDATED.equals(event.eventType())
                || event.eventId() == null || event.occurredAt() == null || state == null || state.status() == null
                || state.videoId() == null || state.jobId() == null) {
            throw new IllegalArgumentException("Invalid media status event.");
        }
        String videoId = state.videoId().toString();
        String jobId = state.jobId().toString();
        Timestamp occurred = Timestamp.from(event.occurredAt());
        switch (state.status()) {
            case PROCESSING -> {
                if (state.progress() <= 0 || state.progress() >= 100) {
                    throw new IllegalArgumentException("Invalid media progress.");
                }
                db.sql("""
                        UPDATE media_jobs SET status = 'PROCESSING', progress = ?, started_at = COALESCE(started_at, ?)
                        WHERE video_id = ? AND job_id = ? AND status IN ('QUEUED', 'PROCESSING') AND progress < ?
                        """).params(state.progress(), occurred, videoId, jobId, state.progress()).update();
            }
            case READY -> {
                String root = "renditions/" + videoId + "/" + jobId + "/";
                if (state.progress() != 100 || state.assetPrefix() == null || !state.assetPrefix().startsWith(root)
                        || !state.assetPrefix().substring(root.length()).matches("[0-9a-f-]{36}/")) {
                    throw new IllegalArgumentException("Invalid rendition prefix.");
                }
                int changed = db.sql("""
                        UPDATE media_jobs SET status = 'READY', progress = 100, asset_prefix = ?,
                                              started_at = COALESCE(started_at, ?), completed_at = ?
                        WHERE video_id = ? AND job_id = ? AND status IN ('QUEUED', 'PROCESSING')
                        """).params(state.assetPrefix(), occurred, occurred, videoId, jobId).update();
                if (changed > 0) {
                    notifications.media(videoId, jobId, true);
                    metrics.finished(videoId, jobId, "ready");
                } else recheckDeletedMedia(videoId);
            }
            case FAILED -> {
                if (state.errorCode() == null || !ERRORS.contains(state.errorCode())) {
                    throw new IllegalArgumentException("Invalid media error code.");
                }
                int changed = db.sql("""
                        UPDATE media_jobs SET status = 'FAILED', error_code = ?,
                                              started_at = COALESCE(started_at, ?), completed_at = ?
                        WHERE video_id = ? AND job_id = ? AND status IN ('QUEUED', 'PROCESSING')
                        """).params(state.errorCode(), occurred, occurred, videoId, jobId).update();
                if (changed > 0) {
                    notifications.media(videoId, jobId, false);
                    metrics.finished(videoId, jobId, "failed");
                } else recheckDeletedMedia(videoId);
            }
        }
    }

    private void recheckDeletedMedia(String videoId) {
        db.sql("SELECT v.owner_id FROM videos v JOIN accounts a ON a.id=v.owner_id WHERE v.id=? AND a.deleted_at IS NOT NULL")
                .param(videoId).query(String.class).optional().ifPresent(owner -> AccountMediaPurge.recheckIfDeleted(db, owner, videoId));
    }

    private record Source(String key, String version) {}
}
