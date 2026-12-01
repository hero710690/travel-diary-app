"""Suggested visiting order for one day (單日建議路徑).

Real travel times between every pair of stops (Google Route Matrix), opening hours (Places), and the
day's fixed points: the hotel it starts and ends at, transport, meals and anything the user locks.
Every order of the movable stops is scheduled as early as possible and scored on travel time, waiting,
being late for a fixed item and visiting outside opening hours. No Gemini call.
"""
import asyncio
import itertools
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

import httpx

from ..models.route_plan import DayRouteRequest, DayRouteResponse, RouteLeg, RoutePlan, RoutePoint, RouteStop
from . import maps_service
from .health_check_service import (
    TRANSPORT_TYPES,
    WEEKDAYS_ZH,
    estimate_minutes,
    fmt,
    looks_like_place_id,
    open_intervals,
    parse_hhmm,
    round_up_5,
    trip_date,
)
from .maps_service import PlaceHours, Travel

MAX_EXACT = 8                   # up to 8! orders are tried exhaustively; more use local search
DAY_END = 22 * 60
MEAL_WINDOWS = {"lunch": (11 * 60, 13 * 60 + 30), "dinner": (17 * 60 + 30, 20 * 60 + 30)}  # earliest, latest start
BEFORE_TRANSPORT = {"flight": 120}
AFTER_TRANSPORT = {"flight": 60}
DEFAULT_BEFORE, DEFAULT_AFTER = 45, 30
MIN_SAVING = 10                 # minutes of travel saved before a new order is worth suggesting


@dataclass
class Stop:
    id: str
    title: str
    type: str
    start: int
    duration: int
    coords: Optional[Tuple[float, float]]
    locked: bool
    point: Optional[int] = None                       # index into the travel matrix
    intervals: Optional[List[Tuple[int, int]]] = None  # opening hours that day; None = unknown
    closed_note: Optional[str] = None                 # permanently / temporarily closed
    window: Optional[Tuple[int, int]] = None          # meal: earliest and latest start

    @property
    def end(self) -> int:
        return self.start + self.duration

    @property
    def is_transport(self) -> bool:
        return self.type in TRANSPORT_TYPES


@dataclass
class Schedule:
    order: List[Tuple[Stop, int]] = field(default_factory=list)   # (stop, start) in visiting order
    legs: List[Tuple[Optional[int], Optional[int], Optional[Travel]]] = field(default_factory=list)
    travel: int = 0
    wait: int = 0
    idle: int = 0     # free time before a fixed item (e.g. waiting for a booked lunch)
    late: int = 0
    end: int = 0
    problems: List[str] = field(default_factory=list)
    waits: Dict[str, int] = field(default_factory=dict)

    def score(self, planned_end: int) -> float:
        """Lower is better: travel first, then idle/waiting, then finishing later than planned."""
        return (self.travel + 0.5 * (self.wait + self.idle) + 10 * self.late + 1000 * len(self.problems)
                + max(0, self.end - planned_end) + 2 * max(0, self.end - DAY_END))


def is_restaurant(hours: Optional[PlaceHours]) -> bool:
    if not hours:
        return False
    kinds = [hours.primary_type] if hours.primary_type else list(hours.types or [])
    return any(k == "restaurant" or k.endswith("_restaurant") for k in kinds)


def meal_window(start: int) -> Tuple[int, int]:
    return MEAL_WINDOWS["lunch"] if start < 15 * 60 else MEAL_WINDOWS["dinner"]


