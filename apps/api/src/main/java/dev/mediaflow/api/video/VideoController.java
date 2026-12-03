package dev.mediaflow.api.video;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.net.URI;
import java.security.Principal;
import java.util.List;

@RestController
@RequestMapping("/api/v1/videos")
class VideoController {
    private final VideoCatalog videos;

    VideoController(VideoCatalog videos) {
        this.videos = videos;
    }

    @PostMapping
    ResponseEntity<VideoCatalog.Video> create(Principal user, @RequestHeader("Idempotency-Key") String key,
                                               @RequestBody Registration input) {
        var video = videos.register(user.getName(), key, input.title(), input.tags());
        return ResponseEntity.created(URI.create("/api/v1/videos/" + video.videoId())).body(video);
    }

    @GetMapping("/{id}")
    VideoCatalog.Video get(Principal user, @PathVariable String id) {
        return videos.find(user.getName(), id);
    }

    @GetMapping
    VideoCatalog.VideoPage list(Principal user, @RequestParam(defaultValue = "20") String limit,
                                @RequestParam(required = false) String cursor) {
        return videos.list(user.getName(), VideoCursor.pageSize(limit), cursor);
    }

    @GetMapping("/overview")
    ResponseEntity<VideoCatalog.StudioOverview> overview(Principal user) {
        return noStore(videos.overview(user.getName()));
    }

    @GetMapping("/{id}/metadata")
    ResponseEntity<VideoCatalog.EditorVideo> editor(Principal user, @PathVariable String id) {
        return noStore(videos.editor(user.getName(), id));
    }

    @PutMapping("/{id}/metadata")
    ResponseEntity<VideoCatalog.EditorVideo> edit(Principal user, @PathVariable String id, @RequestBody Metadata input) {
        return noStore(videos.edit(user.getName(), id, input.revision(), input.title(), input.description(), input.tags()));
    }

    private static <T> ResponseEntity<T> noStore(T value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }

    record Registration(String title, List<String> tags) {}
    record Metadata(Long revision, String title, String description, List<String> tags) {}
}
