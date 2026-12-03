package dev.mediaflow.api.auth;

import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.oauth2.server.resource.authentication.BearerTokenAuthentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;

@RestController
class AuthController {
    private final AccountService accounts;
    private final AccountProfiles profiles;

    AuthController(AccountService accounts, AccountProfiles profiles) {
        this.accounts = accounts;
        this.profiles = profiles;
    }

    @PostMapping("/api/v1/auth/login")
    ResponseEntity<AccountService.Login> login(@RequestBody Credentials credentials) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(accounts.login(credentials.username(), credentials.password()));
    }

    @PostMapping("/api/v1/auth/register")
    ResponseEntity<AccountService.Login> register(@RequestBody Registration registration) {
        return ResponseEntity.status(201).cacheControl(CacheControl.noStore())
                .body(accounts.register(registration.username(), registration.password(), registration.displayName()));
    }

    @PostMapping("/api/v1/auth/reactivate-account")
    ResponseEntity<AccountService.Login> reactivate(@RequestBody Credentials credentials) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(accounts.reactivate(credentials.username(), credentials.password()));
    }

    @DeleteMapping("/api/v1/auth/session")
    ResponseEntity<Void> logout(BearerTokenAuthentication session) {
        accounts.logout(session.getToken().getTokenValue());
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    @GetMapping("/api/v1/me/profile")
    ResponseEntity<AccountProfiles.Profile> profile(Principal account) {
        return profileResponse(profiles.get(account.getName()));
    }

    @PutMapping("/api/v1/me/profile")
    ResponseEntity<AccountProfiles.Profile> update(Principal account, @RequestBody AccountProfiles.Draft draft) {
        return profileResponse(profiles.update(account.getName(), draft));
    }

    @PutMapping("/api/v1/me/privacy")
    ResponseEntity<AccountProfiles.Profile> privacy(Principal account, @RequestBody Privacy body) {
        return profileResponse(profiles.privacy(account.getName(), body.privateAccount()));
    }

    @PutMapping("/api/v1/me/password")
    ResponseEntity<Void> password(Principal account, @RequestBody Password body) {
        accounts.changePassword(account.getName(), body.currentPassword(), body.newPassword());
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    @GetMapping("/api/v1/public/accounts/{id}/avatars/{revision}")
    ResponseEntity<byte[]> avatar(@PathVariable String id, @PathVariable String revision) {
        return ResponseEntity.ok().contentType(MediaType.IMAGE_JPEG).cacheControl(CacheControl.noStore())
                .body(profiles.avatar(id, revision));
    }

    private static ResponseEntity<AccountProfiles.Profile> profileResponse(AccountProfiles.Profile value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }

    record Credentials(String username, String password) {}
    record Registration(String username, String password, String displayName) {}
    record Privacy(Boolean privateAccount) {}
    record Password(String currentPassword, String newPassword) {}
}
