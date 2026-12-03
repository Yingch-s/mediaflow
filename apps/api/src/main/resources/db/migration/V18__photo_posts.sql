ALTER TABLE videos
    ADD COLUMN media_kind VARCHAR(8) CHARACTER SET ascii NOT NULL DEFAULT 'VIDEO',
    ADD COLUMN photo_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
    ADD CONSTRAINT videos_media_kind CHECK (
        (media_kind = 'VIDEO' AND photo_count = 0)
        OR (media_kind = 'PHOTO' AND photo_count BETWEEN 1 AND 9)
    );

CREATE TABLE photo_assets (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    slot TINYINT UNSIGNED NOT NULL,
    media_type VARCHAR(12) CHARACTER SET ascii NOT NULL,
    size_bytes INT UNSIGNED NOT NULL,
    sha256 CHAR(44) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    source_version VARCHAR(255) CHARACTER SET ascii,
    PRIMARY KEY (video_id, slot),
    FOREIGN KEY (video_id) REFERENCES videos (id),
    CHECK (slot BETWEEN 1 AND 9)
) ENGINE=InnoDB;
