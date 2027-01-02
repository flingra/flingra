ALTER TABLE member_posts
    ADD COLUMN price_kobo BIGINT UNSIGNED NULL AFTER caption;

CREATE TABLE IF NOT EXISTS photo_post_pricing (
    id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
    min_price_naira INT UNSIGNED NOT NULL,
    max_price_naira INT UNSIGNED NOT NULL,
    updated_by_admin_id CHAR(32) COLLATE utf8mb4_0900_ai_ci NULL,
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
        ON UPDATE CURRENT_TIMESTAMP(6),
    CONSTRAINT fk_photo_post_pricing_admin
        FOREIGN KEY (updated_by_admin_id) REFERENCES admin_users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO photo_post_pricing (id, min_price_naira, max_price_naira)
VALUES (1, 1, 1000000)
ON DUPLICATE KEY UPDATE id = VALUES(id);

CREATE TABLE IF NOT EXISTS member_post_unlocks (
    post_id CHAR(32) COLLATE utf8mb4_0900_ai_ci NOT NULL,
    buyer_id VARCHAR(64) COLLATE utf8mb4_0900_ai_ci NOT NULL,
    creator_id VARCHAR(64) COLLATE utf8mb4_0900_ai_ci NOT NULL,
    price_kobo BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (post_id, buyer_id),
    CONSTRAINT fk_member_post_unlock_post
        FOREIGN KEY (post_id) REFERENCES member_posts (id) ON DELETE CASCADE,
    CONSTRAINT fk_member_post_unlock_buyer
        FOREIGN KEY (buyer_id) REFERENCES accounts (id) ON DELETE CASCADE,
    CONSTRAINT fk_member_post_unlock_creator
        FOREIGN KEY (creator_id) REFERENCES accounts (id) ON DELETE CASCADE,
    KEY ix_member_post_unlock_buyer_created (buyer_id, created_at),
    KEY ix_member_post_unlock_creator_created (creator_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
