package dev.mediaflow.api.auth;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.core.authority.AuthorityUtils;
import org.springframework.security.oauth2.core.DefaultOAuth2AuthenticatedPrincipal;
import org.springframework.security.oauth2.core.OAuth2AuthenticatedPrincipal;
import org.springframework.security.oauth2.server.resource.introspection.BadOpaqueTokenException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;

@Service
public class AccountService implements ApplicationRunner {
    private static final Duration TOKEN_LIFETIME = Duration.ofHours(8);
    private final JdbcClient db;
    private final AccountProfiles profiles;
    private final Clock clock;
    private final PasswordEncoder encoder;
    private final SecureRandom random = new SecureRandom();
    private final String unknownPasswordHash;
    private final String creatorPassword;
    private final String viewerPassword;
    private final String adminPassword;
    private final TransactionTemplate transaction;

    public AccountService(JdbcClient db, AccountProfiles profiles, Clock clock, PasswordEncoder encoder, TransactionTemplate transaction,
                          @Value("${mediaflow.auth.creator-password}") String creatorPassword,
                          @Value("${mediaflow.auth.viewer-password}") String viewerPassword,
                          @Value("${mediaflow.auth.admin-password}") String adminPassword) {
        this.db = db;
        this.profiles = profiles;
        this.clock = clock;
        this.encoder = encoder;
        this.creatorPassword = creatorPassword;
        this.viewerPassword = viewerPassword;
        this.adminPassword = adminPassword;
        this.transaction = transaction;
        this.unknownPasswordHash = encoder.encode(UUID.randomUUID().toString());
    }

