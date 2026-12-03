package dev.mediaflow.api.auth;

import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;
import java.util.Map;

@RestController
class AccountDataController {
    private final AccountLifecycle lifecycle;
    private final AccountExport export;

    AccountDataController(AccountLifecycle lifecycle, AccountExport export) {
        this.lifecycle = lifecycle;
        this.export = export;
    }

    @GetMapping("/api/v1/me/data-export")
    ResponseEntity<Map<String,Object>> export(Principal owner) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.APPLICATION_JSON)
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment().filename("mediaflow-account.json").build().toString())
                .body(export.forOwner(owner.getName()));
    }

    @PostMapping("/api/v1/me/deactivation")
    ResponseEntity<Void> deactivate(Principal owner, @RequestBody Confirmation input) {
        lifecycle.deactivate(owner.getName(), input.password());
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    @DeleteMapping("/api/v1/me/account")
    ResponseEntity<Void> delete(Principal owner, @RequestBody Confirmation input) {
        lifecycle.delete(owner.getName(), input.password(), input.confirmation());
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    record Confirmation(String password, String confirmation) {}
}
