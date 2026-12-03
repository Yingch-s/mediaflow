package dev.mediaflow.api.moderation;

import dev.mediaflow.api.auth.AccountService;
import dev.mediaflow.api.http.ApiFailure;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Service
class AccountAppeals {
    private static final String COLUMNS = "p.id,p.account_id,a.username,p.suspension_revision,p.explanation,p.state,"
            + "p.submitted_at,p.decided_at,p.decision_note";
    private static final String FROM = " FROM account_appeals p JOIN accounts a ON a.id=p.account_id";
    private final JdbcClient db;
    private final AccountService accounts;
    private final ModerationService moderation;

    AccountAppeals(JdbcClient db, AccountService accounts, ModerationService moderation) {
        this.db = db;
        this.accounts = accounts;
        this.moderation = moderation;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Receipt submit(String username, String password, String raw) {
        String explanation = raw == null ? "" : raw.strip();
        if (explanation.isBlank() || explanation.codePointCount(0, explanation.length()) > 1000 || explanation.indexOf('\0') >= 0) {
            throw ApiFailure.invalid("Provide an explanation up to 1000 characters.");
        }
        var account = accounts.verifyForAppeal(username, password, true);
        if (!account.suspended()) throw ApiFailure.conflict("not_suspended", "There is no current suspension to appeal.");
        db.sql("""
                INSERT INTO account_appeals (id,account_id,suspension_revision,explanation) VALUES (?,?,?,?)
                ON DUPLICATE KEY UPDATE id=account_appeals.id
                """).params(UUID.randomUUID().toString(), account.id(), account.revision(), explanation).update();
        return db.sql("SELECT " + COLUMNS + FROM + " WHERE p.account_id=? AND p.suspension_revision=?")
                .params(account.id(), account.revision()).query(this::row).single().receipt();
    }

    @Transactional(readOnly = true)
    public Receipt status(String username, String password) {
        var account = accounts.verifyForAppeal(username, password, false);
        return db.sql("SELECT " + COLUMNS + FROM
                        + " WHERE p.account_id=? AND (NOT ? OR p.suspension_revision=?) ORDER BY p.suspension_revision DESC LIMIT 1")
                .params(account.id(), account.suspended(), account.revision())
                .query(this::row).optional().orElseThrow(ApiFailure::missing).receipt();
    }

    @Transactional(readOnly = true)
    public ModerationService.Page<Appeal> list(String filter, int page, int size) {
        String state = ModerationService.choice(filter, "ALL", "OPEN", "APPROVED", "REJECTED", "SUPERSEDED");
        var args = state.equals("ALL") ? List.of() : List.of(state);
        String condition = state.equals("ALL") ? "" : " AND p.state=?";
        return moderation.page(COLUMNS, FROM + " WHERE a.deleted_at IS NULL" + condition, "p.submitted_at DESC,p.id DESC",
                args, page, size, this::row);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Appeal decide(String admin, String appealId, String raw, String reason) {
        String decision = ModerationService.choice(raw, "APPROVED", "REJECTED");
        String note = ModerationService.note(reason);
        String id = db.sql("SELECT account_id FROM account_appeals WHERE id=?").param(appealId)
                .query(String.class).optional().orElseThrow(ApiFailure::missing);
        var current = db.sql("SELECT moderation_revision,suspended_at IS NOT NULL FROM accounts WHERE id=? AND deleted_at IS NULL FOR UPDATE")
                .param(id).query((row, index) -> new Suspension(row.getLong(1), row.getBoolean(2))).optional().orElseThrow(ApiFailure::missing);
        var appeal = find(appealId);
        if (appeal.state().equals(decision) && note.equals(appeal.decisionNote())) return appeal;
        if (!"OPEN".equals(appeal.state()) || !current.suspended() || current.revision() != appeal.revision()) {
            throw ApiFailure.conflict("appeal_closed", "This appeal is no longer open.");
        }
        db.sql("""
                UPDATE account_appeals SET state=?,decided_by=?,decided_at=CURRENT_TIMESTAMP(6),decision_note=?
                WHERE id=?
                """).params(decision, admin, note, appealId).update();
        if ("APPROVED".equals(decision)) {
            moderation.actOnAccount(admin, id, new ModerationService.Command("RESTORE", note, appeal.revision()));
        }
        moderation.audit(admin, "ACCOUNT", id, null, "ACCOUNT_APPEAL_" + decision, note);
        return find(appealId);
    }

    private Appeal find(String id) {
        return db.sql("SELECT " + COLUMNS + FROM + " WHERE p.id=?").param(id).query(this::row).single();
    }

    private Appeal row(ResultSet row, int ignored) throws SQLException {
        Timestamp decided = row.getTimestamp(8);
        return new Appeal(row.getString(1), row.getString(2), row.getString(3), row.getLong(4), row.getString(5),
                row.getString(6), row.getTimestamp(7).toInstant(), decided == null ? null : decided.toInstant(), row.getString(9));
    }

    record Appeal(String id, String accountId, String username, long revision, String explanation, String state,
                  Instant submittedAt, Instant decidedAt, String decisionNote) {
        Receipt receipt() { return new Receipt(id, state, submittedAt, decidedAt, decisionNote); }
    }
    record Receipt(String id, String state, Instant submittedAt, Instant decidedAt, String decisionNote) {}
    private record Suspension(long revision, boolean suspended) {}
}
