"""Share links: expiry and password are enforced; only the owner can read a trip's share link (and its password)."""
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.routes import shared


def trip(password_protected=False, password="", expires_in_days=10, owner="owner"):
    return {
        "id": "t1", "user_id": owner, "title": "Tokyo", "itinerary": [],
        "share_links": [{
            "token": "tok",
            "expires_at": (datetime.utcnow() + timedelta(days=expires_in_days)).isoformat(),
            "settings": {"password_protected": password_protected, "password": password},
        }],
    }


def mock_db(t):
    db = mock.MagicMock()
    db.collection.return_value.get.return_value = [SimpleNamespace(to_dict=lambda: t)]
    db.collection.return_value.document.return_value.get.return_value = SimpleNamespace(exists=True, to_dict=lambda: t)
    return mock.patch.object(shared.firestore_client, "db", db, create=True)


@pytest.fixture
def client():
    from app.main import app
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_open_link_works_and_expired_link_is_404(client):
    with mock_db(trip()):
        assert client.get("/api/v1/shared/tok").json()["trip"]["title"] == "Tokyo"
    with mock_db(trip(expires_in_days=-1)):
        assert client.get("/api/v1/shared/tok").status_code == 404


@pytest.mark.parametrize("path", ["/api/v1/shared/tok", "/api/v1/shared/tok/photos"])
def test_password_is_required_and_checked(client, path):
    with mock_db(trip(password_protected=True, password="s3cret")), \
         mock.patch.object(shared.maps_service, "get_place_photo", mock.AsyncMock(return_value=None)):
        missing = client.get(path)
        wrong = client.get(path, params={"password": "nope"})
        right = client.get(path, params={"password": "s3cret"})
    assert (missing.status_code, missing.json()["detail"]) == (401, "Password required")
    assert (wrong.status_code, wrong.json()["detail"]) == (401, "Incorrect password")
    assert right.status_code == 200


def test_share_link_settings_are_owner_only(client):
    from app.main import app
    from app.routes.auth import get_current_user

    with mock_db(trip(password_protected=True, password="s3cret")):
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="someone-else", email="x@example.com")
        assert client.get("/api/v1/trips/t1/share").status_code == 403
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="owner", email="o@example.com")
        r = client.get("/api/v1/trips/t1/share")
    assert r.status_code == 200 and r.json()["token"] == "tok"


# ---------- manage links (owner) and edit via link ----------

def as_user(user_id):
    from app.main import app
    from app.routes.auth import get_current_user
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id, email=f"{user_id}@example.com")


def test_update_renews_expired_link_and_keeps_token(client):
    t = trip(expires_in_days=-5)
    with mock_db(t) as db_patch:
        as_user("owner")
        assert client.get("/api/v1/trips/t1/share").json()["expired"] is True
        r = client.put("/api/v1/trips/t1/share", json={"settings": {"password": "pw", "allow_editing": True}})
        assert r.status_code == 200
        body = r.json()
        assert body["token"] == "tok" and body["expired"] is False
        assert body["settings"]["password_protected"] is True and body["settings"]["allow_editing"] is True
        saved = shared.firestore_client.db.collection.return_value.document.return_value.update.call_args.args[0]
        assert saved["share_links"][0]["permissions"]["can_edit"] is True
        as_user("someone-else")
        assert client.put("/api/v1/trips/t1/share", json={"settings": {}}).status_code == 403


def test_revoke_removes_all_links_owner_only(client):
    with mock_db(trip()):
        as_user("someone-else")
        assert client.delete("/api/v1/trips/t1/share").status_code == 403
        as_user("owner")
        r = client.delete("/api/v1/trips/t1/share")
        assert r.status_code == 200 and r.json()["revoked"] == 1
        update = shared.firestore_client.db.collection.return_value.document.return_value.update
        assert update.call_args.args[0]["share_links"] == []


def test_permissions_and_saving_through_edit_link(client):
    view_only = trip()
    with mock_db(view_only):
        r = client.get("/api/v1/shared/tok/permissions")
        assert r.status_code == 200 and r.json()["permissions"] == {"can_view": True, "can_edit": False}
        assert client.put("/api/v1/shared/tok/itinerary", json={"itinerary": []}).status_code == 403

    editable = trip(password_protected=True, password="pw")
    editable["share_links"][0]["settings"]["allow_editing"] = True
    with mock_db(editable):
        assert client.put("/api/v1/shared/tok/itinerary", json={"itinerary": []}).status_code == 401
        r = client.put("/api/v1/shared/tok/itinerary", params={"password": "pw"}, json={"itinerary": [{"day": 1}]})
        assert r.status_code == 200
        update = shared.firestore_client.db.collection.return_value.document.return_value.update
        assert update.call_args.args[0]["itinerary"] == [{"day": 1}]
