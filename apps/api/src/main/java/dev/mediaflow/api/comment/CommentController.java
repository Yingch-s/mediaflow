package dev.mediaflow.api.comment;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;

@RestController
@RequestMapping("/api/v1/feed/{videoId}/comments")
class CommentController {
    private final CommentService comments;

    CommentController(CommentService comments) {
        this.comments = comments;
    }

    @GetMapping
    ResponseEntity<CommentService.Page> read(Principal viewer, @PathVariable String videoId,
            @RequestParam(required = false) String parentId, @RequestParam(required = false) String cursor,
            @RequestParam(defaultValue = "20") int limit) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(comments.read(viewer == null ? null : viewer.getName(), videoId, parentId, cursor, limit));
    }

    @PostMapping
    ResponseEntity<CommentService.Created> create(Principal owner, @PathVariable String videoId,
            @RequestHeader("Idempotency-Key") String key, @RequestBody Draft draft) {
        return ResponseEntity.status(201).cacheControl(CacheControl.noStore())
                .body(comments.create(owner.getName(), videoId, key, draft.content(), draft.parentId()));
    }

    @DeleteMapping("/{commentId}")
    ResponseEntity<CommentService.Count> delete(Principal owner, @PathVariable String videoId, @PathVariable String commentId) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(comments.delete(owner.getName(), videoId, commentId));
    }

    record Draft(String content, String parentId) {}
}
