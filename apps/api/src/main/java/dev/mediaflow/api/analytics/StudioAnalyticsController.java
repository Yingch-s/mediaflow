package dev.mediaflow.api.analytics;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.security.Principal;

@RestController
@RequestMapping("/api/v1/studio/analytics")
class StudioAnalyticsController {
    private final StudioAnalytics analytics;

    StudioAnalyticsController(StudioAnalytics analytics) {
        this.analytics = analytics;
    }

    @GetMapping
    ResponseEntity<StudioAnalytics.Report> channel(Principal creator, @RequestParam(defaultValue = "7") int days) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(analytics.report(creator.getName(), null, days));
    }

    @GetMapping("/videos/{videoId}")
    ResponseEntity<StudioAnalytics.Report> video(Principal creator, @PathVariable String videoId,
                                                 @RequestParam(defaultValue = "7") int days) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(analytics.report(creator.getName(), videoId, days));
    }
}
