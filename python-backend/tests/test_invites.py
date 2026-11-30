"""Collaborator invitations: who can invite, who can accept, and what an editor may save."""
import asyncio
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.database import firestore as fs
from app.routes import shared


def user(uid, email):
    return SimpleNamespace(id=uid, email=email, full_name=uid.title(), username=uid, tier="free")


OWNER, FRIEND, STRANGER = user("owner", "owner@example.com"), user("friend", "Friend@Example.com"), user("stranger", "s@example.com")


def trip(invitations=(), collaborators=()):
    return {"id": "t1", "user_id": "owner", "title": "Europe", "itinerary": [],
            "invitations": list(invitations), "collaborators": list(collaborators)}


def invitation(token="inv", email="", days=7, status="pending", role="editor"):
    return {"token": token, "email": email, "role": role, "status": status, "created_at": datetime.utcnow().isoformat(),
            "expires_at": (datetime.utcnow() + timedelta(days=days)).isoformat()}


def mock_db(t):
    db = mock.MagicMock()
    db.collection.return_value.get.return_value = [SimpleNamespace(to_dict=lambda: t)]
    db.collection.return_value.document.return_value.get.return_value = SimpleNamespace(exists=True, to_dict=lambda: t)
    return db


def saved(db):
    """The fields written by the last document().update(...)."""
    return db.collection.return_value.document.return_value.update.call_args[0][0]


@pytest.fixture
def as_user():
    from app.main import app
    from app.routes.auth import get_current_user

    def login(u):
        app.dependency_overrides[get_current_user] = lambda: u
        return TestClient(app)
    yield login
    app.dependency_overrides.clear()


def test_only_owner_or_admin_can_create_invites(as_user):
    db = mock_db(trip())
    with mock.patch.object(shared.firestore_client, "db", db, create=True):
        assert as_user(STRANGER).post("/api/v1/trips/t1/invite-link", json={}).status_code == 403
        r = as_user(OWNER).post("/api/v1/trips/t1/invite-link", json={"email": "Friend@example.com", "role": "editor"})
    assert r.status_code == 200
    inv = r.json()["invitation"]
    assert inv["url"] == f"https://trip-diary.web.app/invite/{inv['token']}" and inv["invited_email"] == "fr***@example.com"
    assert saved(db)["collaborators"][0]["email"] == "friend@example.com"

    admin = trip(collaborators=[{"user_id": "stranger", "status": "accepted", "role": "admin"}])
    with mock.patch.object(shared.firestore_client, "db", mock_db(admin), create=True):
        assert as_user(STRANGER).post("/api/v1/trips/t1/invite-link", json={}).status_code == 200


def test_invalid_role_is_rejected(as_user):
    with mock.patch.object(shared.firestore_client, "db", mock_db(trip()), create=True):
        assert as_user(OWNER).post("/api/v1/trips/t1/invite-link", json={"role": "owner"}).status_code == 422


def test_link_invite_can_be_accepted_by_anyone_with_the_link(as_user):
    db = mock_db(trip([invitation()]))
    with mock.patch.object(shared.firestore_client, "db", db, create=True):
        r = as_user(STRANGER).post("/api/v1/invite/accept", json={"invite_token": "inv"})
    assert r.status_code == 200 and r.json()["permissions"]["can_edit"]
    member = saved(db)["collaborators"][0]
    assert (member["user_id"], member["status"], member["role"]) == ("stranger", "accepted", "editor")
    assert saved(db)["invitations"][0]["status"] == "pending"          # link stays usable for others


def test_email_invite_only_for_that_account_and_single_use(as_user):
    pending = {"email": "friend@example.com", "user_id": "", "status": "pending", "role": "editor", "invite_token": "inv"}
    db = mock_db(trip([invitation(email="friend@example.com")], [pending]))
    with mock.patch.object(shared.firestore_client, "db", db, create=True):
        wrong = as_user(STRANGER).post("/api/v1/invite/accept", json={"invite_token": "inv"})
        assert wrong.status_code == 403 and "fr***@example.com" in wrong.json()["detail"]
        assert as_user(FRIEND).post("/api/v1/invite/accept", json={"invite_token": "inv"}).status_code == 200
    data = saved(db)
    assert len(data["collaborators"]) == 1 and data["collaborators"][0]["user_id"] == "friend"
    assert data["invitations"][0]["status"] == "accepted"


@pytest.mark.parametrize("inv", [invitation(days=-1), invitation(status="accepted"), invitation(status="revoked")])
def test_expired_or_used_invites_are_404(as_user, inv):
    with mock.patch.object(shared.firestore_client, "db", mock_db(trip([inv])), create=True):
        assert as_user(STRANGER).get("/api/v1/invite/inv/details").status_code == 404
        assert as_user(STRANGER).post("/api/v1/invite/accept", json={"invite_token": "inv"}).status_code == 404


def test_editor_can_save_itinerary_but_not_trip_settings():
    t = {**trip(collaborators=[{"user_id": "ed", "status": "accepted", "role": "editor"},
                                {"user_id": "vw", "status": "accepted", "role": "viewer"},
                                {"user_id": "pend", "email": "p@example.com", "status": "pending", "role": "editor"}])}
    client = fs.FirestoreClient.__new__(fs.FirestoreClient)
    client.trips_collection = "trips"
    client.db = mock_db(t)
    run = lambda data, uid: asyncio.run(client.update_trip("t1", data, uid))

    assert run({"itinerary": [{"id": "a"}], "title": "Hacked"}, "ed") is not None
    written = client.db.collection.return_value.document.return_value.update.call_args[0][0]
    assert "itinerary" in written and "title" not in written
    client.db.collection.return_value.document.return_value.update.reset_mock()
    assert run({"title": "Hacked"}, "ed") is None
    assert run({"itinerary": []}, "vw") is None
    assert run({"itinerary": []}, "pend") is None
    client.db.collection.return_value.document.return_value.update.assert_not_called()
