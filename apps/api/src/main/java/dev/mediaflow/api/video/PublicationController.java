package dev.mediaflow.api.video;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.media.MediaPlayback;
import com.fasterxml.jackson.annotation.JsonInclude;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;

import java.security.Principal;
import java.time.Instant;

@RestController
class PublicationController {
    private final PublicationService publications;
    private final MediaPlayback media;

    PublicationController(PublicationService publications, MediaPlayback media) {
        this.publications = publications;
        this.media = media;
    }

    @PutMapping("/api/v1/videos/{videoId}/publication")
    PublicationService.Publication publish(Principal user, @PathVariable String videoId) {
        return publications.setPublished(user.getName(), videoId, true);
    }

    @DeleteMapping("/api/v1/videos/{videoId}/publication")
    PublicationService.Publication unpublish(Principal user, @PathVariable String videoId) {
        return publications.setPublished(user.getName(), videoId, false);
    }

    @GetMapping("/api/v1/videos/{videoId}/preview")
    ResponseEntity<Playback> preview(Principal user, @PathVariable String videoId) {
        var source = publications.preview(videoId, user.getName());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(new Playback(source.playbackUrl(), source.expiresAt(), null));
    }

    @GetMapping("/api/v1/feed")
    ResponseEntity<PublicationService.FeedPage> feed(@RequestParam(defaultValue = "20") String limit,
                                                     @RequestParam(required = false) String cursor,
                                                     @RequestParam(required = false) String startAt, Principal viewer) {
        if (cursor != null && startAt != null) throw ApiFailure.invalid("Choose either a cursor or a starting video.");
        int size = VideoCursor.pageSize(limit);
        var page = startAt == null ? publications.feed(size, cursor) : publications.feedStartingAt(size, startAt, viewerId(viewer));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(page);
    }

    @GetMapping("/api/v1/feed/{videoId}")
    ResponseEntity<PublicationService.FeedVideo> video(@PathVariable String videoId, Principal viewer) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(publications.publicVideo(videoId, viewerId(viewer)));
    }

    @GetMapping("/api/v1/me/bookmarks")
    ResponseEntity<PublicationService.BookmarkPage> bookmarks(Principal viewer, @RequestParam(defaultValue = "20") String limit,
                                                              @RequestParam(required = false) String cursor) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(publications.bookmarks(viewer.getName(), VideoCursor.pageSize(limit), cursor));
    }

    @GetMapping("/api/v1/feed/{videoId}/playback")
    ResponseEntity<Playback> playback(@PathVariable String videoId, @RequestParam(required = false) String format, Principal viewer) {
        if ("hls".equals(format) && media.publicAssets(videoId).isPresent()) {
            String base = ServletUriComponentsBuilder.fromCurrentContextPath()
                    .path("/api/v1/feed/{videoId}/hls/").buildAndExpand(videoId).toUriString();
            return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                    .body(new Playback(base + "master.m3u8", null, base + "cover.jpg"));
        }
        var source = publications.playback(videoId, viewerId(viewer));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(new Playback(source.playbackUrl(), source.expiresAt(), null));
    }

    private static String viewerId(Principal viewer) {
        return viewer == null ? null : viewer.getName();
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Playback(String playbackUrl, Instant expiresAt, String posterUrl) {}
}
