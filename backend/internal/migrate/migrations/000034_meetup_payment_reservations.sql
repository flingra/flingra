ALTER TABLE meetup_payments
    ADD COLUMN funds_reserved BOOLEAN NOT NULL DEFAULT FALSE AFTER status,
    ADD COLUMN expires_at DATETIME(6) NULL AFTER resolved_at,
    ADD KEY ix_meetup_payments_pending_expiry (status, expires_at);
