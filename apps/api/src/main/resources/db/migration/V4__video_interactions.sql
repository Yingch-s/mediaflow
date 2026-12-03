ALTER TABLE videos
    ADD COLUMN like_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN bookmark_count BIGINT UNSIGNED NOT NULL DEFAULT 0;

CREATE TABLE video_interactions (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    kind VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (video_id, account_id, kind),
    FOREIGN KEY (video_id) REFERENCES videos (id),
    FOREIGN KEY (account_id) REFERENCES accounts (id),
    CHECK (kind IN ('LIKE', 'BOOKMARK'))
) ENGINE=InnoDB;
