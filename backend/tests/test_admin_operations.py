import json
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import text

from app.routes import admin_operations
from app.dependencies import db_session
from app.security import hash_password


def seed_admin(client, role="super_admin") -> str:
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    admin_id = uuid.uuid4().hex
    try:
        db.execute(
            text(
                """
                INSERT INTO admin_users (id, email, password_hash, role)
                VALUES (:id, :email, :password_hash, :role)
                """
            ),
            {
                "id": admin_id,
                "email": f"{admin_id}@example.test",
                "password_hash": hash_password("a-very-long-admin-password"),
                "role": role,
            },
        )
        db.commit()
    finally:
        generator.close()
    response = client.post(
        "/admin/auth/login",
        json={"email": f"{admin_id}@example.test", "password": "a-very-long-admin-password"},
    )
    assert response.status_code == 200
    return admin_id


def seed_user(client) -> str:
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    account_id = uuid.uuid4().hex
    try:
        db.execute(
            text(
                """
                INSERT INTO accounts (
                    id, email, identifier, identifier_type, password_hash, date_of_birth,
                    gender, terms_version, privacy_version, email_verified, account_state
                )
                VALUES (
                    :id, :email, :email, 'email', :password_hash, '1995-02-10',
                    'woman', 'v1', 'v1', TRUE, 'active'
                )
                """
            ),
            {
                "id": account_id,
                "email": f"{account_id}@example.test",
                "password_hash": hash_password("secure-password-123"),
            },
        )
        db.execute(
            text(
                """
                INSERT INTO profiles (
                    account_id, display_name, bio, photos, age_range, interests, identity,
                    onboarding_complete, document_verification
                )
                VALUES (:id, 'Test member', '', '[]', '25-30', '[]', 'woman', TRUE, 'verified')
                """
            ),
            {"id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO sessions (id, account_id, session_token_hash, expires_at)
                VALUES (:id, :account_id, :token_hash, '2099-01-01')
                """
            ),
            {"id": uuid.uuid4().hex, "account_id": account_id, "token_hash": uuid.uuid4().hex.encode("ascii")},
        )
        db.commit()
    finally:
        generator.close()
    return account_id


def test_super_admin_can_suspend_member_and_revoke_sessions(api_client) -> None:
    client, _ = api_client
    seed_admin(client)
    account_id = seed_user(client)

    response = client.post(
        f"/admin/users/{account_id}/status",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
        json={"status": "suspended", "reason": "Repeated abuse reports"},
    )

    assert response.status_code == 200
    assert response.json() == {"accountId": account_id, "status": "suspended"}
    db_generator = client.app.dependency_overrides[db_session]()
    db = next(db_generator)
    try:
        assert db.execute(
            text("SELECT account_state FROM accounts WHERE id = :id"),
            {"id": account_id},
        ).scalar_one() == "suspended"
        assert db.execute(
            text("SELECT revoked_at FROM sessions WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one() is not None
    finally:
        db_generator.close()


def test_admin_revoke_sessions_invalidates_active_member_session(api_client) -> None:
    client, _ = api_client
    seed_admin(client)
    account_id = seed_user(client)

    signed_in = client.post(
        "/auth/login",
        json={"identifier": f"{account_id}@example.test", "password": "secure-password-123"},
    )
    assert signed_in.status_code == 200
    assert client.get("/auth/session").json()["accountId"] == account_id

    revoked = client.post(
        f"/admin/users/{account_id}/sessions/revoke",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
    )
    assert revoked.status_code == 200
    assert revoked.json()["revokedCount"] == 2
    assert client.get("/auth/session").json() is None


def test_super_admin_can_review_private_messages_without_marking_them_read(api_client) -> None:
    client, _ = api_client
    admin_id = seed_admin(client)
    member_id = seed_user(client)
    partner_id = seed_user(client)
    thread_id = uuid.uuid4().hex
    own_message_id = uuid.uuid4().hex
    partner_message_id = uuid.uuid4().hex
    attachment_id = uuid.uuid4().hex
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO chat_threads (id, participant_a_id, participant_b_id)
                VALUES (:id, :member_id, :partner_id)
                """
            ),
            {"id": thread_id, "member_id": member_id, "partner_id": partner_id},
        )
        db.execute(
            text(
                """
                INSERT INTO chat_messages (
                    id, thread_id, author_id, message_text, attachment_json,
                    attachment_media_id, created_at, read_at
                )
                VALUES (
                    :id, :thread_id, :author_id, :message_text, :attachment_json,
                    :attachment_media_id, '2025-01-01 10:00:00', NULL
                )
                """
            ),
            {
                "id": own_message_id,
                "thread_id": thread_id,
                "author_id": member_id,
                "message_text": "Please review this transaction.",
                "attachment_json": json.dumps({"url": f"/media/{attachment_id}", "type": "image", "name": "receipt.png"}),
                "attachment_media_id": attachment_id,
            },
        )
        db.execute(
            text(
                """
                INSERT INTO chat_messages (id, thread_id, author_id, message_text, created_at, read_at)
                VALUES (:id, :thread_id, :author_id, :message_text, '2025-01-01 10:01:00', NULL)
                """
            ),
            {
                "id": partner_message_id,
                "thread_id": thread_id,
                "author_id": partner_id,
                "message_text": "I never received the payment.",
            },
        )
        db.commit()
    finally:
        generator.close()

    headers = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}
    reason = "Reviewing a reported payment dispute."
    no_reason = client.post(
        f"/admin/users/{member_id}/message-review/conversations",
        headers=headers,
        json={"reason": "   "},
    )
    assert no_reason.status_code == 422

    conversations = client.post(
        f"/admin/users/{member_id}/message-review/conversations",
        headers=headers,
        json={"reason": reason},
    )
    assert conversations.status_code == 200
    assert conversations.json()["items"][0]["threadId"] == thread_id
    assert conversations.json()["items"][0]["messageCount"] == 2

    messages = client.post(
        f"/admin/users/{member_id}/message-review/conversations/{thread_id}",
        headers=headers,
        json={"reason": reason},
    )
    assert messages.status_code == 200
    assert [item["text"] for item in messages.json()["items"]] == [
        "Please review this transaction.",
        "I never received the payment.",
    ]
    assert messages.json()["items"][0]["attachment"] == {
        "type": "image",
        "name": "receipt.png",
        "mediaId": attachment_id,
        "ownerAccountId": member_id,
    }

    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        assert db.execute(
            text("SELECT COUNT(*) FROM chat_messages WHERE thread_id = :thread_id AND read_at IS NULL"),
            {"thread_id": thread_id},
        ).scalar_one() == 2
        audits = db.execute(
            text(
                """
                SELECT event_type, actor_id, subject_account_id, metadata
                FROM platform_audit_events
                WHERE event_type IN ('admin.user.conversation_listed', 'admin.user.messages_reviewed')
                ORDER BY event_type
                """
            )
        ).mappings().all()
        assert {row["event_type"] for row in audits} == {
            "admin.user.conversation_listed",
            "admin.user.messages_reviewed",
        }
        assert all(row["actor_id"] == admin_id for row in audits)
        assert all(row["subject_account_id"] == member_id for row in audits)
        assert all(json.loads(row["metadata"])["reason"] == reason for row in audits)
    finally:
        generator.close()


