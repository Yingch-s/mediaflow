package dev.mediaflow.worker.transcode;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.UUID;
import java.util.concurrent.Semaphore;

@RestController
@ConditionalOnProperty(name = "mediaflow.transcode.enabled", havingValue = "true")
class LiveRecording {
    private static final long MAX_INPUT = 350L * 1024 * 1024;
    private final MediaFiles files;
    private final Ffmpeg ffmpeg;
    private final JsonMapper json;
    private final URI playback;
    private final byte[] key;
    private final Semaphore slot = new Semaphore(1);
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

    LiveRecording(MediaFiles files, Ffmpeg ffmpeg, JsonMapper json, @Value("${mediaflow.live.playback}") URI playback,
                  @Value("${mediaflow.live.key}") String key) {
        this.files = files;
        this.ffmpeg = ffmpeg;
        this.json = json;
        this.playback = playback;
        this.key = key.getBytes(StandardCharsets.UTF_8);
    }

    @PostMapping("/internal/live-media/archive")
    ResponseEntity<MediaFiles.Recording> archive(@RequestHeader(value = "X-MediaFlow-Live-Key", required = false) String supplied,
                                                @RequestBody Archive input) throws IOException, InterruptedException {
        if (key.length < 32 || supplied == null || !MessageDigest.isEqual(key, supplied.getBytes(StandardCharsets.UTF_8))) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        if (input.room() == null || input.replay() == null || input.from() == null || input.until() == null
                || !input.until().isAfter(input.from()) || Duration.between(input.from(), input.until()).toMinutes() > 5) {
            return ResponseEntity.badRequest().build();
        }
        String object = "sources/" + input.replay() + "/live.mp4";
        var existing = files.recording(object);
        if (existing != null) return ResponseEntity.ok(existing);
        if (!slot.tryAcquire()) return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).build();
        try {
            return record(object, input);
        } catch (TranscodeFailure unreadable) {
            return ResponseEntity.unprocessableContent().build();
        } finally {
            slot.release();
        }
    }

    private ResponseEntity<MediaFiles.Recording> record(String object, Archive input) throws IOException, InterruptedException {
        String remote = "path=r-" + input.room();
        var spans = http.send(request("/list?" + remote + "&start=" + encode(input.from()) + "&end=" + encode(input.until())),
                HttpResponse.BodyHandlers.ofString());
        if (spans.statusCode() == 404) return ResponseEntity.notFound().build();
        if (spans.statusCode() != 200) throw new IOException("The live recording list could not be retrieved.");
        var list = json.readTree(spans.body());
        if (!list.isArray() || list.isEmpty()) return ResponseEntity.notFound().build();
        Path workspace = Files.createTempDirectory("mediaflow-live-");
        try {
            long remaining = MAX_INPUT;
            double remainingDuration = 298;
            var normalized = new ArrayList<String>();
            for (var span : list) {
                if (remainingDuration <= 0 || normalized.size() >= 24) break;
                Instant start = Instant.parse(span.path("start").asText());
                double seconds = Math.min(remainingDuration, span.path("duration").asDouble(0));
                if (!(seconds > 0)) continue;
                int index = normalized.size();
                String raw = "part-" + index + ".mp4";
                String part = "normalized-" + index + ".mp4";
                var response = http.send(request("/get?" + remote + "&start=" + encode(start) + "&duration=" + seconds),
                        HttpResponse.BodyHandlers.ofInputStream());
                try (var body = response.body()) {
                    if (response.statusCode() != 200) throw new IOException("The live recording part could not be retrieved.");
                    remaining -= copy(body, workspace.resolve(raw), remaining);
                }
                ffmpeg.normalizeLive(workspace, raw, part);
                Files.delete(workspace.resolve(raw));
                normalized.add(part);
                remainingDuration -= seconds;
            }
            if (normalized.isEmpty()) return ResponseEntity.notFound().build();
            double seconds = ffmpeg.joinLive(workspace, normalized);
            return ResponseEntity.ok(files.saveRecording(object, workspace.resolve("source.mp4"), seconds));
        } finally {
            try (var paths = Files.walk(workspace)) {
                for (Path path : paths.sorted(Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
            }
        }
    }

    private static long copy(InputStream input, Path to, long limit) throws IOException {
        try (var output = Files.newOutputStream(to)) {
            byte[] bytes = new byte[65536];
            long copied = 0;
            for (int count; (count = input.read(bytes)) != -1;) {
                copied += count;
                if (copied > limit) throw new TranscodeFailure("media_limit");
                output.write(bytes, 0, count);
            }
            return copied;
        }
    }

    private HttpRequest request(String path) {
        return HttpRequest.newBuilder(playback.resolve(path)).timeout(Duration.ofSeconds(45)).GET().build();
    }

    private static String encode(Instant value) { return URLEncoder.encode(value.toString(), StandardCharsets.UTF_8); }

    record Archive(UUID room, UUID replay, Instant from, Instant until) {}
}
