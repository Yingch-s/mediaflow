package dev.mediaflow.api.live;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Component
class LiveGateway {
    static final long MAX_SECONDS = 300;
    static final Duration TICKET_LIFETIME = Duration.ofSeconds(45);
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    private final JsonMapper json;
    private final Clock clock;
    private final URI control;
    private final URI worker;
    private final String key;

    LiveGateway(JsonMapper json, Clock clock, @Value("${mediaflow.live.control}") URI control,
                @Value("${mediaflow.live.worker}") URI worker, @Value("${mediaflow.live.key}") String key) {
        this.json = json;
        this.clock = clock;
        this.control = control;
        this.worker = worker;
        this.key = key;
    }

    boolean enabled() {
        return key.length() >= 32;
    }

    boolean trusted(String supplied) {
        return enabled() && supplied != null &&
                MessageDigest.isEqual(key.getBytes(StandardCharsets.UTF_8), supplied.getBytes(StandardCharsets.UTF_8));
    }

    static String path(String room, boolean recording) {
        return (recording ? "r-" : "b-") + room;
    }

    static String signal(String path, String operation, String ticket) {
        return "/live-rtc/" + path + "/" + operation + "?ticket=" + ticket;
    }

    String viewerTicket(String path, String viewer, Instant expires) {
        String value = path + "." + (viewer == null ? "-" : viewer) + "." + expires.getEpochSecond();
        return value + "." + Base64.getUrlEncoder().withoutPadding().encodeToString(signature(value));
    }

    Access viewer(String path, String ticket) {
        String[] parts = ticket.split("\\.", -1);
        if (parts.length != 4 || !path.equals(parts[0]) || !enabled()) return null;
        try {
            String value = String.join(".", parts[0], parts[1], parts[2]);
            if (!MessageDigest.isEqual(signature(value), Base64.getUrlDecoder().decode(parts[3]))) return null;
            if (clock.instant().getEpochSecond() >= Long.parseLong(parts[2])) return null;
            return new Access("-".equals(parts[1]) ? null : UUID.fromString(parts[1]).toString());
        } catch (IllegalArgumentException invalid) {
            return null;
        }
    }

    private byte[] signature(String text) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return mac.doFinal(("mediaflow/live/view/v1/" + text).getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException failure) {
            throw new IllegalStateException("Could not sign the live ticket.", failure);
        }
    }

    Map<String, Media> media() {
        var available = new HashMap<String, Media>();
        int page = 0;
        int pages;
        do {
            var response = json.readTree(request(control, "/v3/paths/list?itemsPerPage=100&page=" + page, "GET", null, false,
                    Duration.ofSeconds(4)).body());
            for (var item : response.path("items")) available.put(item.path("name").asText(), media(item));
            pages = response.path("pageCount").asInt(0);
            page++;
        } while (page < pages);
        return available;
    }

    Media media(String path) {
        var response = request(control, "/v3/paths/get/" + path, "GET", null, false, Duration.ofSeconds(3));
        return response.statusCode() == 404 ? Media.offline() : media(json.readTree(response.body()));
    }

    private static Media media(JsonNode row) {
        List<String> readers = new ArrayList<>();
        String publisher = row.path("source").path("id").asText(null);
        if (!"webRTCSession".equals(row.path("source").path("type").asText())) publisher = null;
        for (var reader : row.path("readers")) {
            if ("webRTCSession".equals(reader.path("type").asText())) {
                readers.add(reader.path("id").asText());
            }
        }
        return new Media(row.path("ready").asBoolean(false), publisher, List.copyOf(readers));
    }

    void close(String path) {
        var current = media(path);
        var sessions = new ArrayList<>(current.readers());
        if (current.publisher() != null) sessions.add(current.publisher());
        for (String id : sessions) {
            request(control, "/v3/webrtc/sessions/kick/" + UUID.fromString(id), "POST", null, false, Duration.ofSeconds(3));
        }
    }

    Archived archive(String room, String replay, Instant from, Instant until) {
        String body = json.writeValueAsString(new ArchiveRequest(room, replay, from, until));
        var response = request(worker, "/internal/live-media/archive", "POST", body, true, Duration.ofMinutes(5));
        return response.statusCode() == 404 ? null : json.readValue(response.body(), Archived.class);
    }

    private HttpResponse<String> request(URI address, String path, String method, String body, boolean authenticated,
                                         Duration timeout) {
        var builder = HttpRequest.newBuilder(address.resolve(path)).timeout(timeout)
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
        if (body != null) builder.header("Content-Type", "application/json");
        if (authenticated) builder.header("X-MediaFlow-Live-Key", key);
        try {
            var response = http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 404 || response.statusCode() / 100 == 2) return response;
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        } catch (IOException unavailable) {
            // A failed network attempt leaves the room and archive state available for reconciliation.
        }
        throw unavailable();
    }

    static ApiFailure unavailable() {
        return new ApiFailure(HttpStatus.SERVICE_UNAVAILABLE, "live_unavailable", "The live media service is temporarily unavailable.");
    }

    record Media(boolean ready, String publisher, List<String> readers) {
        static Media offline() { return new Media(false, null, List.of()); }
    }
    record Access(String viewer) {}
    record Archived(String version, double seconds) {}
    record ArchiveRequest(String room, String replay, Instant from, Instant until) {}
}
