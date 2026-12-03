package dev.mediaflow.api.upload;

import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;

@RestController
class UploadController {
    private final UploadService uploads;

    UploadController(UploadService uploads) {
        this.uploads = uploads;
    }

    @PostMapping("/api/v1/videos/{videoId}/uploads")
    ResponseEntity<UploadService.UploadLink> create(Principal user, @PathVariable String videoId,
                                                    @RequestHeader("Idempotency-Key") String key,
                                                    @RequestBody UploadRequest input) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .cacheControl(CacheControl.noStore())
                .body(uploads.create(user.getName(), videoId, key, input.sizeBytes(), input.mediaType()));
    }

    @PostMapping("/api/v1/uploads/{uploadId}/complete")
    UploadService.Completion confirm(Principal user, @PathVariable String uploadId) {
        return uploads.confirm(user.getName(), uploadId);
    }

    record UploadRequest(Long sizeBytes, String mediaType) {}
}
