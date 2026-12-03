package dev.mediaflow.api.media;

import dev.mediaflow.contracts.media.MediaEvents;
import org.apache.kafka.common.TopicPartition;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.config.TopicBuilder;
import org.springframework.kafka.core.KafkaAdmin;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.DeadLetterPublishingRecoverer;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.backoff.FixedBackOff;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

@Component
@Profile("!benchmark")
@ConditionalOnProperty(name = "mediaflow.transcode.enabled", havingValue = "true")
class MediaMessaging {
    private static final Logger log = LoggerFactory.getLogger(MediaMessaging.class);
    private final JdbcClient db;
    private final TransactionTemplate transactions;
    private final KafkaTemplate<String, String> kafka;
    private final JsonMapper json;
    private final MediaJobs jobs;

    MediaMessaging(JdbcClient db, TransactionTemplate transactions, KafkaTemplate<String, String> kafka,
                   JsonMapper json, MediaJobs jobs) {
        this.db = db;
        this.transactions = transactions;
        this.kafka = kafka;
        this.json = json;
        this.jobs = jobs;
    }

    @Bean
    KafkaAdmin.NewTopics mediaTopics() {
        return new KafkaAdmin.NewTopics(
                TopicBuilder.name(MediaEvents.REQUEST_TOPIC).partitions(4).replicas(1).build(),
                TopicBuilder.name(MediaEvents.UPDATE_TOPIC).partitions(4).replicas(1).build(),
                TopicBuilder.name(MediaEvents.DEAD_LETTER_TOPIC).partitions(1).replicas(1).build());
    }

    @Bean
    static DefaultErrorHandler mediaResultErrorHandler(KafkaTemplate<String, String> kafka) {
        var deadLetter = new DeadLetterPublishingRecoverer(kafka,
                (record, failure) -> new TopicPartition(MediaEvents.DEAD_LETTER_TOPIC, -1));
        deadLetter.setFailIfSendResultIsError(true);
        var handler = new DefaultErrorHandler(deadLetter, new FixedBackOff(2000, FixedBackOff.UNLIMITED_ATTEMPTS));
        handler.addNotRetryableExceptions(IllegalArgumentException.class);
        return handler;
    }

    @Scheduled(fixedDelayString = "${mediaflow.transcode.outbox-delay-ms}")
    void deliver() {
        try {
            for (int index = 0; index < 32; index++) {
                if (!Boolean.TRUE.equals(transactions.execute(status -> deliverOne()))) return;
            }
        } catch (DeliveryFailure failure) {
            log.warn("Media outbox delivery will retry after Kafka recovers.");
        }
    }

    private boolean deliverOne() {
        var entry = db.sql("""
                SELECT event_id, video_id, event_json FROM media_outbox ORDER BY created_at, event_id
                LIMIT 1 FOR UPDATE SKIP LOCKED
                """).query((row, index) -> new Entry(row.getString(1), row.getString(2), row.getString(3))).optional();
        if (entry.isEmpty()) return false;
        var message = entry.get();
        try {
            kafka.send(MediaEvents.REQUEST_TOPIC, message.videoId(), message.json()).get(8, TimeUnit.SECONDS);
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw new DeliveryFailure(failure);
        } catch (ExecutionException | TimeoutException failure) {
            throw new DeliveryFailure(failure);
        }
        db.sql("DELETE FROM media_outbox WHERE event_id = ?").param(message.id()).update();
        return true;
    }

    @KafkaListener(topics = MediaEvents.UPDATE_TOPIC, groupId = "mediaflow-api-media-v1")
    void updated(String message) {
        try {
            jobs.apply(json.readValue(message, MediaEvents.Update.class));
        } catch (JacksonException failure) {
            throw new IllegalArgumentException("Malformed media status event.", failure);
        }
    }

    private record Entry(String id, String videoId, String json) {}
    private static class DeliveryFailure extends RuntimeException {
        DeliveryFailure(Throwable cause) { super(cause); }
    }
}
