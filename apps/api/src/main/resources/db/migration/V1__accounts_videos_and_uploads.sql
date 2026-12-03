CREATE TABLE accounts (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    username VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    password_hash VARCHAR(100) CHARACTER SET ascii NOT NULL
) ENGINE=InnoDB;

CREATE TABLE auth_sessions (
    token_hash BINARY(32) PRIMARY KEY,
    owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    expires_at TIMESTAMP(6) NOT NULL,
    FOREIGN KEY (owner_id) REFERENCES accounts (id),
    INDEX auth_sessions_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE videos (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    title VARCHAR(140) NOT NULL,
    status VARCHAR(20) CHARACTER SET ascii NOT NULL,
    source_key VARCHAR(255) CHARACTER SET ascii,
    source_version VARCHAR(255) CHARACTER SET ascii,
    FOREIGN KEY (owner_id) REFERENCES accounts (id),
    CHECK (
        (status = 'PENDING_UPLOAD' AND source_key IS NULL AND source_version IS NULL)
        OR (status = 'UPLOADED' AND source_key IS NOT NULL AND source_version IS NOT NULL)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE upload_sessions (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    video_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    object_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    expected_size BIGINT NOT NULL,
    media_type VARCHAR(100) CHARACTER SET ascii NOT NULL,
    expires_at TIMESTAMP(6) NOT NULL,
    confirmed_version VARCHAR(255) CHARACTER SET ascii,
    FOREIGN KEY (video_id) REFERENCES videos (id)
) ENGINE=InnoDB;

CREATE TABLE request_keys (
    owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    operation VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    client_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    fingerprint BINARY(32) NOT NULL,
    resource_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (owner_id, operation, client_key),
    FOREIGN KEY (owner_id) REFERENCES accounts (id)
) ENGINE=InnoDB;
