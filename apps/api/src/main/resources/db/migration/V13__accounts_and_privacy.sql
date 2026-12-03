ALTER TABLE accounts
    ADD COLUMN role VARCHAR(16) CHARACTER SET ascii NOT NULL DEFAULT 'USER',
    ADD COLUMN display_name VARCHAR(80) CHARACTER SET utf8mb4 NULL,
    ADD COLUMN bio VARCHAR(300) CHARACTER SET utf8mb4 NOT NULL DEFAULT '',
    ADD COLUMN private_account BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN avatar_revision CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD CONSTRAINT accounts_valid_role CHECK (role IN ('USER', 'ADMIN'));

CREATE TABLE account_handles (
    handle VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    FOREIGN KEY (account_id) REFERENCES accounts (id)
) ENGINE=InnoDB;

INSERT INTO account_handles (handle, account_id) SELECT username, id FROM accounts;

CREATE TABLE account_avatars (
    account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    image MEDIUMBLOB NOT NULL,
    FOREIGN KEY (account_id) REFERENCES accounts (id)
) ENGINE=InnoDB;

CREATE TABLE account_follow_requests (
    author_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    follower_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (author_id, follower_id),
    FOREIGN KEY (author_id) REFERENCES accounts (id),
    FOREIGN KEY (follower_id) REFERENCES accounts (id),
    CHECK (author_id <> follower_id)
) ENGINE=InnoDB;
