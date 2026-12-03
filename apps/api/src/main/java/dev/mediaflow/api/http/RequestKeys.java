package dev.mediaflow.api.http;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.UUID;
import java.util.regex.Pattern;

@Component
public class RequestKeys {
    private static final Pattern VALID_KEY = Pattern.compile("[A-Za-z0-9._:-]{1,128}");
    private final JdbcClient db;

    public RequestKeys(JdbcClient db) {
        this.db = db;
    }

    // The caller holds the transaction until the resource and its key are both committed.
    public Reservation reserve(String owner, String operation, String key, String payload) {
        if (!VALID_KEY.matcher(key).matches()) {
            throw ApiFailure.invalid("Idempotency-Key must contain 1 to 128 supported ASCII characters.");
        }
        String proposedId = UUID.randomUUID().toString();
        byte[] fingerprint = sha256(payload);
        db.sql("""
                INSERT INTO request_keys (owner_id, operation, client_key, fingerprint, resource_id)
                VALUES (?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE client_key = client_key
                """)
                .params(owner, operation, key, fingerprint, proposedId)
                .update();
        var existing = db.sql("""
                SELECT fingerprint, resource_id FROM request_keys
                WHERE owner_id = ? AND operation = ? AND client_key = ?
                """)
                .params(owner, operation, key)
                .query((row, index) -> new StoredKey(row.getBytes(1), row.getString(2)))
                .single();
        if (!Arrays.equals(fingerprint, existing.fingerprint())) {
            throw ApiFailure.conflict("idempotency_conflict", "This idempotency key belongs to a different request.");
        }
        return new Reservation(existing.resourceId(), proposedId.equals(existing.resourceId()));
    }

    public static byte[] sha256(String value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException("SHA-256 is required by the Java runtime.", error);
        }
    }

    private record StoredKey(byte[] fingerprint, String resourceId) {}
    public record Reservation(String id, boolean created) {}
}
