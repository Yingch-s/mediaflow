CREATE TABLE account_notifications (
    seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    recipient_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    actor_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    kind VARCHAR(24) CHARACTER SET ascii NOT NULL,
    subject_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    comment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    read_at TIMESTAMP(6) NULL,
    UNIQUE KEY notification_event (recipient_id, actor_id, kind, subject_id),
    INDEX notification_page (recipient_id, seq),
    INDEX notification_unread (recipient_id, read_at, seq),
    FOREIGN KEY (recipient_id) REFERENCES accounts (id),
    FOREIGN KEY (actor_id) REFERENCES accounts (id),
    FOREIGN KEY (video_id) REFERENCES videos (id)
) ENGINE=InnoDB;

CREATE TABLE chat_threads (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    first_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    second_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    initiator_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state VARCHAR(16) CHARACTER SET ascii NOT NULL,
    last_seq BIGINT NOT NULL DEFAULT 0,
    UNIQUE KEY chat_pair (first_id, second_id),
    CHECK (first_id < second_id AND initiator_id IN (first_id, second_id)),
    CHECK (state IN ('PENDING', 'ACTIVE', 'REJECTED')),
    FOREIGN KEY (first_id) REFERENCES accounts (id),
    FOREIGN KEY (second_id) REFERENCES accounts (id)
) ENGINE=InnoDB;

CREATE TABLE chat_members (
    owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    thread_id BIGINT NOT NULL,
    read_through BIGINT NOT NULL DEFAULT 0,
    hidden_through BIGINT NOT NULL DEFAULT 0,
    hidden BOOLEAN NOT NULL DEFAULT FALSE,
    pinned BOOLEAN NOT NULL DEFAULT FALSE,
    muted BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (owner_id, thread_id),
    FOREIGN KEY (thread_id) REFERENCES chat_threads (id),
    FOREIGN KEY (owner_id) REFERENCES accounts (id)
) ENGINE=InnoDB;

CREATE TABLE chat_messages (
    seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    message_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    thread_id BIGINT NOT NULL,
    sender_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    content VARCHAR(1000) CHARACTER SET utf8mb4 NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX chat_message_page (thread_id, seq),
    FOREIGN KEY (thread_id) REFERENCES chat_threads (id),
    FOREIGN KEY (sender_id) REFERENCES accounts (id)
) ENGINE=InnoDB;
