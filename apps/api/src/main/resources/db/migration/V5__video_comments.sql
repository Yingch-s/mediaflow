ALTER TABLE videos ADD COLUMN comment_count BIGINT UNSIGNED NOT NULL DEFAULT 0;

CREATE TABLE video_comments (
    seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    parent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
    content VARCHAR(500) DEFAULT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    reply_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
    INDEX video_comment_page (video_id, parent_id, seq DESC),
    FOREIGN KEY (video_id) REFERENCES videos (id),
    FOREIGN KEY (account_id) REFERENCES accounts (id),
    FOREIGN KEY (parent_id) REFERENCES video_comments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
