package dev.mediaflow.api.live;

import dev.mediaflow.api.media.MediaJobs;
import dev.mediaflow.api.upload.AccountMediaPurge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.UUID;

@Component
class LiveArchives {
    private static final Logger log = LoggerFactory.getLogger(LiveArchives.class);
    private final JdbcClient db;
    private final LiveGateway gateway;
    private final TransactionTemplate tx;
    private final MediaJobs mediaJobs;
    private final MeterRegistry metrics;

    LiveArchives(JdbcClient db, LiveGateway gateway, TransactionTemplate tx, MediaJobs mediaJobs, MeterRegistry metrics) {
        this.db = db;
        this.gateway = gateway;
        this.tx = tx;
        this.mediaJobs = mediaJobs;
        this.metrics = metrics;
    }

    @Scheduled(fixedDelay = 1500)
    void process() {
        if (!gateway.enabled()) return;
        Job job = tx.execute(status -> claim());
        if (job == null) return;
        var timer = Timer.start(metrics);
        try {
            var result = gateway.archive(job.id(), job.replay(), job.started(), job.ended());
            if (result == null) {
                retry(job);
                return;
            }
            if (!Double.isFinite(result.seconds()) || result.seconds() <= 0 || result.seconds() > 300
                    || result.version() == null || result.version().isBlank()) throw new IllegalArgumentException("Invalid archive result.");
            boolean attached = Boolean.TRUE.equals(tx.execute(status -> attach(job, result)));
            if (attached) timer.stop(metrics.timer("mediaflow.live.archive.duration", "result", "ready"));
        } catch (RuntimeException failure) {
            log.debug("Live replay work {} will retry.", job.id(), failure);
            retry(job);
        }
    }

    private Job claim() {
        String lease = UUID.randomUUID().toString();
        var job = db.sql("""
                SELECT id,owner_id,title,description,replay_id,started_at,ended_at,archive_attempts
                FROM live_rooms WHERE replay_state='PROCESSING' AND gateway_closed AND archive_after<=CURRENT_TIMESTAMP(6)
                ORDER BY archive_after,id LIMIT 1 FOR UPDATE SKIP LOCKED
                """).query((row, ignored) -> new Job(row.getString(1), row.getString(2), row.getString(3), row.getString(4),
                row.getString(5), LiveRooms.instant(row, 6), LiveRooms.instant(row, 7), row.getInt(8) + 1, lease))
                .optional().orElse(null);
        if (job != null) db.sql("""
                UPDATE live_rooms SET archive_attempts=?,archive_lease=?,archive_after=CURRENT_TIMESTAMP(6)+INTERVAL 2 MINUTE WHERE id=?
                """).params(job.attempt(), lease, job.id()).update();
        return job;
    }

    private boolean attach(Job job, LiveGateway.Archived source) {
        boolean deleted = db.sql("SELECT deleted_at IS NOT NULL FROM accounts WHERE id=? FOR SHARE")
                .param(job.owner()).query(Boolean.class).single();
        if (deleted) {
            AccountMediaPurge.recheckIfDeleted(db, job.owner(), job.replay());
            return false;
        }
        int changed = db.sql("""
                UPDATE live_rooms SET replay_state='READY',replay_seconds=?,archive_after=NULL,archive_lease=NULL
                WHERE id=? AND replay_state='PROCESSING' AND archive_lease=?
                """).params(source.seconds(), job.id(), job.lease()).update();
        if (changed == 0) return false;
        String path = "sources/" + job.replay() + "/live.mp4";
        db.sql("""
                INSERT INTO videos (id,owner_id,title,description,status,created_at,source_key,source_version)
                VALUES (?,?,?,?,'UPLOADED',CURRENT_TIMESTAMP(6),?,?)
                """).params(job.replay(), job.owner(), job.title(), job.description(), path, source.version()).update();
        mediaJobs.sourceAttached(job.replay(), path, source.version());
        return true;
    }

    private void retry(Job job) {
        int changed = db.sql("""
                UPDATE live_rooms SET replay_state=?,archive_after=CURRENT_TIMESTAMP(6)+INTERVAL 8 SECOND,archive_lease=NULL
                WHERE id=? AND replay_state='PROCESSING' AND archive_lease=?
                """).params(job.attempt() < 12 ? "PROCESSING" : "FAILED", job.id(), job.lease()).update();
        if (changed > 0 && job.attempt() >= 12) metrics.counter("mediaflow.live.archive.failed").increment();
    }

    private record Job(String id, String owner, String title, String description, String replay,
                       Instant started, Instant ended, int attempt, String lease) {}
}
