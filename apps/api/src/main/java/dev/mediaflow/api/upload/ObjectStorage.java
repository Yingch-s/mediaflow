package dev.mediaflow.api.upload;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.BucketVersioningStatus;
import software.amazon.awssdk.services.s3.model.ChecksumAlgorithm;
import software.amazon.awssdk.services.s3.model.CompletedPart;
import software.amazon.awssdk.services.s3.model.ObjectIdentifier;
import software.amazon.awssdk.services.s3.model.Part;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Consumer;

@Component
public class ObjectStorage implements ApplicationRunner {
    private final S3Client s3;
    private final S3Presigner presigner;
    private final String bucket;

    ObjectStorage(S3Client s3, S3Presigner presigner, @Value("${mediaflow.storage.bucket}") String bucket) {
        this.s3 = s3;
        this.presigner = presigner;
        this.bucket = bucket;
    }

    @Override
    public void run(ApplicationArguments args) {
        try {
            s3.headBucket(request -> request.bucket(bucket));
        } catch (S3Exception failure) {
            if (failure.statusCode() != 404) {
                throw failure;
            }
            s3.createBucket(request -> request.bucket(bucket));
        }
        if (s3.getBucketVersioning(request -> request.bucket(bucket)).status() != BucketVersioningStatus.ENABLED) {
            s3.putBucketVersioning(request -> request
                    .bucket(bucket)
                    .versioningConfiguration(config -> config.status(BucketVersioningStatus.ENABLED)));
        }
    }

    void purgeWork(String id) {
        if (!java.util.UUID.fromString(id).toString().equals(id)) throw new IllegalArgumentException("Invalid work ID.");
        String source = "sources/" + id + "/";
        var uploads = s3.listMultipartUploads(r -> r.bucket(bucket).prefix(source));
        while (!uploads.uploads().isEmpty()) {
            for (var upload : uploads.uploads()) abortMultipart(upload.key(), upload.uploadId());
            uploads = s3.listMultipartUploads(r -> r.bucket(bucket).prefix(source));
        }
        purgeVersions(source);
        purgeVersions("photos/" + id + "/");
        purgeVersions("renditions/" + id + "/");
        purgeVersions("processing/" + id + "/");
    }

    private void purgeVersions(String prefix) {
        purgeVersions(prefix, null);
    }

    public void purgeAttachment(String id, String retainedVersion) {
        if (!java.util.UUID.fromString(id).toString().equals(id)) throw new IllegalArgumentException("Invalid attachment ID.");
        purgeVersions("chat-attachments/" + id + "/", retainedVersion);
    }

    private void purgeVersions(String prefix, String retainedVersion) {
        while (true) {
            var listed = s3.listObjectVersions(r -> r.bucket(bucket).prefix(prefix).maxKeys(1000));
            var batch = new ArrayList<ObjectIdentifier>();
            for (var version : listed.versions()) {
                if (!version.versionId().equals(retainedVersion)) {
                    batch.add(ObjectIdentifier.builder().key(version.key()).versionId(version.versionId()).build());
                }
            }
            for (var marker : listed.deleteMarkers()) {
                batch.add(ObjectIdentifier.builder().key(marker.key()).versionId(marker.versionId()).build());
            }
            if (batch.isEmpty()) return;
            var result = s3.deleteObjects(r -> r.bucket(bucket).delete(d -> d.objects(batch).quiet(true)));
            if (!result.errors().isEmpty()) throw new IllegalStateException("One or more media versions could not be removed.");
        }
    }

    SignedUpload sign(String key, String mediaType, Duration duration) {
        var signed = presigner.presignPutObject(request -> request.signatureDuration(duration)
                .putObjectRequest(object -> object.bucket(bucket).key(key).contentType(mediaType)));
        return new SignedUpload(signed.url().toString(), browserHeaders(signed.signedHeaders()));
    }

    public PhotoUpload signPhoto(String key, String mediaType, long size, String checksum, Duration duration) {
        var signed = presigner.presignPutObject(request -> request.signatureDuration(duration)
                .putObjectRequest(object -> object.bucket(bucket).key(key).contentType(mediaType)
                        .contentLength(size).checksumSHA256(checksum)));
        return new PhotoUpload(signed.url().toString(), browserHeaders(signed.signedHeaders()), signed.expiration());
    }

    public String verifyUpload(String key, String mediaType, int size, String checksum, Consumer<byte[]> validateHeader) {
        var object = head(key);
        if (object.size() != size || !mediaType.equals(object.mediaType())) throw attachmentMismatch();
        try {
            var digest = MessageDigest.getInstance("SHA-256");
            try (var stream = new DigestInputStream(openVersion(key, object.version()), digest)) {
                byte[] header = stream.readNBytes(16);
                validateHeader.accept(header);
                long actual = header.length + stream.transferTo(OutputStream.nullOutputStream());
                if (actual != size || !MessageDigest.isEqual(digest.digest(), Base64.getDecoder().decode(checksum))) {
                    throw attachmentMismatch();
                }
            }
            return object.version();
        } catch (IOException | SdkException failure) {
            throw unavailable();
        } catch (NoSuchAlgorithmException failure) {
            throw new IllegalStateException("SHA-256 is required by the Java runtime.", failure);
        }
    }

