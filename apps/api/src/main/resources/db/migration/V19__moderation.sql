ALTER TABLE accounts
    ADD COLUMN suspended_at TIMESTAMP(6) NULL,
    ADD COLUMN moderation_revision BIGINT UNSIGNED NOT NULL DEFAULT 0;

ALTER TABLE videos
    ADD COLUMN removed_at TIMESTAMP(6) NULL,
    ADD COLUMN moderation_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
    ADD CONSTRAINT removed_work_unpublished CHECK (removed_at IS NULL OR published_at IS NULL);

CREATE TABLE content_reports (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    reporter_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    publication_at TIMESTAMP(6) NOT NULL,
    reason VARCHAR(500) NOT NULL,
    state VARCHAR(12) CHARACTER SET ascii NOT NULL DEFAULT 'OPEN',
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    resolved_at TIMESTAMP(6) NULL,
    resolved_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    resolution_note VARCHAR(500) NULL,
    FOREIGN KEY (video_id) REFERENCES videos(id),
    FOREIGN KEY (reporter_id) REFERENCES accounts(id),
    FOREIGN KEY (resolved_by) REFERENCES accounts(id),
    UNIQUE KEY one_report_per_publication (video_id, reporter_id, publication_at),
    INDEX report_queue (state, created_at DESC, id DESC),
    INDEX report_history (created_at DESC, id DESC),
    CHECK ((state = 'OPEN' AND resolved_at IS NULL AND resolved_by IS NULL AND resolution_note IS NULL)
        OR (state IN ('DISMISSED', 'TAKEN_DOWN') AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND resolution_note IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE moderation_actions (
    sequence_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    actor_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    target_type VARCHAR(8) CHARACTER SET ascii NOT NULL,
    target_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    report_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    action VARCHAR(24) CHARACTER SET ascii NOT NULL,
    note VARCHAR(500) NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    FOREIGN KEY (actor_id) REFERENCES accounts(id),
    FOREIGN KEY (report_id) REFERENCES content_reports(id),
    INDEX moderation_target (target_type, target_id, sequence_id DESC),
    CHECK (target_type IN ('WORK', 'ACCOUNT'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
