CREATE TABLE meetup_payment_schedules (
    id CHAR(32) NOT NULL PRIMARY KEY,
    payment_id CHAR(32) NOT NULL,
    proposed_by_id VARCHAR(64) COLLATE utf8mb4_0900_ai_ci NOT NULL,
    accepted_by_id VARCHAR(64) COLLATE utf8mb4_0900_ai_ci NULL,
    scheduled_at DATETIME(6) NOT NULL,
    venue VARCHAR(240) NOT NULL,
    public_venue_confirmed BOOLEAN NOT NULL,
    status ENUM('proposed', 'confirmed', 'replaced', 'cancelled') NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
        ON UPDATE CURRENT_TIMESTAMP(6),
    CONSTRAINT fk_meetup_schedule_payment
        FOREIGN KEY (payment_id) REFERENCES meetup_payments (id) ON DELETE CASCADE,
    CONSTRAINT fk_meetup_schedule_proposer
        FOREIGN KEY (proposed_by_id) REFERENCES accounts (id) ON DELETE CASCADE,
    CONSTRAINT fk_meetup_schedule_acceptor
        FOREIGN KEY (accepted_by_id) REFERENCES accounts (id) ON DELETE SET NULL,
    KEY ix_meetup_schedule_payment_status (payment_id, status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE safety_check_ins
    ADD COLUMN meetup_schedule_id CHAR(32) NULL,
    ADD UNIQUE KEY uq_safety_check_in_meetup_schedule (meetup_schedule_id),
    ADD CONSTRAINT fk_safety_check_in_meetup_schedule
        FOREIGN KEY (meetup_schedule_id)
        REFERENCES meetup_payment_schedules (id) ON DELETE SET NULL;

CREATE TABLE payout_deduction_settings (
    id ENUM('vat', 'transfer_fee', 'app_fee', 'other') NOT NULL PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    mode ENUM('percentage', 'fixed') NOT NULL DEFAULT 'percentage',
    value DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    updated_by_admin_id CHAR(32) NULL,
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
        ON UPDATE CURRENT_TIMESTAMP(6),
    CONSTRAINT fk_payout_deduction_admin
        FOREIGN KEY (updated_by_admin_id) REFERENCES admin_users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO payout_deduction_settings (id, enabled, mode, value) VALUES
    ('vat', FALSE, 'percentage', 0.00),
    ('transfer_fee', FALSE, 'fixed', 0.00),
    ('app_fee', FALSE, 'percentage', 0.00),
    ('other', FALSE, 'fixed', 0.00);

ALTER TABLE payout_requests
    ADD COLUMN net_amount_kobo BIGINT UNSIGNED NULL AFTER amount_kobo,
    ADD COLUMN deduction_amount_kobo BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER net_amount_kobo,
    ADD COLUMN fee_wallet_transaction_id CHAR(32) NULL AFTER wallet_transaction_id;

UPDATE payout_requests
SET net_amount_kobo = amount_kobo
WHERE net_amount_kobo IS NULL;

ALTER TABLE payout_requests
    MODIFY net_amount_kobo BIGINT UNSIGNED NOT NULL;
