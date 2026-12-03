CREATE TABLE video_play_sessions (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    playback_id BINARY(16) NOT NULL,
    play_day DATE NOT NULL,
    source VARCHAR(12) CHARACTER SET ascii NOT NULL,
    audience VARCHAR(12) CHARACTER SET ascii NOT NULL,
    watched_ms INT UNSIGNED NOT NULL DEFAULT 0,
    completed BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (video_id, playback_id),
    FOREIGN KEY (video_id) REFERENCES videos (id)
) ENGINE=InnoDB;

CREATE TABLE video_daily_playback (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    play_day DATE NOT NULL,
    source VARCHAR(12) CHARACTER SET ascii NOT NULL,
    audience VARCHAR(12) CHARACTER SET ascii NOT NULL,
    shard TINYINT UNSIGNED NOT NULL,
    plays BIGINT UNSIGNED NOT NULL,
    watched_ms BIGINT UNSIGNED NOT NULL,
    completed BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (video_id, play_day, source, audience, shard),
    FOREIGN KEY (video_id) REFERENCES videos (id)
) ENGINE=InnoDB;

CREATE TABLE video_analytics_shares (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    share_id BINARY(16) NOT NULL,
    share_day DATE NOT NULL,
    method VARCHAR(8) CHARACTER SET ascii NOT NULL,
    PRIMARY KEY (video_id, share_id),
    INDEX analytics_shares_day (video_id, share_day),
    FOREIGN KEY (video_id) REFERENCES videos (id)
) ENGINE=InnoDB;

ALTER TABLE account_follows
    ADD COLUMN followed_at TIMESTAMP(6) NULL DEFAULT NULL,
    ADD INDEX account_follows_analytics (author_id, followed_at);

CREATE INDEX video_interaction_analytics ON video_interactions (video_id, created_at, kind);
CREATE INDEX video_comment_analytics ON video_comments (video_id, created_at);
