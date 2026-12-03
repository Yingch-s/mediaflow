package dev.mediaflow.api.social;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import dev.mediaflow.api.upload.ObjectStorage;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;

@Service
class ChatAttachments {
    private static final Logger log = LoggerFactory.getLogger(ChatAttachments.class);
    private static final String OPERATION = "chat_attachment";
    private static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final String PNG_SIGNATURE = "89504e470d0a1a0a";
    private static final Map<String, String> LABELS = Map.of("image/jpeg", "图片附件", "image/png", "图片附件",
            "video/mp4", "视频附件", "application/pdf", "PDF 附件");
    private final JdbcClient db;
    private final RequestKeys keys;
    private final ObjectStorage storage;
    private final Clock clock;
    private final TransactionTemplate transactions;
    private final MeterRegistry metrics;
    private final Duration lifetime;

    ChatAttachments(JdbcClient db, RequestKeys keys, ObjectStorage storage, Clock clock, TransactionTemplate transactions,
                    MeterRegistry metrics, @Value("${mediaflow.chat.attachment-ttl-seconds:600}") long seconds) {
        this.db = db;
        this.keys = keys;
        this.storage = storage;
        this.clock = clock;
        this.transactions = transactions;
        this.metrics = metrics;
        this.lifetime = Duration.ofSeconds(seconds);
    }

    Grant reserve(String owner, long thread, String key, Draft draft) {
        String name = validate(draft);
        var reservation = keys.reserve(owner, OPERATION, key,
                thread + "\n" + name + "\n" + draft.mediaType() + "\n" + draft.sizeBytes() + "\n" + draft.sha256());
        String id = reservation.id();
        if (reservation.created()) {
            int pending = db.sql("""
                    SELECT COUNT(*) FROM chat_attachments
                    WHERE owner_id=? AND expires_at>CURRENT_TIMESTAMP(6) AND message_seq IS NULL
                    """).param(owner).query(Integer.class).single();
            if (pending >= 8) throw ApiFailure.conflict("attachment_quota", "There are too many pending attachments.");
            var expires = clock.instant().plus(lifetime);
            db.sql("""
                    INSERT INTO chat_attachments (id,thread_id,owner_id,file_name,media_type,size_bytes,sha256,expires_at,cleanup_at)
                    VALUES (?,?,?,?,?,?,?,?,?)
                    """).params(id, thread, owner, name, draft.mediaType(), draft.sizeBytes(), draft.sha256(),
                            Timestamp.from(expires), Timestamp.from(expires.plusSeconds(5))).update();
        }
        var item = pending(owner, thread, id);
        // Round down to whole seconds as required by the signing protocol.
        long allowed = Duration.between(clock.instant(), item.expires()).toSeconds();
        if (allowed < 1) throw expired();
        var signed = storage.signPhoto(objectKey(id), item.file().mediaType(), item.file().sizeBytes(), item.digest(),
                Duration.ofSeconds(allowed));
        return new Grant(id, signed.uploadUrl(), signed.requiredHeaders(), signed.expiresAt());
    }

    Verified verify(String owner, long thread, String id) {
        var item = pending(owner, thread, id);
        String type = item.file().mediaType();
        String version = storage.verifyUpload(objectKey(id), type, item.file().sizeBytes(), item.digest(),
                header -> verifyFormat(type, header));
        return new Verified(item.file(), version, LABELS.get(type));
    }

    void attach(Verified attachment, long message) {
        db.sql("UPDATE chat_attachments SET message_seq=?,source_version=? WHERE id=?")
                .params(message, attachment.version(), attachment.file().id()).update();
    }

    Download lookup(String owner, long thread, String id) {
        return db.sql("""
                SELECT a.file_name,a.media_type,a.size_bytes,a.source_version
                FROM chat_attachments a JOIN chat_members m ON m.thread_id=a.thread_id AND m.owner_id=?
                WHERE a.id=? AND a.thread_id=? AND a.message_seq>m.hidden_through
                """).params(owner, id, thread).query((row, index) -> new Download(
                        new File(id, row.getString(1), row.getString(2), row.getInt(3)), row.getString(4)))
                .optional().orElseThrow(ApiFailure::missing);
    }

    InputStream open(Download download) {
        return storage.openVersion(objectKey(download.file().id()), download.version());
    }

    private Pending pending(String owner, long thread, String id) {
        var item = db.sql("""
                SELECT file_name,media_type,size_bytes,sha256,expires_at,message_seq IS NOT NULL
                FROM chat_attachments WHERE id=? AND owner_id=? AND thread_id=? FOR UPDATE
                """).params(id, owner, thread).query((row, index) -> new Pending(
                        new File(id, row.getString(1), row.getString(2), row.getInt(3)), row.getString(4),
                        row.getTimestamp(5).toInstant(), row.getBoolean(6))).optional().orElseThrow(ApiFailure::missing);
        if (item.sent()) throw ApiFailure.conflict("attachment_used", "This attachment has already been sent.");
        if (!clock.instant().isBefore(item.expires())) throw expired();
        return item;
    }

