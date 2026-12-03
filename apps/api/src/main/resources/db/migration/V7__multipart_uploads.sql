CREATE TABLE multipart_uploads (
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    storage_upload_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    object_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    expected_size BIGINT NOT NULL,
    part_checksums TEXT CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    expires_at TIMESTAMP(6) NOT NULL,
    confirmed_version VARCHAR(255) CHARACTER SET ascii,
    FOREIGN KEY (video_id) REFERENCES videos (id),
    INDEX multipart_expiry (confirmed_version, expires_at)
) ENGINE=InnoDB;
