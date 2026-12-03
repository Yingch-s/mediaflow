package dev.mediaflow.api.live;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;

@Component
class LiveLifecycle {
    private static final Logger log = LoggerFactory.getLogger(LiveLifecycle.class);
    private final JdbcClient db;
    private final LiveRooms rooms;
    private final LiveGateway gateway;
    private final Clock clock;

    LiveLifecycle(JdbcClient db, LiveRooms rooms, LiveGateway gateway, Clock clock) {
        this.db = db;
        this.rooms = rooms;
        this.gateway = gateway;
        this.clock = clock;
    }

    @Scheduled(fixedDelay = 1000)
    void reconcile() {
        if (!gateway.enabled()) return;
        db.sql("""
                UPDATE live_rooms SET status='ENDED', ended_at=CURRENT_TIMESTAMP(6), end_reason='publish_timeout',
                    gateway_closed=TRUE, replay_state=CASE WHEN recording THEN 'FAILED' END
                WHERE status='CREATED' AND created_at<CURRENT_TIMESTAMP(6)-INTERVAL 10 MINUTE
                """).update();
        var broadcasts = db.sql("""
                SELECT r.id,r.recording,r.started_at,r.last_media_at,a.inactive
                FROM live_rooms r JOIN accounts a ON a.id=r.owner_id WHERE r.status='LIVE'
                """).query((row, ignored) -> new Broadcast(row.getString(1), row.getBoolean(2),
                LiveRooms.instant(row, 3), LiveRooms.instant(row, 4), row.getBoolean(5))).list();
        var now = clock.instant();
        for (var room : broadcasts) {
            if (room.suspended()) rooms.endRoom(room.id(), "admin");
            else if (Duration.between(room.started(), now).toSeconds() >= LiveGateway.MAX_SECONDS) rooms.endRoom(room.id(), "max_duration");
        }
        var closing = db.sql("""
                SELECT id, recording FROM live_rooms WHERE status='ENDED' AND NOT gateway_closed
                  AND ended_at<CURRENT_TIMESTAMP(6)-INTERVAL 2 SECOND ORDER BY ended_at LIMIT 16
                """).query((row, ignored) -> new Closing(row.getString(1), row.getBoolean(2))).list();
        if (broadcasts.isEmpty() && closing.isEmpty()) return;
        try {
            var media = broadcasts.isEmpty() ? java.util.Map.<String, LiveGateway.Media>of() : gateway.media();
            for (var room : broadcasts) {
                if (room.suspended() || !now.isBefore(room.started().plusSeconds(LiveGateway.MAX_SECONDS))) continue;
                var current = media.getOrDefault(LiveGateway.path(room.id(), room.recording()), LiveGateway.Media.offline());
                if (current.ready()) {
                    record(room.id(), current);
                } else {
                    Instant last = room.lastMedia() == null ? room.started() : room.lastMedia();
                    if (Duration.between(last, now).toSeconds() >= 60) {
                        rooms.endRoom(room.id(), room.lastMedia() == null ? "publish_timeout" : "host_disconnected");
                    } else {
                        db.sql("UPDATE live_rooms SET publishing=FALSE,viewer_count=0 WHERE id=? AND status='LIVE' AND publishing")
                                .param(room.id()).update();
                    }
                }
            }
            for (var room : closing) {
                gateway.close(LiveGateway.path(room.id(), room.recording()));
                db.sql("UPDATE live_rooms SET gateway_closed=TRUE WHERE id=? AND status='ENDED'").param(room.id()).update();
            }
        } catch (RuntimeException failure) {
            log.debug("Live media reconciliation will retry.", failure);
        }
    }

    private void record(String id, LiveGateway.Media media) {
        int viewers = media.readers().size();
        int active = db.sql("""
                UPDATE live_rooms SET reconnect_count=reconnect_count+(publisher_session IS NOT NULL AND publisher_session<>:publisher),
                    publisher_session=:publisher, publishing=TRUE, last_media_at=CURRENT_TIMESTAMP(6),
                    viewer_count=:viewers, peak_viewers=GREATEST(peak_viewers,:viewers)
                WHERE id=:id AND status='LIVE'
                """).param("publisher", media.publisher()).param("viewers", viewers).param("id", id).update();
        if (active == 0 || viewers == 0) return;
        db.sql("""
                UPDATE live_view_sessions SET watched_ms=watched_ms+
                    COALESCE(LEAST(2000,GREATEST(0,TIMESTAMPDIFF(MICROSECOND,last_sample_at,CURRENT_TIMESTAMP(6)) DIV 1000)),0),
                    last_sample_at=CURRENT_TIMESTAMP(6)
                WHERE room_id=:room AND id IN (:readers)
                """).param("room", id).param("readers", media.readers()).update();
    }

    private record Broadcast(String id, boolean recording, Instant started, Instant lastMedia, boolean suspended) {}
    private record Closing(String id, boolean recording) {}
}