    @Scheduled(fixedDelay = 3000)
    void cleanup() {
        for (int i = 0; i < 8; i++) {
            var item = transactions.execute(status -> claim());
            if (item == null) return;
            try {
                storage.purgeAttachment(item.id(), item.retainedVersion());
                transactions.executeWithoutResult(status -> finish(item));
                metrics.counter("mediaflow.chat.attachments.cleanup", "result", "complete").increment();
            } catch (RuntimeException failure) {
                db.sql("""
                        UPDATE chat_attachments SET cleanup_at=CURRENT_TIMESTAMP(6)+INTERVAL 15 SECOND WHERE id=? AND cleanup_at=?
                        """).params(item.id(), item.leaseUntil()).update();
                metrics.counter("mediaflow.chat.attachments.cleanup", "result", "retry").increment();
                log.warn("Chat attachment cleanup will retry for {}.", item.id());
            }
        }
    }

    private Cleanup claim() {
        var item = db.sql("""
                SELECT id,owner_id,source_version,CURRENT_TIMESTAMP(6)+INTERVAL 2 MINUTE FROM chat_attachments
                WHERE cleanup_at<=CURRENT_TIMESTAMP(6) ORDER BY cleanup_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
                """).query((row, index) -> new Cleanup(row.getString(1), row.getString(2), row.getString(3), row.getTimestamp(4)))
                .optional().orElse(null);
        if (item != null) db.sql("UPDATE chat_attachments SET cleanup_at=? WHERE id=?").params(item.leaseUntil(), item.id()).update();
        return item;
    }

    private void finish(Cleanup item) {
        if (item.retainedVersion() == null) {
            // Delete the reservation key before the draft, in the same order as the upload endpoint.
            db.sql("DELETE FROM request_keys WHERE owner_id=? AND operation=? AND resource_id=?")
                    .params(item.owner(), OPERATION, item.id()).update();
            db.sql("DELETE FROM chat_attachments WHERE id=? AND cleanup_at=? AND message_seq IS NULL")
                    .params(item.id(), item.leaseUntil()).update();
        } else {
            db.sql("UPDATE chat_attachments SET cleanup_at=NULL WHERE id=? AND cleanup_at=?")
                    .params(item.id(), item.leaseUntil()).update();
        }
    }

    private static String validate(Draft draft) {
        String name = draft.fileName() == null ? "" : draft.fileName().strip();
        if (name.isEmpty() || name.codePointCount(0, name.length()) > 180 || name.equals(".") || name.equals("..")
                || name.contains("/") || name.contains("\\") || name.codePoints().anyMatch(
                        c -> Character.isISOControl(c) || Character.getType(c) == Character.FORMAT)) {
            throw ApiFailure.invalid("Use a simple file name up to 180 characters.");
        }
        if (draft.mediaType() == null || !LABELS.containsKey(draft.mediaType()) || draft.sizeBytes() < 1 || draft.sizeBytes() > MAX_BYTES) {
            throw ApiFailure.invalid("Choose a JPG, PNG, MP4 or PDF attachment up to 32 MiB.");
        }
        try {
            if (draft.sha256() != null && draft.sha256().length() == 44) {
                byte[] bytes = Base64.getDecoder().decode(draft.sha256());
                if (bytes.length == 32 && draft.sha256().equals(Base64.getEncoder().encodeToString(bytes))) return name;
            }
        } catch (IllegalArgumentException invalid) {
            // Return the same error for malformed and noncanonical digests.
        }
        throw ApiFailure.invalid("Supply a base64-encoded SHA-256 checksum.");
    }

    private static void verifyFormat(String type, byte[] header) {
        boolean valid = switch (type) {
            case "image/jpeg" -> header.length >= 3 && (header[0] & 255) == 255 && (header[1] & 255) == 216 && (header[2] & 255) == 255;
            case "image/png" -> header.length >= 8 && PNG_SIGNATURE.equals(java.util.HexFormat.of().formatHex(header, 0, 8));
            case "video/mp4" -> header.length >= 12 && "ftyp".equals(new String(header, 4, 4, StandardCharsets.US_ASCII));
            case "application/pdf" -> header.length >= 5 && "%PDF-".equals(new String(header, 0, 5, StandardCharsets.US_ASCII));
            default -> false;
        };
        if (!valid) throw ApiFailure.conflict("attachment_mismatch", "The file header does not match the attachment type.");
    }

    private static ApiFailure expired() { return ApiFailure.conflict("attachment_expired", "This attachment has expired."); }
    private static String objectKey(String id) { return "chat-attachments/" + id + "/file"; }

    record Draft(String fileName, String mediaType, int sizeBytes, String sha256) {}
    record Grant(String id, String uploadUrl, Map<String, List<String>> requiredHeaders, Instant expiresAt) {}
    record File(String id, String fileName, String mediaType, int sizeBytes) {}
    record Verified(File file, String version, String label) {}
    record Download(File file, String version) {}
    private record Pending(File file, String digest, Instant expires, boolean sent) {}
    private record Cleanup(String id, String owner, String retainedVersion, Timestamp leaseUntil) {}
}
