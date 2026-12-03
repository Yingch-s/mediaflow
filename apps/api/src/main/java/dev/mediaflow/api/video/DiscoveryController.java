package dev.mediaflow.api.video;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;
import java.util.List;

@RestController
@RequestMapping("/api/v1")
class DiscoveryController {
    private final DiscoveryService discovery;
    private final TrendingVideos trending;

    DiscoveryController(DiscoveryService discovery, TrendingVideos trending) {
        this.discovery = discovery;
        this.trending = trending;
    }

    @GetMapping("/authors/{username}")
    ResponseEntity<DiscoveryService.Author> author(@PathVariable String username, Principal viewer) {
        return uncached(discovery.author(username, viewerId(viewer)));
    }

    @GetMapping("/authors/{username}/videos")
    ResponseEntity<PublicationService.FeedPage> authorVideos(@PathVariable String username, Principal viewer,
            @RequestParam(defaultValue = "20") String limit, @RequestParam(required = false) String cursor) {
        return uncached(discovery.authorVideos(username, viewerId(viewer), VideoCursor.pageSize(limit), cursor));
    }

    @GetMapping("/authors/{username}/followers")
    ResponseEntity<DiscoveryService.AuthorPage> followers(@PathVariable String username, Principal viewer,
            @RequestParam(defaultValue = "20") String limit, @RequestParam(required = false) String cursor) {
        return connections(username, viewer, limit, cursor, true);
    }

    @GetMapping("/authors/{username}/following")
    ResponseEntity<DiscoveryService.AuthorPage> connections(@PathVariable String username, Principal viewer,
            @RequestParam(defaultValue = "20") String limit, @RequestParam(required = false) String cursor) {
        return connections(username, viewer, limit, cursor, false);
    }

    private ResponseEntity<DiscoveryService.AuthorPage> connections(String name, Principal viewer,
            String limit, String cursor, boolean followers) {
        return uncached(discovery.connections(name, viewerId(viewer), followers, VideoCursor.pageSize(limit), cursor));
    }

    @PutMapping("/me/following/{authorId}")
    DiscoveryService.FollowState follow(Principal viewer, @PathVariable String authorId) {
        return discovery.setFollow(viewer.getName(), authorId, true);
    }

    @DeleteMapping("/me/following/{authorId}")
    DiscoveryService.FollowState unfollow(Principal viewer, @PathVariable String authorId) {
        return discovery.setFollow(viewer.getName(), authorId, false);
    }

    @GetMapping("/me/follow-requests")
    ResponseEntity<DiscoveryService.FollowRequestPage> incoming(Principal viewer, @RequestParam(defaultValue = "") String cursor) {
        return uncached(discovery.followRequests(viewer.getName(), cursor));
    }

    @PutMapping("/me/follow-requests/{followerId}")
    ResponseEntity<Void> approve(Principal viewer, @PathVariable String followerId) {
        discovery.decideRequest(viewer.getName(), followerId, true);
        return ResponseEntity.noContent().build();
    }

    @DeleteMapping("/me/follow-requests/{followerId}")
    ResponseEntity<Void> decline(Principal viewer, @PathVariable String followerId) {
        discovery.decideRequest(viewer.getName(), followerId, false);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/feed/following")
    ResponseEntity<PublicationService.FeedPage> following(Principal viewer,
            @RequestParam(defaultValue = "20") String limit, @RequestParam(required = false) String cursor) {
        return uncached(discovery.following(viewer.getName(), VideoCursor.pageSize(limit), cursor));
    }

    @GetMapping("/feed/friends")
    ResponseEntity<PublicationService.FeedPage> friendsFeed(Principal viewer,
            @RequestParam(defaultValue = "20") String limit, @RequestParam(required = false) String cursor) {
        return uncached(discovery.friendsFeed(viewer.getName(), VideoCursor.pageSize(limit), cursor));
    }

    @GetMapping("/me/friends")
    ResponseEntity<DiscoveryService.FollowRequestPage> friends(Principal viewer, @RequestParam(defaultValue = "") String cursor,
                                                               @RequestParam(defaultValue = "20") String limit) {
        int size = VideoCursor.pageSize(limit);
        var rows = discovery.friends(viewer.getName(), cursor, size + 1);
        return uncached(rows.size() > size ? new DiscoveryService.FollowRequestPage(rows.subList(0, size), rows.get(size - 1).id())
                : new DiscoveryService.FollowRequestPage(rows, null));
    }

    @GetMapping("/discovery/creators")
    ResponseEntity<List<DiscoveryService.Author>> suggested(Principal viewer, @RequestParam(defaultValue = "12") String limit) {
        return uncached(discovery.suggestions(viewer.getName(), VideoCursor.pageSize(limit)));
    }

    @GetMapping("/discovery/search")
    ResponseEntity<DiscoveryService.SearchResults> search(Principal viewer, @RequestParam(defaultValue = "") String q,
            @RequestParam(defaultValue = "20") String limit, @RequestParam(required = false) String cursor) {
        return uncached(discovery.search(q, viewerId(viewer), VideoCursor.pageSize(limit), cursor));
    }

    @GetMapping("/discovery/topics")
    ResponseEntity<List<DiscoveryService.Topic>> topics(@RequestParam(defaultValue = "20") String limit) {
        return uncached(discovery.topics(VideoCursor.pageSize(limit), "%"));
    }

    @GetMapping("/discovery/topics/{tag}")
    ResponseEntity<DiscoveryService.TopicPage> topic(@PathVariable String tag,
            @RequestParam(defaultValue = "20") String limit, @RequestParam(required = false) String cursor) {
        return uncached(discovery.topic(tag, VideoCursor.pageSize(limit), cursor));
    }

    @GetMapping("/discovery/trending")
    ResponseEntity<List<PublicationService.FeedVideo>> trending(@RequestParam(defaultValue = "50") String limit) {
        return uncached(trending.list(VideoCursor.pageSize(limit)));
    }

    @GetMapping("/studio/inspiration")
    ResponseEntity<DiscoveryService.Inspiration> inspiration(Principal viewer) {
        return uncached(discovery.inspiration(viewer.getName(), trending.list(24)));
    }

    private static String viewerId(Principal viewer) {
        return viewer == null ? null : viewer.getName();
    }

    private static <T> ResponseEntity<T> uncached(T value) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value);
    }
}
