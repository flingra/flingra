ALTER TABLE profiles
    MODIFY COLUMN totp_secret VARCHAR(255) NULL,
    ADD COLUMN totp_last_used_step BIGINT NULL;

ALTER TABLE admin_users
    MODIFY COLUMN totp_secret VARCHAR(255) NULL,
    MODIFY COLUMN totp_pending_secret VARCHAR(255) NULL,
    ADD COLUMN totp_last_used_step BIGINT NULL;