    public InputStream openVersion(String key, String version) {
        try {
            return s3.getObject(request -> request.bucket(bucket).key(key).versionId(version));
        } catch (S3Exception failure) {
            if (failure.statusCode() == 404) throw ApiFailure.missing();
            throw unavailable();
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    private static ApiFailure attachmentMismatch() {
        return ApiFailure.conflict("attachment_mismatch", "The uploaded attachment does not match the draft.");
    }

    public String confirmPhoto(String key, String mediaType, int size, String checksum,
                               Consumer<byte[]> validate) {
        var object = head(key);
        if (object.size() != size || !mediaType.equals(object.mediaType())) {
            throw ApiFailure.conflict("photo_mismatch", "The uploaded photo does not match the draft.");
        }
        byte[] content;
        try {
            content = s3.getObjectAsBytes(request -> request.bucket(bucket).key(key).versionId(object.version())).asByteArray();
        } catch (S3Exception failure) {
            if (failure.statusCode() == 404) throw ApiFailure.conflict("object_missing", "The uploaded photo could not be found.");
            throw unavailable();
        } catch (SdkException failure) {
            throw unavailable();
        }
        try {
            var digest = MessageDigest.getInstance("SHA-256").digest(content);
            if (content.length != size || !MessageDigest.isEqual(digest, Base64.getDecoder().decode(checksum))) {
                throw ApiFailure.conflict("photo_mismatch", "The uploaded photo checksum does not match.");
            }
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException("SHA-256 is required by the Java runtime.", error);
        }
        validate.accept(content);
        return object.version();
    }

    String startMultipart(String key, String mediaType) {
        try {
            return s3.createMultipartUpload(request -> request.bucket(bucket).key(key)
                    .contentType(mediaType).checksumAlgorithm(ChecksumAlgorithm.SHA256)).uploadId();
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    SignedUpload signPart(String key, String storageId, int number, long size, String checksum, Duration duration) {
        var signed = presigner.presignUploadPart(request -> request.signatureDuration(duration)
                .uploadPartRequest(part -> part.bucket(bucket).key(key).uploadId(storageId).partNumber(number)
                        .contentLength(size).checksumSHA256(checksum)));
        return new SignedUpload(signed.url().toString(), browserHeaders(signed.signedHeaders()));
    }

    Optional<List<Part>> listParts(String key, String storageId) {
        try {
            var result = s3.listParts(request -> request.bucket(bucket).key(key).uploadId(storageId).maxParts(64));
            if (Boolean.TRUE.equals(result.isTruncated())) {
                throw ApiFailure.conflict("object_mismatch", "The upload contains unexpected parts.");
            }
            return Optional.of(result.parts());
        } catch (S3Exception failure) {
            if (failure.statusCode() == 404) return Optional.empty();
            throw unavailable();
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    void completeMultipart(String key, String storageId, List<CompletedPart> parts) {
        try {
            s3.completeMultipartUpload(request -> request.bucket(bucket).key(key).uploadId(storageId)
                    .multipartUpload(upload -> upload.parts(parts)));
        } catch (S3Exception failure) {
            // An SDK retry can find the upload already merged after an ambiguous response.
            if (failure.statusCode() != 404) throw unavailable();
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    void abortMultipart(String key, String storageId) {
        try {
            s3.abortMultipartUpload(request -> request.bucket(bucket).key(key).uploadId(storageId));
        } catch (S3Exception failure) {
            if (failure.statusCode() != 404) throw unavailable();
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    void deleteVersion(String key, String version) {
        try {
            s3.deleteObject(request -> request.bucket(bucket).key(key).versionId(version));
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    private static Map<String, List<String>> browserHeaders(Map<String, List<String>> signedHeaders) {
        Map<String, List<String>> headers = new LinkedHashMap<>(signedHeaders);
        headers.keySet().removeIf(name -> name.equalsIgnoreCase("host") || name.equalsIgnoreCase("content-length"));
        return headers;
    }

    public SignedPlayback signPlayback(String key, String version, Duration duration) {
        var signed = presigner.presignGetObject(request -> request.signatureDuration(duration)
                .getObjectRequest(object -> object.bucket(bucket).key(key).versionId(version)
                        .responseCacheControl("private, no-store")));
        return new SignedPlayback(signed.url().toString(), signed.expiration());
    }

    public byte[] readPlaylist(String key) {
        try {
            return s3.getObjectAsBytes(request -> request.bucket(bucket).key(key)).asByteArray();
        } catch (S3Exception failure) {
            if (failure.statusCode() == 404) throw ApiFailure.missing();
            throw unavailable();
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    ObjectMetadata head(String key) {
        try {
            var metadata = s3.headObject(request -> request.bucket(bucket).key(key));
            String version = metadata.versionId();
            if (version == null || version.isBlank() || version.equals("null")) {
                throw unavailable();
            }
            return new ObjectMetadata(metadata.contentLength(), metadata.contentType(), version);
        } catch (S3Exception failure) {
            if (failure.statusCode() == 404) {
                throw ApiFailure.conflict("object_missing", "Upload the source before confirming it.");
            }
            throw unavailable();
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    void relay(String key, String mediaType, long size, InputStream body) {
        try {
            s3.putObject(request -> request.bucket(bucket).key(key).contentType(mediaType),
                    RequestBody.fromInputStream(body, size));
        } catch (SdkException failure) {
            throw unavailable();
        }
    }

    private static ApiFailure unavailable() {
        return new ApiFailure(HttpStatus.SERVICE_UNAVAILABLE, "storage_unavailable",
                "Object storage is temporarily unavailable. Retry the request.");
    }

    record SignedUpload(String url, Map<String, List<String>> headers) {}
    record ObjectMetadata(long size, String mediaType, String version) {}
    public record SignedPlayback(String playbackUrl, Instant expiresAt) {}
    public record PhotoUpload(String uploadUrl, Map<String, List<String>> requiredHeaders, Instant expiresAt) {}
}
