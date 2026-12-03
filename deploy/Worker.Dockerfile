FROM eclipse-temurin:21-jre@sha256:1b1f65b66cf774a04826fcb658b572c8b5c5dbdc7063c52f5874c309619a6ae6
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY apps/worker/target/mediaflow-worker-0.3.0.jar /app/mediaflow-worker.jar
USER 10001:10001
EXPOSE 8081
ENTRYPOINT ["java", "-jar", "/app/mediaflow-worker.jar"]
