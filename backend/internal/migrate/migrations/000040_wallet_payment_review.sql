ALTER TABLE wallet_payment_intents
    ADD COLUMN verification_details JSON NULL AFTER authorization_url;

UPDATE wallet_payment_intents i
SET i.status = 'needs_review',
    i.verification_details = (
        SELECT e.metadata
        FROM platform_audit_events e
        WHERE e.event_type = 'wallet.top_up_verification_mismatch'
          AND JSON_UNQUOTE(JSON_EXTRACT(e.metadata, '$.reference')) = i.reference
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT 1
    ),
    i.updated_at = CURRENT_TIMESTAMP(6)
WHERE i.status IN ('pending', 'initializing')
  AND EXISTS (
      SELECT 1
      FROM platform_audit_events e
      WHERE e.event_type = 'wallet.top_up_verification_mismatch'
        AND JSON_UNQUOTE(JSON_EXTRACT(e.metadata, '$.reference')) = i.reference
  );