    @Override
    public void run(ApplicationArguments args) {
        seed("creator", creatorPassword, "USER");
        seed("viewer", viewerPassword, "USER");
        seed("mediaflow-admin", adminPassword, "ADMIN");
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Login login(String username, String password) {
        var account = credentials(username, password, " FOR SHARE");
        if (account.suspended()) throw suspended();
        if (account.deactivated()) throw new ApiFailure(HttpStatus.UNAUTHORIZED, "account_deactivated",
                "Reactivate this account before signing in.");
        return issue(account.id());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Login reactivate(String username, String password) {
        var account = credentials(username, password, " FOR UPDATE");
        if (account.suspended()) throw suspended();
        db.sql("UPDATE accounts SET deactivated_at=NULL WHERE id=? AND deactivated_at IS NOT NULL").param(account.id()).update();
        return issue(account.id());
    }

    public AppealIdentity verifyForAppeal(String username, String password, boolean lock) {
        var account = credentials(username, password, lock ? " FOR UPDATE" : "");
        return new AppealIdentity(account.id(), account.suspended(), account.revision());
    }

    private Account credentials(String username, String password, String lock) {
        if (username == null || username.length() > 64 || password == null
                || password.getBytes(StandardCharsets.UTF_8).length > 72 || password.indexOf('\0') >= 0) {
            throw unauthorized();
        }
        var account = db.sql("""
                SELECT id,password_hash,suspended_at IS NOT NULL,deactivated_at IS NOT NULL,moderation_revision
                FROM accounts WHERE username=? AND deleted_at IS NULL
                """ + lock)
                .param(username)
                .query((row, index) -> new Account(row.getString(1), row.getString(2), row.getBoolean(3), row.getBoolean(4), row.getLong(5)))
                .optional();
        String expected = account.map(Account::hash).orElse(unknownPasswordHash);
        if (!encoder.matches(password, expected) || account.isEmpty()) {
            throw unauthorized();
        }

        return account.orElseThrow();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Login register(String username, String password, String displayName) {
        String handle = AccountProfiles.handle(username);
        validatePassword(password);
        String name = AccountProfiles.text(displayName == null ? handle : displayName, 80, false, "Display name");
        String id = UUID.randomUUID().toString();
        try {
            db.sql("INSERT INTO accounts (id, username, password_hash, display_name) VALUES (?, ?, ?, ?)")
                    .params(id, handle, encoder.encode(password), name).update();
            profiles.reserve(id, handle);
        } catch (DuplicateKeyException duplicate) {
            throw AccountProfiles.handleTaken();
        }
        return issue(id);
    }

    private Login issue(String owner) {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        Instant now = clock.instant();
        Instant expiry = now.plus(TOKEN_LIFETIME);
        db.sql("DELETE FROM auth_sessions WHERE expires_at <= ?").param(Timestamp.from(now)).update();
        db.sql("INSERT INTO auth_sessions (token_hash, owner_id, expires_at) VALUES (?, ?, ?)")
                .params(RequestKeys.sha256(token), owner, Timestamp.from(expiry))
                .update();
        return new Login(token, "Bearer", expiry);
    }

    public OAuth2AuthenticatedPrincipal introspect(String token) {
        var account = db.sql("""
                SELECT a.id, a.role FROM auth_sessions s JOIN accounts a ON a.id = s.owner_id
                WHERE s.token_hash = ? AND s.expires_at > ? AND NOT a.inactive
                """)
                .params(RequestKeys.sha256(token), Timestamp.from(clock.instant()))
                .query((row, index) -> new Identity(row.getString(1), row.getString(2)))
                .optional()
                .orElseThrow(() -> new BadOpaqueTokenException("The access token is invalid or expired."));
        return new DefaultOAuth2AuthenticatedPrincipal(account.id(), Map.of("sub", account.id()),
                AuthorityUtils.createAuthorityList("ROLE_" + account.role()));
    }

    public void logout(String token) {
        db.sql("DELETE FROM auth_sessions WHERE token_hash = ?").param(RequestKeys.sha256(token)).update();
    }

    @Transactional
    public void changePassword(String id, String current, String replacement) {
        validatePassword(replacement);
        confirmCurrent(id, current);
        db.sql("UPDATE accounts SET password_hash = ? WHERE id = ?").params(encoder.encode(replacement), id).update();
        revokeAll(id);
    }

    String confirmCurrent(String id, String current) {
        var identity = db.sql("SELECT password_hash,role FROM accounts WHERE id=? AND NOT inactive FOR UPDATE").param(id)
                .query((row, index) -> new PasswordIdentity(row.getString(1), row.getString(2))).optional()
                .orElseThrow(ApiFailure::missing);
        if (current == null || current.getBytes(StandardCharsets.UTF_8).length > 72 || current.indexOf('\0') >= 0
                || !encoder.matches(current, identity.hash())) {
            throw new ApiFailure(HttpStatus.FORBIDDEN, "invalid_password", "The current password is incorrect.");
        }
        return identity.role();
    }

    void revokeAll(String id) {
        db.sql("DELETE FROM auth_sessions WHERE owner_id = ?").param(id).update();
    }

    private void seed(String username, String password, String role) {
        if (password.isEmpty()) {
            return;
        }
        validatePassword(password);
        transaction.executeWithoutResult(status -> {
            if (db.sql("SELECT 1 FROM account_name_slots WHERE handle_hash=?").param(RequestKeys.sha256(username))
                    .query(Integer.class).optional().isPresent()) return;
            String id = UUID.randomUUID().toString();
            int inserted = db.sql("""
                    INSERT IGNORE INTO accounts (id, username, password_hash, role) VALUES (?, ?, ?, ?)
                    """).params(id, username, encoder.encode(password), role).update();
            if (inserted > 0) profiles.reserve(id, username);
        });
    }

    private static void validatePassword(String value) {
        if (value == null || value.codePointCount(0, value.length()) < 12
                || value.getBytes(StandardCharsets.UTF_8).length > 72 || value.indexOf('\0') >= 0) {
            throw ApiFailure.invalid("Password must contain at least 12 characters and fit in 72 UTF-8 bytes.");
        }
    }

    private static ApiFailure unauthorized() {
        return new ApiFailure(HttpStatus.UNAUTHORIZED, "unauthorized", "The username or password is invalid.");
    }

    private static ApiFailure suspended() {
        return new ApiFailure(HttpStatus.UNAUTHORIZED, "account_suspended", "This account is suspended and may appeal.");
    }

    public record AppealIdentity(String id, boolean suspended, long revision) {}
    private record Account(String id, String hash, boolean suspended, boolean deactivated, long revision) {}
    private record PasswordIdentity(String hash, String role) {}
    private record Identity(String id, String role) {}
    public record Login(String accessToken, String tokenType, Instant expiresAt) {}
}
