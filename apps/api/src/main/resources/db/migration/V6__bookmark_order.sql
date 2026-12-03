ALTER TABLE video_interactions
    ADD COLUMN created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    ADD INDEX video_interactions_account_order (account_id, kind, created_at DESC, video_id DESC);
