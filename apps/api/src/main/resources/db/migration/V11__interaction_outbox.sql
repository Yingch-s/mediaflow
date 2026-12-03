CREATE TABLE interaction_outbox (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    shard TINYINT UNSIGNED NOT NULL,
    event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    like_delta BIGINT NOT NULL DEFAULT 0,
    bookmark_delta BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    next_attempt_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (video_id, shard),
    INDEX interaction_outbox_due (next_attempt_at, event_id),
    FOREIGN KEY (video_id) REFERENCES videos (id),
    CHECK (shard < 32)
) ENGINE=InnoDB;

ALTER TABLE video_interactions ADD INDEX video_interactions_totals (video_id, kind, account_id);