class Router:
    def __init__(self, points: List[Tuple[float, float]], matrix: Dict[Tuple[int, int], Travel],
                 start: Optional[int], end: Optional[int], fixed: List[Stop], day_start: int):
        self.points, self.matrix = points, matrix
        self.start_pt, self.end_pt = start, end
        self.fixed = sorted(fixed, key=lambda s: s.start)
        self.day_start = day_start
        self.planned_end = DAY_END

    def score(self, sch: "Schedule") -> float:
        return sch.score(self.planned_end)

    def travel(self, a: Optional[int], b: Optional[int]) -> Tuple[int, Optional[Travel]]:
        if a is None or b is None or a == b:
            return 0, None
        t = self.matrix.get((a, b))
        if t:
            return t.minutes, t
        guess = estimate_minutes(self.points[a], self.points[b])
        return guess, Travel(guess, "transit", True)

    @staticmethod
    def earliest_start(m: Stop, arrive: int) -> Tuple[int, Optional[str]]:
        s = round_up_5(arrive)
        if m.window:
            s = max(s, m.window[0])
        if m.closed_note:
            return s, f"{m.title}{m.closed_note}"
        if m.intervals is not None:
            fits = [max(s, a) for a, b in m.intervals if max(s, a) + m.duration <= b]
            if not fits:
                return s, f"{m.title} 這天的營業時間排不進去" if not m.intervals else f"{m.title} {fmt(s)} 去會碰到沒營業"
            s = min(fits)
        if m.window and s > m.window[1]:
            return s, f"{m.title} 要到 {fmt(s)} 才能吃，太晚了"
        return s, None

    def run(self, movables: Sequence[Stop]) -> Schedule:
        sch = Schedule()
        t, pos = self.day_start, self.start_pt
        fixed = list(self.fixed)

        def go(to: Optional[int]) -> int:
            minutes, travel = self.travel(pos, to)
            if to is not None and pos is not None and pos != to:
                sch.legs.append((pos, to, travel))
                sch.travel += minutes
            return minutes

        def place_fixed(f: Stop) -> None:
            nonlocal t, pos
            if f.point is not None:
                arrive = t + go(f.point)
            else:
                arrive = t + (BEFORE_TRANSPORT.get(f.type, DEFAULT_BEFORE) if f.is_transport else 0)
            if sch.order and arrive < f.start:
                sch.idle += f.start - arrive
            if arrive > f.start + 5:
                sch.late += arrive - f.start
                sch.problems.append(f"會趕不上 {fmt(f.start)} 的 {f.title}")
            sch.order.append((f, f.start))
            t = max(t, f.end + (AFTER_TRANSPORT.get(f.type, DEFAULT_AFTER) if f.is_transport else 0))
            if f.point is not None:
                pos = f.point
            elif f.is_transport:
                pos = None   # somewhere else now (e.g. arrived in another city)

        def need_before(f: Stop, frm: Optional[int]) -> int:
            if f.point is not None:
                return self.travel(frm, f.point)[0]
            return BEFORE_TRANSPORT.get(f.type, DEFAULT_BEFORE) if f.is_transport else 0

        for m in movables:
            while fixed:
                f = fixed[0]
                s, _ = self.earliest_start(m, t + self.travel(pos, m.point)[0] if sch.order else self.day_start)
                if s + m.duration + need_before(f, m.point) <= f.start:
                    break
                place_fixed(fixed.pop(0))
            arrive = t + go(m.point)
            if not sch.order:
                arrive = self.day_start   # leave the hotel early enough to start the day on time
            s, problem = self.earliest_start(m, arrive)
            if problem:
                sch.problems.append(problem)
            if s - arrive >= 10:
                sch.waits[m.id] = s - arrive
            sch.wait += max(0, s - arrive)
            sch.order.append((m, s))
            t, pos = s + m.duration, m.point
        for f in fixed:
            place_fixed(f)
        sch.end = t + go(self.end_pt)
        return sch


def best_order(router: Router, movables: List[Stop]) -> Schedule:
    current = sorted(movables, key=lambda s: s.start)
    if len(movables) <= MAX_EXACT:
        return min((router.run(p) for p in itertools.permutations(current)), key=router.score)
    # Local search: move one stop to another position while it helps
    order, best = list(current), router.run(current)
    improved = True
    while improved:
        improved = False
        for i in range(len(order)):
            for j in range(len(order)):
                if i == j:
                    continue
                cand = order[:i] + order[i + 1:]
                cand.insert(j, order[i])
                sch = router.run(cand)
                if router.score(sch) < router.score(best) - 0.01:
                    order, best, improved = cand, sch, True
    return best


def current_schedule(router: Router, stops: List[Stop]) -> Schedule:
    """The day exactly as planned now (times unchanged), with its travel and problems."""
    sch = Schedule()
    pos, t = router.start_pt, None
    for s in sorted(stops, key=lambda x: x.start):
        if s.point is not None:
            minutes, travel = router.travel(pos, s.point)
            if pos is not None and travel:
                sch.legs.append((pos, s.point, travel))
                sch.travel += minutes
                if t is not None and t + minutes > s.start + 5:
                    sch.problems.append(f"{s.title} 前的交通時間不夠")
            pos = s.point
        elif s.is_transport:
            pos = None
        if not s.locked:
            if s.closed_note:
                sch.problems.append(f"{s.title}{s.closed_note}")
            elif s.intervals is not None and not any(a <= s.start and s.end <= b for a, b in s.intervals):
                sch.problems.append(f"{s.title} {fmt(s.start)} 去會碰到沒營業")
        sch.order.append((s, s.start))
        t = s.end
    minutes, travel = router.travel(pos, router.end_pt)
    if pos is not None and travel:
        sch.legs.append((pos, router.end_pt, travel))
        sch.travel += minutes
    sch.end = (t or 0) + minutes
    return sch


def to_plan(sch: Schedule, point_ids: List[str]) -> RoutePlan:
    stops = [RouteStop(item_id=s.id, title=s.title, time=fmt(start), end=fmt(start + s.duration), locked=s.locked,
                       lat=s.coords[0] if s.coords else None, lng=s.coords[1] if s.coords else None,
                       note=f"等開門 {sch.waits[s.id]} 分鐘" if s.id in sch.waits else None)
             for s, start in sch.order]
    legs = [RouteLeg(from_id=point_ids[a], to_id=point_ids[b], minutes=tr.minutes, mode=tr.mode, estimated=tr.estimated)
            for a, b, tr in sch.legs if tr]
    return RoutePlan(stops=stops, legs=legs, travel_minutes=sch.travel, wait_minutes=sch.wait,
                     ends_at=fmt(sch.end) if sch.end else None, problems=list(dict.fromkeys(sch.problems)))


