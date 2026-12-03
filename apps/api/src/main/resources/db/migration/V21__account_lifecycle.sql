ALTER TABLE accounts
    ADD COLUMN deactivated_at TIMESTAMP(6) NULL,
    ADD COLUMN deleted_at TIMESTAMP(6) NULL,
    ADD COLUMN inactive BOOLEAN GENERATED ALWAYS AS
        (suspended_at IS NOT NULL OR deactivated_at IS NOT NULL OR deleted_at IS NOT NULL) STORED;

CREATE TABLE account_name_slots (
    handle_hash BINARY(32) PRIMARY KEY,
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    retired BOOLEAN NOT NULL DEFAULT FALSE,
    FOREIGN KEY (account_id) REFERENCES accounts(id),
    INDEX account_slot_owner (account_id)
) ENGINE=InnoDB;

INSERT INTO account_name_slots (handle_hash, account_id)
SELECT UNHEX(SHA2(handle, 256)), account_id FROM account_handles;

CREATE TABLE account_appeals (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    suspension_revision BIGINT UNSIGNED NOT NULL,
    explanation VARCHAR(1000) NOT NULL,
    state VARCHAR(12) CHARACTER SET ascii NOT NULL DEFAULT 'OPEN',
    submitted_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    decided_at TIMESTAMP(6) NULL,
    decided_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    decision_note VARCHAR(500) NULL,
    UNIQUE KEY appeal_suspension (account_id, suspension_revision),
    INDEX appeal_queue (state, submitted_at DESC, id DESC),
    FOREIGN KEY (account_id) REFERENCES accounts(id),
    FOREIGN KEY (decided_by) REFERENCES accounts(id),
    CHECK ((state = 'OPEN' AND decided_at IS NULL AND decided_by IS NULL AND decision_note IS NULL)
        OR (state IN ('APPROVED','REJECTED','SUPERSEDED') AND decided_at IS NOT NULL AND decided_by IS NOT NULL AND decision_note IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE account_media_purge (
    work_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    due_at TIMESTAMP(6) NOT NULL,
    FOREIGN KEY (account_id) REFERENCES accounts(id),
    INDEX purge_due (due_at, work_id)
) ENGINE=InnoDB;

ALTER TABLE video_interactions ADD INDEX account_activity_interaction (account_id, video_id);
ALTER TABLE video_comments ADD INDEX account_activity_comment (account_id, video_id, seq);
ALTER TABLE chat_messages ADD INDEX account_activity_message (sender_id, seq);
