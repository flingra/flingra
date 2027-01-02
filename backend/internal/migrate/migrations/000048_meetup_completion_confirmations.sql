ALTER TABLE meetup_payments
    ADD COLUMN payer_confirmed_at DATETIME(6) NULL;

ALTER TABLE meetup_payments
    ADD COLUMN recipient_confirmed_at DATETIME(6) NULL;

CREATE INDEX ix_meetup_payments_confirmation_release
    ON meetup_payments (status, payer_confirmed_at, recipient_confirmed_at);
