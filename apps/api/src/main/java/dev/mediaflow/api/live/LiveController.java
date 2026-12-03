package dev.mediaflow.api.live;

import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;
import java.time.Instant;
import java.util.UUID;

@RestController
class LiveController {
    private final LiveRooms rooms;
    private final LiveActivity activity;
    private final LiveGateway gateway;

    LiveController(LiveRooms rooms, LiveActivity activity, LiveGateway gateway) {
        this.rooms = rooms;
        this.activity = activity;
        this.gateway = gateway;
    }

    @GetMapping("/api/v1/lives/capabilities")
    ResponseEntity<Capabilities> capabilities() {
        boolean enabled = gateway.enabled();
        return ok(new Capabilities(enabled, enabled, false, LiveGateway.MAX_SECONDS / 60, LiveGateway.MAX_SECONDS));
    }

    @GetMapping("/api/v1/lives")
    ResponseEntity<LiveRooms.RoomPage> list(Principal viewer, @RequestParam(defaultValue = "") String category,
                                          @RequestParam(defaultValue = "false") boolean following,
                                          @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "24") int size) {
        return ok(rooms.discover(id(viewer), category, following, page, size));
    }

    @PostMapping("/api/v1/lives")
    ResponseEntity<LiveRooms.Room> create(Principal owner, @RequestBody LiveRooms.Creation body) {
        return ok(rooms.create(owner.getName(), body));
    }

    @GetMapping("/api/v1/lives/{id}")
    ResponseEntity<LiveRooms.Room> details(@PathVariable UUID id, Principal viewer) {
        return ok(rooms.visible(id.toString(), id(viewer)));
    }

    @PostMapping("/api/v1/lives/{id}/start")
    ResponseEntity<LiveRooms.Room> start(@PathVariable UUID id, Principal owner) {
        return ok(rooms.start(id.toString(), owner.getName()));
    }

    @PostMapping("/api/v1/lives/{id}/end")
    ResponseEntity<LiveRooms.Room> end(@PathVariable UUID id, Principal owner) {
        return ok(rooms.end(id.toString(), owner.getName()));
    }

    @GetMapping("/api/v1/lives/{id}/stats")
    ResponseEntity<Stats> stats(@PathVariable UUID id, Principal viewer) {
        var room = rooms.visible(id.toString(), id(viewer));
        return ok(new Stats(room.status(), room.publishing(), room.viewerCount(), room.likeCount(), room.endReason(), room.allowComments()));
    }

    @PatchMapping("/api/v1/lives/{id}/settings")
    ResponseEntity<LiveRooms.Room> settings(@PathVariable UUID id, Principal owner, @RequestBody Settings input) {
        return ok(rooms.allowComments(id.toString(), owner.getName(), input.allowComments()));
    }

    @PostMapping("/api/v1/lives/{id}/publish-credential")
    ResponseEntity<LiveRooms.PublishGrant> publish(@PathVariable UUID id, Principal owner) {
        return ok(rooms.issuePublish(id.toString(), owner.getName()));
    }

    @GetMapping("/api/v1/lives/{id}/playback")
    ResponseEntity<LiveRooms.Playback> playback(@PathVariable UUID id, Principal viewer) {
        return ok(rooms.playback(id.toString(), id(viewer)));
    }

    @GetMapping("/api/v1/lives/{id}/replay")
    ResponseEntity<LiveRooms.Replay> replay(@PathVariable UUID id, Principal viewer) {
        return ok(rooms.replay(id.toString(), id(viewer)));
    }

    @GetMapping("/api/v1/lives/{id}/analytics")
    ResponseEntity<LiveActivity.Analytics> analytics(@PathVariable UUID id, Principal owner) {
        return ok(activity.analytics(id.toString(), owner.getName()));
    }

    @GetMapping("/api/v1/lives/{id}/comments")
    ResponseEntity<LiveActivity.CommentPage> comments(@PathVariable UUID id, Principal viewer,
            @RequestParam(required = false) Long afterId, @RequestParam(required = false) Long beforeId,
            @RequestParam(defaultValue = "30") int size) {
        return ok(activity.comments(id.toString(), id(viewer), afterId, beforeId, size));
    }

    @PostMapping("/api/v1/lives/{id}/comments")
    ResponseEntity<LiveActivity.Comment> comment(@PathVariable UUID id, Principal viewer, @RequestBody LiveActivity.Message body) {
        return ok(activity.post(id.toString(), viewer.getName(), body));
    }

    @PostMapping("/api/v1/lives/{id}/likes")
    ResponseEntity<Likes> like(@PathVariable UUID id, Principal viewer, @RequestBody LikeRequest body) {
        return ok(new Likes(rooms.like(id.toString(), viewer.getName(), body.count())));
    }

    @PostMapping("/internal/live-media/auth")
    ResponseEntity<MediaAuthorization> authorize(@RequestParam(required = false) String key, @RequestBody MediaAccess body) {
        if (!gateway.trusted(key) || !"webrtc".equals(body.protocol()) || body.path() == null
                || !body.path().matches("[rb]-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
                || body.query() == null || !body.query().matches("ticket=[A-Za-z0-9._-]{1,210}") || body.id() == null) {
            throw LiveRooms.denied();
        }
        return ok(new MediaAuthorization(rooms.authorize(body.path(), body.action(), body.query().substring(7), body.id())));
    }

    private static String id(Principal viewer) { return viewer == null ? null : viewer.getName(); }
    private static <T> ResponseEntity<T> ok(T body) { return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(body); }

    record Capabilities(boolean media, boolean recording, boolean hlsFallback, long maxDurationMinutes, long maxReplaySeconds) {}
    record Stats(String status, boolean publishing, int viewerCount, long likeCount, String endReason, boolean allowComments) {}
    record Settings(Boolean allowComments) {}
    record LikeRequest(int count) {}
    record Likes(long likeCount) {}
    record MediaAccess(String action, String path, String protocol, UUID id, String query) {}
    record MediaAuthorization(Instant expireAt) {}
}
