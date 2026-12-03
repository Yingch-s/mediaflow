package dev.mediaflow.api.moderation;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.video.VideoVisibility;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Service
class ModerationService {
    private static final String WORKS = " FROM videos v JOIN accounts a ON a.id = v.owner_id";
    private static final String WORK_COLUMNS = "v.id, v.title, v.description, v.media_kind, v.status, v.created_at,"
            + " v.published_at, v.removed_at, v.moderation_revision, a.id, a.username, a.suspended_at";
    private static final String ACCOUNTS = " FROM accounts a";
    private static final String ACCOUNT_COLUMNS = "a.id, a.username, COALESCE(a.display_name, a.username), a.role,"
            + " a.private_account, a.suspended_at, a.moderation_revision,a.deactivated_at";
    private static final String REPORTS = " FROM content_reports r JOIN videos v ON v.id = r.video_id"
            + " JOIN accounts reporter ON reporter.id = r.reporter_id LEFT JOIN accounts reviewer ON reviewer.id = r.resolved_by";
    private static final String REPORT_COLUMNS = "r.id, r.video_id, v.title, v.media_kind, reporter.username,"
            + " r.publication_at, r.reason, r.state, r.created_at, r.resolved_at, reviewer.username, r.resolution_note";
    private final JdbcClient db;

    ModerationService(JdbcClient db) {
        this.db = db;
    }

