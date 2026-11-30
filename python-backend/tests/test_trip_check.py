"""Tests for the whole-trip check grouped by city. Google APIs and Gemini are mocked."""
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.models.trip_check import TripCheckItem, TripCheckRequest
from app.services import health_check_service as hc
from app.services import trip_check_service as tc
from app.services.maps_service import PlaceHours, Travel

VIENNA, BUDAPEST = (48.2082, 16.3738), (47.4979, 19.0402)
MUSEUM_ID = "ChIJmuseumViennaMuseum0001"   # closed Mondays


def place_id(name):
    return f"ChIJ{name:_<22}"[:26]


def act(day, time, name, dur=60, at=VIENNA, dlat=0.0, pid=None):
    return TripCheckItem(id=f"{name}-{day}", day=day, title=name, time=time, duration=dur,
                         place_id=pid or place_id(name), lat=at[0] + dlat, lng=at[1])


def hotel(day, at=VIENNA):
    return TripCheckItem(id=f"hotel-{day}", day=day, title="Hotel", time="15:00", duration=1440, type="accommodation",
                         lat=at[0], lng=at[1])


def profile_for(pid):
    if pid == MUSEUM_ID:
        return PlaceHours("OPERATIONAL", [{"open": {"day": d, "hour": 10, "minute": 0}, "close": {"day": d, "hour": 18, "minute": 0}}
                                          for d in (0, 2, 3, 4, 5, 6)], "museum", None, "Wien", "Wien")
    city = "Budapest" if "bud" in pid.lower() else "Wien"
    return PlaceHours("OPERATIONAL", None, "tourist_attraction", None, city, city if city == "Wien" else None)


@pytest.fixture
def maps():
    async def hours(pid, client):
        return profile_for(pid)

    async def travel(a, b, client):
        return Travel(15, "walk", False)

    with mock.patch.object(tc.maps_service, "get_place_hours", side_effect=hours), \
         mock.patch.object(hc.maps_service, "get_place_hours", side_effect=hours), \
         mock.patch.object(hc.maps_service, "get_travel", side_effect=travel), \
         mock.patch.object(tc.maps_service, "get_travel", side_effect=travel):
        yield


def europe():
    # Start Monday 2027-05-03. Vienna Day 1-3, train on Day 4 to Budapest, Budapest Day 4-5
    return [
        act(1, "10:00", "museum", 120, pid=MUSEUM_ID), act(1, "13:00", "stephansdom"), hotel(1),
        act(2, "10:00", "schonbrunn", 120), act(2, "13:00", "naschmarkt"), hotel(2),
        act(3, "10:00", "albertina", 120), act(3, "13:00", "belvedere"), hotel(3),
        act(4, "09:00", "karlskirche", 60),                                           # ends 10:00
        TripCheckItem(id="train", day=4, title="Railjet", time="10:30", duration=160, type="train", arrival_city="Budapest"),
        act(4, "13:15", "budParliament", 60, at=BUDAPEST),                             # train arrives 13:10
        act(5, "10:00", "budCastle", 120, at=BUDAPEST), act(5, "13:00", "budBath", 120, at=BUDAPEST),
    ]


@pytest.mark.asyncio
async def test_groups_cities_and_travel_day_goes_to_arrival_city(maps):
    resp = await tc.run_trip_check(TripCheckRequest(items=europe()), "2027-05-03", 5, "Europe", use_ai=False)
    assert [(c.name, c.days) for c in resp.cities] == [("Wien", [1, 2, 3]), ("Budapest", [4, 5])]
    assert resp.cities[0].start_date == "2027-05-03" and resp.cities[1].end_date == "2027-05-07"
    assert resp.days_checked == 5


@pytest.mark.asyncio
async def test_closed_day_moves_only_within_the_same_city(maps):
    resp = await tc.run_trip_check(TripCheckRequest(items=europe()), "2027-05-03", 5, "Europe", use_ai=False)
    closed = next(i for i in resp.cities[0].issues if i.type == "closed")
    assert closed.day == 1 and closed.id.startswith("d1-")
    assert {a.payload["day"] for a in closed.actions if a.kind == "move_day"} <= {2, 3}


@pytest.mark.asyncio
async def test_connections_buffers_and_missing_hotel(maps):
    resp = await tc.run_trip_check(TripCheckRequest(items=europe()), "2027-05-03", 5, "Europe", use_ai=False)
    by_type = {i.type: i for i in resp.connections}
    before = by_type["before_departure"]
    assert before.item_ids == ["karlskirche-4", "train"]
    assert before.actions[0].payload == {"item_id": "karlskirche-4", "duration": 45}   # 30 min gap, needs 45
    after = by_type["after_arrival"]
    assert after.actions[0].payload == {"item_id": "budParliament-4", "time": "13:30"}  # arrive 13:10 + 20
    assert "Day 4" in by_type["no_hotel"].title                                          # Day 5 is the last day


