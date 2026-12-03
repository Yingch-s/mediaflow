package dev.mediaflow.api.video;

import dev.mediaflow.api.upload.ObjectStorage;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

import java.net.URI;
import java.security.Principal;

@RestController
class PhotoController {
    private final PhotoPosts posts;

    PhotoController(PhotoPosts posts) {
        this.posts = posts;
    }

    @PostMapping("/api/v1/photos")
    ResponseEntity<PhotoPosts.Draft> register(Principal owner, @RequestHeader("Idempotency-Key") String key,
                                              @RequestBody PhotoPosts.Registration input) {
        var draft = posts.register(owner.getName(), key, input);
        return ResponseEntity.created(URI.create("/api/v1/photos/" + draft.videoId())).cacheControl(CacheControl.noStore()).body(draft);
    }

    @GetMapping("/api/v1/photos/{id}")
    ResponseEntity<PhotoPosts.Draft> draft(Principal owner, @PathVariable String id) {
        return ok(posts.draft(owner.getName(), id));
    }

    @PostMapping("/api/v1/photos/{id}/slots/{position}/upload")
    ResponseEntity<ObjectStorage.PhotoUpload> upload(Principal owner, @PathVariable String id, @PathVariable int position) {
        return ok(posts.sign(owner.getName(), id, position));
    }

    @PostMapping("/api/v1/photos/{id}/complete")
    ResponseEntity<PhotoPosts.Draft> complete(Principal owner, @PathVariable String id) {
        return ok(posts.complete(owner.getName(), id));
    }

    @GetMapping("/api/v1/photos/{id}/preview")
    ResponseEntity<PhotoPosts.Gallery> preview(Principal owner, @PathVariable String id) {
        return ok(posts.ownerGallery(owner.getName(), id));
    }

    @GetMapping("/api/v1/feed/{id}/photos")
    ResponseEntity<PhotoPosts.Gallery> gallery(Principal viewer, @PathVariable String id) {
        return ok(posts.viewerGallery(id, viewer == null ? null : viewer.getName()));
    }

    @GetMapping("/api/v1/feed/{id}/photos/{position}")
    ResponseEntity<Void> image(Principal viewer, @PathVariable String id, @PathVariable int position) {
        var link = posts.viewerImage(id, position, viewer == null ? null : viewer.getName());
        return ResponseEntity.status(307).location(URI.create(link.playbackUrl())).cacheControl(CacheControl.noStore()).build();
    }

    private static <T> ResponseEntity<T> ok(T value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }
}
