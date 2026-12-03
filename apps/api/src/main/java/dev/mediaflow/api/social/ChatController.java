package dev.mediaflow.api.social;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.security.Principal;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/chat")
class ChatController {
    private final DirectMessages chat;
    private final ChatAttachments attachments;

    ChatController(DirectMessages chat, ChatAttachments attachments) {
        this.chat = chat;
        this.attachments = attachments;
    }

    @PostMapping("/conversations/direct/{peer}")
    ResponseEntity<DirectMessages.Conversation> open(Principal user, @PathVariable String peer) {
        return ok(chat.open(user.getName(), peer));
    }

    @GetMapping("/conversations")
    ResponseEntity<DirectMessages.ConversationPage> inbox(Principal user, @RequestParam(required = false) Long cursor,
                                                        @RequestParam(defaultValue = "50") int limit) {
        validate(limit, cursor, null);
        return ok(chat.inbox(user.getName(), cursor, limit));
    }

    @GetMapping("/unread-count")
    ResponseEntity<Map<String, Long>> unread(Principal user) { return ok(Map.of("count", chat.unread(user.getName()))); }

    @GetMapping("/conversations/{id}")
    ResponseEntity<DirectMessages.Conversation> details(Principal user, @PathVariable long id) {
        return ok(chat.details(user.getName(), id));
    }

    @GetMapping("/conversations/{id}/messages")
    ResponseEntity<DirectMessages.MessagePage> messages(Principal user, @PathVariable long id,
            @RequestParam(required = false) Long before, @RequestParam(required = false) Long after, @RequestParam(defaultValue = "50") int limit) {
        validate(limit, before, after);
        if (before != null && after != null) throw ApiFailure.invalid("Choose one message cursor.");
        return ok(chat.messages(user.getName(), id, before, after, limit));
    }

    @PostMapping("/conversations/{id}/messages")
    ResponseEntity<DirectMessages.Message> send(Principal user, @PathVariable long id, @RequestHeader("Idempotency-Key") String key,
                                               @RequestBody Draft draft) {
        return ResponseEntity.status(201).cacheControl(CacheControl.noStore())
                .body(chat.send(user.getName(), id, key, draft.content(), draft.attachmentId()));
    }

    @PostMapping("/conversations/{id}/attachments")
    ResponseEntity<ChatAttachments.Grant> reserveAttachment(Principal user, @PathVariable long id,
            @RequestHeader("Idempotency-Key") String key, @RequestBody ChatAttachments.Draft draft) {
        return ResponseEntity.status(201).cacheControl(CacheControl.noStore())
                .body(chat.reserveAttachment(user.getName(), id, key, draft));
    }

    @GetMapping("/conversations/{id}/attachments/{attachmentId}")
    ResponseEntity<InputStreamResource> downloadAttachment(Principal user, @PathVariable long id, @PathVariable UUID attachmentId) {
        var download = chat.downloadAttachment(user.getName(), id, attachmentId);
        var file = download.file();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentLength(file.sizeBytes())
                .contentType(MediaType.parseMediaType(file.mediaType()))
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment().filename(file.fileName(), StandardCharsets.UTF_8).build().toString())
                .header("X-Content-Type-Options", "nosniff")
                .body(new InputStreamResource(attachments.open(download)));
    }

    @PostMapping("/conversations/{id}/read")
    ResponseEntity<Void> read(Principal user, @PathVariable long id, @RequestBody(required = false) Seen seen) {
        Long through = seen == null ? null : seen.through();
        if (through != null && through < 0) throw ApiFailure.invalid("Invalid read position.");
        chat.read(user.getName(), id, through);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/conversations/{id}/{action:pin|unpin|mute|unmute}")
    ResponseEntity<DirectMessages.Conversation> preference(Principal user, @PathVariable long id, @PathVariable String action) {
        return ok(chat.preference(user.getName(), id, action, !action.startsWith("un")));
    }

    @PostMapping("/conversations/{id}/{decision:accept|reject}")
    ResponseEntity<Void> decision(Principal user, @PathVariable long id, @PathVariable String decision) {
        chat.decide(user.getName(), id, decision.equals("accept"));
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/conversations/{id}/delete")
    ResponseEntity<Void> delete(Principal user, @PathVariable long id) {
        chat.delete(user.getName(), id);
        return ResponseEntity.noContent().build();
    }

    private static <T> ResponseEntity<T> ok(T value) { return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value); }
    private static void validate(int limit, Long before, Long after) {
        if (limit < 1 || limit > 50 || before != null && before < 1 || after != null && after < 0) throw ApiFailure.invalid("Invalid page.");
    }

    record Draft(String content, UUID attachmentId) {}
    record Seen(Long through) {}
}
