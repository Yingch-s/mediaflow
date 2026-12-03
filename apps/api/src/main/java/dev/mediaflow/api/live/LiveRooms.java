package dev.mediaflow.api.live;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import dev.mediaflow.api.upload.ObjectStorage;
import dev.mediaflow.api.video.VideoVisibility;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;

@Service
class LiveRooms {
    private static final Set<String> CATEGORIES = Set.of("gaming", "freefire", "pubg", "lifestyle", "music", "outdoor", "chat", "food");
    private static final String FOLLOWING = "EXISTS(SELECT 1 FROM account_follows f WHERE f.author_id=a.id AND f.follower_id=:viewer)";
    private static final String ACCESS = " NOT a.inactive AND (a.id=:viewer OR (r.status <> 'CREATED' AND "
            + "((r.visibility='PUBLIC' AND NOT a.private_account) OR (" + FOLLOWING
            + " AND (r.visibility<>'FRIENDS' OR EXISTS(SELECT 1 FROM account_follows f WHERE f.follower_id=a.id AND f.author_id=:viewer))))))";
    private static final String SELECT = """
            SELECT r.id, r.owner_id, r.title, r.description, r.category, r.visibility, r.allow_comments, r.recording, r.status,
                   r.publishing, r.viewer_count, r.peak_viewers, r.like_count, r.started_at, r.ended_at, r.end_reason,
                   r.replay_id, r.replay_state, r.replay_seconds, a.username, COALESCE(a.display_name,a.username),
                   a.avatar_revision, r.owner_id=:viewer, %s
            FROM live_rooms r JOIN accounts a ON a.id=r.owner_id WHERE
            """.formatted(FOLLOWING);
    private final JdbcClient db;
    private final Clock clock;
    private final LiveGateway gateway;
    private final ObjectStorage storage;
    private final Duration previewTtl;

