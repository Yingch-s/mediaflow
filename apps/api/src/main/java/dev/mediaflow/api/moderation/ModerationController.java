package dev.mediaflow.api.moderation;

import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;
import java.util.UUID;

@RestController
class ModerationController {
    private final ModerationService moderation;

    ModerationController(ModerationService moderation) {
        this.moderation = moderation;
    }

    @GetMapping("/api/v1/admin/dashboard")
    ResponseEntity<ModerationService.Dashboard> dashboard() {
        return ok(moderation.dashboard());
    }

    @PostMapping("/api/v1/feed/{id}/reports")
    ResponseEntity<ModerationService.Receipt> report(Principal reporter, @PathVariable UUID id, @RequestBody Submission input) {
        return ResponseEntity.status(HttpStatus.ACCEPTED).cacheControl(CacheControl.noStore())
                .body(moderation.submit(reporter.getName(), id.toString(), input.reason()));
    }

    @GetMapping("/api/v1/admin/moderation/reports")
    ResponseEntity<ModerationService.Page<ModerationService.Report>> reports(
            @RequestParam(defaultValue = "OPEN") String state, @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        return ok(moderation.reports(state, page, size));
    }

    @PostMapping("/api/v1/admin/moderation/reports/{id}/resolution")
    ResponseEntity<ModerationService.Report> resolve(Principal admin, @PathVariable UUID id, @RequestBody Decision input) {
        return ok(moderation.resolve(admin.getName(), id.toString(), input.action(), input.note()));
    }

    @GetMapping("/api/v1/admin/moderation/actions")
    ResponseEntity<ModerationService.Page<ModerationService.Audit>> actions(
            @RequestParam(required = false) String targetType, @RequestParam(required = false) UUID targetId,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "20") int size) {
        return ok(moderation.actions(targetType, targetId == null ? null : targetId.toString(), page, size));
    }

    @GetMapping("/api/v1/admin/posts")
    ResponseEntity<ModerationService.Page<ModerationService.Work>> works(
            @RequestParam(defaultValue = "") String query, @RequestParam(defaultValue = "ALL") String status,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "20") int size) {
        return ok(moderation.works(query, status, page, size));
    }

    @GetMapping("/api/v1/admin/posts/{id}")
    ResponseEntity<ModerationService.Work> work(@PathVariable UUID id) {
        return ok(moderation.work(id.toString()));
    }

    @PostMapping("/api/v1/admin/posts/{id}/moderation")
    ResponseEntity<ModerationService.Work> actOnWork(Principal admin, @PathVariable UUID id,
                                                     @RequestBody ModerationService.Command input) {
        return ok(moderation.actOnWork(admin.getName(), id.toString(), input));
    }

    @GetMapping("/api/v1/admin/users")
    ResponseEntity<ModerationService.Page<ModerationService.Account>> accounts(
            @RequestParam(defaultValue = "") String query, @RequestParam(defaultValue = "ALL") String status,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "20") int size) {
        return ok(moderation.accounts(query, status, page, size));
    }

    @PostMapping("/api/v1/admin/users/{id}/moderation")
    ResponseEntity<ModerationService.Account> actOnAccount(Principal admin, @PathVariable UUID id,
                                                           @RequestBody ModerationService.Command input) {
        return ok(moderation.actOnAccount(admin.getName(), id.toString(), input));
    }

    private static <T> ResponseEntity<T> ok(T value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }

    record Submission(String reason) {}
    record Decision(String action, String note) {}
}
