package dev.mediaflow.api.media;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;

@Component
class MediaJobMetrics {
    private static final Logger log = LoggerFactory.getLogger(MediaJobMetrics.class);
    private final JdbcClient db;
    private final Map<String, Timer> queue;
    private final Map<String, Timer> processing;
    private final Map<String, Timer> endToEnd;

    MediaJobMetrics(JdbcClient db, MeterRegistry registry) {
        this.db = db;
        queue = timers(registry, "queue");
        processing = timers(registry, "processing");
        endToEnd = timers(registry, "end-to-end");
        for (String status : new String[]{"QUEUED", "PROCESSING"}) {
            Gauge.builder("mediaflow.media.jobs.active", this, metrics -> metrics.count(status))
                    .tag("status", status).register(registry);
        }
        Gauge.builder("mediaflow.media.outbox.pending", db,
                        client -> client.sql("SELECT COUNT(*) FROM media_outbox").query(Long.class).single())
                .register(registry);
    }

    private long count(String status) {
        return db.sql("SELECT COUNT(*) FROM media_jobs WHERE status = ?").param(status).query(Long.class).single();
    }

    void finished(String videoId, String jobId, String outcome) {
        try {
            db.sql("SELECT queued_at, started_at, completed_at FROM media_jobs WHERE video_id = ? AND job_id = ?")
                    .params(videoId, jobId).query((row, column) -> new Phases(row.getTimestamp(1).toInstant(),
                            row.getTimestamp(2).toInstant(), row.getTimestamp(3).toInstant())).optional().ifPresent(times -> {
                        record(queue.get(outcome), times.queued(), times.started());
                        record(processing.get(outcome), times.started(), times.completed());
                        record(endToEnd.get(outcome), times.queued(), times.completed());
                    });
        } catch (DataAccessException unavailable) {
            log.warn("Could not record timings for media job {}", jobId);
        }
    }

    private static void record(Timer timer, Instant start, Instant finish) {
        Duration interval = Duration.between(start, finish);
        if (!interval.isNegative()) timer.record(interval);
    }

    private static Map<String, Timer> timers(MeterRegistry registry, String phase) {
        return Map.of("ready", registry.timer("mediaflow.media.job.duration", "phase", phase, "outcome", "ready"),
                "failed", registry.timer("mediaflow.media.job.duration", "phase", phase, "outcome", "failed"));
    }

    private record Phases(Instant queued, Instant started, Instant completed) {}
}
