package dev.mediaflow.api.monitor;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.JsonNode;

import java.net.http.HttpClient;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@RestController
class AdminMonitor {
    private final RestClient prometheus;
    private final Clock clock;

    AdminMonitor(@Value("${mediaflow.monitoring.prometheus-url}") String url, Clock clock) {
        var factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(1)).build());
        factory.setReadTimeout(Duration.ofSeconds(3));
        this.prometheus = RestClient.builder().baseUrl(url).requestFactory(factory).build();
        this.clock = clock;
    }

    @GetMapping("/api/v1/admin/monitor")
    ResponseEntity<Snapshot> monitor(@RequestParam(defaultValue = "15") int minutes) {
        if (minutes != 5 && minutes != 15 && minutes != 60) throw ApiFailure.invalid("Choose a 5, 15 or 60 minute interval.");
        String range = "[" + minutes + "m]";
        String route = "job=\"mediaflow-api\",uri=~\"/api/.*\"";
        String count = "http_server_requests_seconds_count{" + route;
        String qps = "sum by (method,uri) (rate(" + count + "}" + range + "))";
        String failures = "sum by (method,uri) (rate(" + count + ",status=~\"5..\"}" + range + "))";
        String buckets = "sum by (le,method,uri)(rate(http_server_requests_seconds_bucket{" + route + "}" + range + "))";
        String ranks = "mediaflow_trending_cache_requests_total";
        String qualified = ranks + "{result=~\"local-hit|redis-hit|rank-db\"}";
        String errors = "(" + failures + " or on(method,uri) 0 * (" + qps + ")) / (" + qps + " > 0)";
        String query = String.join(" or ", tag(qps, "qps"), tag(errors, "errorRatio"),
                tag("histogram_quantile(0.95," + buckets + ")", "p95Seconds"),
                tag("histogram_quantile(0.99," + buckets + ")", "p99Seconds"),
                tag("max(up{job=\"mediaflow-api\"})", "apiUp"),
                tag("max(mediaflow_interactions_outbox_pending)", "interactionPending"),
                tag("max(mediaflow_media_outbox_pending)", "mediaPending"),
                tag("max(mediaflow_media_jobs_active{status=\"QUEUED\"})", "queuedVideos"),
                tag("sum(increase(mediaflow_rate_limit_requests_total{result=\"rejected\"}" + range + "))", "rateRejected"),
                tag("sum(rate(" + ranks + "{result=~\"local-hit|redis-hit\"}" + range + ")) / sum(rate(" + qualified + range + "))", "rankingHitRatio"),
                tag("histogram_quantile(0.95, sum by (le)(rate(mediaflow_media_job_duration_seconds_bucket{phase=\"processing\",outcome=\"ready\"}"
                        + range + ")))", "transcodeP95Seconds"));
        var form = new LinkedMultiValueMap<String, String>();
        form.add("query", query);
        form.add("timeout", "2s");
        try {
            JsonNode response = prometheus.post().uri("/api/v1/query").contentType(MediaType.APPLICATION_FORM_URLENCODED)
                    .body(form).retrieve().body(JsonNode.class);
            if (response == null || !"success".equals(response.path("status").asText())) throw unavailable();
            var routes = new HashMap<Route, Map<String, Double>>();
            var summary = new LinkedHashMap<String, Double>();
            for (JsonNode row : response.path("data").path("result")) {
                var labels = row.path("metric");
                String name = labels.path("panel").asText();
                double value = row.path("value").path(1).asDouble(Double.NaN);
                if (!Double.isFinite(value)) continue;
                if (labels.has("uri")) {
                    var key = new Route(labels.path("method").asText(), labels.path("uri").asText());
                    routes.computeIfAbsent(key, ignored -> new HashMap<>()).put(name, value);
                } else {
                    summary.put(name, value);
                }
            }
            var busiest = routes.entrySet().stream().filter(row -> row.getValue().getOrDefault("qps", 0.0) > 0)
                    .map(row -> new RouteStats(row.getKey().method(), row.getKey().path(), row.getValue().get("qps"),
                            row.getValue().get("errorRatio"), row.getValue().get("p95Seconds"), row.getValue().get("p99Seconds")))
                    .sorted(Comparator.comparingDouble(RouteStats::qps).reversed().thenComparing(RouteStats::path)
                            .thenComparing(RouteStats::method)).toList();
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(new Snapshot(clock.instant(), minutes, summary, busiest));
        } catch (RestClientException failure) {
            throw unavailable();
        }
    }

    private static String tag(String expression, String name) {
        return "label_replace((" + expression + "),\"panel\",\"" + name + "\",\"__name__\",\".*\")";
    }

    private static ApiFailure unavailable() {
        return new ApiFailure(HttpStatus.SERVICE_UNAVAILABLE, "monitor_unavailable", "Prometheus is temporarily unavailable.");
    }

    record Route(String method, String path) {}
    record RouteStats(String method, String path, double qps, Double errorRatio, Double p95Seconds, Double p99Seconds) {}
    record Snapshot(Instant sampledAt, int minutes, Map<String, Double> summary, List<RouteStats> routes) {}
}
