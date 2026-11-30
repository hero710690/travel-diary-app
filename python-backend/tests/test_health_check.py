"""Tests for the AI trip health check. Google APIs and Gemini are mocked; no network calls."""
from datetime import date
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.models.health_check import HealthCheckItem, HealthCheckRequest
from app.services import health_check_service as hc
from app.services.maps_service import PlaceHours, Travel

MUSEUM_ID = "ChIJf8xB-pyOGGARizzhlNTcI7s"
SENSOJI_ID = "ChIJ8T1GpMGOGGARDYGSgpooDWw"
# National Museum of Western Art: 9:30-17:30, closed Mondays (Google day 1)
MUSEUM_HOURS = PlaceHours("OPERATIONAL", [
    {"open": {"day": d, "hour": 9, "minute": 30}, "close": {"day": d, "hour": 17, "minute": 30}} for d in (0, 2, 3, 4, 5, 6)
])

# Trip starts Sunday 2027-03-14, so Day 2 = Monday 2027-03-15
START = "2027-03-14"


def tokyo_day2():
    return [
        HealthCheckItem(id="tsukiji", title="築地場外市場", time="08:00", duration=90, type="meal", lat=35.6655, lng=139.7707),
        HealthCheckItem(id="sensoji", title="淺草寺", time="09:45", duration=90, place_id=SENSOJI_ID, lat=35.7148, lng=139.7967),
        HealthCheckItem(id="shibuya", title="SHIBUYA SKY", time="12:15", duration=90, lat=35.6580, lng=139.7016),
        HealthCheckItem(id="museum", title="國立西洋美術館", time="14:15", duration=120, place_id=MUSEUM_ID, lat=35.7155, lng=139.7757),
        HealthCheckItem(id="ichiran", title="一蘭拉麵", time="18:30", duration=60, type="meal", lat=35.6612, lng=139.7006),
    ]


async def fake_hours(place_id, client):
    return MUSEUM_HOURS if place_id == MUSEUM_ID else PlaceHours("OPERATIONAL", None)


async def fake_travel(a, b, client):
    return Travel(minutes=30, mode="transit", estimated=True)


@pytest.fixture
def mocked_maps():
    with mock.patch.object(hc.maps_service, "get_place_hours", side_effect=fake_hours), \
         mock.patch.object(hc.maps_service, "get_travel", side_effect=fake_travel):
        yield


def by_type(resp):
    return {i.type: i for i in resp.issues}


# ---------- pure helpers ----------

def test_open_intervals_regular_closed_and_24h():
    assert hc.open_intervals(MUSEUM_HOURS.periods, date(2027, 3, 16)) == [(570, 1050)]  # Tuesday
    assert hc.open_intervals(MUSEUM_HOURS.periods, date(2027, 3, 15)) == []             # Monday
    assert hc.open_intervals([{"open": {"day": 0, "hour": 0, "minute": 0}}], date(2027, 3, 15)) == [(0, 1440)]


def test_open_intervals_overnight():
    bar = [{"open": {"day": 5, "hour": 20, "minute": 0}, "close": {"day": 6, "hour": 2, "minute": 0}}]  # Fri 20:00-Sat 02:00
    assert hc.open_intervals(bar, date(2027, 3, 19)) == [(1200, 1560)]  # Friday
    assert hc.open_intervals(bar, date(2027, 3, 20)) == [(-240, 120)]   # Saturday


def test_looks_like_place_id():
    assert hc.looks_like_place_id(HealthCheckItem(id="a", title="x", time="10:00", place_id=SENSOJI_ID))
    for fake in ("bus_1732939200000", "a", "place_3", None):
        assert not hc.looks_like_place_id(HealthCheckItem(id="a", title="x", time="10:00", place_id=fake))


# ---------- full day ----------