def test_city_name_prefers_dominant_locality_else_region():
    day = tc.DayInfo(day=1, items=[], activities=[act(1, "10:00", n) for n in ("a", "b", "c")])
    stay = tc.Stay(days=[day], centroid=VIENNA)
    tokyo = {"a-1": ("Shibuya", "Tokyo"), "b-1": ("Taito City", "Tokyo"), "c-1": ("Minato City", "Tokyo")}
    assert tc.name_stay(stay, tokyo) == "Tokyo"
    vienna = {"a-1": ("Wien", "Wien"), "b-1": ("Wien", "Wien"), "c-1": ("Schwechat", "Niederösterreich")}
    assert tc.name_stay(stay, vienna) == "Wien"


def test_better_day_and_balance():
    d1 = tc.DayInfo(day=1, items=[], activities=[act(1, "09:00", "a"), act(1, "11:00", "b"), act(1, "13:00", "far", dlat=0.05)])
    d2 = tc.DayInfo(day=2, items=[], activities=[act(2, "09:00", "c", dlat=0.05), act(2, "11:00", "d", dlat=0.051)])
    issues = tc.check_better_day(tc.Stay(days=[d1, d2], centroid=VIENNA))
    assert len(issues) == 1 and issues[0].item_ids == ["far-1"]
    assert issues[0].actions[0].payload == {"item_id": "far-1", "day": 2}

    busy = tc.DayInfo(day=1, items=[], activities=[act(1, f"{8 + i}:00", f"x{i}", 90) for i in range(7)])   # 10.5 h
    light = tc.DayInfo(day=2, items=[], activities=[act(2, "10:00", "y", 120)])
    assert tc.check_balance(tc.Stay(days=[busy, light], centroid=VIENNA))[0].type == "unbalanced"


def test_cost_scales_with_days():
    assert tc.trip_check_cost(TripCheckRequest(items=[act(1, "10:00", "a")])) == 3
    assert tc.trip_check_cost(TripCheckRequest(items=europe())) == 10
    many = [act(d, "10:00", f"p{d}") for d in range(1, 13)]
    assert tc.trip_check_cost(TripCheckRequest(items=many)) == 15


@pytest.mark.asyncio
async def test_gemini_names_cities_and_extras_are_validated(maps):
    ai = tc._AiTrip(city_names=[tc._AiCityName(key="c1", name="維也納"), tc._AiCityName(key="zz", name="x")],
                    extras=[tc._AiExtra(group="c2", severity="info", day=5, badge="天數少", title="布達佩斯只有兩天", description="d"),
                            tc._AiExtra(group="c1", severity="error", badge="x", title="bad severity", description="d")])
    with mock.patch.object(tc, "generate_structured", mock.AsyncMock(return_value=ai)):
        resp = await tc.run_trip_check(TripCheckRequest(items=europe()), "2027-05-03", 5, "Europe")
    assert resp.ai_used and resp.cities[0].name == "維也納"
    assert [i.title for i in resp.cities[1].issues if i.type == "ai_suggestion"] == ["布達佩斯只有兩天"]
    assert not [i for i in resp.cities[0].issues if i.type == "ai_suggestion"]


def test_endpoint_charges_by_days(maps, usage_store):
    from app.main import app
    from app.routes import ai as ai_routes
    from app.routes.auth import get_current_user

    trip = SimpleNamespace(start_date="2027-05-03", end_date="2027-05-07", duration=5, destination="Europe")
    service = SimpleNamespace(get_trip_by_id=mock.AsyncMock(return_value=trip))
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", email="u@example.com", tier="free")
    body = {"items": [i.model_dump() for i in europe()]}
    try:
        with mock.patch.object(ai_routes, "get_trip_service", return_value=service), \
             mock.patch.object(tc, "enrich", mock.AsyncMock(return_value=False)):
            c = TestClient(app)
            r = c.post("/api/v1/trips/t1/ai/trip-check", json=body)
            assert r.status_code == 200 and [x["days"] for x in r.json()["cities"]] == [[1, 2, 3], [4, 5]]
            assert sum(usage_store.points.values()) == 10
            assert c.post("/api/v1/trips/t1/ai/trip-check", json=body).status_code == 200    # 20 of 20
            assert c.post("/api/v1/trips/t1/ai/trip-check", json=body).status_code == 429
    finally:
        app.dependency_overrides.clear()