    LiveRooms(JdbcClient db, Clock clock, LiveGateway gateway, ObjectStorage storage,
              @Value("${mediaflow.playback.ttl-seconds}") long playbackSeconds) {
        this.db = db;
        this.clock = clock;
        this.gateway = gateway;
        this.storage = storage;
        this.previewTtl = Duration.ofSeconds(playbackSeconds);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Room create(String owner, Creation input) {
        requireEnabled();
        AccountProfiles.requireActiveOwner(db, owner);
        String title = required(input.title(), 80, "Title");
        String description = text(input.description(), 500, "Description");
        String category = input.category() == null ? "chat" : input.category();
        String visibility = input.visibility() == null ? "PUBLIC" : input.visibility();
        if (!CATEGORIES.contains(category) || !Set.of("PUBLIC", "FOLLOWERS", "FRIENDS").contains(visibility)) {
            throw ApiFailure.invalid("Choose an available category and audience.");
        }
        boolean recording = Boolean.TRUE.equals(input.recordingEnabled());
        String id = UUID.randomUUID().toString();
        db.sql("""
                INSERT INTO live_rooms (id, owner_id, title, description, category, visibility, allow_comments,
                    recording, replay_id, replay_state)
                VALUES (?,?,?,?,?,?,?,?,?,?)
                ON DUPLICATE KEY UPDATE id=live_rooms.id
                """).params(id, owner, title, description, category, visibility, !Boolean.FALSE.equals(input.allowComments()),
                recording, recording ? UUID.randomUUID().toString() : null, recording ? "RECORDING" : null).update();
        String current = db.sql("SELECT id FROM live_rooms WHERE active_owner=?").param(owner).query(String.class).single();
        return visible(current, owner);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Room start(String id, String owner) {
        requireEnabled();
        ownLocked(id, owner);
        var room = visible(id, owner);
        if ("ENDED".equals(room.status())) throw ApiFailure.conflict("live_ended", "This live room has ended.");
        db.sql("UPDATE live_rooms SET status='LIVE', started_at=CURRENT_TIMESTAMP(6) WHERE id=? AND status='CREATED'")
                .param(id).update();
        return visible(id, owner);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Room end(String id, String owner) {
        ownLocked(id, owner);
        endRoom(id, "host");
        return visible(id, owner);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Room allowComments(String id, String owner, Boolean allowed) {
        if (allowed == null) throw ApiFailure.invalid("Choose whether comments are enabled.");
        ownLocked(id, owner);
        var room = visible(id, owner);
        if ("ENDED".equals(room.status())) throw ApiFailure.conflict("live_ended", "This live room has ended.");
        db.sql("UPDATE live_rooms SET allow_comments=? WHERE id=?").params(allowed, id).update();
        return visible(id, owner);
    }

    void endRoom(String id, String reason) {
        db.sql("""
                UPDATE live_rooms SET status='ENDED', ended_at=CURRENT_TIMESTAMP(6), end_reason=?, publishing=FALSE,
                    viewer_count=0, publish_hash=NULL, publish_expires_at=NULL,
                    replay_state=CASE WHEN recording AND started_at IS NOT NULL THEN 'PROCESSING'
                                      WHEN recording THEN 'FAILED' ELSE NULL END,
                    archive_after=CASE WHEN recording AND started_at IS NOT NULL THEN CURRENT_TIMESTAMP(6) END
                WHERE id=? AND status<>'ENDED'
                """).params(reason, id).update();
    }

    Room visible(String id, String viewer) {
        return db.sql(SELECT + " r.id=:id AND " + ACCESS).param("viewer", viewer).param("id", id)
                .query(this::mapRoom).optional().orElseThrow(ApiFailure::missing);
    }

    RoomPage discover(String viewer, String category, boolean following, int page, int size) {
        if (size < 1 || size > 50 || page < 0) throw ApiFailure.invalid("Choose a page size from 1 to 50.");
        var categories = switch (category) {
            case "" -> CATEGORIES;
            case "gaming" -> Set.of("gaming", "freefire", "pubg");
            case "lifestyle" -> Set.of("lifestyle", "chat", "outdoor", "food", "music");
            default -> Set.of(category);
        };
        var items = db.sql(SELECT + ACCESS + " AND r.status='LIVE' AND r.publishing AND r.category IN (:categories)"
                        + (following ? " AND " + FOLLOWING : "")
                        + " ORDER BY r.viewer_count DESC, r.started_at DESC, r.id LIMIT :size OFFSET :skip")
                .param("viewer", viewer).param("categories", categories).param("size", size + 1).param("skip", (long) page * size)
                .query(this::mapRoom).list();
        return new RoomPage(items.subList(0, Math.min(size, items.size())), page, items.size() > size);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public PublishGrant issuePublish(String id, String owner) {
        requireEnabled();
        ownLocked(id, owner);
        var room = visible(id, owner);
        requireBroadcast(room);
        String path = room.path();
        if (gateway.media(path).publisher() != null) return new PublishGrant(null, null, true);
        String token = UUID.randomUUID().toString();
        Instant expires = clock.instant().plus(LiveGateway.TICKET_LIFETIME);
        db.sql("UPDATE live_rooms SET publish_hash=?,publish_expires_at=? WHERE id=?")
                .params(RequestKeys.sha256(token), Timestamp.from(expires), id).update();
        return new PublishGrant(LiveGateway.signal(path, "whip", token), expires, false);
    }

    Playback playback(String id, String viewer) {
        requireEnabled();
        var room = visible(id, viewer);
        if (!"LIVE".equals(room.status()) || !room.publishing() || expired(room)) {
            return new Playback("webrtc", room.status(), false, null, null, "LIVE".equals(room.status()));
        }
        Instant expires = clock.instant().plus(LiveGateway.TICKET_LIFETIME);
        String path = room.path();
        String ticket = gateway.viewerTicket(path, viewer, expires);
        return new Playback("webrtc", room.status(), true, LiveGateway.signal(path, "whep", ticket), expires, false);
    }

    Instant authorize(String path, String action, String ticket, UUID session) {
        String id = path.substring(2);
        boolean recording = path.startsWith("r-");
        if ("publish".equals(action)) {
            int changed = db.sql("""
                    UPDATE live_rooms r JOIN accounts a ON a.id=r.owner_id SET r.publish_hash=NULL,r.publish_expires_at=NULL
                    WHERE r.id=? AND r.recording=? AND r.status='LIVE' AND r.publish_hash=?
                        AND r.publish_expires_at>CURRENT_TIMESTAMP(6) AND NOT a.inactive
                        AND r.started_at>CURRENT_TIMESTAMP(6)-INTERVAL 300 SECOND
                    """).params(id, recording, RequestKeys.sha256(ticket)).update();
            if (changed == 0) throw denied();
            return db.sql("SELECT started_at FROM live_rooms WHERE id=?").param(id).query(Timestamp.class).single()
                    .toInstant().plusSeconds(LiveGateway.MAX_SECONDS);
        }
        if (!"read".equals(action)) throw denied();
        var grant = gateway.viewer(path, ticket);
        if (grant == null) throw denied();
        if (grant.viewer() != null && db.sql("SELECT 1 FROM accounts WHERE id=? AND NOT inactive")
                .param(grant.viewer()).query(Integer.class).optional().isEmpty()) throw denied();
        var room = visible(id, grant.viewer());
        requireBroadcast(room);
        if (room.recordingEnabled() != recording) throw denied();
        if (session != null) {
            db.sql("""
                    INSERT INTO live_view_sessions (id, room_id, viewer_id) VALUES (?,?,?)
                    ON DUPLICATE KEY UPDATE id=live_view_sessions.id
                    """).params(session.toString(), id, grant.viewer()).update();
        }
        return room.startedAt().plusSeconds(LiveGateway.MAX_SECONDS);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public long like(String id, String viewer, int amount) {
        if (amount < 1 || amount > 100) throw ApiFailure.invalid("Send 1 to 100 likes.");
        requireBroadcast(visible(id, viewer));
        int changed = db.sql("UPDATE live_rooms SET like_count=like_count+? WHERE id=? AND status='LIVE'").params(amount, id).update();
        if (changed == 0) throw ApiFailure.missing();
        return db.sql("SELECT like_count FROM live_rooms WHERE id=?").param(id).query(Long.class).single();
    }

    Replay replay(String id, String viewer) {
        var room = visible(id, viewer);
        if (!room.recordingEnabled()) throw ApiFailure.missing();
        if (!"READY".equals(room.replayState())) {
            if (!room.isOwner()) throw ApiFailure.missing();
            return new Replay(id, room.title(), room.replayState(), true, false, null, room.host().username(),
                    null, null, null, room.startedAt(), room.endedAt(), "FAILED".equals(room.replayState()) ? "recording_unavailable" : null);
        }
        var source = db.sql("""
                SELECT v.title,v.source_key,v.source_version,v.published_at IS NOT NULL,
                      NOT a.private_account AND v.published_at IS NOT NULL AND j.status='READY'
                FROM videos v JOIN accounts a ON a.id=v.owner_id LEFT JOIN media_jobs j ON j.video_id=v.id
                WHERE v.id=? AND (v.owner_id=? OR (v.published_at IS NOT NULL
                """ + VideoVisibility.VIEWER + "))").params(room.replayId(), viewer, viewer, viewer)
                .query((row, ignored) -> new ReplaySource(row.getString(1), row.getString(2), row.getString(3), row.getBoolean(4), row.getBoolean(5)))
                .optional().orElseThrow(ApiFailure::missing);
        var playback = storage.signPlayback(source.key(), source.version(), previewTtl);
        return new Replay(id, source.title(), room.replayState(), room.isOwner(), source.published(), room.replayId(), room.host().username(),
                playback.playbackUrl(), source.cover() ? "/api/v1/feed/" + room.replayId() + "/hls/cover.jpg" : null,
                room.replaySeconds(), room.startedAt(), room.endedAt(), null, playback.expiresAt());
    }

    private void requireBroadcast(Room room) {
        if (!"LIVE".equals(room.status()) || expired(room)) throw ApiFailure.conflict("live_inactive", "The room is not broadcasting.");
    }

    private boolean expired(Room room) {
        return !clock.instant().isBefore(room.startedAt().plusSeconds(LiveGateway.MAX_SECONDS));
    }

    private void requireEnabled() {
        if (!gateway.enabled()) throw LiveGateway.unavailable();
    }

    private void ownLocked(String id, String owner) {
        db.sql("SELECT id FROM live_rooms WHERE id=? AND owner_id=? FOR UPDATE")
                .params(id, owner).query(String.class).optional().orElseThrow(ApiFailure::missing);
    }

    private Room mapRoom(ResultSet row, int ignored) throws SQLException {
        String owner = row.getString(2);
        var host = new Host(owner, row.getString(20), row.getString(21), AccountProfiles.avatarUrl(owner, row.getString(22)));
        return new Room(row.getString(1), row.getString(3), row.getString(4), row.getString(5), row.getString(6), row.getBoolean(7),
                row.getBoolean(8), row.getString(9), row.getBoolean(10), row.getInt(11), row.getInt(12), row.getLong(13),
                instant(row, 14), instant(row, 15), row.getString(16), row.getString(17), row.getString(18), row.getObject(19, Double.class),
                host, row.getBoolean(23), row.getBoolean(24), new PlaybackType("webrtc"));
    }

    static Instant instant(ResultSet row, int column) throws SQLException {
        Timestamp value = row.getTimestamp(column);
        return value == null ? null : value.toInstant();
    }

    static String text(String raw, int limit, String label) {
        String value = raw == null ? "" : raw.strip();
        if (value.codePointCount(0, value.length()) > limit || value.indexOf('\0') >= 0) throw ApiFailure.invalid(label + " is invalid.");
        return value;
    }

    static String required(String raw, int limit, String label) {
        String value = text(raw, limit, label);
        if (value.isEmpty()) throw ApiFailure.invalid(label + " is required.");
        return value;
    }

    static ApiFailure denied() {
        return new ApiFailure(HttpStatus.FORBIDDEN, "live_ticket_invalid", "The live media ticket is invalid.");
    }

    record Creation(String title, String description, String category, String visibility, Boolean allowComments, Boolean recordingEnabled) {}
    record Host(String id, String username, String displayName, String avatarUrl) {}
    record PlaybackType(String type) {}
    record Room(String id, String title, String description, String category, String visibility, boolean allowComments,
                boolean recordingEnabled, String status, boolean publishing, int viewerCount, int peakViewerCount, long likeCount,
                Instant startedAt, Instant endedAt, String endReason, String replayId, String replayState, Double replaySeconds,
                Host host, boolean isOwner, boolean isFollowing, PlaybackType playback) {
        String path() { return LiveGateway.path(id, recordingEnabled); }
    }
    record RoomPage(List<Room> items, int page, boolean hasNext) {}
    record PublishGrant(String whipUrl, Instant expiresAt, boolean activePublisher) {}
    record Playback(String type, String status, boolean publishing, String whepUrl, Instant expiresAt, boolean interrupted) {}
    record Replay(String liveId, String title, String status, boolean isOwner, boolean published, String videoId, String authorUsername,
                  String playbackUrl, String thumbnailUrl, Double durationSeconds, Instant liveStartedAt, Instant liveEndedAt,
                  String failureReason, Instant expiresAt) {
        Replay(String liveId, String title, String status, boolean owner, boolean published, String videoId, String authorUsername,
               String playbackUrl, String thumbnailUrl, Double seconds, Instant started, Instant ended, String error) {
            this(liveId, title, status, owner, published, videoId, authorUsername, playbackUrl, thumbnailUrl, seconds, started, ended, error, null);
        }
    }
    private record ReplaySource(String title, String key, String version, boolean published, boolean cover) {}
}
