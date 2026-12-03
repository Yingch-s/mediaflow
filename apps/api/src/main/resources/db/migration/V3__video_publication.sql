ALTER TABLE videos
    ADD COLUMN published_at TIMESTAMP(6) NULL DEFAULT NULL,
    ADD INDEX videos_published_id (published_at DESC, id DESC),
    ADD CONSTRAINT videos_publication_requires_upload
        CHECK (published_at IS NULL OR status = 'UPLOADED');
