package dev.mediaflow.api.interaction;

import dev.mediaflow.contracts.media.InteractionEvents;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.config.TopicBuilder;
import org.springframework.kafka.core.ConsumerFactory;
import org.springframework.kafka.core.KafkaAdmin;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.ContainerProperties;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.util.backoff.FixedBackOff;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

@Component
@Profile("!benchmark")
@ConditionalOnProperty(name = "mediaflow.interactions.async-enabled", havingValue = "true")
class InteractionMessaging {
    private static final Logger log = LoggerFactory.getLogger(InteractionMessaging.class);
    private final JdbcClient db;
    private final KafkaTemplate<String, String> kafka;
    private final JsonMapper json;
    private final InteractionProjection projection;
    private final Clock clock;
    private final Counter published;
    private final Counter folds;
    private final Counter foldedShards;
    private final Counter repairs;
    private final Timer lag;
    private String scanCursor = "";

    InteractionMessaging(JdbcClient db, KafkaTemplate<String, String> kafka, JsonMapper json,
                         InteractionProjection projection, Clock clock, MeterRegistry metrics) {
        this.db = db;
        this.kafka = kafka;
        this.json = json;
        this.projection = projection;
        this.clock = clock;
        this.published = metrics.counter("mediaflow.interactions.outbox.sent");
        this.folds = metrics.counter("mediaflow.interactions.projection.folds");
        this.foldedShards = metrics.counter("mediaflow.interactions.projection.shards");
        this.repairs = metrics.counter("mediaflow.interactions.reconciliation.repairs");
        this.lag = metrics.timer("mediaflow.interactions.projection.delay");
        Gauge.builder("mediaflow.interactions.outbox.pending", db,
                        client -> client.sql("SELECT COUNT(*) FROM interaction_outbox").query(Long.class).single())
                .register(metrics);
    }

    @Bean
    static KafkaAdmin.NewTopics interactionTopics() {
        return new KafkaAdmin.NewTopics(
                TopicBuilder.name(InteractionEvents.TOPIC).partitions(4).replicas(1).build(),
                TopicBuilder.name(InteractionEvents.INVALID_TOPIC).partitions(1).replicas(1).build());
    }

    @Bean
    static ConcurrentKafkaListenerContainerFactory<String, String> interactionBatchFactory(ConsumerFactory<String, String> consumer) {
        var factory = new ConcurrentKafkaListenerContainerFactory<String, String>();
        factory.setConsumerFactory(consumer);
        factory.setBatchListener(true);
        factory.getContainerProperties().setAckMode(ContainerProperties.AckMode.BATCH);
        factory.setCommonErrorHandler(new DefaultErrorHandler(new FixedBackOff(1000, FixedBackOff.UNLIMITED_ATTEMPTS)));
        return factory;
    }

    @Scheduled(fixedDelayString = "${mediaflow.interactions.dispatch-ms}")
    void dispatch() {
        var batch = db.sql("""
                SELECT event_id, video_id, created_at FROM interaction_outbox
                WHERE next_attempt_at <= CURRENT_TIMESTAMP(6)
                ORDER BY next_attempt_at, event_id LIMIT 64
                """).query((row, index) -> new Notice(UUID.fromString(row.getString(1)), UUID.fromString(row.getString(2)),
                        row.getTimestamp(3).toInstant())).list();
        if (batch.isEmpty()) return;
        try {
            List<CompletableFuture<?>> pending = new ArrayList<>();
            for (Notice notice : batch) {
                var event = InteractionEvents.Changed.create(notice.eventId(), notice.videoId(), notice.createdAt());
                pending.add(kafka.send(InteractionEvents.TOPIC, notice.videoId().toString(), json.writeValueAsString(event)));
            }
            CompletableFuture.allOf(pending.toArray(CompletableFuture[]::new)).get(8, TimeUnit.SECONDS);
            db.sql("""
                    UPDATE interaction_outbox SET next_attempt_at = CURRENT_TIMESTAMP(6) + INTERVAL 15 SECOND
                    WHERE event_id IN (:ids) AND next_attempt_at <= CURRENT_TIMESTAMP(6)
                    """).param("ids", batch.stream().map(row -> row.eventId().toString()).toList()).update();
            published.increment(batch.size());
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | TimeoutException | org.springframework.kafka.KafkaException unavailable) {
            log.warn("Interaction outbox will retry after Kafka delivery failed.");
        }
    }

    @KafkaListener(topics = InteractionEvents.TOPIC, groupId = "mediaflow-interactions-v1",
            containerFactory = "interactionBatchFactory", properties = "max.poll.records=128")
    void project(List<ConsumerRecord<String, String>> messages) throws InterruptedException, ExecutionException, TimeoutException {
        var videos = new TreeMap<String, Set<String>>();
        for (var message : messages) {
            InteractionEvents.Changed event = decode(message);
            if (event == null) {
                kafka.send(InteractionEvents.INVALID_TOPIC, message.key(), message.value()).get(8, TimeUnit.SECONDS);
                continue;
            }
            videos.computeIfAbsent(message.key(), key -> new HashSet<>()).add(event.eventId().toString());
        }
        for (var entry : videos.entrySet()) {
            var batch = projection.fold(entry.getKey(), entry.getValue());
            if (batch == null) continue;
            folds.increment();
            foldedShards.increment(batch.shards());
            Duration age = Duration.between(batch.oldest(), clock.instant());
            lag.record(age.isNegative() ? Duration.ZERO : age);
        }
    }

    private InteractionEvents.Changed decode(ConsumerRecord<String, String> message) {
        if (message.value() == null) return null;
        try {
            var event = json.readValue(message.value(), InteractionEvents.Changed.class);
            if (event == null || event.schemaVersion() != InteractionEvents.VERSION
                    || !InteractionEvents.TYPE.equals(event.eventType()) || event.eventId() == null
                    || event.occurredAt() == null || event.payload() == null || event.payload().videoId() == null
                    || !event.payload().videoId().toString().equals(message.key())) return null;
            return event;
        } catch (JacksonException invalid) {
            return null;
        }
    }

    @Scheduled(fixedDelayString = "${mediaflow.interactions.reconcile-ms}")
    void reconcile() {
        var page = projection.scan(scanCursor);
        for (var entry : page) {
            if (entry.drifted() && projection.reconcile(entry.videoId())) {
                repairs.increment();
                log.warn("Reconciled interaction totals for video {}", entry.videoId());
            }
        }
        scanCursor = page.size() < 64 ? "" : page.getLast().videoId();
    }

    private record Notice(UUID eventId, UUID videoId, Instant createdAt) {}
}
