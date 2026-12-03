package dev.mediaflow.api.upload;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import dev.mediaflow.api.video.VideoCatalog;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;

@Service
class UploadTransactions {
    private final JdbcClient db;
    private final Clock clock;
    private final RequestKeys keys;
    private final VideoCatalog videos;
    private final long ttlSeconds;

    UploadTransactions(JdbcClient db, Clock clock, RequestKeys keys, VideoCatalog videos,
                       @Value("${mediaflow.upload.ttl-seconds}") long ttlSeconds) {
        this.db = db;
        this.clock = clock;
        this.keys = keys;
        this.videos = videos;
        if (ttlSeconds < 3 || ttlSeconds > 604800) {
            throw new IllegalArgumentException("Upload lifetime must be between 3 seconds and 7 days.");
        }
        this.ttlSeconds = ttlSeconds;
    }

    @Transactional
    public Session create(String owner, String videoId, String key, long size, String mediaType) {
        var reservation = keys.reserve(owner, "create_upload", key, videoId + "|" + size + "|" + mediaType);
        if (reservation.created()) {
            var video = videos.lockMovie(owner, videoId);
            if (!video.pendingUpload()) {
                throw VideoCatalog.alreadyUploaded();
            }
            Instant expiresAt = clock.instant().truncatedTo(ChronoUnit.SECONDS).plusSeconds(ttlSeconds);
            String objectKey = "sources/" + videoId + "/" + reservation.id();
            db.sql("""
                    INSERT INTO upload_sessions (id, video_id, object_key, expected_size, media_type, expires_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """)
                    .params(reservation.id(), videoId, objectKey, size, mediaType, Timestamp.from(expiresAt))
                    .update();
        }
        return find(owner, reservation.id());
    }

    Session find(String owner, String uploadId) {
        return find(owner, uploadId, false);
    }

    @Transactional
    public Session confirm(String owner, Session before, String objectVersion) {
        var video = videos.lockMovie(owner, before.videoId());
        var session = find(owner, before.uploadId(), true);
        if (session.confirmedVersion() != null) {
            return session;
        }
        session.requireActive(clock.instant());
        if (!video.pendingUpload()) {
            throw VideoCatalog.alreadyUploaded();
        }

        videos.attachSource(owner, session.videoId(), session.objectKey(), objectVersion);
        db.sql("UPDATE upload_sessions SET confirmed_version = ? WHERE id = ?")
                .params(objectVersion, session.uploadId())
                .update();
        return find(owner, session.uploadId());
    }

    private Session find(String owner, String uploadId, boolean lock) {
        String sql = """
                SELECT u.id, u.video_id, u.object_key, u.expected_size, u.media_type, u.expires_at, u.confirmed_version
                FROM upload_sessions u JOIN videos v ON v.id = u.video_id
                WHERE u.id = ? AND v.owner_id = ?
                """;
        return db.sql(lock ? sql + " FOR UPDATE" : sql)
                .params(uploadId, owner)
                .query((row, index) -> new Session(row.getString(1), row.getString(2), row.getString(3),
                        row.getLong(4), row.getString(5), row.getTimestamp(6).toInstant(), row.getString(7)))
                .optional()
                .orElseThrow(ApiFailure::missing);
    }

    record Session(String uploadId, String videoId, String objectKey, long size, String mediaType,
                   Instant expiresAt, String confirmedVersion) {
        void requireActive(Instant now) {
            if (!expiresAt.isAfter(now)) {
                throw expired();
            }
        }
    }

    static ApiFailure expired() {
        return new ApiFailure(HttpStatus.GONE, "upload_expired", "The upload session has expired.");
    }
}
