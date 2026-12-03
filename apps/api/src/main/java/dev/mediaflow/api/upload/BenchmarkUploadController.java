package dev.mediaflow.api.upload;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.security.Principal;

@RestController
@Profile("benchmark")
class BenchmarkUploadController {
    private final UploadService uploads;

    BenchmarkUploadController(UploadService uploads) {
        this.uploads = uploads;
    }

    @PutMapping("/internal/benchmarks/uploads/{uploadId}/content")
    ResponseEntity<Void> put(Principal user, @PathVariable String uploadId, HttpServletRequest request)
            throws IOException {
        uploads.relay(user.getName(), uploadId, request.getContentLengthLong(), request.getContentType(),
                request.getInputStream());
        return ResponseEntity.noContent().build();
    }
}
