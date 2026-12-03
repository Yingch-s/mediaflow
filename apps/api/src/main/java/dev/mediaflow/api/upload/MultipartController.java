package dev.mediaflow.api.upload;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;
import java.util.List;

@RestController
@RequestMapping("/api/v1/videos/{videoId}/multipart-upload")
class MultipartController {
    private final MultipartUploads uploads;

    MultipartController(MultipartUploads uploads) {
        this.uploads = uploads;
    }

    @PutMapping
    ResponseEntity<MultipartUploads.Progress> open(Principal user, @PathVariable String videoId,
                                                  @RequestBody Manifest input) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(uploads.open(user.getName(), videoId, input.sizeBytes(), input.partChecksums()));
    }

    @GetMapping
    ResponseEntity<MultipartUploads.Progress> inspect(Principal user, @PathVariable String videoId) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(uploads.inspect(user.getName(), videoId));
    }

    @PostMapping("/{uploadId}/parts/{partNumber}")
    ResponseEntity<MultipartUploads.PartLink> sign(Principal user, @PathVariable String videoId,
                                                   @PathVariable String uploadId, @PathVariable int partNumber) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(uploads.signPart(user.getName(), videoId, uploadId, partNumber));
    }

    @PostMapping("/{uploadId}/complete")
    UploadService.Completion complete(Principal user, @PathVariable String videoId, @PathVariable String uploadId) {
        return uploads.complete(user.getName(), videoId, uploadId);
    }

    @DeleteMapping("/{uploadId}")
    ResponseEntity<Void> discard(Principal user, @PathVariable String videoId, @PathVariable String uploadId) {
        uploads.discard(user.getName(), videoId, uploadId);
        return ResponseEntity.noContent().build();
    }

    record Manifest(Long sizeBytes, List<String> partChecksums) {}
}
