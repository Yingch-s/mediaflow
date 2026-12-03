CREATE TABLE account_follows (
    follower_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    author_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (follower_id, author_id),
    INDEX account_follows_author (author_id, follower_id),
    FOREIGN KEY (follower_id) REFERENCES accounts (id),
    FOREIGN KEY (author_id) REFERENCES accounts (id),
    CHECK (follower_id <> author_id)
) ENGINE=InnoDB;

CREATE TABLE video_tags (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    tag VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    PRIMARY KEY (video_id, tag),
    INDEX video_tags_topic (tag, video_id),
    FOREIGN KEY (video_id) REFERENCES videos (id)
) ENGINE=InnoDB;

ALTER TABLE videos ADD INDEX videos_author_discovery (owner_id, published_at DESC, id DESC);
