CREATE TABLE creator_comment_hearts (
    comment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    FOREIGN KEY (comment_id) REFERENCES video_comments (id)
) ENGINE=InnoDB;

CREATE INDEX video_comment_author_reply ON video_comments (video_id, parent_id, account_id, seq);
