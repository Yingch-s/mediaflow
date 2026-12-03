ALTER TABLE videos
    ADD COLUMN created_at TIMESTAMP(6) NULL DEFAULT NULL,
    ADD INDEX videos_owner_created_id (owner_id, created_at DESC, id DESC);
