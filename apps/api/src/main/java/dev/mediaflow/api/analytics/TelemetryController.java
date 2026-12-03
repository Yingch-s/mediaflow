package dev.mediaflow.api.analytics;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;

@RestController
@RequestMapping("/api/v1/feed/{videoId}/telemetry")
class TelemetryController {
    private final PlaybackTelemetry telemetry;

    TelemetryController(PlaybackTelemetry telemetry) {
        this.telemetry = telemetry;
    }

    @PostMapping("/playback")
    ResponseEntity<Void> playback(@PathVariable String videoId, Principal viewer, @RequestBody PlaybackTelemetry.Sample sample) {
        telemetry.playback(videoId, viewer == null ? null : viewer.getName(), sample);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/share")
    ResponseEntity<Void> share(@PathVariable String videoId, Principal viewer, @RequestBody PlaybackTelemetry.Share sample) {
        telemetry.share(videoId, viewer == null ? null : viewer.getName(), sample);
        return ResponseEntity.noContent().build();
    }
}
