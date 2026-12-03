package dev.mediaflow.api.media;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;

@RestController
@RequestMapping("/api/v1/feed/{videoId}/hls")
class HlsController {
    private static final MediaType HLS = MediaType.parseMediaType("application/vnd.apple.mpegurl");
    private static final byte[] MASTER = """
            #EXTM3U
            #EXT-X-VERSION:6
            #EXT-X-INDEPENDENT-SEGMENTS
            #EXT-X-STREAM-INF:BANDWIDTH=900000
            low/index.m3u8
            #EXT-X-STREAM-INF:BANDWIDTH=2550000
            high/index.m3u8
            """.getBytes(StandardCharsets.UTF_8);

    private final MediaPlayback playback;

    HlsController(MediaPlayback playback) {
        this.playback = playback;
    }

    @GetMapping("/master.m3u8")
    ResponseEntity<byte[]> master(@PathVariable String videoId) {
        playback.requireAssets(videoId);
        return manifest(MASTER);
    }

    @GetMapping("/{level}/{file}")
    ResponseEntity<?> media(@PathVariable String videoId, @PathVariable String level, @PathVariable String file) {
        if (!level.equals("low") && !level.equals("high")) throw ApiFailure.missing();
        if (file.equals("index.m3u8")) return manifest(playback.playlist(playback.requireAssets(videoId), level));
        if (!file.matches("segment-[0-9]{5}\\.ts")) throw ApiFailure.missing();
        return redirect(videoId, level + "/" + file);
    }

    @GetMapping("/cover.jpg")
    ResponseEntity<Void> cover(@PathVariable String videoId) {
        return redirect(videoId, "cover.jpg");
    }

    private ResponseEntity<Void> redirect(String videoId, String file) {
        return ResponseEntity.status(HttpStatus.TEMPORARY_REDIRECT)
                .location(playback.redirect(playback.requireAssets(videoId), file))
                .cacheControl(CacheControl.noStore()).build();
    }

    private static ResponseEntity<byte[]> manifest(byte[] content) {
        return ResponseEntity.ok().contentType(HLS).cacheControl(CacheControl.noStore()).body(content);
    }
}