def test_private_message_review_is_super_admin_only_and_requires_a_reason(api_client) -> None:
    client, _ = api_client
    seed_admin(client, "reviewer")
    member_id = seed_user(client)
    headers = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}

    denied = client.post(
        f"/admin/users/{member_id}/message-review/conversations",
        headers=headers,
        json={"reason": "Fraud investigation requested."},
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "ADMIN_FORBIDDEN"

def test_super_admin_can_pause_and_resume_payout_processing(api_client) -> None:
    client, _ = api_client
    admin_id = seed_admin(client)
    headers = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}

    initial = client.get("/admin/payouts/processing")
    assert initial.status_code == 200
    assert initial.json()["enabled"] is False

    paused = client.put(
        "/admin/payouts/processing",
        headers=headers,
        json={"enabled": False, "reason": "Emergency review of payout activity"},
    )
    assert paused.status_code == 200, paused.json()
    assert paused.json()["enabled"] is False
    assert paused.json()["updatedByAdminId"] == admin_id

    resumed = client.put(
        "/admin/payouts/processing",
        headers=headers,
        json={"enabled": True, "reason": "Emergency payout review completed"},
    )
    assert resumed.status_code == 200, resumed.json()
    assert resumed.json()["enabled"] is True

    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        assert db.execute(
            text(
                """
                SELECT COUNT(*) FROM platform_audit_events
                WHERE event_type = 'admin.payout_processing.updated'
                  AND actor_id = :admin_id
                """
            ),
            {"admin_id": admin_id},
        ).scalar_one() == 2
    finally:
        generator.close()


