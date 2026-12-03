package dev.mediaflow.contracts.media;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;

public final class MediaEvents {
    public static final String REQUESTED = "media.transcode.requested";
    public static final String UPDATED = "media.transcode.updated";
    public static final String REQUEST_TOPIC = REQUESTED + ".v1";
    public static final String UPDATE_TOPIC = UPDATED + ".v1";
    public static final String DEAD_LETTER_TOPIC = "media.transcode.invalid.v1";
    public static final int VERSION = 1;

    private MediaEvents() {}

    public record Request(UUID eventId, String eventType, int schemaVersion, Instant occurredAt,
                          Source payload) {
        public static Request create(UUID jobId, UUID videoId, String key, String version, Instant queuedAt) {
            return new Request(jobId, REQUESTED, VERSION, queuedAt, new Source(videoId, key, version));
        }
    }

    public record Source(UUID videoId, String sourceKey, String sourceVersion) {}

    public record Update(UUID eventId, String eventType, int schemaVersion, Instant occurredAt,
                         State payload) {
        public static Update create(State state, Instant now) {
            String identity = state.jobId() + ":" + state.status() + ":" + state.progress();
            UUID id = UUID.nameUUIDFromBytes(identity.getBytes(StandardCharsets.UTF_8));
            return new Update(id, UPDATED, VERSION, now, state);
        }
    }

    public enum Status { PROCESSING, READY, FAILED }

    public record State(UUID jobId, UUID videoId, Status status, int progress, String assetPrefix,
                        String errorCode) {}
}