    Dashboard dashboard() {
        return db.sql("""
                SELECT
                    (SELECT COUNT(*) FROM accounts WHERE deleted_at IS NULL),
                    (SELECT COUNT(*) FROM accounts WHERE deleted_at IS NULL AND suspended_at IS NOT NULL),
                    (SELECT COUNT(*) FROM videos v JOIN accounts a ON a.id=v.owner_id WHERE a.deleted_at IS NULL),
                    (SELECT COUNT(*) FROM videos v JOIN accounts a ON a.id=v.owner_id WHERE v.removed_at IS NOT NULL AND a.deleted_at IS NULL),
                    (SELECT COUNT(*) FROM content_reports WHERE state = 'OPEN'),
                    (SELECT COUNT(*) FROM content_reports WHERE state <> 'OPEN')
                """).query((row, ignored) -> new Dashboard(row.getLong(1), row.getLong(2),
                        row.getLong(3), row.getLong(4), row.getLong(5), row.getLong(6))).single();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Receipt submit(String reporter, String workId, String rawReason) {
        AccountProfiles.requireActiveOwner(db, reporter);
        String reason = note(rawReason);
        var subject = db.sql("""
                SELECT v.owner_id, v.published_at FROM videos v
                WHERE v.id = ? AND v.published_at IS NOT NULL
                """ + VideoVisibility.VIEWER + " FOR UPDATE")
                .params(workId, reporter, reporter)
                .query((row, ignored) -> new Subject(row.getString(1), row.getTimestamp(2))).optional()
                .orElseThrow(ApiFailure::missing);
        if (reporter.equals(subject.owner())) throw ApiFailure.invalid("You cannot report your own work.");
        var key = List.of(workId, reporter, subject.publishedAt());
        var previous = db.sql("SELECT id FROM content_reports WHERE video_id = ? AND reporter_id = ? AND publication_at = ?")
                .params(key).query(String.class).optional();
        if (previous.isPresent()) return new Receipt(previous.get());
        String id = UUID.randomUUID().toString();
        db.sql("INSERT INTO content_reports (id, video_id, reporter_id, publication_at, reason) VALUES (?, ?, ?, ?, ?)")
                .params(id, workId, reporter, subject.publishedAt(), reason).update();
        return new Receipt(id);
    }

    @Transactional(readOnly = true)
    public Page<Report> reports(String rawState, int page, int size) {
        String state = choice(rawState, "ALL", "OPEN", "DISMISSED", "TAKEN_DOWN");
        String where = " WHERE " + ("ALL".equals(state) ? "1 = 1" : "r.state = ?");
        var args = "ALL".equals(state) ? List.of() : List.of(state);
        return page(REPORT_COLUMNS, REPORTS + where, "r.created_at DESC, r.id DESC", args, page, size, this::reportRow);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Report resolve(String admin, String reportId, String rawAction, String rawNote) {
        String action = choice(rawAction, "DISMISS", "TAKE_DOWN");
        String note = note(rawNote);
        String workId = db.sql("SELECT video_id FROM content_reports WHERE id = ?").param(reportId).query(String.class)
                .optional().orElseThrow(ApiFailure::missing);
        Work current = lockWork(workId);
        var report = db.sql("SELECT state, publication_at, resolution_note FROM content_reports WHERE id = ? FOR UPDATE")
                .param(reportId).query((row, ignored) -> new Resolution(row.getString(1), instant(row, 2), row.getString(3))).single();
        boolean remove = "TAKE_DOWN".equals(action);
        String state = remove ? "TAKEN_DOWN" : "DISMISSED";
        if (state.equals(report.state()) && note.equals(report.note())) return report(reportId);
        if (!"OPEN".equals(report.state())) throw ApiFailure.conflict("report_resolved", "The report is already resolved.");
        if (remove && !report.publicationAt().equals(current.publishedAt())) {
            throw ApiFailure.conflict("publication_changed", "The reported publication is no longer active.");
        }
        if (remove) updateWork(workId, true);
        db.sql("""
                UPDATE content_reports SET state = ?, resolved_by = ?, resolution_note = ?, resolved_at = CURRENT_TIMESTAMP(6)
                WHERE id = ?
                """).params(state, admin, note, reportId).update();
        audit(admin, "WORK", workId, reportId, remove ? "WORK_REMOVED" : "REPORT_DISMISSED", note);
        return report(reportId);
    }

    @Transactional(readOnly = true)
    public Page<Work> works(String query, String rawStatus, int page, int size) {
        String status = choice(rawStatus, "ALL", "PUBLISHED", "DRAFT", "REMOVED", "PENDING_UPLOAD");
        String condition = switch (status) {
            case "PUBLISHED" -> " AND v.published_at IS NOT NULL AND NOT a.inactive";
            case "DRAFT" -> " AND v.published_at IS NULL AND v.removed_at IS NULL AND v.status = 'UPLOADED'";
            case "REMOVED" -> " AND v.removed_at IS NOT NULL";
            case "PENDING_UPLOAD" -> " AND v.status = 'PENDING_UPLOAD' AND v.removed_at IS NULL";
            default -> "";
        };
        String match = pattern(query);
        String where = " WHERE a.deleted_at IS NULL AND (v.title LIKE ? ESCAPE '!' OR CONVERT(a.username USING utf8mb4) LIKE ? ESCAPE '!' OR v.id = ?)";
        return page(WORK_COLUMNS, WORKS + where + condition, "v.created_at DESC, v.id DESC",
                List.of(match, match, query.strip()), page, size, this::workRow);
    }

    Work work(String id) {
        return db.sql("SELECT " + WORK_COLUMNS + WORKS + " WHERE v.id = ?").param(id)
                .query(this::workRow).optional().orElseThrow(ApiFailure::missing);
    }

    @Transactional
    public Work actOnWork(String admin, String id, Command command) {
        boolean remove = "TAKE_DOWN".equals(choice(command.action(), "TAKE_DOWN", "RESTORE"));
        String note = note(command.note());
        Work current = lockWork(id);
        boolean removed = current.removedAt() != null;
        if (needsUpdate(command.revision(), current.revision(), remove == removed)) {
            updateWork(id, remove);
            audit(admin, "WORK", id, null, remove ? "WORK_REMOVED" : "WORK_RESTORED", note);
        }
        return work(id);
    }

    @Transactional(readOnly = true)
    public Page<Account> accounts(String query, String rawStatus, int page, int size) {
        String status = choice(rawStatus, "ALL", "ACTIVE", "SUSPENDED", "DEACTIVATED");
        String condition = switch (status) {
            case "ACTIVE" -> " AND NOT a.inactive";
            case "SUSPENDED" -> " AND a.suspended_at IS NOT NULL";
            case "DEACTIVATED" -> " AND a.deactivated_at IS NOT NULL AND a.suspended_at IS NULL";
            default -> "";
        };
        String match = pattern(query);
        String where = " WHERE a.deleted_at IS NULL AND (CONVERT(a.username USING utf8mb4) LIKE ? ESCAPE '!' OR a.display_name LIKE ? ESCAPE '!' OR a.id = ?)";
        return page(ACCOUNT_COLUMNS, ACCOUNTS + where + condition, "a.username",
                List.of(match, match, query.strip()), page, size, this::accountRow);
    }

    @Transactional
    public Account actOnAccount(String admin, String id, Command command) {
        boolean suspend = "SUSPEND".equals(choice(command.action(), "SUSPEND", "RESTORE"));
        String note = note(command.note());
        String select = "SELECT " + ACCOUNT_COLUMNS + ACCOUNTS + " WHERE a.id = ? AND a.deleted_at IS NULL";
        var current = db.sql(select + " FOR UPDATE").param(id).query(this::accountRow).optional().orElseThrow(ApiFailure::missing);
        if (!"USER".equals(current.role())) throw ApiFailure.conflict("protected_account", "Administrator accounts cannot be suspended.");
        if (needsUpdate(command.revision(), current.revision(), suspend == (current.suspendedAt() != null))) {
            String date = suspend ? "CURRENT_TIMESTAMP(6)" : "NULL";
            db.sql("UPDATE accounts SET suspended_at = " + date + ", moderation_revision = moderation_revision + 1 WHERE id = ?")
                    .param(id).update();
            if (suspend) db.sql("DELETE FROM auth_sessions WHERE owner_id = ?").param(id).update();
            else db.sql("""
                    UPDATE account_appeals SET state='SUPERSEDED',decided_by=?,decided_at=CURRENT_TIMESTAMP(6),decision_note=?
                    WHERE account_id=? AND suspension_revision=? AND state='OPEN'
                    """).params(admin, note, id, current.revision()).update();
            audit(admin, "ACCOUNT", id, null, suspend ? "ACCOUNT_SUSPENDED" : "ACCOUNT_RESTORED", note);
        }
        return db.sql(select).param(id).query(this::accountRow).single();
    }

    @Transactional(readOnly = true)
    public Page<Audit> actions(String type, String id, int page, int size) {
        List<String> args = List.of();
        String from = " FROM moderation_actions m JOIN accounts a ON a.id = m.actor_id";
        if (id != null || type != null) {
            if (id == null || type == null) throw ApiFailure.invalid("Provide both targetType and targetId.");
            args = List.of(choice(type, "ACCOUNT", "WORK"), id);
            from += " WHERE m.target_type = ? AND m.target_id = ?";
        }
        return page("m.sequence_id, a.username, m.target_type, m.target_id, m.report_id, m.action, m.note, m.created_at",
                from, "m.sequence_id DESC", args, page, size, (row, ignored) -> new Audit(row.getLong(1), row.getString(2),
                        row.getString(3), row.getString(4), row.getString(5), row.getString(6), row.getString(7), instant(row, 8)));
    }

    private Work lockWork(String id) {
        // Lock the work before any report. An owner publication and a moderation action serialize on this row.
        db.sql("SELECT id FROM videos WHERE id = ? FOR UPDATE").param(id).query(String.class).optional()
                .orElseThrow(ApiFailure::missing);
        return work(id);
    }

    private void updateWork(String id, boolean remove) {
        String removedAt = remove ? "CURRENT_TIMESTAMP(6)" : "NULL";
        db.sql("UPDATE videos SET published_at = NULL, removed_at = " + removedAt
                + ", moderation_revision = moderation_revision + 1 WHERE id = ?").param(id).update();
    }

    private Report report(String id) {
        return db.sql("SELECT " + REPORT_COLUMNS + REPORTS + " WHERE r.id = ?").param(id).query(this::reportRow).single();
    }

    void audit(String admin, String type, String target, String report, String action, String note) {
        db.sql("INSERT INTO moderation_actions (actor_id, target_type, target_id, report_id, action, note) VALUES (?, ?, ?, ?, ?, ?)")
                .params(admin, type, target, report, action, note).update();
    }

    <T> Page<T> page(String columns, String from, String order, List<?> args, int page, int size, RowMapper<T> map) {
        if (page < 0 || size < 1 || size > 50) throw ApiFailure.invalid("Provide a nonnegative page and a size from 1 to 50.");
        long total = db.sql("SELECT COUNT(*)" + from).params(args).query(Long.class).single();
        if ((long) page * size >= total) return new Page<>(List.of(), total, false);
        var parameters = new ArrayList<Object>(args);
        parameters.add(size);
        parameters.add((long) page * size);
        var items = db.sql("SELECT " + columns + from + " ORDER BY " + order + " LIMIT ? OFFSET ?").params(parameters).query(map).list();
        return new Page<>(items, total, (long) page * size + items.size() < total);
    }

    private static boolean needsUpdate(Long expected, long revision, boolean same) {
        if (expected == null || expected < 0) throw ApiFailure.invalid("Provide a moderation revision.");
        if (expected == revision) return !same;
        if (same && expected == revision - 1) return false;
        throw ApiFailure.conflict("moderation_changed", "Reload the record before changing it.");
    }

    static String choice(String raw, String... choices) {
        for (String choice : choices) if (choice.equals(raw)) return choice;
        throw ApiFailure.invalid("Choose a supported state or action.");
    }

    static String note(String raw) {
        String value = raw == null ? "" : raw.strip();
        if (value.isEmpty() || value.codePointCount(0, value.length()) > 500) {
            throw ApiFailure.invalid("Enter a reason between 1 and 500 characters.");
        }
        return value;
    }

    private static String pattern(String query) {
        String term = query.strip();
        if (term.codePointCount(0, term.length()) > 140) throw ApiFailure.invalid("Search terms must fit in 140 characters.");
        return "%" + term.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }

    private Work workRow(ResultSet row, int ignored) throws SQLException {
        return new Work(row.getString(1), row.getString(2), row.getString(3), row.getString(4), row.getString(5),
                instant(row, 6), instant(row, 7), instant(row, 8), row.getLong(9), row.getString(10), row.getString(11), instant(row, 12));
    }

    private Account accountRow(ResultSet row, int ignored) throws SQLException {
        return new Account(row.getString(1), row.getString(2), row.getString(3), row.getString(4),
                row.getBoolean(5), instant(row, 6), row.getLong(7), instant(row, 8));
    }

    private Report reportRow(ResultSet row, int ignored) throws SQLException {
        return new Report(row.getString(1), row.getString(2), row.getString(3), row.getString(4), row.getString(5),
                instant(row, 6), row.getString(7), row.getString(8), instant(row, 9), instant(row, 10), row.getString(11), row.getString(12));
    }

    private static Instant instant(ResultSet row, int column) throws SQLException {
        Timestamp value = row.getTimestamp(column);
        return value == null ? null : value.toInstant();
    }

    record Page<T>(List<T> items, long total, boolean hasNext) {}
    record Dashboard(long accounts, long suspendedAccounts, long works, long removedWorks, long openReports, long resolvedReports) {}
    record Receipt(String id) {}
    record Command(String action, String note, Long revision) {}
    record Work(String id, String title, String description, String mediaKind, String status, Instant createdAt, Instant publishedAt,
                Instant removedAt, long revision, String authorId, String authorUsername, Instant authorSuspendedAt) {}
    record Account(String id, String username, String displayName, String role, boolean privateAccount,
                   Instant suspendedAt, long revision, Instant deactivatedAt) {}
    record Report(String id, String workId, String title, String mediaKind, String reporter, Instant publicationAt, String reason,
                  String state, Instant createdAt, Instant resolvedAt, String reviewer, String resolutionNote) {}
    record Audit(long id, String actor, String targetType, String targetId, String reportId, String action, String note, Instant createdAt) {}
    private record Subject(String owner, Timestamp publishedAt) {}
    private record Resolution(String state, Instant publicationAt, String note) {}
}
