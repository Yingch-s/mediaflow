package dev.mediaflow.api.moderation;

import org.springframework.http.CacheControl;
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
class AccountAppealController {
    private final AccountAppeals appeals;

    AccountAppealController(AccountAppeals appeals) { this.appeals = appeals; }

    @PostMapping("/api/v1/auth/account-appeals")
    ResponseEntity<AccountAppeals.Receipt> submit(@RequestBody Submission input) {
        return ResponseEntity.accepted().cacheControl(CacheControl.noStore())
                .body(appeals.submit(input.username(), input.password(), input.explanation()));
    }

    @PostMapping("/api/v1/auth/account-appeals/status")
    ResponseEntity<AccountAppeals.Receipt> status(@RequestBody Submission input) {
        return ok(appeals.status(input.username(), input.password()));
    }

    @GetMapping("/api/v1/admin/ban-appeals")
    ResponseEntity<ModerationService.Page<AccountAppeals.Appeal>> list(@RequestParam(defaultValue = "OPEN") String state,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "20") int size) {
        return ok(appeals.list(state, page, size));
    }

    @PostMapping("/api/v1/admin/ban-appeals/{id}/decision")
    ResponseEntity<AccountAppeals.Appeal> decide(Principal admin, @PathVariable UUID id, @RequestBody Decision input) {
        return ok(appeals.decide(admin.getName(), id.toString(), input.state(), input.note()));
    }

    private static <T> ResponseEntity<T> ok(T value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }

    record Submission(String username, String password, String explanation) {}
    record Decision(String state, String note) {}
}
