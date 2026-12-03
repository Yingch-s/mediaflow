package dev.mediaflow.api.http;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.io.IOException;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.time.Duration;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

@Configuration(proxyBeanMethods = false)
@Profile("!benchmark")
@ConditionalOnProperty(name = "mediaflow.rate-limit.enabled", havingValue = "true")
class RequestBudgets implements WebMvcConfigurer {
    private static final RedisScript<Long> CHECK = RedisScript.of(new ClassPathResource("redis/request-budget.lua"), Long.class);
    private static final Pattern IP = Pattern.compile("[0-9A-Fa-f:.]{2,45}");
    private final StringRedisTemplate redis;
    private final MeterRegistry metrics;
    private final Policy login;
    private final Policy interaction;
    private final Policy telemetry;
    private final String proxyHost;
    private final AtomicLong redisRetryAt = new AtomicLong();
    private final Cache<String, Window> local = Caffeine.newBuilder().maximumSize(20_000)
            .expireAfterAccess(Duration.ofMinutes(10)).build();
    private final Cache<String, List<String>> proxies = Caffeine.newBuilder().maximumSize(1)
            .expireAfterWrite(Duration.ofSeconds(15)).build();

    RequestBudgets(StringRedisTemplate redis, MeterRegistry metrics,
                   @Value("${mediaflow.rate-limit.login-max}") int loginMaximum,
                   @Value("${mediaflow.rate-limit.login-window-seconds}") int loginSeconds,
                   @Value("${mediaflow.rate-limit.interaction-max}") int interactionMaximum,
                   @Value("${mediaflow.rate-limit.interaction-window-seconds}") int interactionSeconds,
                   @Value("${mediaflow.rate-limit.telemetry-max:480}") int telemetryMaximum,
                   @Value("${mediaflow.rate-limit.proxy-host}") String proxyHost) {
        this.redis = redis;
        this.metrics = metrics;
        this.login = new Policy("login", loginMaximum, loginSeconds);
        this.interaction = new Policy("interaction", interactionMaximum, interactionSeconds);
        this.telemetry = new Policy("telemetry", telemetryMaximum, 60);
        this.proxyHost = proxyHost;
        for (var policy : List.of(login, interaction, telemetry)) {
            for (var store : List.of("redis", "local")) {
                for (var result : List.of("allowed", "rejected")) record(policy, store, result, 0);
            }
        }
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(new HandlerInterceptor() {
            @Override
            public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
                return !request.getMethod().equals("POST") || permit(response, login, peer(request));
            }
        }).addPathPatterns("/api/v1/auth/login", "/api/v1/auth/register", "/api/v1/auth/reactivate-account",
                "/api/v1/auth/account-appeals", "/api/v1/auth/account-appeals/status");
        registry.addInterceptor(new HandlerInterceptor() {
            @Override
            public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
                var account = request.getUserPrincipal();
                return request.getMethod().equals("GET") || request.getMethod().equals("HEAD") || account == null
                        || permit(response, interaction, account.getName());
            }
        }).addPathPatterns("/api/v1/feed/{videoId}/likes", "/api/v1/feed/{videoId}/bookmarks",
                "/api/v1/feed/{videoId}/reports",
                "/api/v1/chat/conversations/{id}/attachments",
                "/api/v1/me/deactivation", "/api/v1/me/account",
                "/api/v1/lives", "/api/v1/lives/{id}/start", "/api/v1/lives/{id}/end",
                "/api/v1/lives/{id}/publish-credential", "/api/v1/lives/{id}/comments", "/api/v1/lives/{id}/likes", "/api/v1/lives/{id}/settings",
                "/api/v1/feed/{videoId}/comments", "/api/v1/feed/{videoId}/comments/{commentId}",
                "/api/v1/studio/comments/{videoId}", "/api/v1/studio/comments/{videoId}/{commentId}",
                "/api/v1/studio/comments/{videoId}/{commentId}/heart",
                "/api/v1/photos", "/api/v1/photos/{id}/slots/{position}/upload", "/api/v1/photos/{id}/complete",
                "/api/v1/chat/conversations/direct/{peer}", "/api/v1/chat/conversations/{id}/messages");
        registry.addInterceptor(new HandlerInterceptor() {
            @Override
            public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
                return !request.getMethod().equals("POST") || permit(response, telemetry, peer(request));
            }
        }).addPathPatterns("/api/v1/feed/{videoId}/telemetry/playback", "/api/v1/feed/{videoId}/telemetry/share");
    }

    private boolean permit(HttpServletResponse response, Policy policy, String subject) throws IOException {
        String key = "mediaflow:request-budget:v1:" + policy.name() + ":" + HexFormat.of().formatHex(RequestKeys.sha256(subject));
        Decision outcome = check(key, policy);
        boolean allowed = outcome.waitMillis() == 0;
        record(policy, outcome.store(), allowed ? "allowed" : "rejected", 1);
        if (allowed) return true;

        response.setStatus(HttpStatus.TOO_MANY_REQUESTS.value());
        response.setHeader(HttpHeaders.RETRY_AFTER, Long.toString((outcome.waitMillis() + 999) / 1000));
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.getWriter().write("""
                {"code":"rate_limit_exceeded","message":"Too many requests. Try again after the specified delay."}
                """);
        return false;
    }

    private Decision check(String key, Policy policy) {
        long next = redisRetryAt.get();
        if (next == 0 || System.nanoTime() - next >= 0) {
            try {
                Long wait = redis.execute(CHECK, List.of(key), String.valueOf(policy.maximum()), String.valueOf(policy.millis()));
                if (wait != null) return new Decision(wait, "redis");
            } catch (DataAccessException unavailable) {
                redisRetryAt.set(System.nanoTime() + Duration.ofSeconds(2).toNanos());
            }
        }
        // Each replica enforces its own window until Redis becomes available again.
        Window window = local.asMap().compute(key, (ignored, previous) -> {
            long now = System.nanoTime();
            if (previous == null || now - previous.until() >= 0) {
                return new Window(now + Duration.ofMillis(policy.millis()).toNanos(), 1);
            }
            return new Window(previous.until(), Math.min(policy.maximum() + 1, previous.used() + 1));
        });
        long wait = window.used() <= policy.maximum() ? 0 : Math.max(1, Duration.ofNanos(window.until() - System.nanoTime()).toMillis());
        return new Decision(wait, "local");
    }

    private String peer(HttpServletRequest request) {
        String remote = request.getRemoteAddr();
        String original = request.getHeader("X-Real-IP");
        if (proxyHost.isBlank() || original == null || !IP.matcher(original).matches()) return remote;
        try {
            if (proxies.get(proxyHost, RequestBudgets::resolve).contains(InetAddress.getByName(remote).getHostAddress())) {
                return InetAddress.getByName(original).getHostAddress();
            }
        } catch (UnknownHostException invalidAddress) {
            return remote;
        }
        return remote;
    }

    private static List<String> resolve(String host) {
        try {
            return Arrays.stream(InetAddress.getAllByName(host)).map(InetAddress::getHostAddress).toList();
        } catch (UnknownHostException unavailable) {
            return List.of();
        }
    }

    private void record(Policy policy, String store, String result, int count) {
        metrics.counter("mediaflow.rate.limit.requests", "scope", policy.name(), "store", store, "result", result).increment(count);
    }

    private record Policy(String name, int maximum, int seconds) {
        Policy {
            if (maximum < 1 || maximum > 100_000 || seconds < 1 || seconds > 600) {
                throw new IllegalArgumentException("Invalid request rate limit policy: " + name);
            }
        }

        long millis() { return seconds * 1000L; }
    }
    private record Window(long until, int used) {}
    private record Decision(long waitMillis, String store) {}
}
