package dev.mediaflow.api.auth;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.text.Normalizer;
import java.util.Base64;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;

@Service
public class AccountProfiles {
    private static final Pattern HANDLE = Pattern.compile("[a-z0-9][a-z0-9._-]{1,23}");
    private static final String JPEG = "data:image/jpeg;base64,";
    private static final int AVATAR_LIMIT = 350_000;
    private final JdbcClient db;

    AccountProfiles(JdbcClient db) { this.db = db; }

    public static void requireActiveOwner(JdbcClient db, String owner) {
        db.sql("SELECT id FROM accounts WHERE id = ? AND NOT inactive FOR SHARE").param(owner)
                .query(String.class).optional().orElseThrow(ApiFailure::missing);
    }

    Profile get(String id) {
        return db.sql("""
                SELECT id, username, COALESCE(display_name, username), bio, role, private_account, avatar_revision
                FROM accounts WHERE id = ? AND NOT inactive
                """).param(id).query((row, index) -> new Profile(row.getString(1), row.getString(2), row.getString(3),
                        row.getString(4), row.getString(5), row.getBoolean(6), avatarUrl(id, row.getString(7))))
                .optional().orElseThrow(ApiFailure::missing);
    }

    @Transactional
    public Profile update(String id, Draft draft) {
        String name = text(draft.displayName(), 80, false, "Display name");
        String bio = text(draft.bio() == null ? "" : draft.bio(), 300, true, "Bio");
        String avatar = draft.avatarUrl();
        byte[] image = avatar != null && avatar.startsWith(JPEG) ? decodeAvatar(avatar) : null;
        db.sql("SELECT id FROM accounts WHERE id = ? AND NOT inactive FOR UPDATE").param(id).query(String.class).optional()
                .orElseThrow(ApiFailure::missing);
        Profile before = get(id);
        String username = before.username().equals(draft.username()) ? before.username() : handle(draft.username());
        if (!before.username().equals(username)) reserve(id, username);
        db.sql("UPDATE accounts SET username = ?, display_name = ?, bio = ? WHERE id = ?")
                .params(username, name, bio, id).update();
        if (image != null) {
            db.sql("""
                    INSERT INTO account_avatars (account_id, image) VALUES (?, ?)
                    ON DUPLICATE KEY UPDATE image = ?
                    """).params(id, image, image).update();
            db.sql("UPDATE accounts SET avatar_revision = ? WHERE id = ?").params(UUID.randomUUID().toString(), id).update();
        } else if (avatar != null && !avatar.equals(before.avatarUrl())) {
            if (!avatar.isEmpty()) throw ApiFailure.invalid("An avatar must be a cropped JPEG image.");
            db.sql("UPDATE accounts SET avatar_revision = NULL WHERE id = ?").param(id).update();
            db.sql("DELETE FROM account_avatars WHERE account_id = ?").param(id).update();
        }
        return get(id);
    }

    @Transactional
    public Profile privacy(String id, Boolean privateAccount) {
        if (privateAccount == null) throw ApiFailure.invalid("Choose whether the account is private.");
        db.sql("UPDATE accounts SET private_account = ? WHERE id = ? AND NOT inactive").params(privateAccount, id).update();
        return get(id);
    }

    byte[] avatar(String id, String revision) {
        return db.sql("""
                SELECT d.image FROM account_avatars d JOIN accounts a ON a.id = d.account_id
                WHERE a.id = ? AND a.avatar_revision = ? AND NOT a.inactive
                """).params(id, revision).query(byte[].class).optional().orElseThrow(ApiFailure::missing);
    }

    void reserve(String id, String handle) {
        byte[] hash = RequestKeys.sha256(handle);
        db.sql("""
                INSERT INTO account_name_slots (handle_hash,account_id) VALUES (?,?)
                ON DUPLICATE KEY UPDATE handle_hash=account_name_slots.handle_hash
                """).params(hash, id).update();
        boolean allowed = db.sql("SELECT account_id=? AND NOT retired FROM account_name_slots WHERE handle_hash=?")
                .params(id, hash).query(Boolean.class).single();
        if (!allowed) throw handleTaken();
        try {
            db.sql("INSERT INTO account_handles (handle, account_id) VALUES (?, ?)").params(handle, id).update();
        } catch (DuplicateKeyException duplicate) {
            var owner = db.sql("SELECT account_id FROM account_handles WHERE handle = ? FOR SHARE").param(handle)
                    .query(String.class).optional();
            if (owner.filter(id::equals).isEmpty()) throw handleTaken();
        }
    }

    static String handle(String raw) {
        String value = raw == null ? "" : raw.strip().toLowerCase(Locale.ROOT);
        if (!HANDLE.matcher(value).matches()) throw ApiFailure.invalid("Use 2 to 24 letters, digits, dots, underscores or hyphens for the username.");
        if (value.equals("mediaflow-admin")) throw handleTaken();
        return value;
    }

    static ApiFailure handleTaken() {
        return ApiFailure.conflict("username_taken", "This username is already reserved.");
    }

    static String text(String raw, int maximum, boolean blankAllowed, String label) {
        String value = Normalizer.normalize(raw == null ? "" : raw.strip(), Normalizer.Form.NFC);
        if ((!blankAllowed && value.isEmpty()) || value.codePointCount(0, value.length()) > maximum || value.indexOf('\0') >= 0) {
            throw ApiFailure.invalid(label + " must fit in " + maximum + " characters.");
        }
        return value;
    }

    public static String avatarUrl(String id, String revision) {
        return revision == null ? null : "/api/v1/public/accounts/" + id + "/avatars/" + revision;
    }

    private static byte[] decodeAvatar(String avatar) {
        if (avatar.length() > JPEG.length() + ((AVATAR_LIMIT + 2) / 3) * 4) throw invalidAvatar();
        try {
            byte[] bytes = Base64.getDecoder().decode(avatar.substring(JPEG.length()));
            try (var input = new MemoryCacheImageInputStream(new ByteArrayInputStream(bytes))) {
                var readers = ImageIO.getImageReaders(input);
                if (!readers.hasNext()) throw invalidAvatar();
                var reader = readers.next();
                try {
                    if (!reader.getFormatName().equalsIgnoreCase("JPEG")) throw invalidAvatar();
                    reader.setInput(input, true, true);
                    if (reader.getWidth(0) > 768 || reader.getHeight(0) > 768) throw invalidAvatar();
                    var output = new ByteArrayOutputStream();
                    if (!ImageIO.write(reader.read(0), "jpeg", output) || output.size() > AVATAR_LIMIT) throw invalidAvatar();
                    return output.toByteArray();
                } finally {
                    reader.dispose();
                }
            }
        } catch (IOException | IllegalArgumentException invalid) {
            throw invalidAvatar();
        }
    }

    private static ApiFailure invalidAvatar() {
        return ApiFailure.invalid("Avatar must be a valid JPEG no wider or taller than 768 pixels.");
    }

    record Profile(String id, String username, String displayName, String bio, String role, boolean privateAccount, String avatarUrl) {}
    record Draft(String username, String displayName, String bio, String avatarUrl) {}
}
