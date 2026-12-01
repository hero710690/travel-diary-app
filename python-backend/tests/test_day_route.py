"""Suggested route for one day. Google APIs are mocked: travel = 10 min per km, hours per test."""
import asyncio
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app.models.health_check import HealthCheckItem
from app.models.route_plan import DayRouteRequest, RoutePoint
from app.services import maps_service
from app.services import route_plan_service as rp
from app.services.maps_service import PlaceHours, Travel, haversine_km

BASE = (35.0, 139.0)
KM = 0.009   # degrees of latitude per km
HOTEL = RoutePoint(id="hotel", title="Hotel", lat=BASE[0], lng=BASE[1])
MONDAY = "2027-05-03"


def at(km):
    return BASE[0] + km * KM, BASE[1]


def stop(name, time, km, dur=60, type_="activity", pid=None):
    lat, lng = at(km)
    return HealthCheckItem(id=name, title=name, time=time, duration=dur, type=type_, lat=lat, lng=lng,
                           place_id=pid or f"ChIJ{name:_<22}"[:26])


def periods(open_h, close_h, days=range(7)):
    return [{"open": {"day": d, "hour": open_h, "minute": 0}, "close": {"day": d, "hour": close_h, "minute": 0}} for d in days]


@pytest.fixture
def google():
    hours = {}

    async def matrix(points, client):
        return {(i, j): Travel(max(1, round(haversine_km(a, b) * 10)), "walk", False)
                for i, a in enumerate(points) for j, b in enumerate(points) if i != j}

    async def place_hours(pid, client):
        return hours.get(pid, PlaceHours("OPERATIONAL", None, "tourist_attraction"))

    with mock.patch.object(rp.maps_service, "get_travel_matrix", side_effect=matrix), \
         mock.patch.object(rp.maps_service, "get_place_hours", side_effect=place_hours), \
         mock.patch.object(rp.maps_service, "get_route_polyline", mock.AsyncMock(return_value="enc")):
        yield hours


def run(items, **kw):
    req = DayRouteRequest(day=1, items=items, start_point=HOTEL, end_point=HOTEL, **kw)
    return asyncio.run(rp.run_day_route(req, MONDAY))


def zigzag():
    return [stop("A", "09:00", 1), stop("B", "10:30", 5), stop("C", "12:00", 2), stop("D", "13:30", 6)]


def test_zigzag_day_gets_a_shorter_order_with_new_times(google):
    resp = run(zigzag())
    order = [s.item_id for s in resp.suggested.stops]
    assert order in (["A", "C", "B", "D"], ["A", "B", "D", "C"])   # equally short out-and-back loops
    assert (resp.current.travel_minutes, resp.suggested.travel_minutes, resp.saved_minutes) == (180, 120, 60)
    assert resp.suggested.stops[0].time == "09:00"                 # the day still starts on time
    second = resp.suggested.stops[1]
    assert resp.times[second.item_id] == ("10:10" if order[1] == "C" else "10:40")
    assert all(leg.polyline == "enc" for leg in resp.suggested.legs)
    assert resp.suggested.legs[0].from_id == "hotel" and resp.suggested.legs[-1].to_id == "hotel"


def test_already_good_order_is_left_alone(google):
    items = [stop("A", "09:00", 1), stop("C", "10:30", 2), stop("B", "12:00", 5), stop("D", "13:30", 6)]
    resp = run(items)
    assert resp.suggested is None and "最順" in resp.message and resp.times == {}


def test_meals_stay_at_their_time_unless_unlocked(google):
    items = zigzag() + [stop("Lunch", "12:00", 3, type_="meal")]
    items[2] = stop("C", "14:30", 2)
    resp = run(items)
    assert "Lunch" in resp.locked_item_ids and "Lunch" not in resp.times
    lunch = next(s for s in resp.suggested.stops if s.item_id == "Lunch")
    assert lunch.time == "12:00"
    for s in resp.suggested.stops:   # nothing overlaps the lunch
        assert s.item_id == "Lunch" or s.end <= "12:00" or s.time >= "13:00"

    unlocked = run(items, locked_item_ids=[])
    assert "Lunch" in unlocked.movable_item_ids
    lunch = next(s for s in (unlocked.suggested or unlocked.current).stops if s.item_id == "Lunch")
    assert "11:00" <= lunch.time <= "13:30"


def test_opening_hours_are_respected(google):
    google["ChIJA_____________________"[:26]] = PlaceHours("OPERATIONAL", periods(13, 18), "museum")
    resp = run(zigzag())
    plan = resp.suggested or resp.current
    a = next(s for s in plan.stops if s.item_id == "A")
    assert a.time >= "13:00"
    assert not plan.problems


def test_transport_is_fixed_and_needs_a_buffer(google):
    items = zigzag() + [HealthCheckItem(id="train", title="Train", time="12:00", duration=90, type="train")]
    resp = run(items)
    plan = resp.suggested or resp.current
    train = next(s for s in plan.stops if s.item_id == "train")
    assert train.time == "12:00" and train.locked
    before = [s for s in plan.stops if s.end <= "12:00" and s.item_id != "train"]
    assert all(s.end <= "11:15" for s in before)   # 45 min before the train


def test_nothing_to_reorder(google):
    resp = run([stop("A", "09:00", 1), stop("Lunch", "12:00", 2, type_="meal")])
    assert resp.suggested is None and "少於 2 個" in resp.message


def test_matrix_requests_only_one_triangle():
    calls = []

    async def row(origin, dests, mode, client):
        calls.append((mode, len(dests)))
        return [5] * len(dests)

    pts = [at(k) for k in range(4)]
    with mock.patch.object(maps_service, "_matrix_row", side_effect=row):
        m = asyncio.run(maps_service.get_travel_matrix(pts, None))
    assert sum(n for mode, n in calls if mode == "WALK") == 6        # 4 points -> 6 pairs, not 12
    assert not [c for c in calls if c[0] != "WALK"]                  # all walkable, no transit/drive calls
    assert m[(3, 0)].minutes == m[(0, 3)].minutes == 5 and len(m) == 12


def test_endpoint_costs_one_point(google, usage_store):
    from app.main import app
    from app.routes import ai as ai_routes
    from app.routes.auth import get_current_user

    trip = SimpleNamespace(start_date=MONDAY, end_date=MONDAY, duration=1, destination="Tokyo")
    service = SimpleNamespace(get_trip_by_id=mock.AsyncMock(return_value=trip))
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", email="u@example.com", tier="free")
    try:
        with mock.patch.object(ai_routes, "get_trip_service", return_value=service):
            r = TestClient(app).post("/api/v1/trips/t1/ai/day-route",
                                     json={"day": 1, "items": [i.model_dump() for i in zigzag()], "start_point": HOTEL.model_dump()})
        assert r.status_code == 200 and r.json()["suggested"]
        assert sum(usage_store.points.values()) == 1
    finally:
        app.dependency_overrides.clear()
