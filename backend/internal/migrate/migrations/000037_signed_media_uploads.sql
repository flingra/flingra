ALTER TABLE media_objects
    MODIFY sha256 CHAR(64) NULL;

CREATE TABLE media_upload_intents (
    id CHAR(32) COLLATE utf8mb4_0900_ai_ci NOT NULL PRIMARY KEY,
    account_id VARCHAR(64) COLLATE utf8mb4_0900_ai_ci NOT NULL,
    purpose ENUM('profile-video', 'post-video', 'status-media') NOT NULL,
    object_key VARCHAR(512) NOT NULL UNIQUE,
    content_type VARCHAR(100) NOT NULL,
    expected_size_bytes INT UNSIGNED NOT NULL,
    max_size_bytes INT UNSIGNED NOT NULL,
    status ENUM('pending', 'processing') NOT NULL DEFAULT 'pending',
    expires_at DATETIME(6) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    KEY ix_media_upload_intents_expiry (expires_at),
    KEY ix_media_upload_intents_account (account_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
