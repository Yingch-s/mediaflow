package dev.mediaflow.worker.transcode;

import dev.mediaflow.contracts.media.MediaEvents;
import org.apache.kafka.common.TopicPartition;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.DeadLetterPublishingRecoverer;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.stereotype.Component;
import org.springframework.util.backoff.FixedBackOff;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Comparator;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

@Component
@ConditionalOnProperty(name = "mediaflow.transcode.enabled", havingValue = "true")
class TranscodeWorker {
    private static final Logger log = LoggerFactory.getLogger(TranscodeWorker.class);
    private final MediaFiles files;
    private final Ffmpeg ffmpeg;
    private final JsonMapper json;
    private final KafkaTemplate<String, String> kafka;

    TranscodeWorker(MediaFiles files, Ffmpeg ffmpeg, JsonMapper json, KafkaTemplate<String, String> kafka) {
        this.files = files;
        this.ffmpeg = ffmpeg;
        this.json = json;
        this.kafka = kafka;
    }

    @Bean
    static DefaultErrorHandler transcodeErrorHandler(KafkaTemplate<String, String> kafka) {
        var deadLetter = new DeadLetterPublishingRecoverer(kafka,
                (record, failure) -> new TopicPartition(MediaEvents.DEAD_LETTER_TOPIC, -1));
        deadLetter.setFailIfSendResultIsError(true);
        var handler = new DefaultErrorHandler(deadLetter, new FixedBackOff(2000, FixedBackOff.UNLIMITED_ATTEMPTS));
        handler.addNotRetryableExceptions(IllegalArgumentException.class);
        return handler;
    }

    @KafkaListener(topics = MediaEvents.REQUEST_TOPIC, groupId = "mediaflow-worker-v1")
    void process(String message) throws IOException, InterruptedException, ExecutionException, TimeoutException {
        MediaEvents.Request event;
        try {
            event = json.readValue(message, MediaEvents.Request.class);
        } catch (JacksonException failure) {
            throw new IllegalArgumentException("Malformed transcode request.", failure);
        }
        validate(event);
        String root = event.payload().videoId() + "/" + event.eventId() + "/";
        String marker = "processing/" + root + "result.json";
        var result = files.readResult(marker);
        if (result == null) {
            result = files.saveResult(marker, transcode(event, "renditions/" + root + UUID.randomUUID() + "/"));
        }
        send(result);
    }

    private MediaEvents.Update transcode(MediaEvents.Request event, String prefix)
            throws IOException, InterruptedException, ExecutionException, TimeoutException {
        send(update(event, MediaEvents.Status.PROCESSING, 5, null, null));
        Path workspace = Files.createTempDirectory("mediaflow-encode-");
        try {
            files.download(event.payload(), workspace.resolve("source.mp4"));
            ffmpeg.validate(workspace);
            send(update(event, MediaEvents.Status.PROCESSING, 15, null, null));
            ffmpeg.encode(workspace, "low", 480, "25", "720k", "1440k");
            send(update(event, MediaEvents.Status.PROCESSING, 50, null, null));
            ffmpeg.encode(workspace, "high", 960, "21", "2200k", "4400k");
            ffmpeg.cover(workspace);
            send(update(event, MediaEvents.Status.PROCESSING, 85, null, null));
            uploadVariant(workspace, prefix, "low");
            uploadVariant(workspace, prefix, "high");
            files.upload(prefix + "cover.jpg", workspace.resolve("cover.jpg"));
            return update(event, MediaEvents.Status.READY, 100, prefix, null);
        } catch (TranscodeFailure failure) {
            log.info("Media job {} failed with {}", event.eventId(), failure.getMessage());
            return update(event, MediaEvents.Status.FAILED, 0, null, failure.getMessage());
        } finally {
            try (var paths = Files.walk(workspace)) {
                for (var path : paths.sorted(Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
            } catch (IOException failure) {
                log.warn("Could not remove temporary workspace for media job {}", event.eventId());
            }
        }
    }

    private void uploadVariant(Path workspace, String prefix, String level) throws IOException {
        Path directory = workspace.resolve(level);
        try (var paths = Files.list(directory)) {
            var segments = paths.filter(path -> path.getFileName().toString().matches("segment-[0-9]{5}\\.ts")).sorted().toList();
            if (segments.isEmpty()) throw new TranscodeFailure("transcode_failed");
            for (var file : segments) files.upload(prefix + level + "/" + file.getFileName(), file);
        }
        files.upload(prefix + level + "/index.m3u8", directory.resolve("index.m3u8"));
    }

    private void send(MediaEvents.Update result) throws ExecutionException, InterruptedException, TimeoutException {
        kafka.send(MediaEvents.UPDATE_TOPIC, result.payload().videoId().toString(), json.writeValueAsString(result))
                .get(8, TimeUnit.SECONDS);
    }

    private static MediaEvents.Update update(MediaEvents.Request source, MediaEvents.Status status,
                                             int progress, String prefix, String error) {
        return MediaEvents.Update.create(
                new MediaEvents.State(source.eventId(), source.payload().videoId(), status, progress, prefix, error),
                Instant.now());
    }

    private static void validate(MediaEvents.Request event) {
        if (event == null || event.schemaVersion() != MediaEvents.VERSION || event.eventId() == null
                || event.occurredAt() == null || !MediaEvents.REQUESTED.equals(event.eventType()) || event.payload() == null
                || event.payload().videoId() == null || event.payload().sourceVersion() == null
                || event.payload().sourceVersion().isBlank() || event.payload().sourceKey() == null
                || !event.payload().sourceKey().startsWith("sources/" + event.payload().videoId() + "/")) {
            throw new IllegalArgumentException("Invalid transcode request.");
        }
    }
}