async def add_polylines(plan: RoutePlan, coords: Dict[str, Tuple[float, float]], client: httpx.AsyncClient) -> None:
    legs = [leg for leg in plan.legs if not leg.estimated and leg.from_id in coords and leg.to_id in coords]
    lines = await asyncio.gather(*(maps_service.get_route_polyline(coords[leg.from_id], coords[leg.to_id], leg.mode, client)
                                   for leg in legs))
    for leg, line in zip(legs, lines):
        leg.polyline = line


async def run_day_route(req: DayRouteRequest, start_date: str) -> DayRouteResponse:
    on = trip_date(start_date, req.day)
    stops: List[Stop] = []
    for it in req.items:
        start = parse_hhmm(it.time)
        if start is None or it.type == "accommodation":
            continue
        coords = (it.lat, it.lng) if it.lat is not None and it.lng is not None else None
        stops.append(Stop(id=it.id, title=it.title, type=it.type, start=start, duration=it.duration,
                          coords=coords, locked=False))
    by_id = {it.id: it for it in req.items}

    async with httpx.AsyncClient(timeout=10) as client:
        with_hours = [s for s in stops if not s.is_transport and on and looks_like_place_id(by_id[s.id])]
        hours_list = await asyncio.gather(*(maps_service.get_place_hours(by_id[s.id].place_id, client) for s in with_hours))
        hours = {s.id: h for s, h in zip(with_hours, hours_list) if h}

        default_locked = {s.id for s in stops if s.type == "meal"}
        locked_ids = set(req.locked_item_ids) if req.locked_item_ids is not None else default_locked
        skipped = [s.id for s in stops if s.coords is None and not s.is_transport]
        for s in stops:
            s.locked = s.is_transport or s.coords is None or s.id in locked_ids
            h = hours.get(s.id)
            if h and h.business_status == "CLOSED_PERMANENTLY":
                s.closed_note = " 已永久停業"
            elif h and h.business_status == "CLOSED_TEMPORARILY":
                s.closed_note = " 暫停營業中"
            elif h and h.periods and on:
                s.intervals = open_intervals(h.periods, on)
            if not s.locked and (s.type == "meal" or is_restaurant(h)):
                s.window = meal_window(s.start)

        # Travel matrix over the hotel(s) and every stop with a location
        point_ids: List[str] = []
        points: List[Tuple[float, float]] = []

        def add_point(pid: str, coords: Tuple[float, float]) -> int:
            point_ids.append(pid)
            points.append(coords)
            return len(points) - 1

        start_pt = add_point(req.start_point.id, (req.start_point.lat, req.start_point.lng)) if req.start_point else None
        end_pt = None
        if req.end_point:
            same = req.start_point and haversine_close(req.start_point, req.end_point)
            end_pt = start_pt if same else add_point(req.end_point.id, (req.end_point.lat, req.end_point.lng))
        for s in stops:
            if s.coords:
                s.point = add_point(s.id, s.coords)
        matrix = await maps_service.get_travel_matrix(points, client) if len(points) > 1 else {}

        movables = [s for s in stops if not s.locked]
        fixed = [s for s in stops if s.locked]
        day_start = min((s.start for s in stops), default=9 * 60)
        router = Router(points, matrix, start_pt, end_pt, fixed, day_start)
        current_sch = current_schedule(router, stops)
        router.planned_end = max(current_sch.end, 18 * 60)   # don't make the day longer than planned
        current = to_plan(current_sch, point_ids)

        resp = DayRouteResponse(
            day=req.day, date=on.isoformat() if on else None, weekday=WEEKDAYS_ZH[on.weekday()] if on else None,
            start_point=req.start_point, end_point=req.end_point, current=current,
            locked_item_ids=[s.id for s in stops if s.locked], movable_item_ids=[s.id for s in movables],
            skipped_item_ids=skipped,
        )
        if len(movables) < 2:
            resp.message = "可以調整順序的地點少於 2 個。把用餐或其他行程解除鎖定，就能一起排。" if movables or fixed else "這天還沒有安排地點。"
            return resp

        best = await asyncio.to_thread(best_order, router, movables)   # up to 8! orders, keep the loop free
        same_order = [s.id for s, _ in best.order] == [s.id for s in sorted(stops, key=lambda x: x.start)]
        saved = current.travel_minutes - best.travel
        fewer_problems = len(set(best.problems)) < len(current.problems)
        if same_order or not (saved >= MIN_SAVING or fewer_problems):
            resp.message = "目前的順序已經是最順的，不需要調整。" if not current.problems else \
                "換順序也沒辦法更順，建議用「健檢」逐項調整時間。"
            return resp

        suggested = to_plan(best, point_ids)
        coords = {pid: p for pid, p in zip(point_ids, points)}
        await add_polylines(suggested, coords, client)
        resp.suggested = suggested
        resp.saved_minutes = max(0, saved)
        resp.times = {s.id: fmt(start) for s, start in best.order if not s.locked and fmt(start) != fmt(s.start)}
        return resp


def haversine_close(a: RoutePoint, b: RoutePoint) -> bool:
    return maps_service.haversine_km((a.lat, a.lng), (b.lat, b.lng)) < 0.05
