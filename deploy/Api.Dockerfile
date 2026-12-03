FROM eclipse-temurin:21-jre@sha256:1b1f65b66cf774a04826fcb658b572c8b5c5dbdc7063c52f5874c309619a6ae6
WORKDIR /app
COPY apps/api/target/mediaflow-api-0.3.0.jar /app/mediaflow-api.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/app/mediaflow-api.jar"]