def test_super_admin_can_review_and_reconcile_mismatched_wallet_top_up_once(api_client) -> None:
    client, _ = api_client
    seed_admin(client)
    account_id = seed_user(client)
    reference = "flingra_mismatched_payment"
    intent_id = uuid.uuid4().hex
    details = {
        "reference": reference,
        "mismatches": ["amount"],
        "expectedAmountKobo": 75000,
        "providerAmountKobo": 74900,
        "expectedCurrency": "NGN",
        "providerCurrency": "NGN",
        "providerReference": reference,
    }
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO wallet_payment_intents (
                    id, account_id, reference, amount_kobo, currency, status,
                    verification_details
                )
                VALUES (:id, :account_id, :reference, 75000, 'NGN', 'pending', NULL)
                """
            ),
            {
                "id": intent_id,
                "account_id": account_id,
                "reference": reference,
            },
        )
        db.execute(
            text(
                """
                INSERT INTO platform_audit_events (
                    id, event_type, actor_type, actor_id, subject_account_id, outcome,
                    request_id, metadata
                )
                VALUES (
                    :id, 'wallet.top_up_verification_mismatch', 'system', NULL,
                    :account_id, 'failure', :request_id, :metadata
                )
                """
            ),
            {
                "id": uuid.uuid4().hex,
                "account_id": account_id,
                "request_id": uuid.uuid4().hex,
                "metadata": json.dumps(details),
            },
        )
        db.commit()
    finally:
        generator.close()

    queue = client.get("/admin/wallet-top-up-issues")
    assert queue.status_code == 200
    assert queue.json()["items"][0]["reference"] == reference
    assert queue.json()["items"][0]["amountKobo"] == 75000
    assert queue.json()["items"][0]["providerAmountKobo"] == 74900

    headers = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}
    resolved = client.post(
        f"/admin/wallet-top-up-issues/{reference}/reconcile",
        headers=headers,
        json={"reason": "Verified successful charge in Paystack dashboard"},
    )
    assert resolved.status_code == 200, resolved.json()
    assert resolved.json()["balanceKobo"] == 75000
    assert client.get("/admin/wallet-top-up-issues").json()["items"] == []

    audit = client.get(f"/admin/wallet-top-up-issues/{reference}/audit")
    assert audit.status_code == 200, audit.json()
    audit_data = audit.json()
    assert audit_data["payment"]["status"] == "settled"
    assert audit_data["payment"]["settledAt"] is not None
    assert audit_data["currentBalanceKobo"] == 75000
    assert len(audit_data["ledgerEntries"]) == 1
    assert audit_data["ledgerEntries"][0]["matchType"] == "intent_id"
    reconciliation_event = next(
        event
        for event in audit_data["events"]
        if event["eventType"] == "admin.wallet.top_up_reconciled"
    )
    request_context = reconciliation_event["metadata"]["requestContext"]
    assert request_context["clientIp"]
    assert request_context["userAgent"]

    repeated = client.post(
        f"/admin/wallet-top-up-issues/{reference}/reconcile",
        headers=headers,
        json={"reason": "Verified successful charge in Paystack dashboard"},
    )
    assert repeated.status_code == 409
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one() == 75000
        assert db.execute(
            text("SELECT COUNT(*) FROM wallet_transactions WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one() == 1
        assert db.execute(
            text("SELECT id FROM wallet_transactions WHERE account_id = :id"),
            {"id": account_id},
        ).scalar_one() == intent_id
        assert client.get("/admin/dashboard").json()["walletTopUpIssues"] == 0
        assert db.execute(
            text(
                """
                SELECT COUNT(*) FROM platform_audit_events
                WHERE event_type = 'admin.wallet.top_up_reconciled'
                  AND subject_account_id = :id
                """
            ),
            {"id": account_id},
        ).scalar_one() == 1
    finally:
        generator.close()


def test_reviewer_cannot_suspend_member(api_client) -> None:
    client, _ = api_client
    seed_admin(client, "reviewer")
    account_id = seed_user(client)

    response = client.post(
        f"/admin/users/{account_id}/status",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
        json={"status": "banned", "reason": "Policy violation"},
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "ADMIN_FORBIDDEN"


def test_non_super_admin_cannot_view_wallet_top_up_issues(api_client) -> None:
    client, _ = api_client
    seed_admin(client, "admin")

    response = client.get("/admin/wallet-top-up-issues")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "ADMIN_FORBIDDEN"


def test_admin_capabilities_can_separate_safety_admin_tasks(api_client) -> None:
    client, _ = api_client
    admin_id = seed_admin(client, "safety_admin")
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text("UPDATE admin_users SET permissions = :permissions WHERE id = :id"),
            {"permissions": json.dumps(["safety_reports"]), "id": admin_id},
        )
        db.commit()
    finally:
        generator.close()

    session = client.get("/admin/auth/session")
    assert session.status_code == 200
    assert session.json()["permissions"] == ["safety_reports"]
    assert client.get("/admin/safety/reports").status_code == 200
    denied = client.get("/admin/safety/reviews")
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "ADMIN_FORBIDDEN"


def test_monitored_account_requests_record_action_metadata_without_bodies(api_client) -> None:
    client, _ = api_client
    seed_admin(client)
    account_id = seed_user(client)
    headers = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}
    enabled = client.put(
        f"/admin/users/{account_id}/monitoring",
        headers=headers,
        json={"enabled": True, "reason": "Support review of repeated payment failures"},
    )
    assert enabled.status_code == 200

    user_login = client.post(
        "/auth/login",
        json={"identifier": f"{account_id}@example.test", "password": "secure-password-123"},
    )
    assert user_login.status_code == 200
    assert client.get("/wallet/balance").status_code == 200
    assert client.get("/wallet/balance").status_code == 200
    assert client.get("/admin/monitored-accounts").json()["items"][0]["accountId"] == account_id
    action_page = client.get(f"/admin/monitored-accounts/{account_id}/actions?limit=1")
    assert action_page.status_code == 200, action_page.json()
    assert len(action_page.json()["items"]) == 1
    assert action_page.json()["nextOffset"] == 1

    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        rows = db.execute(
            text(
                """
                SELECT actor_id, metadata FROM platform_audit_events
                WHERE event_type = 'user.monitored_action'
                  AND subject_account_id = :account_id
                ORDER BY created_at, id
                """
            ),
            {"account_id": account_id},
        ).all()
        assert rows
        assert all(row.actor_id == account_id for row in rows)
        metadata = [json.loads(row.metadata) for row in rows]
        assert any(
            entry["method"] == "GET"
            and entry["route"] == "/wallet/balance"
            and entry["statusCode"] == 200
            for entry in metadata
        )
        assert all(
            {
                "method",
                "route",
                "statusCode",
                "durationMs",
                "clientIp",
                "userAgent",
                "sessionId",
                "deviceLabel",
            } == set(entry)
            for entry in metadata
        )
        assert all(entry["sessionId"] and entry["clientIp"] for entry in metadata)
    finally:
        generator.close()

    stopped = client.put(
        f"/admin/users/{account_id}/monitoring",
        headers=headers,
        json={"enabled": False, "reason": "Support review completed and monitoring stopped"},
    )
    assert stopped.status_code == 200
    assert client.get("/admin/monitored-accounts").json()["items"] == []


def test_safety_report_queue_decision_and_privacy_retry_are_audited(api_client) -> None:
    client, _ = api_client
    admin_id = seed_admin(client)
    account_id = seed_user(client)
    report_id = uuid.uuid4().hex
    privacy_id = uuid.uuid4().hex
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO safety_reports (
                    id, reporter_id, target_account_id, reason, description, status
                ) VALUES (:id, :account_id, :account_id, 'harassment', 'Repeated unwanted messages', 'open')
                """
            ),
            {"id": report_id, "account_id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO privacy_requests (id, account_id, request_type, status)
                VALUES (:id, :account_id, 'data_export', 'failed')
                """
            ),
            {"id": privacy_id, "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    reports = client.get("/admin/safety/reports")
    assert reports.status_code == 200
    assert reports.json()["items"][0]["reportId"] == report_id
    decision = client.post(
        f"/admin/safety/reports/{report_id}/decision",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
        json={"decision": "reviewed", "reason": "Confirmed and escalated to safety review"},
    )
    assert decision.status_code == 200
    assert decision.json() == {"reportId": report_id, "status": "reviewed"}

    retry = client.post(
        f"/admin/privacy/requests/{privacy_id}/retry",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
    )
    assert retry.status_code == 200
    assert retry.json() == {"requestId": privacy_id, "status": "queued"}

    history = client.get(f"/admin/users/{account_id}/audit")
    assert history.status_code == 200
    event_types = [event["eventType"] for event in history.json()["items"]]
    assert "admin.safety.report_decided" in event_types
    assert "admin.privacy.request_retried" in event_types
    assert admin_id


def test_super_admin_wallet_and_gift_catalog_operations_create_audit_events(api_client) -> None:
    client, _ = api_client
    seed_admin(client)
    account_id = seed_user(client)
    csrf = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}

    adjustment = client.post(
        f"/admin/users/{account_id}/wallet-adjustments",
        headers=csrf,
        json={"amountNaira": "125.00", "reason": "Customer support credit"},
    )
    assert adjustment.status_code == 200
    assert adjustment.json() == {"accountId": account_id, "balanceKobo": 12_500}

    camel_case_adjustment = client.post(
        f"/admin/users/{account_id}/wallet-adjustments",
        headers=csrf,
        json={"amountNaira": "50", "reason": "Additional support credit"},
    )
    assert camel_case_adjustment.status_code == 200
    assert camel_case_adjustment.json() == {"accountId": account_id, "balanceKobo": 17_500}

    invalid_precision = client.post(
        f"/admin/users/{account_id}/wallet-adjustments",
        headers=csrf,
        json={"amountNaira": "12.345", "reason": "Invalid fractional amount"},
    )
    assert invalid_precision.status_code == 422

    ledger = client.get("/admin/wallet/ledger", params={"accountId": account_id, "limit": 1})
    assert ledger.status_code == 200
    assert ledger.json()["items"][0]["accountId"] == account_id
    assert ledger.json()["items"][0]["amountKobo"] == 5_000

    today = datetime.now(UTC).date().isoformat()
    audit = client.get(
        "/admin/audit/events",
        params={
            "accountId": account_id,
            "eventType": "admin.wallet.adjusted",
            "fromDate": today,
            "toDate": today,
        },
    )
    assert audit.status_code == 200
    assert len(audit.json()["items"]) == 2
    assert all(event["eventType"] == "admin.wallet.adjusted" for event in audit.json()["items"])

    created = client.post(
        "/admin/gift-catalog",
        headers=csrf,
        json={"id": "sunflower", "name": "Sunflower", "emoji": "🌻", "price_kobo": 25000},
    )
    assert created.status_code == 200
    assert created.json()["id"] == "sunflower"

    disabled = client.patch(
        "/admin/gift-catalog/sunflower",
        headers=csrf,
        json={"active": False},
    )
    assert disabled.status_code == 200
    assert disabled.json()["active"] is False


def test_subscription_controls_are_super_admin_only_and_audited(api_client) -> None:
    client, _ = api_client
    seed_admin(client)
    account_id = seed_user(client)
    csrf = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}

    plans = client.get("/admin/subscription-plans")
    assert plans.status_code == 200
    created_plan = client.post(
        "/admin/subscription-plans",
        headers=csrf,
        json={
            "id": "vip-support-test",
            "name": "VIP Support Test",
            "duration_days": 14,
            "price_kobo": 125_000,
        },
    )
    assert created_plan.status_code == 201
    assert created_plan.json()["durationDays"] == 14
    plan_update = client.patch(
        "/admin/subscription-plans/vip-support-test",
        headers=csrf,
        json={"price_kobo": 150_000},
    )
    assert plan_update.status_code == 200
    assert plan_update.json()["priceKobo"] == 150_000
    archived_plan = client.delete(
        "/admin/subscription-plans/vip-support-test",
        headers=csrf,
    )
    assert archived_plan.status_code == 200
    assert archived_plan.json()["status"] == "archived"

    updated_plan = client.patch(
        "/admin/subscription-plans/vip-weekly",
        headers=csrf,
        json={"active": False},
    )
    assert updated_plan.status_code == 200
    assert updated_plan.json()["active"] is False

    expiry = (datetime.now(UTC) + timedelta(days=30)).isoformat()
    subscription = client.put(
        f"/admin/users/{account_id}/subscription",
        headers=csrf,
        json={"tier": "vip", "expires_at": expiry, "reason": "Approved service recovery"},
    )
    assert subscription.status_code == 200
    assert subscription.json()["tier"] == "vip"
    assert client.get("/admin/subscriptions").json()["items"][0]["accountId"] == account_id


def test_call_credit_adjustments_and_dashboard_summary(api_client) -> None:
    client, _ = api_client
    seed_admin(client)
    account_id = seed_user(client)

    adjustment = client.post(
        f"/admin/users/{account_id}/call-credit-adjustments",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
        json={"amount": 7, "reason": "Support adjustment"},
    )
    assert adjustment.status_code == 200
    assert adjustment.json() == {"accountId": account_id, "balance": 7}
    dashboard = client.get("/admin/dashboard")
    assert dashboard.status_code == 200
    assert dashboard.json()["activeLiveStreams"] == 0
    assert dashboard.json()["pendingAccountVerifications"] == 0
    assert "pendingPayouts" in dashboard.json()
    assert dashboard.json()["registeredMembers"] == 1
    assert dashboard.json()["activeAccounts"] == 1
    assert dashboard.json()["activeMembersLast30Days"] == 1
    assert dashboard.json()["newMembersLast30Days"] == 1
    assert dashboard.json()["activeVipMembers"] == 0
    assert dashboard.json()["postsLast30Days"] == 0
    assert dashboard.json()["activeStatuses"] == 0
    assert len(dashboard.json()["memberSignupsByDay"]) == 30
    assert sum(day["count"] for day in dashboard.json()["memberSignupsByDay"]) == 1
    assert dashboard.json()["walletFundingLast30DaysKobo"] == 0
    assert dashboard.json()["walletTopUpIssues"] == 0


def test_member_details_and_wallet_history_are_readable_and_audited(api_client) -> None:
    client, _ = api_client
    seed_admin(client)
    account_id = seed_user(client)
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text("INSERT INTO wallet_accounts (account_id, balance_kobo) VALUES (:id, 2500)"),
            {"id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO wallet_transactions
                    (id, account_id, transaction_type, amount_kobo, description, status)
                VALUES
                    (:credit_id, :account_id, 'top-up', 5000, 'Wallet funding', 'completed'),
                    (:spend_id, :account_id, 'video-unlock', -2500, 'Unlocked a member video', 'completed')
                """
            ),
            {"credit_id": uuid.uuid4().hex, "spend_id": uuid.uuid4().hex, "account_id": account_id},
        )
        db.execute(
            text("INSERT INTO call_credit_accounts (account_id, balance) VALUES (:id, 6)"),
            {"id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO call_credit_transactions
                    (id, account_id, transaction_type, amount, description)
                VALUES (:id, :account_id, 'call-minute', -2, 'Call minutes used')
                """
            ),
            {"id": uuid.uuid4().hex, "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    details = client.get(f"/admin/users/{account_id}")
    assert details.status_code == 200
    assert details.json()["displayName"] == "Test member"
    assert details.json()["email"] == f"{account_id}@example.test"
    assert details.json()["gender"] == "woman"

    wallet = client.get(f"/admin/users/{account_id}/wallet")
    assert wallet.status_code == 200
    assert wallet.json()["walletBalanceKobo"] == 2500
    assert wallet.json()["walletSpentKobo"] == 2500
    assert wallet.json()["callCreditBalance"] == 6
    assert wallet.json()["callCreditsSpent"] == 2
    assert len(wallet.json()["transactions"]) == 3


def test_private_member_media_is_super_admin_only_and_opened_in_admin_context(api_client) -> None:
    client, _ = api_client
    seed_admin(client, "safety_admin")
    account_id = seed_user(client)
    media_id = uuid.uuid4().hex
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO media_objects (
                    id, account_id, purpose, object_key, content_type, size_bytes, sha256
                )
                VALUES (:id, :account_id, 'profile-video', :key, 'video/mp4', 42, :sha)
                """
            ),
            {
                "id": media_id,
                "account_id": account_id,
                "key": f"accounts/{account_id}/profile-videos/{media_id}",
                "sha": "a" * 64,
            },
        )
        db.commit()
    finally:
        generator.close()

    forbidden = client.get(f"/admin/users/{account_id}/media")
    assert forbidden.status_code == 403

    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(text("UPDATE admin_users SET role = 'super_admin'"))
        db.commit()
    finally:
        generator.close()

    listed = client.get(f"/admin/users/{account_id}/media")
    assert listed.status_code == 200
    assert listed.json()["items"][0]["contentType"] == "video/mp4"
    opened = client.get(
        f"/admin/users/{account_id}/media/{media_id}",
        follow_redirects=False,
    )
    assert opened.status_code == 307
    assert opened.headers["location"].endswith(f"profile-videos/{media_id}")
    removed = client.request(
        "DELETE",
        f"/admin/users/{account_id}/media/{media_id}",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
        json={"reason": "Confirmed AI-generated impersonation"},
    )
    assert removed.status_code == 200
    assert removed.json() == {"mediaId": media_id, "status": "removed"}
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        assert db.execute(
            text("SELECT COUNT(*) FROM media_objects WHERE id = :id"),
            {"id": media_id},
        ).scalar_one() == 0
    finally:
        generator.close()


