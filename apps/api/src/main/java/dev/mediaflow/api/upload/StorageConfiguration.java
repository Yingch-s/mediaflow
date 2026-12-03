package dev.mediaflow.api.upload;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

import java.net.URI;
import java.time.Duration;

@Configuration(proxyBeanMethods = false)
class StorageConfiguration {
    @Bean
    StaticCredentialsProvider storageCredentials(@Value("${mediaflow.storage.access-key}") String accessKey,
                                                 @Value("${mediaflow.storage.secret-key}") String secretKey) {
        return StaticCredentialsProvider.create(AwsBasicCredentials.create(accessKey, secretKey));
    }

    @Bean
    S3Client storageClient(StaticCredentialsProvider credentials,
                           @Value("${mediaflow.storage.endpoint}") URI endpoint) {
        return S3Client.builder()
                .credentialsProvider(credentials)
                .endpointOverride(endpoint)
                .region(Region.US_EAST_1)
                .forcePathStyle(true)
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .overrideConfiguration(config -> config
                        .apiCallTimeout(Duration.ofSeconds(30))
                        .apiCallAttemptTimeout(Duration.ofSeconds(12)))
                .build();
    }

    @Bean
    S3Presigner storagePresigner(StaticCredentialsProvider credentials,
                                 @Value("${mediaflow.storage.upload-endpoint}") URI endpoint) {
        return S3Presigner.builder()
                .credentialsProvider(credentials)
                .endpointOverride(endpoint)
                .region(Region.US_EAST_1)
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())
                .build();
    }
}
