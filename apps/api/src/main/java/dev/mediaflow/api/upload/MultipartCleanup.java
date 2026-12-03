package dev.mediaflow.api.upload;

import dev.mediaflow.api.http.ApiFailure;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
class MultipartCleanup {
    private static final Logger log = LoggerFactory.getLogger(MultipartCleanup.class);
    private final MultipartUploads uploads;

    MultipartCleanup(MultipartUploads uploads) {
        this.uploads = uploads;
    }

    @Scheduled(fixedDelayString = "${mediaflow.upload.multipart-cleanup-delay-ms}")
    void expireUploads() {
        for (var upload : uploads.expired()) {
            try {
                uploads.expire(upload);
            } catch (ApiFailure failure) {
                log.warn("Could not expire multipart upload {}: {}", upload.id(), failure.code());
            }
        }
    }
}
