import json
from datetime import UTC, datetime, timedelta

from sqlalchemy import text

from app.dependencies import db_session
from app.routes.chat import expire_pending_meetup_payments
from app.wallet import debit_wallet
from test_admin_audit import admin_login, seed_admin, set_admin_role
from test_discovery import _create_candidate, _create_viewer


def _session(client):
    generator = client.app.dependency_overrides[db_session]()
    return next(generator), generator


def _create_payment_context(client, monkeypatch, balance_kobo: int):
    payer_id = _create_viewer(client, monkeypatch)
    recipient_id = _create_candidate(client)
    csrf = client.cookies["flingra_csrf"]
    db, generator = _session(client)
    try:
        db.execute(
            text("INSERT INTO wallet_accounts (account_id, balance_kobo) VALUES (:id, :balance)"),
            {"id": payer_id, "balance": balance_kobo},
        )
        db.commit()
        session_id = db.execute(
            text("SELECT id FROM sessions WHERE account_id = :account_id"),
            {"account_id": payer_id},
        ).scalar_one()
    finally:
        generator.close()

    interest = client.post(
        "/chat/interests",
        headers={"X-CSRF-Token": csrf},
        json={"targetId": recipient_id},
    )
    assert interest.status_code == 201
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE sessions SET account_id = :recipient_id WHERE id = :session_id"),
            {"recipient_id": recipient_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()
    accepted = client.post(
        f"/chat/interests/{interest.json()['id']}/accept",
        headers={"X-CSRF-Token": csrf},
    )
    assert accepted.status_code == 200
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE sessions SET account_id = :payer_id WHERE id = :session_id"),
            {"payer_id": payer_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()

    thread = client.post(
        "/chat/threads",
        headers={"X-CSRF-Token": csrf},
        json={"otherId": recipient_id},
    )
    assert thread.status_code == 200
    return payer_id, recipient_id, csrf, session_id, thread.json()["id"]


def _set_session_account(client, session_id: str, account_id: str) -> None:
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE sessions SET account_id = :account_id WHERE id = :session_id"),
            {"account_id": account_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()


def test_meetup_payment_dispute_is_admin_resolved_and_ledger_safe(api_client, monkeypatch) -> None:
    client, _ = api_client
    payer_id = _create_viewer(client, monkeypatch)
    recipient_id = _create_candidate(client)
    csrf = client.cookies["flingra_csrf"]
    db, generator = _session(client)
    try:
        db.execute(
            text(
                "INSERT INTO wallet_accounts (account_id, balance_kobo) VALUES (:id, 250000)"
            ),
            {"id": payer_id},
        )
        db.commit()
        session_id = db.execute(
            text("SELECT id FROM sessions WHERE account_id = :account_id"),
            {"account_id": payer_id},
        ).scalar_one()
    finally:
        generator.close()

    interest = client.post(
        "/chat/interests",
        headers={"X-CSRF-Token": csrf},
        json={"targetId": recipient_id},
    )
    assert interest.status_code == 201
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE sessions SET account_id = :recipient_id WHERE id = :session_id"),
            {"recipient_id": recipient_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()
    accepted = client.post(
        f"/chat/interests/{interest.json()['id']}/accept",
        headers={"X-CSRF-Token": csrf},
    )
    assert accepted.status_code == 200
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE sessions SET account_id = :payer_id WHERE id = :session_id"),
            {"payer_id": payer_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()

    thread = client.post(
        "/chat/threads",
        headers={"X-CSRF-Token": csrf},
        json={"otherId": recipient_id},
    )
    assert thread.status_code == 200
    proposal = client.post(
        f"/chat/threads/{thread.json()['id']}/payment-proposals",
        headers={"X-CSRF-Token": csrf},
        json={"amountNaira": 1200},
    )
    assert proposal.status_code == 201
    payment_id = proposal.json()["id"]
    assert proposal.json()["status"] == "proposed"
    listed_payments = client.get("/chat/meetup-payments")
    assert listed_payments.status_code == 200
    assert [payment["id"] for payment in listed_payments.json()] == [payment_id]
    messages = client.get(f"/chat/threads/{thread.json()['id']}/messages")
    assert messages.status_code == 200
    assert len(messages.json()) == 1
    assert messages.json()[0]["paymentId"] == payment_id
    db, generator = _session(client)
    try:
        events = db.execute(
            text(
                """
                SELECT event_type, payload_json FROM realtime_events
                WHERE recipient_id = :recipient_id ORDER BY id
                """
            ),
            {"recipient_id": recipient_id},
        ).mappings().all()
        assert [event["event_type"] for event in events] == [
            "chat.interest_received",
            "chat.message",
            "meetup_payment.updated",
        ]
        assert json.loads(events[1]["payload_json"])["paymentId"] == payment_id
        assert json.loads(events[2]["payload_json"])["status"] == "proposed"
    finally:
        generator.close()

    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 130000
        debit_wallet(
            db,
            payer_id,
            130000,
            transaction_type="test-spend",
            description="Spend the remaining available balance.",
        )
        db.execute(
            text("UPDATE sessions SET account_id = :recipient_id WHERE id = :session_id"),
            {"recipient_id": recipient_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()

    accepted = client.post(
        f"/chat/meetup-payments/{payment_id}/accept",
        headers={"X-CSRF-Token": csrf},
    )
    assert accepted.status_code == 200, accepted.json()
    assert accepted.json()["status"] == "held"
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 0
        latest_event = db.execute(
            text(
                """
                SELECT payload_json FROM realtime_events
                WHERE recipient_id = :account_id AND event_type = 'meetup_payment.updated'
                ORDER BY id DESC LIMIT 1
                """
            ),
            {"account_id": payer_id},
        ).scalar_one()
        assert json.loads(latest_event)["status"] == "held"
    finally:
        generator.close()

    disputed = client.post(
        f"/chat/meetup-payments/{payment_id}/disputes",
        headers={"X-CSRF-Token": csrf},
        json={"reason": "The agreed meetup did not take place."},
    )
    assert disputed.status_code == 200
    assert disputed.json()["status"] == "disputed"
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE sessions SET account_id = :payer_id WHERE id = :session_id"),
            {"payer_id": payer_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()
    assert client.post(
        f"/chat/meetup-payments/{payment_id}/release",
        headers={"X-CSRF-Token": csrf},
    ).status_code == 409

    admin_id = seed_admin(client)
    set_admin_role(client, admin_id, "super_admin")
    assert admin_login(client).status_code == 200
    admin_csrf = client.cookies["flingra_admin_csrf"]
    queue = client.get("/admin/meetup-payments/disputes")
    assert queue.status_code == 200
    assert queue.json()["items"][0]["id"] == payment_id
    resolution = client.post(
        f"/admin/meetup-payments/{payment_id}/resolve",
        headers={"X-CSRF-Token": admin_csrf},
        json={"resolution": "refund", "reason": "Payment claim reviewed."},
    )
    assert resolution.status_code == 200
    assert resolution.json()["status"] == "refunded"
    assert client.get(
        "/admin/meetup-payments/disputes"
    ).json()["items"] == []

    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 120000
        assert db.execute(
            text("SELECT status FROM meetup_payments WHERE id = :id"),
            {"id": payment_id},
        ).scalar_one() == "refunded"
        assert db.execute(
            text(
                "SELECT COUNT(*) FROM wallet_transactions WHERE transaction_type = 'meetup-payment-refunded'"
            )
        ).scalar_one() == 1
    finally:
        generator.close()

    release_proposal = client.post(
        f"/chat/threads/{thread.json()['id']}/payment-proposals",
        headers={"X-CSRF-Token": csrf},
        json={"amountNaira": 500},
    )
    assert release_proposal.status_code == 201
    release_payment_id = release_proposal.json()["id"]

    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE sessions SET account_id = :recipient_id WHERE id = :session_id"),
            {"recipient_id": recipient_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()

    accepted_release = client.post(
        f"/chat/meetup-payments/{release_payment_id}/accept",
        headers={"X-CSRF-Token": csrf},
    )
    assert accepted_release.status_code == 200
    assert accepted_release.json()["status"] == "held"

    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 70000
    finally:
        generator.close()

    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE sessions SET account_id = :payer_id WHERE id = :session_id"),
            {"payer_id": payer_id, "session_id": session_id},
        )
        db.commit()
    finally:
        generator.close()

    released = client.post(
        f"/chat/meetup-payments/{release_payment_id}/release",
        headers={"X-CSRF-Token": csrf},
    )
    assert released.status_code == 200
    assert released.json()["status"] == "released"

    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 70000
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": recipient_id},
        ).scalar_one() == 50000
        assert db.execute(
            text(
                """
                SELECT amount_kobo FROM wallet_transactions
                WHERE account_id = :account_id
                  AND transaction_type = 'meetup-payment-reserved'
                  AND amount_kobo = -50000
                """
            ),
            {"account_id": payer_id},
        ).scalar_one() == -50000
        assert db.execute(
            text(
                """
                SELECT amount_kobo FROM wallet_transactions
                WHERE account_id = :account_id
                  AND transaction_type = 'meetup-payment-released'
                  AND amount_kobo = 50000
                """
            ),
            {"account_id": recipient_id},
        ).scalar_one() == 50000
    finally:
        generator.close()


def test_meetup_proposal_reservation_fails_atomically_without_enough_funds(api_client, monkeypatch) -> None:
    client, _ = api_client
    payer_id, _, csrf, _, thread_id = _create_payment_context(client, monkeypatch, 49999)

    proposal = client.post(
        f"/chat/threads/{thread_id}/payment-proposals",
        headers={"X-CSRF-Token": csrf},
        json={"amountNaira": 500},
    )

    assert proposal.status_code == 409
    assert proposal.json()["error"]["code"] == "INSUFFICIENT_BALANCE"
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 49999
        assert db.execute(text("SELECT COUNT(*) FROM meetup_payments")).scalar_one() == 0
        assert db.execute(text("SELECT COUNT(*) FROM chat_messages WHERE payment_id IS NOT NULL")).scalar_one() == 0
    finally:
        generator.close()


def test_meetup_reservation_is_returned_on_cancel_and_decline(api_client, monkeypatch) -> None:
    client, _ = api_client
    payer_id, recipient_id, csrf, session_id, thread_id = _create_payment_context(
        client,
        monkeypatch,
        200000,
    )

    cancelled_proposal = client.post(
        f"/chat/threads/{thread_id}/payment-proposals",
        headers={"X-CSRF-Token": csrf},
        json={"amountNaira": 500},
    )
    assert cancelled_proposal.status_code == 201
    cancelled_id = cancelled_proposal.json()["id"]
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 150000
    finally:
        generator.close()

    cancelled = client.post(
        f"/chat/meetup-payments/{cancelled_id}/cancel",
        headers={"X-CSRF-Token": csrf},
    )
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"
    assert cancelled.json()["expiresAt"] is not None
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 200000
    finally:
        generator.close()

    declined_proposal = client.post(
        f"/chat/threads/{thread_id}/payment-proposals",
        headers={"X-CSRF-Token": csrf},
        json={"amountNaira": 500},
    )
    assert declined_proposal.status_code == 201
    declined_id = declined_proposal.json()["id"]
    _set_session_account(client, session_id, recipient_id)
    declined = client.post(
        f"/chat/meetup-payments/{declined_id}/decline",
        headers={"X-CSRF-Token": csrf},
    )
    assert declined.status_code == 200
    assert declined.json()["status"] == "declined"
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 200000
        assert db.execute(
            text(
                """
                SELECT COUNT(*) FROM wallet_transactions
                WHERE account_id = :id
                  AND transaction_type = 'meetup-payment-reservation-released'
                """
            ),
            {"id": payer_id},
        ).scalar_one() == 2
    finally:
        generator.close()


def test_meetup_reservation_expires_and_is_returned_once(api_client, monkeypatch) -> None:
    client, _ = api_client
    payer_id, _, csrf, _, thread_id = _create_payment_context(client, monkeypatch, 100000)
    proposal = client.post(
        f"/chat/threads/{thread_id}/payment-proposals",
        headers={"X-CSRF-Token": csrf},
        json={"amountNaira": 500},
    )
    assert proposal.status_code == 201
    payment_id = proposal.json()["id"]

    now = datetime.now(UTC).replace(tzinfo=None)
    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE meetup_payments SET expires_at = :expires_at WHERE id = :id"),
            {"id": payment_id, "expires_at": now - timedelta(seconds=1)},
        )
        db.commit()
        assert expire_pending_meetup_payments(db, now=now) == 1
        assert expire_pending_meetup_payments(db, now=now) == 0
        status, funds_reserved = db.execute(
            text("SELECT status, funds_reserved FROM meetup_payments WHERE id = :id"),
            {"id": payment_id},
        ).one()
        assert (status, funds_reserved) == ("expired", 0)
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 100000
    finally:
        generator.close()


def test_legacy_unreserved_proposal_still_debits_payer_on_accept(api_client, monkeypatch) -> None:
    client, _ = api_client
    payer_id, recipient_id, csrf, session_id, thread_id = _create_payment_context(
        client,
        monkeypatch,
        100000,
    )
    payment_id = "legacy-meetup-payment"
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO meetup_payments (
                    id, thread_id, payer_id, recipient_id, payer_name, recipient_name,
                    amount_kobo, status, funds_reserved, expires_at, created_at, updated_at
                )
                VALUES (
                    :id, :thread_id, :payer_id, :recipient_id, 'Payer', 'Recipient',
                    50000, 'proposed', FALSE, NULL, :now, :now
                )
                """
            ),
            {
                "id": payment_id,
                "thread_id": thread_id,
                "payer_id": payer_id,
                "recipient_id": recipient_id,
                "now": datetime.now(UTC).replace(tzinfo=None),
            },
        )
        db.commit()
    finally:
        generator.close()

    _set_session_account(client, session_id, recipient_id)
    accepted = client.post(
        f"/chat/meetup-payments/{payment_id}/accept",
        headers={"X-CSRF-Token": csrf},
    )
    assert accepted.status_code == 200
    assert accepted.json()["status"] == "held"
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 50000
        assert db.execute(
            text(
                """
                SELECT amount_kobo FROM wallet_transactions
                WHERE account_id = :id AND transaction_type = 'meetup-payment-held'
                """
            ),
            {"id": payer_id},
        ).scalar_one() == -50000
    finally:
        generator.close()


def test_legacy_unreserved_accept_error_identifies_payer_balance(api_client, monkeypatch) -> None:
    client, _ = api_client
    payer_id, recipient_id, csrf, session_id, thread_id = _create_payment_context(
        client,
        monkeypatch,
        25000,
    )
    payment_id = "legacy-unfunded-meetup-payment"
    db, generator = _session(client)
    try:
        db.execute(
            text(
                """
                INSERT INTO meetup_payments (
                    id, thread_id, payer_id, recipient_id, payer_name, recipient_name,
                    amount_kobo, status, funds_reserved, expires_at, created_at, updated_at
                )
                VALUES (
                    :id, :thread_id, :payer_id, :recipient_id, 'Payer', 'Recipient',
                    50000, 'proposed', FALSE, NULL, :now, :now
                )
                """
            ),
            {
                "id": payment_id,
                "thread_id": thread_id,
                "payer_id": payer_id,
                "recipient_id": recipient_id,
                "now": datetime.now(UTC).replace(tzinfo=None),
            },
        )
        db.commit()
    finally:
        generator.close()

    _set_session_account(client, session_id, recipient_id)
    accepted = client.post(
        f"/chat/meetup-payments/{payment_id}/accept",
        headers={"X-CSRF-Token": csrf},
    )

    assert accepted.status_code == 409
    assert accepted.json()["error"]["code"] == "PAYER_INSUFFICIENT_BALANCE"
    assert "payer" in accepted.json()["error"]["message"].lower()
    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 25000
    finally:
        generator.close()
