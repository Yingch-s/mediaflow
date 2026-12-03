package dev.mediaflow.api.comment;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;
import java.time.Instant;

@RestController
@RequestMapping("/api/v1/studio/comments")
class StudioCommentController {
    private final StudioComments inbox;
    private final CommentService comments;

    StudioCommentController(StudioComments inbox, CommentService comments) {
        this.inbox = inbox;
        this.comments = comments;
    }

    @GetMapping
    ResponseEntity<StudioComments.Page> list(Principal user, @RequestParam(required = false) String videoId,
            @RequestParam(required = false) String thread, @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "all") String postedBy, @RequestParam(defaultValue = "all") String replyStatus,
            @RequestParam(defaultValue = "") String followerBands, @RequestParam(required = false) Instant from,
            @RequestParam(required = false) Instant until, @RequestParam(defaultValue = "latest") String sort,
            @RequestParam(required = false) String cursor, @RequestParam(defaultValue = "20") int limit) {
        return ok(inbox.list(user.getName(), new StudioComments.Filter(videoId, thread, query, postedBy, replyStatus,
                followerBands, from, until, sort, cursor, limit)));
    }

    @PostMapping("/{videoId}")
    ResponseEntity<CommentService.Created> reply(Principal user, @PathVariable String videoId,
            @RequestHeader("Idempotency-Key") String key, @RequestBody CommentController.Draft draft) {
        return ResponseEntity.status(201).cacheControl(CacheControl.noStore())
                .body(comments.studioReply(user.getName(), videoId, key, draft.content(), draft.parentId()));
    }

    @DeleteMapping("/{videoId}/{commentId}")
    ResponseEntity<CommentService.Count> remove(Principal user, @PathVariable String videoId, @PathVariable String commentId) {
        return ok(comments.studioDelete(user.getName(), videoId, commentId));
    }

    @PutMapping("/{videoId}/{commentId}/heart")
    ResponseEntity<CommentService.Heart> heart(Principal user, @PathVariable String videoId, @PathVariable String commentId) {
        return ok(comments.studioHeart(user.getName(), videoId, commentId, true));
    }

    @DeleteMapping("/{videoId}/{commentId}/heart")
    ResponseEntity<CommentService.Heart> unheart(Principal user, @PathVariable String videoId, @PathVariable String commentId) {
        return ok(comments.studioHeart(user.getName(), videoId, commentId, false));
    }

    private static <T> ResponseEntity<T> ok(T value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }
}
