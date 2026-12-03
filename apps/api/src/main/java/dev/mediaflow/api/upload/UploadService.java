package dev.mediaflow.api.upload;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.stereotype.Service;

import java.io.InputStream;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;

@Service
class UploadService {
    private static final long MAX_SIZE = 64L * 1024 * 1024;
    private static final String MEDIA_TYPE = "video/mp4";
    private final UploadTransactions transactions;
    private final ObjectStorage storage;
    private final Clock clock;

    UploadService(UploadTransactions transactions, ObjectStorage storage, Clock clock) {
        this.transactions = transactions;
        this.storage = storage;
        this.clock = clock;
    }

    UploadLink create(String owner, String videoId, String key, Long size, String mediaType) {
        if (size == null || size < 1 || size > MAX_SIZE || !MEDIA_TYPE.equals(mediaType)) {
            throw ApiFailure.invalid("Provide video/mp4 and a file size between 1 byte and 64 MiB.");
        }
        var session = transactions.create(owner, videoId, key, size, mediaType);
        Duration remaining = Duration.between(clock.instant(), session.expiresAt());
        if (remaining.getSeconds() < 1) {
            throw UploadTransactions.expired();
        }
        var signed = storage.sign(session.objectKey(), mediaType, Duration.ofSeconds(remaining.getSeconds()));
        return new UploadLink(session.uploadId(), signed.url(), signed.headers(), session.expiresAt());
    }

    Completion confirm(String owner, String uploadId) {
        var session = transactions.find(owner, uploadId);
        if (session.confirmedVersion() == null) {
            session.requireActive(clock.instant());
            var object = storage.head(session.objectKey());
            if (object.size() != session.size() || !session.mediaType().equals(object.mediaType())) {
                throw ApiFailure.conflict("object_mismatch", "The source size or media type differs from the session.");
            }
            session = transactions.confirm(owner, session, object.version());
        }
        return new Completion(uploadId, session.videoId(), "UPLOADED", session.confirmedVersion());
    }

    void relay(String owner, String uploadId, long size, String mediaType, InputStream body) {
        var session = transactions.find(owner, uploadId);
        session.requireActive(clock.instant());
        if (session.confirmedVersion() != null) {
            throw ApiFailure.conflict("already_uploaded", "This upload already has a confirmed source.");
        }
        if (size != session.size() || !session.mediaType().equals(mediaType)) {
            throw ApiFailure.invalid("The payload length and Content-Type must match the upload session.");
        }
        storage.relay(session.objectKey(), mediaType, size, body);
    }

    record UploadLink(String uploadId, String uploadUrl, Map<String, List<String>> requiredHeaders, Instant expiresAt) {}
    record Completion(String uploadId, String videoId, String status, String sourceVersion) {}
}
