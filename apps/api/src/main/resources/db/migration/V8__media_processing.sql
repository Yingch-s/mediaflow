CREATE TABLE media_jobs (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    status VARCHAR(20) CHARACTER SET ascii NOT NULL,
    progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
    queued_at TIMESTAMP(6) NOT NULL,
    started_at TIMESTAMP(6) NULL,
    completed_at TIMESTAMP(6) NULL,
    asset_prefix VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin,
    error_code VARCHAR(40) CHARACTER SET ascii,
    FOREIGN KEY (video_id) REFERENCES videos (id)
) ENGINE=InnoDB;

CREATE TABLE media_outbox (
    event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    event_json JSON NOT NULL,
    created_at TIMESTAMP(6) NOT NULL,
    INDEX media_outbox_delivery (created_at, event_id),
    FOREIGN KEY (video_id) REFERENCES videos (id)
) ENGINE=InnoDB;
