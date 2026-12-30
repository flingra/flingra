ALTER TABLE member_posts
    ADD COLUMN visibility VARCHAR(16) NOT NULL DEFAULT 'public' AFTER caption;

CREATE TABLE post_likes (
    post_id CHAR(32) NOT NULL,
    account_id VARCHAR(64) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (post_id, account_id),
    CONSTRAINT fk_post_likes_post FOREIGN KEY (post_id) REFERENCES member_posts (id) ON DELETE CASCADE,
    CONSTRAINT fk_post_likes_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
    KEY ix_post_likes_account_created (account_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
