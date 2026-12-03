package dev.mediaflow.api.video;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;

@Component
class VideoDetailCache {
    private enum Mode { OFF, REDIS, LAYERED }

    private final StringRedisTemplate redis;
    private final JsonMapper json;
    private final Mode mode;
    private final long redisTtlSeconds;
    private final Cache<String, Metadata> local;
    private final ConcurrentHashMap<String, CompletableFuture<Metadata>> loading = new ConcurrentHashMap<>();
    private final AtomicLong retryAt = new AtomicLong();
    private final Counter localHits;
    private final Counter redisHits;
    private final Counter redisMisses;
    private final Counter redisFallbacks;
    private final Counter databaseReads;

    VideoDetailCache(StringRedisTemplate redis, JsonMapper json, MeterRegistry metrics, Environment environment,
                     @Value("${mediaflow.cache.detail-mode}") String mode,
                     @Value("${mediaflow.cache.detail-ttl-seconds}") long redisTtlSeconds) {
        this.redis = redis;
        this.json = json;
        this.mode = environment.matchesProfiles("benchmark") ? Mode.OFF : Mode.valueOf(mode.toUpperCase(Locale.ROOT));
        if (redisTtlSeconds < 1 || redisTtlSeconds > 3600) {
            throw new IllegalArgumentException("Detail cache TTL must be 1 through 3600 seconds.");
        }
        this.redisTtlSeconds = redisTtlSeconds;
        this.local = Caffeine.newBuilder().maximumSize(4096).expireAfterWrite(Duration.ofSeconds(3)).build();
        localHits = metrics.counter("mediaflow.video.detail.cache.requests", "result", "local-hit");
        redisHits = metrics.counter("mediaflow.video.detail.cache.requests", "result", "redis-hit");
        redisMisses = metrics.counter("mediaflow.video.detail.cache.requests", "result", "redis-miss");
        redisFallbacks = metrics.counter("mediaflow.video.detail.cache.requests", "result", "redis-fallback");
        databaseReads = metrics.counter("mediaflow.video.detail.cache.requests", "result", "metadata-db");
    }

    boolean enabled() {
        return mode != Mode.OFF;
    }

    void directRead() {
        databaseReads.increment();
    }

    Metadata get(String videoId, Instant publishedAt, long revision, Supplier<Metadata> readFromDatabase) {
        String key = "mediaflow:video-detail:v3:" + videoId + ":" + publishedAt + ":" + revision;
        if (mode == Mode.LAYERED) {
            var found = local.getIfPresent(key);
            if (found != null) {
                localHits.increment();
                return found;
            }
            return local.get(key, ignored -> readThrough(key, readFromDatabase));
        }
        return coalesced(key, readFromDatabase);
    }

    private Metadata coalesced(String key, Supplier<Metadata> readFromDatabase) {
        var result = new CompletableFuture<Metadata>();
        var earlier = loading.putIfAbsent(key, result);
        if (earlier != null) {
            try {
                return earlier.join();
            } catch (CompletionException failure) {
                if (failure.getCause() instanceof RuntimeException cause) throw cause;
                throw failure;
            }
        }
        try {
            Metadata value = readThrough(key, readFromDatabase);
            result.complete(value);
            return value;
        } catch (RuntimeException | Error failure) {
            result.completeExceptionally(failure);
            throw failure;
        } finally {
            loading.remove(key, result);
        }
    }

    private Metadata readThrough(String key, Supplier<Metadata> readFromDatabase) {
        boolean useRedis = redisAvailable();
        if (useRedis) {
            try {
                String cached = redis.opsForValue().get(key);
                if (cached != null) {
                    Metadata value = json.readValue(cached, Metadata.class);
                    if (value != null && value.title() != null && value.description() != null && value.tags() != null) {
                        redisHits.increment();
                        return value;
                    }
                }
                redisMisses.increment();
            } catch (DataAccessException unavailable) {
                markUnavailable();
                useRedis = false;
            } catch (JacksonException invalid) {
                redisMisses.increment();
            }
        } else {
            redisFallbacks.increment();
        }

        databaseReads.increment();
        Metadata metadata = readFromDatabase.get();
        if (useRedis) {
            try {
                long jitter = ThreadLocalRandom.current().nextLong(Math.max(1L, redisTtlSeconds / 6));
                redis.opsForValue().set(key, json.writeValueAsString(metadata), Duration.ofSeconds(redisTtlSeconds + jitter));
            } catch (DataAccessException unavailable) {
                markUnavailable();
            }
        }
        return metadata;
    }

    private boolean redisAvailable() {
        long threshold = retryAt.get();
        return threshold == 0 || System.nanoTime() - threshold >= 0;
    }

    private void markUnavailable() {
        retryAt.set(System.nanoTime() + Duration.ofSeconds(2).toNanos());
        redisFallbacks.increment();
    }

    record Metadata(String title, String description, List<String> tags) {}
}
