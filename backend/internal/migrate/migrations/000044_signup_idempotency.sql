ALTER TABLE accounts
    ADD COLUMN signup_idempotency_key VARCHAR(128) NULL,
    ADD UNIQUE KEY uq_accounts_signup_idempotency_key (signup_idempotency_key);
