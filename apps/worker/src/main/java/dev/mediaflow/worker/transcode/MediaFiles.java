package dev.mediaflow.worker.transcode;

import dev.mediaflow.contracts.media.MediaEvents;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.core.sync.ResponseTransformer;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.S3Exception;
import tools.jackson.databind.json.JsonMapper;

import java.net.URI;
import java.nio.file.Path;
import java.time.Duration;

@Component
@ConditionalOnProperty(name = "mediaflow.transcode.enabled", havingValue = "true")
class MediaFiles implements AutoCloseable {
    private final S3Client storage;
    private final String bucket;
    private final JsonMapper json;

    MediaFiles(@Value("${mediaflow.storage.endpoint}") URI endpoint,
               @Value("${mediaflow.storage.access-key}") String accessKey,
               @Value("${mediaflow.storage.secret-key}") String secretKey,
               @Value("${mediaflow.storage.bucket}") String bucket, JsonMapper json) {
        this.storage = S3Client.builder().region(Region.US_EAST_1).forcePathStyle(true).endpointOverride(endpoint)
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create(accessKey, secretKey)))
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .overrideConfiguration(config -> config.apiCallTimeout(Duration.ofSeconds(90))
                        .apiCallAttemptTimeout(Duration.ofSeconds(40)))
                .build();
        this.bucket = bucket;
        this.json = json;
    }

    void download(MediaEvents.Source source, Path destination) {
        try {
            storage.getObject(req -> req.bucket(bucket).key(source.sourceKey()).versionId(source.sourceVersion()),
                    ResponseTransformer.toFile(destination));
        } catch (S3Exception failure) {
            if (failure.statusCode() == 404) throw new TranscodeFailure("source_missing");
            throw failure;
        }
    }

    void upload(String key, Path file) {
        String name = file.getFileName().toString();
        String type = name.endsWith(".m3u8") ? "application/vnd.apple.mpegurl"
                : name.endsWith(".ts") ? "video/mp2t" : "image/jpeg";
        storage.putObject(req -> req.bucket(bucket).key(key).contentType(type).ifNoneMatch("*"), RequestBody.fromFile(file));
    }

    Recording recording(String key) {
        try {
            var head = storage.headObject(req -> req.bucket(bucket).key(key));
            String duration = head.metadata().get("duration-seconds");
            if (head.versionId() == null || duration == null) throw new IllegalStateException("Recording metadata is missing.");
            return new Recording(head.versionId(), Double.parseDouble(duration));
        } catch (S3Exception failure) {
            if (failure.statusCode() == 404) return null;
            throw failure;
        }
    }

    Recording saveRecording(String key, Path file, double seconds) {
        try {
            var put = storage.putObject(req -> req.bucket(bucket).key(key).contentType("video/mp4").ifNoneMatch("*")
                    .metadata(java.util.Map.of("duration-seconds", Double.toString(seconds))), RequestBody.fromFile(file));
            return new Recording(put.versionId(), seconds);
        } catch (S3Exception failure) {
            if (failure.statusCode() != 412) throw failure;
            var previous = recording(key);
            if (previous == null) throw failure;
            return previous;
        }
    }

    record Recording(String version, double seconds) {}

    MediaEvents.Update readResult(String key) {
        try {
            String body = storage.getObjectAsBytes(req -> req.bucket(bucket).key(key)).asUtf8String();
            return json.readValue(body, MediaEvents.Update.class);
        } catch (S3Exception failure) {
            if (failure.statusCode() == 404) return null;
            throw failure;
        }
    }

    MediaEvents.Update saveResult(String key, MediaEvents.Update result) {
        try {
            storage.putObject(req -> req.bucket(bucket).key(key).contentType("application/json").ifNoneMatch("*"),
                    RequestBody.fromString(json.writeValueAsString(result)));
            return result;
        } catch (S3Exception failure) {
            if (failure.statusCode() != 412) throw failure;
            MediaEvents.Update existing = readResult(key);
            if (existing == null) throw failure;
            return existing;
        }
    }

    @Override
    public void close() {
        storage.close();
    }
}
