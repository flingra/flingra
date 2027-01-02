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

    payer_release = client.post(
        f"/chat/meetup-payments/{release_payment_id}/release",
        headers={"X-CSRF-Token": csrf},
    )
    assert payer_release.status_code == 403
    assert payer_release.json()["error"]["code"] == "ADMIN_RELEASE_REQUIRED"

    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 70000
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": recipient_id},
        ).scalar_one_or_none() in (None, 0)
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
                """
            ),
            {"account_id": recipient_id},
        ).scalar_one_or_none() is None
    finally:
        generator.close()


def test_meetup_funds_release_only_after_both_confirm_and_admin_releases(
    api_client, monkeypatch
) -> None:
    client, _ = api_client
    payer_id, recipient_id, csrf, session_id, thread_id = _create_payment_context(
        client, monkeypatch, balance_kobo=200000
    )
    headers = {"X-CSRF-Token": csrf}
    proposal = client.post(
        f"/chat/threads/{thread_id}/payment-proposals",
        headers=headers,
        json={"amountNaira": 500},
    )
    assert proposal.status_code == 201
    payment_id = proposal.json()["id"]

    _set_session_account(client, session_id, recipient_id)
    held = client.post(f"/chat/meetup-payments/{payment_id}/accept", headers=headers)
    assert held.status_code == 200
    assert held.json()["status"] == "held"

    _set_session_account(client, session_id, payer_id)
    confirmation_without_schedule = client.post(
        f"/chat/meetup-payments/{payment_id}/completion-confirmation",
        headers=headers,
    )
    assert confirmation_without_schedule.status_code == 409
    assert confirmation_without_schedule.json()["error"]["code"] == "MEETUP_SCHEDULE_NOT_CONFIRMED"
    schedule_response = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
            "venue": "A busy public cafe",
            "publicVenueConfirmed": True,
        },
    )
    assert schedule_response.status_code == 200
    schedule_id = schedule_response.json()["schedule"]["id"]
    _set_session_account(client, session_id, recipient_id)
    agreed_schedule = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals/{schedule_id}/accept",
        headers=headers,
    )
    assert agreed_schedule.status_code == 200
    assert agreed_schedule.json()["schedule"]["status"] == "confirmed"

    early_confirmation = client.post(
        f"/chat/meetup-payments/{payment_id}/completion-confirmation",
        headers=headers,
    )
    assert early_confirmation.status_code == 409
    assert early_confirmation.json()["error"]["code"] == "MEETUP_TIME_NOT_REACHED"

    db, generator = _session(client)
    try:
        db.execute(
            text("UPDATE meetup_payment_schedules SET scheduled_at = :scheduled_at WHERE id = :id"),
            {
                "id": schedule_id,
                "scheduled_at": datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=1),
            },
        )
        db.commit()
    finally:
        generator.close()

    _set_session_account(client, session_id, payer_id)
    payer_confirmation = client.post(
        f"/chat/meetup-payments/{payment_id}/completion-confirmation",
        headers=headers,
    )
    assert payer_confirmation.status_code == 200
    assert payer_confirmation.json()["payerConfirmedAt"] is not None
    assert payer_confirmation.json()["recipientConfirmedAt"] is None
    assert payer_confirmation.json()["status"] == "held"
    schedule_change_after_confirmation = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) + timedelta(days=2)).isoformat(),
            "venue": "A different public cafe",
            "publicVenueConfirmed": True,
        },
    )
    assert schedule_change_after_confirmation.status_code == 409
    assert schedule_change_after_confirmation.json()["error"]["code"] == (
        "MEETUP_COMPLETION_ALREADY_CONFIRMED"
    )
    schedule_cancel_after_confirmation = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals/{schedule_id}/cancel",
        headers=headers,
    )
    assert schedule_cancel_after_confirmation.status_code == 409
    assert schedule_cancel_after_confirmation.json()["error"]["code"] == (
        "MEETUP_COMPLETION_ALREADY_CONFIRMED"
    )
    assert client.post(
        f"/chat/meetup-payments/{payment_id}/release",
        headers=headers,
    ).status_code == 403

    admin_id = seed_admin(client)
    set_admin_role(client, admin_id, "super_admin")
    assert admin_login(client).status_code == 200
    admin_csrf = client.cookies["flingra_admin_csrf"]
    ready_url = "/admin/meetup-payments/ready-for-release"
    assert client.get(ready_url).json()["items"] == []
    not_ready = client.post(
        f"/admin/meetup-payments/{payment_id}/release",
        headers={"X-CSRF-Token": admin_csrf},
        json={"reason": "Attempt before both confirmations."},
    )
    assert not_ready.status_code == 409
    assert not_ready.json()["error"]["code"] == "BOTH_CONFIRMATIONS_REQUIRED"

    _set_session_account(client, session_id, recipient_id)
    recipient_confirmation = client.post(
        f"/chat/meetup-payments/{payment_id}/completion-confirmation",
        headers=headers,
    )
    assert recipient_confirmation.status_code == 200
    assert recipient_confirmation.json()["payerConfirmedAt"] is not None
    assert recipient_confirmation.json()["recipientConfirmedAt"] is not None
    repeated_confirmation = client.post(
        f"/chat/meetup-payments/{payment_id}/completion-confirmation",
        headers=headers,
    )
    assert repeated_confirmation.status_code == 200
    assert repeated_confirmation.json()["recipientConfirmedAt"] == recipient_confirmation.json()[
        "recipientConfirmedAt"
    ]

    ready_items = client.get(ready_url).json()["items"]
    assert [item["id"] for item in ready_items] == [payment_id]
    assert ready_items[0]["venue"] == "A busy public cafe"
    released = client.post(
        f"/admin/meetup-payments/{payment_id}/release",
        headers={"X-CSRF-Token": admin_csrf},
        json={"reason": "Both participants confirmed completion."},
    )
    assert released.status_code == 200
    assert released.json()["status"] == "released"
    duplicate_release = client.post(
        f"/admin/meetup-payments/{payment_id}/release",
        headers={"X-CSRF-Token": admin_csrf},
        json={"reason": "Duplicate release attempt."},
    )
    assert duplicate_release.status_code == 409

    db, generator = _session(client)
    try:
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": payer_id},
        ).scalar_one() == 150000
        assert db.execute(
            text("SELECT balance_kobo FROM wallet_accounts WHERE account_id = :id"),
            {"id": recipient_id},
        ).scalar_one() == 50000
        assert db.execute(
            text(
                """
                SELECT COUNT(*) FROM wallet_transactions
                WHERE account_id = :account_id
                  AND transaction_type = 'meetup-payment-released'
                """
            ),
            {"account_id": recipient_id},
        ).scalar_one() == 1
    finally:
        generator.close()


def test_meetup_schedule_replacement_mutual_acceptance_and_arrival_idempotency(
    api_client, monkeypatch
) -> None:
    client, _ = api_client
    payer_id, recipient_id, csrf, session_id, thread_id = _create_payment_context(
        client, monkeypatch, balance_kobo=200000
    )
    headers = {"X-CSRF-Token": csrf}
    proposal = client.post(
        f"/chat/threads/{thread_id}/payment-proposals",
        headers=headers,
        json={"amountNaira": 500},
    )
    assert proposal.status_code == 201
    payment_id = proposal.json()["id"]
    outsider_id = _create_candidate(client, username="schedule-outsider")
    _set_session_account(client, session_id, outsider_id)
    inaccessible_payment = client.get(f"/chat/meetup-payments/{payment_id}")
    assert inaccessible_payment.status_code == 404
    _set_session_account(client, session_id, payer_id)

    not_held = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
            "venue": "A busy public cafe",
            "publicVenueConfirmed": True,
        },
    )
    assert not_held.status_code == 409

    _set_session_account(client, session_id, recipient_id)
    held = client.post(f"/chat/meetup-payments/{payment_id}/accept", headers=headers)
    assert held.status_code == 200
    _set_session_account(client, session_id, payer_id)

    past_schedule = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
            "venue": "A busy public cafe",
            "publicVenueConfirmed": True,
        },
    )
    assert past_schedule.status_code == 400
    unconfirmed_public_venue = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
            "venue": "A busy public cafe",
            "publicVenueConfirmed": False,
        },
    )
    assert unconfirmed_public_venue.status_code == 422

    first_schedule_response = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
            "venue": "A busy public cafe",
            "publicVenueConfirmed": True,
        },
    )
    assert first_schedule_response.status_code == 200
    first_schedule_id = first_schedule_response.json()["schedule"]["id"]
    replacement_response = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) + timedelta(days=2)).isoformat(),
            "venue": "A public museum entrance",
            "publicVenueConfirmed": True,
        },
    )
    assert replacement_response.status_code == 200
    schedule = replacement_response.json()["schedule"]
    assert schedule["venue"] == "A public museum entrance"
    assert schedule["scheduledAt"].endswith("Z")
    cancelled_before_check_in = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals/{schedule['id']}/cancel",
        headers=headers,
    )
    assert cancelled_before_check_in.status_code == 200
    assert cancelled_before_check_in.json()["schedule"] is None
    new_schedule_response = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) + timedelta(days=3)).isoformat(),
            "venue": "A public museum entrance",
            "publicVenueConfirmed": True,
        },
    )
    assert new_schedule_response.status_code == 200
    schedule = new_schedule_response.json()["schedule"]
    db, generator = _session(client)
    try:
        db.execute(
            text(
                "UPDATE meetup_payment_schedules SET scheduled_at = :scheduled_at WHERE id = :id"
            ),
            {
                "id": schedule["id"],
                "scheduled_at": datetime.now(UTC).replace(tzinfo=None) - timedelta(days=1),
            },
        )
        db.commit()
    finally:
        generator.close()

    _set_session_account(client, session_id, recipient_id)
    stale_acceptance = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals/{first_schedule_id}/accept",
        headers=headers,
    )
    assert stale_acceptance.status_code == 409
    expired_acceptance = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals/{schedule['id']}/accept",
        headers=headers,
    )
    assert expired_acceptance.status_code == 409
    assert expired_acceptance.json()["error"]["code"] == "SCHEDULE_TIME_EXPIRED"
    assert client.get(f"/chat/meetup-payments/{payment_id}").json()["schedule"] is None

    _set_session_account(client, session_id, payer_id)
    active_schedule_response = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals",
        headers=headers,
        json={
            "scheduledAt": (datetime.now(UTC) + timedelta(days=4)).isoformat(),
            "venue": "A public museum entrance",
            "publicVenueConfirmed": True,
        },
    )
    assert active_schedule_response.status_code == 200
    schedule = active_schedule_response.json()["schedule"]
    _set_session_account(client, session_id, recipient_id)
    accepted = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals/{schedule['id']}/accept",
        headers=headers,
    )
    assert accepted.status_code == 200
    assert accepted.json()["schedule"]["status"] == "confirmed"

    _set_session_account(client, session_id, payer_id)
    forbidden_check_in = client.post(
        f"/chat/meetup-payments/{payment_id}/arrival-check-ins",
        headers=headers,
        json={},
    )
    assert forbidden_check_in.status_code == 403
    _set_session_account(client, session_id, recipient_id)
    no_contacts = client.post(
        f"/chat/meetup-payments/{payment_id}/arrival-check-ins",
        headers=headers,
        json={},
    )
    assert no_contacts.status_code == 400

    contact = client.post(
        "/safety/emergency-contacts",
        headers=headers,
        json={"name": "Trusted contact", "phone": "08012345678", "relationship": "Friend"},
    )
    assert contact.status_code == 201
    sent_messages: list[str] = []
    monkeypatch.setattr(
        "app.routes.safety.send_sms",
        lambda settings, phone, message: sent_messages.append(message),
    )
    check_in_path = f"/chat/meetup-payments/{payment_id}/arrival-check-ins"
    first_check_in = client.post(
        check_in_path,
        headers=headers,
        json={"locationLink": "https://maps.example.test/location"},
    )
    duplicate_check_in = client.post(
        check_in_path,
        headers=headers,
        json={"locationLink": "https://maps.example.test/location"},
    )
    assert first_check_in.status_code == 201
    assert first_check_in.json()["status"] == "sent"
    assert duplicate_check_in.json()["id"] == first_check_in.json()["id"]
    assert len(sent_messages) == 1
    assert "A public museum entrance" in sent_messages[0]
    assert "https://maps.example.test/location" in sent_messages[0]

    cancelled = client.post(
        f"/chat/meetup-payments/{payment_id}/schedule-proposals/{schedule['id']}/cancel",
        headers=headers,
    )
    assert cancelled.status_code == 409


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
