package dev.mediaflow.api.video;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;

@Service
class TrendingVideos {
    private static final String KEY = "mediaflow:trending:v1:seven-days";
    private static final int MAX_VIDEOS = 50;
    private final PublicationService publications;
    private final StringRedisTemplate redis;
    private final JsonMapper json;
    private final Clock clock;
    private final Duration ttl;
    private final boolean enabled;
    private final Cache<String, Snapshot> local = Caffeine.newBuilder().maximumSize(1)
            .expireAfterWrite(Duration.ofMillis(500)).build();
    private final AtomicLong retryAfter = new AtomicLong();
    private final Counter rankings;
    private final Counter localHits;
    private final Counter redisHits;
    private final Counter redisErrors;
    private final Counter visibilityRefreshes;

    TrendingVideos(PublicationService publications, StringRedisTemplate redis, JsonMapper json, Clock clock,
                   Environment environment, MeterRegistry meters,
                   @Value("${mediaflow.cache.trending-enabled}") boolean enabled,
                   @Value("${mediaflow.cache.trending-ttl-seconds}") long seconds) {
        if (seconds < 1 || seconds > 30) throw new IllegalArgumentException("Trending TTL must be 1 through 30 seconds.");
        this.publications = publications;
        this.redis = redis;
        this.json = json;
        this.clock = clock;
        this.ttl = Duration.ofSeconds(seconds);
        this.enabled = enabled && environment.matchesProfiles("!benchmark");
        rankings = counter(meters, "rank-db");
        localHits = counter(meters, "local-hit");
        redisHits = counter(meters, "redis-hit");
        redisErrors = counter(meters, "redis-fallback");
        visibilityRefreshes = counter(meters, "visibility-refresh");
    }

    List<PublicationService.FeedVideo> list(int limit) {
        if (!enabled) return direct(limit);
        Snapshot snapshot = local.getIfPresent(KEY);
        if (snapshot != null && fresh(snapshot)) {
            localHits.increment();
        } else {
            if (snapshot != null) local.asMap().remove(KEY, snapshot);
            snapshot = local.get(KEY, this::load);
        }
        var expected = snapshot.candidates().subList(0, Math.min(limit, snapshot.candidates().size()));
        var current = publications.rankedItems(expected);
        if (current.size() == expected.size()) return current;
        // A withdrawn, re-published or aged-out candidate cannot occupy an old slot.
        visibilityRefreshes.increment();
        return direct(limit);
    }

    private List<PublicationService.FeedVideo> direct(int limit) {
        rankings.increment();
        return publications.trending(limit);
    }

    private Snapshot load(String key) {
        long retry = retryAfter.get();
        boolean available = retry == 0 || System.nanoTime() - retry >= 0;
        if (available) {
            try {
                String value = redis.opsForValue().get(key);
                if (value != null) {
                    var cached = json.readValue(value, Snapshot.class);
                    if (cached != null && cached.candidates() != null && cached.candidates().size() <= MAX_VIDEOS
                            && fresh(cached) && cached.candidates().stream()
                            .allMatch(candidate -> candidate != null && candidate.id() != null && candidate.publishedAt() != null)) {
                        redisHits.increment();
                        return cached;
                    }
                }
            } catch (JacksonException invalidCache) {
                // Replace an unreadable entry with a fresh database snapshot.
            } catch (DataAccessException unavailable) {
                recordFailure();
                available = false;
            }
        } else {
            redisErrors.increment();
        }

        Instant expires = clock.instant().plus(ttl);
        rankings.increment();
        var ranked = new Snapshot(expires, publications.trendingOrder(MAX_VIDEOS));
        Duration remaining = Duration.between(clock.instant(), expires);
        if (available && remaining.toMillis() > 0) {
            try {
                redis.opsForValue().set(key, json.writeValueAsString(ranked), remaining);
            } catch (DataAccessException unavailable) {
                recordFailure();
            }
        }
        return ranked;
    }

    private boolean fresh(Snapshot snapshot) {
        return snapshot.expiresAt() != null && snapshot.expiresAt().isAfter(clock.instant());
    }

    private void recordFailure() {
        retryAfter.set(System.nanoTime() + Duration.ofSeconds(2).toNanos());
        redisErrors.increment();
    }

    private static Counter counter(MeterRegistry meters, String state) {
        return meters.counter("mediaflow.trending.cache.requests", "result", state);
    }

    record Snapshot(Instant expiresAt, List<PublicationService.RankedVideo> candidates) {}
}
