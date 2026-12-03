package dev.mediaflow.api.social;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.security.Principal;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/notifications")
class NotificationController {
    private final Notifications notifications;

    NotificationController(Notifications notifications) { this.notifications = notifications; }

    @GetMapping
    ResponseEntity<Notifications.Page> list(Principal viewer, @RequestParam(defaultValue = "all") String filter,
            @RequestParam(required = false) Long cursor, @RequestParam(defaultValue = "20") int size) {
        if (size < 1 || size > 50 || (cursor != null && cursor < 1)) throw ApiFailure.invalid("Invalid notification page.");
        return response(notifications.activity(viewer.getName(), filter, cursor, size));
    }

    @GetMapping("/system")
    ResponseEntity<Map<String, List<Notifications.SystemItem>>> system(Principal viewer) {
        return response(Map.of("items", notifications.system(viewer.getName())));
    }

    @GetMapping("/unread-count")
    ResponseEntity<Map<String, Long>> unread(Principal viewer) {
        return response(Map.of("count", notifications.unread(viewer.getName())));
    }

    @PostMapping("/{id}/read")
    ResponseEntity<Void> read(Principal viewer, @PathVariable long id) {
        notifications.read(viewer.getName(), List.of(id));
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/read")
    ResponseEntity<Void> readMany(Principal viewer, @RequestBody Selection selection) {
        notifications.read(viewer.getName(), selection.ids());
        return ResponseEntity.noContent().build();
    }

    private static <T> ResponseEntity<T> response(T value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }

    record Selection(List<Long> ids) {}
}
