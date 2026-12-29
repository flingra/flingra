ALTER TABLE media_objects
    MODIFY purpose ENUM(
        'profile-photo',
        'identity-document',
        'status-media',
        'profile-video',
        'post-video',
        'chat-attachment',
        'dojah-identity-document',
        'dojah-identity-document-back',
        'dojah-identity-selfie'
    ) NOT NULL;

CREATE TABLE dojah_verifications (
    id CHAR(32) COLLATE utf8mb4_0900_ai_ci NOT NULL PRIMARY KEY,
    account_id VARCHAR(64) COLLATE utf8mb4_0900_ai_ci NOT NULL,
    local_reference VARCHAR(64) NOT NULL,
    dojah_reference VARCHAR(128) NULL,
    ucode VARCHAR(128) NULL,
    document_type ENUM('NIN', 'BVN') NOT NULL,
    status VARCHAR(24) NOT NULL,
    provider_status VARCHAR(32) NULL,
    result_reason VARCHAR(48) NULL,
    previous_document_status VARCHAR(24) NOT NULL,
    previous_document_type VARCHAR(24) NULL,
    consent_version VARCHAR(32) NOT NULL,
    consented_at DATETIME(6) NOT NULL,
    document_media_id CHAR(32) COLLATE utf8mb4_0900_ai_ci NULL,
    document_back_media_id CHAR(32) COLLATE utf8mb4_0900_ai_ci NULL,
    selfie_media_id CHAR(32) COLLATE utf8mb4_0900_ai_ci NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
        ON UPDATE CURRENT_TIMESTAMP(6),
    completed_at DATETIME(6) NULL,
    CONSTRAINT uq_dojah_verifications_local_reference UNIQUE (local_reference),
    CONSTRAINT uq_dojah_verifications_provider_reference UNIQUE (dojah_reference),
    CONSTRAINT fk_dojah_verifications_account
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
    CONSTRAINT fk_dojah_verifications_document
        FOREIGN KEY (document_media_id) REFERENCES media_objects (id) ON DELETE SET NULL,
    CONSTRAINT fk_dojah_verifications_document_back
        FOREIGN KEY (document_back_media_id) REFERENCES media_objects (id) ON DELETE SET NULL,
    CONSTRAINT fk_dojah_verifications_selfie
        FOREIGN KEY (selfie_media_id) REFERENCES media_objects (id) ON DELETE SET NULL,
    KEY ix_dojah_verifications_account_created (account_id, created_at, id),
    KEY ix_dojah_verifications_status_updated (status, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
