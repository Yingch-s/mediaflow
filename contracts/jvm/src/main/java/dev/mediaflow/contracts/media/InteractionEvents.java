package dev.mediaflow.contracts.media;

import java.time.Instant;
import java.util.UUID;

public final class InteractionEvents {
    public static final String TYPE = "video.interactions.changed";
    public static final String TOPIC = TYPE + ".v1";
    public static final String INVALID_TOPIC = "video.interactions.invalid.v1";
    public static final int VERSION = 1;

    private InteractionEvents() {}

    public record Changed(UUID eventId, String eventType, int schemaVersion, Instant occurredAt, Payload payload) {
        public static Changed create(UUID eventId, UUID videoId, Instant createdAt) {
            return new Changed(eventId, TYPE, VERSION, createdAt, new Payload(videoId));
        }
    }

    public record Payload(UUID videoId) {}
}
