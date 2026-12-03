package dev.mediaflow.api.interaction;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;

@RestController
@RequestMapping("/api/v1/feed/{videoId}")
class InteractionController {
    private final InteractionService interactions;

    InteractionController(InteractionService interactions) {
        this.interactions = interactions;
    }

    @GetMapping("/interactions")
    ResponseEntity<InteractionService.State> state(Principal user, @PathVariable String videoId) {
        return response(interactions.state(user.getName(), videoId));
    }

    @PutMapping("/{kind:likes|bookmarks}")
    ResponseEntity<InteractionService.State> enable(Principal user, @PathVariable String videoId,
                                                     @PathVariable String kind) {
        return change(user.getName(), videoId, resolveKind(kind), true);
    }

    @DeleteMapping("/{kind:likes|bookmarks}")
    ResponseEntity<InteractionService.State> disable(Principal user, @PathVariable String videoId,
                                                      @PathVariable String kind) {
        return change(user.getName(), videoId, resolveKind(kind), false);
    }

    private ResponseEntity<InteractionService.State> change(String account, String videoId,
                                                           InteractionService.Kind kind, boolean enabled) {
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                return response(interactions.set(account, videoId, kind, enabled));
            } catch (PessimisticLockingFailureException retryable) {
                if (attempt == 2) throw new ApiFailure(HttpStatus.SERVICE_UNAVAILABLE, "interaction_busy",
                        "The interaction is busy. Retry the request.");
            }
        }
        throw new IllegalStateException("Interaction retry loop did not return.");
    }

    private static InteractionService.Kind resolveKind(String route) {
        return route.equals("likes") ? InteractionService.Kind.LIKE : InteractionService.Kind.BOOKMARK;
    }

    private static ResponseEntity<InteractionService.State> response(InteractionService.State state) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(state);
    }
}
