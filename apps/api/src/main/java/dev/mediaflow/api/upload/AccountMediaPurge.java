package dev.mediaflow.api.upload;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;

@Component
public class AccountMediaPurge {
    private static final Logger log = LoggerFactory.getLogger(AccountMediaPurge.class);
    private final JdbcClient db;
    private final ObjectStorage storage;
    private final TransactionTemplate tx;
    private final MeterRegistry metrics;

    AccountMediaPurge(JdbcClient db, ObjectStorage storage, TransactionTemplate tx, MeterRegistry metrics) {
        this.db = db;
        this.storage = storage;
        this.tx = tx;
        this.metrics = metrics;
    }

    @Scheduled(fixedDelay = 3000)
    void run() {
        var due = db.sql("""
                SELECT p.work_id FROM account_media_purge p JOIN accounts a ON a.id=p.account_id
                WHERE a.deleted_at IS NOT NULL AND p.due_at<=CURRENT_TIMESTAMP(6)
                ORDER BY p.due_at,p.work_id LIMIT 8
                """).query(String.class).list();
        for (String id : due) {
            var claimedUntil = db.sql("SELECT CURRENT_TIMESTAMP(6)+INTERVAL 2 MINUTE").query(Timestamp.class).single();
            int claimed = db.sql("""
                    UPDATE account_media_purge SET due_at=?
                    WHERE work_id=? AND due_at<=CURRENT_TIMESTAMP(6)
                    """).params(claimedUntil, id).update();
            if (claimed == 0) continue;
            try {
                storage.purgeWork(id);
                tx.executeWithoutResult(status -> {
                    db.sql("DELETE FROM upload_sessions WHERE video_id=?").param(id).update();
                    db.sql("DELETE FROM multipart_uploads WHERE video_id=?").param(id).update();
                    db.sql("DELETE FROM account_media_purge WHERE work_id=? AND due_at=?")
                            .params(id, claimedUntil).update();
                });
                metrics.counter("mediaflow.account.media.purge", "result", "complete").increment();
            } catch (RuntimeException failure) {
                log.warn("Account media cleanup will retry for work {}.", id);
                db.sql("UPDATE account_media_purge SET due_at=CURRENT_TIMESTAMP(6)+INTERVAL 15 SECOND WHERE work_id=? AND due_at=?")
                        .params(id, claimedUntil).update();
                metrics.counter("mediaflow.account.media.purge", "result", "retry").increment();
            }
        }
    }

    public static void recheckIfDeleted(JdbcClient db, String owner, String work) {
        // Leave the original signature expiry intact. Advancing a claimed timestamp invalidates that claim's completion.
        db.sql("""
                INSERT INTO account_media_purge (work_id,account_id,due_at)
                SELECT ?,id,CURRENT_TIMESTAMP(6) FROM accounts WHERE id=? AND deleted_at IS NOT NULL
                ON DUPLICATE KEY UPDATE due_at=GREATEST(account_media_purge.due_at+INTERVAL 1 MICROSECOND,CURRENT_TIMESTAMP(6))
                """).params(work, owner).update();
    }
}
