package dev.mediaflow.api.upload;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.video.VideoCatalog;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import software.amazon.awssdk.services.s3.model.CompletedPart;
import software.amazon.awssdk.services.s3.model.Part;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
class MultipartUploads {
    private static final int PART_SIZE = 8 * 1024 * 1024;
    private static final long MAX_SIZE = 512L * 1024 * 1024;
    private static final long PART_LINK_SECONDS = 900;
    private static final String MEDIA_TYPE = "video/mp4";

    private final JdbcClient db;
    private final VideoCatalog videos;
    private final ObjectStorage storage;
    private final Clock clock;
    private final Duration lifetime;

    MultipartUploads(JdbcClient db, VideoCatalog videos, ObjectStorage storage, Clock clock,
                     @Value("${mediaflow.upload.multipart-ttl-seconds}") long lifetimeSeconds) {
        if (lifetimeSeconds < 3 || lifetimeSeconds > 86400) {
            throw new IllegalArgumentException("Multipart lifetime must be between 3 seconds and 24 hours.");
        }
        this.db = db;
        this.videos = videos;
        this.storage = storage;
        this.clock = clock;
        this.lifetime = Duration.ofSeconds(lifetimeSeconds);
    }

    @Transactional
    public Progress open(String owner, String videoId, Long size, List<String> checksums) {
        validate(size, checksums);
        var video = videos.lockMovie(owner, videoId);
        Session session = find(videoId);
        if (session != null && session.version() != null) {
            session.requireFile(size, checksums);
            return session.progress(List.of(), true);
        }
        if (!video.pendingUpload()) throw VideoCatalog.alreadyUploaded();

        if (session != null) {
            if (session.expiresAt().isAfter(clock.instant())) {
                session.requireFile(size, checksums);
                var recorded = storage.listParts(session.objectKey(), session.storageId());
                if (recorded.isPresent()) return session.progress(validParts(session, recorded.get()), false);
            }
            var merged = mergedObject(session);
            if (merged != null) {
                session.requireFile(size, checksums);
                attach(owner, session, merged);
                return session.progress(List.of(), true);
            }
            storage.abortMultipart(session.objectKey(), session.storageId());
            delete(session);
        }

        String id = UUID.randomUUID().toString();
        String objectKey = "sources/" + videoId + "/multipart-" + id;
        String storageId = storage.startMultipart(objectKey, MEDIA_TYPE);
        Instant expiresAt = clock.instant().plus(lifetime).truncatedTo(ChronoUnit.MICROS);
        db.sql("""
                INSERT INTO multipart_uploads (video_id, id, storage_upload_id, object_key,
                                               expected_size, part_checksums, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """)
                .params(videoId, id, storageId, objectKey, size, String.join(",", checksums), Timestamp.from(expiresAt))
                .update();
        return new Progress(id, PART_SIZE, expiresAt, List.of(), false);
    }

    Progress inspect(String owner, String videoId) {
        var video = videos.findMovie(owner, videoId);
        Session session = find(videoId);
        if (session == null) throw ApiFailure.missing();
        if (session.version() != null) return session.progress(List.of(), true);
        if (!video.pendingUpload()) throw VideoCatalog.alreadyUploaded();
        if (!session.expiresAt().isAfter(clock.instant())) throw UploadTransactions.expired();
        var parts = storage.listParts(session.objectKey(), session.storageId()).orElseThrow(UploadTransactions::expired);
        return session.progress(validParts(session, parts), false);
    }

    PartLink signPart(String owner, String videoId, String id, int number) {
        if (!videos.findMovie(owner, videoId).pendingUpload()) throw VideoCatalog.alreadyUploaded();
        Session session = requireSession(videoId, id);
        if (number < 1 || number > session.checksums().size()) {
            throw ApiFailure.invalid("The part number is outside this upload's manifest.");
        }
        long remaining = Duration.between(clock.instant(), session.expiresAt()).toSeconds();
        if (remaining < 1) throw UploadTransactions.expired();
        var signed = storage.signPart(session.objectKey(), session.storageId(), number, session.partSize(number),
                session.checksums().get(number - 1), Duration.ofSeconds(Math.min(remaining, PART_LINK_SECONDS)));
        return new PartLink(signed.url(), signed.headers());
    }

    @Transactional
    public UploadService.Completion complete(String owner, String videoId, String id) {
        var video = videos.lockMovie(owner, videoId);
        Session session = requireSession(videoId, id);
        if (session.version() != null) return completion(session, session.version());
        if (!video.pendingUpload()) throw VideoCatalog.alreadyUploaded();

        if (session.expiresAt().isAfter(clock.instant())) {
            var recorded = storage.listParts(session.objectKey(), session.storageId());
            if (recorded.isPresent()) {
                var parts = validParts(session, recorded.get());
                if (parts.size() != session.checksums().size()) {
                    throw ApiFailure.conflict("multipart_incomplete", "Upload all expected parts before completing.");
                }
                storage.completeMultipart(session.objectKey(), session.storageId(), parts.stream().map(part ->
                        CompletedPart.builder().partNumber(part.partNumber()).eTag(part.eTag())
                                .checksumSHA256(part.checksumSHA256()).build()).toList());
            }
        }
        var merged = mergedObject(session);
        if (merged == null) throw UploadTransactions.expired();
        attach(owner, session, merged);
        return completion(session, merged.version());
    }