@pytest.mark.asyncio
async def test_tokyo_day_finds_closed_tight_travel_and_backtrack(mocked_maps):
    resp = await hc.run_health_check(HealthCheckRequest(day=2, items=tokyo_day2()), START, 5, "Tokyo", use_ai=False)
    issues = by_type(resp)
    assert resp.date == "2027-03-15" and resp.weekday == "週一"

    closed = issues["closed"]
    assert closed.severity == "error" and closed.item_ids == ["museum"] and closed.badge == "週一公休"
    assert closed.actions[0].kind == "move_day" and closed.actions[0].payload == {"item_id": "museum", "day": 3}
    assert closed.actions[0].primary

    tight = issues["travel_tight"]
    assert tight.item_ids == ["sensoji"]
    assert tight.actions[0].payload == {"item_id": "sensoji", "time": "10:00"}  # 15 min gap, needs 30
    assert "估計" in tight.sources[0]

    backtrack = issues["backtrack"]
    times = backtrack.actions[0].payload["times"]
    assert hc.parse_hhmm(times["museum"]) < hc.parse_hhmm(times["shibuya"])  # Ueno before Shibuya

    assert [i.severity for i in resp.issues] == sorted((i.severity for i in resp.issues), key=hc.SEVERITY_ORDER.get)
    assert len(resp.travel) == 4 and resp.travel[0].gap_minutes == 15
    assert resp.unchecked_item_ids == [] and resp.ai_used is False


@pytest.mark.asyncio
async def test_clean_day_has_no_issues(mocked_maps):
    items = [
        HealthCheckItem(id="a", title="A", time="10:00", duration=60, lat=35.0, lng=139.0),
        HealthCheckItem(id="b", title="B", time="11:30", duration=60, lat=35.001, lng=139.001),
    ]
    resp = await hc.run_health_check(HealthCheckRequest(day=1, items=items), START, 3, "X", use_ai=False)
    assert resp.issues == []


@pytest.mark.asyncio
async def test_opening_hours_edges(mocked_maps):
    tue = START  # Day 3 = Tuesday
    early = HealthCheckItem(id="m", title="Museum", time="08:30", duration=60, place_id=MUSEUM_ID, lat=35.7, lng=139.7)
    resp = await hc.run_health_check(HealthCheckRequest(day=3, items=[early]), tue, 5, "X", use_ai=False)
    assert by_type(resp)["not_open_yet"].actions[0].payload["time"] == "09:30"

    late = early.model_copy(update={"time": "16:30", "duration": 120})
    resp = await hc.run_health_check(HealthCheckRequest(day=3, items=[late]), tue, 5, "X", use_ai=False)
    issue = by_type(resp)["closes_during_visit"]
    assert issue.actions[0].kind == "set_duration" and issue.actions[0].payload["duration"] == 60

    after = early.model_copy(update={"time": "18:00"})
    resp = await hc.run_health_check(HealthCheckRequest(day=3, items=[after]), tue, 5, "X", use_ai=False)
    issue = by_type(resp)["closed"]
    assert issue.badge == "已經關門" and issue.actions[0].payload["time"] == "16:30"


@pytest.mark.asyncio
async def test_overlap_shifts_following_but_never_moves_flights(mocked_maps):
    items = [
        HealthCheckItem(id="a", title="A", time="10:00", duration=120, lat=35.0, lng=139.0),
        HealthCheckItem(id="b", title="B", time="11:00", duration=60, lat=35.01, lng=139.01),
        HealthCheckItem(id="c", title="C", time="13:30", duration=60, lat=35.02, lng=139.02),
        HealthCheckItem(id="f", title="CI 101", time="18:00", duration=180, type="flight"),
        HealthCheckItem(id="d", title="D", time="23:00", duration=30, lat=35.03, lng=139.03),
    ]
    resp = await hc.run_health_check(HealthCheckRequest(day=1, items=items), START, 3, "X", use_ai=False)
    overlap = by_type(resp)["overlap"]
    action = overlap.actions[0]
    assert action.kind == "shift_following"
    assert action.payload["item_ids"] == ["b", "c"]             # stops before the flight
    assert action.payload["delta_minutes"] == 90                 # 60 overlap + 30 travel
    assert "backtrack" not in by_type(resp)                      # no reordering on days with transport


@pytest.mark.asyncio
async def test_items_without_location_are_reported_and_hotels_ignored(mocked_maps):
    items = [
        HealthCheckItem(id="h", title="Hotel", time="15:00", duration=1440, type="accommodation"),
        HealthCheckItem(id="x", title="Custom note", time="10:00", duration=30, place_id="x"),
    ]
    resp = await hc.run_health_check(HealthCheckRequest(day=1, items=items), START, 3, "X", use_ai=False)
    assert resp.unchecked_item_ids == ["x"] and resp.issues == []


# ---------- Gemini enrichment ----------