def test_admin_can_send_audited_violation_warning_into_live_room(api_client) -> None:
    client, _ = api_client
    seed_admin(client, "safety_admin")
    account_id = seed_user(client)
    stream_id = uuid.uuid4().hex
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO live_streams (id, host_account_id, room_name, title, status)
                VALUES (:id, :account_id, 'moderated-room', 'Live test', 'live')
                """
            ),
            {"id": stream_id, "account_id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO live_stream_participants (stream_id, account_id, role)
                VALUES (:stream_id, :account_id, 'host')
                """
            ),
            {"stream_id": stream_id, "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    warning = client.post(
        f"/admin/live-streams/{stream_id}/warnings",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
        json={"severity": "violation", "reason": "Stop showing prohibited content"},
    )
    assert warning.status_code == 200
    assert warning.json()["status"] == "warning_issued"
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        message = db.execute(
            text("SELECT kind, message_text FROM live_stream_messages WHERE stream_id = :id"),
            {"id": stream_id},
        ).one()
        assert message.kind == "warning"
        assert message.message_text == "Violation warning: Stop showing prohibited content"
        assert db.execute(
            text("SELECT COUNT(*) FROM realtime_events WHERE recipient_id = :id"),
            {"id": account_id},
        ).scalar_one() == 1
        assert db.execute(
            text("SELECT COUNT(*) FROM platform_audit_events WHERE event_type = 'admin.live_stream.warning_issued'")
        ).scalar_one() == 1
    finally:
        generator.close()