    @Transactional
    public void discard(String owner, String videoId, String id) {
        if (!videos.lockMovie(owner, videoId).pendingUpload()) throw VideoCatalog.alreadyUploaded();
        Session session = find(videoId);
        // Retries for an old ID must never discard a replacement session.
        if (session == null || !session.id().equals(id)) return;
        storage.abortMultipart(session.objectKey(), session.storageId());
        var merged = mergedObject(session);
        if (merged != null) storage.deleteVersion(session.objectKey(), merged.version());
        delete(session);
    }

    List<Expired> expired() {
        return db.sql("""
                SELECT m.video_id, m.id, v.owner_id FROM multipart_uploads m JOIN videos v ON v.id = m.video_id
                WHERE m.confirmed_version IS NULL AND m.expires_at <= ? ORDER BY m.expires_at LIMIT 16
                """)
                .param(Timestamp.from(clock.instant()))
                .query((row, index) -> new Expired(row.getString(1), row.getString(2), row.getString(3))).list();
    }

    @Transactional
    public void expire(Expired upload) {
        var video = videos.lockMovie(upload.owner(), upload.videoId());
        Session session = find(upload.videoId());
        if (session == null || !session.id().equals(upload.id()) || session.version() != null
                || session.expiresAt().isAfter(clock.instant())) return;

        storage.abortMultipart(session.objectKey(), session.storageId());
        var merged = mergedObject(session);
        if (merged != null && video.pendingUpload()) {
            attach(upload.owner(), session, merged);
        } else {
            if (merged != null) storage.deleteVersion(session.objectKey(), merged.version());
            delete(session);
        }
    }

    private Session find(String videoId) {
        return db.sql("""
                SELECT id, storage_upload_id, object_key, expected_size, part_checksums, expires_at, confirmed_version
                FROM multipart_uploads WHERE video_id = ?
                """)
                .param(videoId)
                .query((row, index) -> new Session(videoId, row.getString(1), row.getString(2), row.getString(3),
                        row.getLong(4), List.of(row.getString(5).split(",")), row.getTimestamp(6).toInstant(),
                        row.getString(7))).optional().orElse(null);
    }

    private Session requireSession(String videoId, String id) {
        Session session = find(videoId);
        if (session == null || !session.id().equals(id)) throw ApiFailure.missing();
        return session;
    }

    private void attach(String owner, Session session, ObjectStorage.ObjectMetadata object) {
        videos.attachSource(owner, session.videoId(), session.objectKey(), object.version());
        db.sql("UPDATE multipart_uploads SET confirmed_version = ? WHERE video_id = ?")
                .params(object.version(), session.videoId()).update();
    }

    private void delete(Session session) {
        db.sql("DELETE FROM multipart_uploads WHERE video_id = ?").param(session.videoId()).update();
    }

    private ObjectStorage.ObjectMetadata mergedObject(Session session) {
        try {
            var object = storage.head(session.objectKey());
            if (object.size() != session.size() || !MEDIA_TYPE.equals(object.mediaType())) {
                throw ApiFailure.conflict("object_mismatch", "The merged object differs from the upload manifest.");
            }
            return object;
        } catch (ApiFailure failure) {
            if (failure.code().equals("object_missing")) return null;
            throw failure;
        }
    }

    private static UploadService.Completion completion(Session session, String version) {
        return new UploadService.Completion(session.id(), session.videoId(), "UPLOADED", version);
    }

    private static List<Part> validParts(Session session, List<Part> parts) {
        return parts.stream().filter(session::matchesPart).sorted(Comparator.comparingInt(Part::partNumber)).toList();
    }

    private static void validate(Long size, List<String> checksums) {
        if (size == null || size < 1 || size > MAX_SIZE || checksums == null
                || checksums.size() != (size + PART_SIZE - 1) / PART_SIZE) {
            throw ApiFailure.invalid("Provide a file size between 1 byte and 512 MiB and a SHA-256 for each 8 MiB part.");
        }
        for (String checksum : checksums) {
            if (checksum == null || !checksum.matches("[A-Za-z0-9+/]{43}=")) {
                throw ApiFailure.invalid("Part checksums must be base64-encoded SHA-256 digests.");
            }
            var decoded = Base64.getDecoder().decode(checksum);
            if (!Base64.getEncoder().encodeToString(decoded).equals(checksum)) {
                throw ApiFailure.invalid("Part checksums must use canonical base64 encoding.");
            }
        }
    }

    record Progress(String uploadId, int partSizeBytes, Instant expiresAt, List<Integer> receivedParts, boolean completed) {}
    record PartLink(String uploadUrl, Map<String, List<String>> requiredHeaders) {}
    record Expired(String videoId, String id, String owner) {}

    private record Session(String videoId, String id, String storageId, String objectKey, long size, List<String> checksums,
                           Instant expiresAt, String version) {
        void requireFile(long requestedSize, List<String> requestedChecksums) {
            if (size != requestedSize || !checksums.equals(requestedChecksums)) {
                throw ApiFailure.conflict("multipart_file_mismatch", "Select the original file or discard the pending upload.");
            }
        }

        long partSize(int number) {
            return Math.min(PART_SIZE, size - (long) (number - 1) * PART_SIZE);
        }

        boolean matchesPart(Part part) {
            int number = part.partNumber();
            return number >= 1 && number <= checksums.size() && part.size() == partSize(number)
                    && checksums.get(number - 1).equals(part.checksumSHA256());
        }

        Progress progress(List<Part> parts, boolean completed) {
            return new Progress(id, PART_SIZE, expiresAt, parts.stream().map(Part::partNumber).toList(), completed);
        }
    }
}
