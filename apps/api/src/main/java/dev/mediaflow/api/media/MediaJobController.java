package dev.mediaflow.api.media;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;

@RestController
@RequestMapping("/api/v1/videos/{videoId}/processing")
class MediaJobController {
    private final MediaJobs jobs;

    MediaJobController(MediaJobs jobs) {
        this.jobs = jobs;
    }

    @GetMapping
    ResponseEntity<MediaJobStatus> status(Principal user, @PathVariable String videoId) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(jobs.status(user.getName(), videoId));
    }

    @PostMapping("/retry")
    MediaJobStatus retry(Principal user, @PathVariable String videoId) {
        return jobs.retry(user.getName(), videoId);
    }
}
