package dev.mediaflow.api.media;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.upload.ObjectStorage;
import dev.mediaflow.api.video.VideoVisibility;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.time.Duration;
import java.util.Optional;

@Service
public class MediaPlayback {
    private final JdbcClient db;
    private final ObjectStorage storage;
    private final Duration lifetime;

    MediaPlayback(JdbcClient db, ObjectStorage storage,
                  @Value("${mediaflow.playback.ttl-seconds}") long ttlSeconds) {
        this.db = db;
        this.storage = storage;
        this.lifetime = Duration.ofSeconds(ttlSeconds);
    }

    public Optional<Assets> publicAssets(String videoId) {
        return db.sql("""
                SELECT j.asset_prefix FROM media_jobs j JOIN videos v ON v.id = j.video_id
                WHERE v.id = ? AND v.published_at IS NOT NULL AND j.status = 'READY'
                """ + VideoVisibility.PUBLIC).param(videoId).query((row, index) -> new Assets(row.getString(1))).optional();
    }

    Assets requireAssets(String videoId) {
        return publicAssets(videoId).orElseThrow(ApiFailure::missing);
    }

    byte[] playlist(Assets assets, String level) {
        return storage.readPlaylist(assets.prefix() + level + "/index.m3u8");
    }

    URI redirect(Assets assets, String file) {
        return URI.create(storage.signPlayback(assets.prefix() + file, null, lifetime).playbackUrl());
    }

    public record Assets(String prefix) {}
}