@pytest.mark.asyncio
async def test_gemini_rewrites_text_and_extras_are_validated(mocked_maps):
    ai = hc._AiResult(
        issues=[hc._AiIssueText(id="closed-museum", title="美術館週一休館", description="3/15 是週一，美術館沒開。")],
        extras=[
            hc._AiExtra(severity="info", item_ids=["shibuya", "ghost"], badge="沒排午餐", title="午餐沒有安排", description="12–14 點沒有用餐。"),
            hc._AiExtra(severity="error", item_ids=["shibuya"], badge="x", title="bad severity", description="dropped"),
            hc._AiExtra(severity="info", item_ids=["ghost"], badge="x", title="unknown item", description="dropped"),
        ],
    )
    with mock.patch.object(hc, "generate_structured", mock.AsyncMock(return_value=ai)):
        resp = await hc.run_health_check(HealthCheckRequest(day=2, items=tokyo_day2()), START, 5, "Tokyo")
    issues = by_type(resp)
    assert resp.ai_used
    assert issues["closed"].title == "美術館週一休館"
    assert issues["closed"].actions[0].kind == "move_day"           # actions are never changed by AI
    extras = [i for i in resp.issues if i.type == "ai_suggestion"]
    assert len(extras) == 1 and extras[0].item_ids == ["shibuya"] and extras[0].sources == ["Gemini 分析"]


@pytest.mark.asyncio
async def test_gemini_failure_falls_back_to_rule_texts(mocked_maps):
    with mock.patch.object(hc, "generate_structured", mock.AsyncMock(side_effect=hc.GeminiError("boom"))):
        resp = await hc.run_health_check(HealthCheckRequest(day=2, items=tokyo_day2()), START, 5, "Tokyo")
    assert resp.ai_used is False
    assert by_type(resp)["closed"].title == "國立西洋美術館 週一公休"


# ---------- endpoint ----------

@pytest.fixture
def client():
    from app.main import app
    from app.routes import ai as ai_routes
    from app.routes.auth import get_current_user

    trip = SimpleNamespace(start_date=START, end_date="2027-03-18", duration=1, destination="Tokyo")  # stale duration
    service = SimpleNamespace(get_trip_by_id=mock.AsyncMock(return_value=trip))
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", email="u@example.com")
    with mock.patch.object(ai_routes, "get_trip_service", return_value=service), \
         mock.patch.object(hc, "enrich_with_gemini", mock.AsyncMock(return_value=False)):
        yield TestClient(app), service
    app.dependency_overrides.clear()


def test_endpoint_returns_issues(client, mocked_maps):
    c, service = client
    body = {"day": 2, "items": [i.model_dump() for i in tokyo_day2()]}
    r = c.post("/api/v1/trips/t1/ai/health-check", json=body)
    assert r.status_code == 200
    assert {i["type"] for i in r.json()["issues"]} >= {"closed", "travel_tight", "backtrack"}
    service.get_trip_by_id.assert_awaited_once_with("t1", "u1", "u@example.com")


def test_endpoint_rejects_unknown_trip_and_day_outside_trip(client):
    c, service = client
    assert c.post("/api/v1/trips/t1/ai/health-check", json={"day": 9, "items": []}).status_code == 422
    service.get_trip_by_id.return_value = None
    assert c.post("/api/v1/trips/t1/ai/health-check", json={"day": 1, "items": []}).status_code == 404


def test_endpoint_requires_auth():
    from app.main import app
    assert TestClient(app).post("/api/v1/trips/t1/ai/health-check", json={"day": 1, "items": []}).status_code == 401


@pytest.mark.asyncio
async def test_activity_overlapping_a_bus_window_is_flagged_without_moving_transport(mocked_maps):
    # Client sends transport as its departure..arrival window: bus 09:00-11:45, lunch planned at 11:00
    items = [
        HealthCheckItem(id="bus", title="Flixbus N1", time="09:00", duration=165, type="bus"),
        HealthCheckItem(id="lunch", title="Lunch", time="11:00", duration=60, lat=47.5, lng=19.05),
        HealthCheckItem(id="f", title="OS 1", time="10:00", duration=60, type="flight"),
    ]
    resp = await hc.run_health_check(HealthCheckRequest(day=1, items=items), START, 3, "X", use_ai=False)
    overlaps = [i for i in resp.issues if i.type == "overlap"]
    assert overlaps and all(a.payload.get("item_id") not in ("bus", "f") for i in overlaps for a in i.actions)