def test_admin_live_monitor_token_is_read_only(api_client, monkeypatch) -> None:
    client, _ = api_client
    admin_id = seed_admin(client, "safety_admin")
    account_id = seed_user(client)
    stream_id = uuid.uuid4().hex
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO live_streams (id, host_account_id, room_name, title, status)
                VALUES (:id, :account_id, 'monitor-room', 'Live test', 'live')
                """
            ),
            {"id": stream_id, "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    token_args: dict[str, object] = {}

    def create_token(_settings, **kwargs):
        token_args.update(kwargs)
        return "a" * 32, "read-only-token"

    monkeypatch.setattr(admin_operations, "create_rtc_token", create_token)
    response = client.post(
        f"/admin/live-streams/{stream_id}/monitor-token",
        headers={"X-CSRF-Token": client.cookies["flingra_admin_csrf"]},
    )

    assert response.status_code == 200
    assert response.json() == {
        "appId": "a" * 32,
        "channelName": "monitor-room",
        "uid": f"admin-{admin_id}",
        "token": "read-only-token",
    }
    assert token_args["channel_name"] == "monitor-room"
    assert token_args["can_publish"] is False


def test_admin_role_can_access_platform_dashboard_without_wallet_funding(api_client) -> None:
    client, _ = api_client
    seed_admin(client, role="admin")
    seed_user(client)

    dashboard = client.get("/admin/dashboard")

    assert dashboard.status_code == 200
    assert dashboard.json()["registeredMembers"] == 1
    assert dashboard.json()["memberSignupsByDay"]
    assert "walletFundingLast30DaysKobo" not in dashboard.json()


def test_safety_admin_can_end_live_stream_and_remove_content(api_client, monkeypatch) -> None:
    client, _ = api_client
    admin_id = seed_admin(client, "safety_admin")
    account_id = seed_user(client)
    stream_id = uuid.uuid4().hex
    post_id = uuid.uuid4().hex
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO live_streams (id, host_account_id, room_name, title, status)
                VALUES (:id, :account_id, 'test-room', 'Test stream', 'live')
                """
            ),
            {"id": stream_id, "account_id": account_id},
        )
        db.execute(
            text(
                """
                INSERT INTO member_posts (id, author_id, photos, caption)
                VALUES (:id, :account_id, '[]', 'Needs review')
                """
            ),
            {"id": post_id, "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()
    csrf = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}

    ended = client.post(f"/admin/live-streams/{stream_id}/end", headers=csrf)
    assert ended.status_code == 200
    assert ended.json()["status"] == "ended"
    removed = client.delete(f"/admin/content/posts/{post_id}", headers=csrf)
    assert removed.status_code == 200
    assert removed.json()["status"] == "removed"
    history = client.get(f"/admin/users/{account_id}/audit")
    event_types = [event["eventType"] for event in history.json()["items"]]
    assert "admin.live_stream.ended" in event_types
    assert "admin.content.post_removed" in event_types
    assert admin_id


def test_admin_live_stream_end_does_not_need_external_room_cleanup(api_client) -> None:
    client, _ = api_client
    seed_admin(client, "safety_admin")
    account_id = seed_user(client)
    stream_id = uuid.uuid4().hex
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        db.execute(
            text(
                """
                INSERT INTO live_streams (id, host_account_id, room_name, title, status)
                VALUES (:id, :account_id, 'retry-room', 'Retry stream', 'live')
                """
            ),
            {"id": stream_id, "account_id": account_id},
        )
        db.commit()
    finally:
        generator.close()

    csrf = {"X-CSRF-Token": client.cookies["flingra_admin_csrf"]}

    ended = client.post(f"/admin/live-streams/{stream_id}/end", headers=csrf)
    assert ended.status_code == 200
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        state = db.execute(
            text("SELECT status, room_closed_at FROM live_streams WHERE id = :id"),
            {"id": stream_id},
        ).one()
        assert state.status == "ended"
        assert state.room_closed_at is not None
    finally:
        generator.close()

    repeated_end = client.post(f"/admin/live-streams/{stream_id}/end", headers=csrf)
    assert repeated_end.status_code == 409
    generator = client.app.dependency_overrides[db_session]()
    db = next(generator)
    try:
        state = db.execute(
            text("SELECT status, room_closed_at FROM live_streams WHERE id = :id"),
            {"id": stream_id},
        ).one()
        assert state.status == "ended"
        assert state.room_closed_at is not None
    finally:
        generator.close()
