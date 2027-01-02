CREATE TABLE payout_processing_control (
    id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    reason VARCHAR(500) NULL,
    updated_by_admin_id CHAR(32) NULL,
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
        ON UPDATE CURRENT_TIMESTAMP(6),
    CONSTRAINT chk_payout_processing_control_singleton CHECK (id = 1),
    CONSTRAINT fk_payout_processing_control_admin
        FOREIGN KEY (updated_by_admin_id) REFERENCES admin_users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO payout_processing_control (id, enabled, reason)
VALUES (1, FALSE, 'Payout processing paused pending admin review');

CREATE TABLE payout_webhook_events (
    id CHAR(32) NOT NULL PRIMARY KEY,
    reference VARCHAR(100) NOT NULL,
    event_type VARCHAR(32) NOT NULL,
    payload JSON NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    received_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    processed_at DATETIME(6) NULL,
    UNIQUE KEY uq_payout_webhook_reference_event (reference, event_type),
    KEY ix_payout_webhook_status_received (status, received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
