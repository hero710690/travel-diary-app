"""Whole-trip health check grouped by city (整趟健檢).

1. Days are grouped into city stays from where their places are (Google address + distance), e.g. Vienna Day 1-3.
2. Every day gets the regular day check; "move to Day N" suggestions stay within the same city.
3. Cross-day checks per city: hotel far from the day's last stop, a place that fits another day better, uneven days.
4. Connections between cities: time before a train/bus/flight, time after arriving, nights without a hotel.
5. One Gemini call names the cities in the user's language, rewrites texts and adds a few soft notes.
"""
import asyncio
import json
import logging
from collections import Counter
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import httpx
from pydantic import BaseModel, Field

from ..models.health_check import HealthCheckAction, HealthCheckRequest
from ..models.trip_check import CityStay, TripCheckItem, TripCheckRequest, TripCheckResponse, TripIssue
from . import maps_service
from .gemini_service import GeminiError, generate_structured
from .health_check_service import (
    MODE_ZH,
    SEVERITY_ORDER,
    SKIP_TYPES,
    TRANSPORT_TYPES,
    fmt,
    looks_like_place_id,
    parse_hhmm,
    round_up_5,
    run_health_check,
    trip_date,
)
from .maps_service import haversine_km

logger = logging.getLogger(__name__)

GEMINI_TIMEOUT_SECONDS = 30
GEMINI_THINKING_BUDGET = 1024
DAY_CHECK_CONCURRENCY = 3
CITY_SPLIT_KM = 40          # a day whose places are farther than this from the current stay starts a new one
SAME_NAME_SPLIT_KM = 15     # ...or farther than this when the city name also differs
HOTEL_FAR_MINUTES = 45
BETTER_DAY_MIN_SAVING_KM = 2.0
BETTER_DAY_MIN_DISTANCE_KM = 3.0
BUSY_DAY_MINUTES = 9 * 60
LIGHT_DAY_MINUTES = 4 * 60
BUFFER_BEFORE = {"flight": 150, "train": 45, "bus": 45, "transport": 45}   # to get to the station/airport
BUFFER_AFTER = {"flight": 60, "train": 20, "bus": 20, "transport": 20}     # immigration, luggage, getting out
TRANSPORT_ZH = {"flight": "班機", "train": "火車", "bus": "巴士", "transport": "交通"}

LatLng = Tuple[float, float]


@dataclass
class DayInfo:
    day: int
    items: List[TripCheckItem]
    activities: List[TripCheckItem] = field(default_factory=list)
    transports: List[TripCheckItem] = field(default_factory=list)
    hotels: List[TripCheckItem] = field(default_factory=list)
    centroid: Optional[LatLng] = None
    names: List[str] = field(default_factory=list)       # city names of its places


@dataclass
class Stay:
    days: List[DayInfo]
    centroid: Optional[LatLng]
    key: str = ""
    name: str = ""


def _coords(it: TripCheckItem) -> Optional[LatLng]:
    return (it.lat, it.lng) if it.lat is not None and it.lng is not None else None


def _mean(points: List[LatLng]) -> Optional[LatLng]:
    if not points:
        return None
    return (sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points))


def _start(it) -> Optional[int]:
    return parse_hhmm(it.time)


def _end(it) -> Optional[int]:
    s = _start(it)
    return None if s is None else s + it.duration


def group_into_stays(days: List[DayInfo]) -> List[Stay]:
    """Consecutive days around the same place form one stay; days without located places join the current stay."""
    stays: List[Stay] = []
    for d in days:
        cur = stays[-1] if stays else None
        if cur is None:
            stays.append(Stay(days=[d], centroid=d.centroid))
            continue
        if d.centroid and cur.centroid:
            dist = haversine_km(d.centroid, cur.centroid)
            cur_name = _top_name([n for x in cur.days for n in x.names])
            day_name = _top_name(d.names)
            if dist > CITY_SPLIT_KM or (dist > SAME_NAME_SPLIT_KM and cur_name and day_name and cur_name != day_name):
                stays.append(Stay(days=[d], centroid=d.centroid))
                continue
        cur.days.append(d)
        located = [x.centroid for x in cur.days if x.centroid]
        cur.centroid = _mean(located) if located else cur.centroid
    for i, s in enumerate(stays):
        s.key = f"c{i + 1}"
    return stays


def _top_name(names: List[str]) -> Optional[str]:
    return Counter(names).most_common(1)[0][0] if names else None


def name_stay(stay: Stay, localities: Dict[str, Tuple[Optional[str], Optional[str]]]) -> str:
    """Most common city among its places if it dominates (>= 60%), else the region (Tokyo wards -> Tokyo)."""
    locs, regions, hints = [], [], []
    for d in stay.days:
        for it in d.activities + d.hotels:
            loc, region = localities.get(it.id, (None, None))
            if loc:
                locs.append(loc)
            if region:
                regions.append(region)
        hints += [t.arrival_city for t in d.transports if t.arrival_city]
    if locs:
        top, count = Counter(locs).most_common(1)[0]
        if count / len(locs) >= 0.6:
            return top
    if regions:
        return Counter(regions).most_common(1)[0][0]
    if hints:
        return hints[0]
    first, last = stay.days[0].day, stay.days[-1].day
    return f"Day {first}" if first == last else f"Day {first}–{last}"


def _issue(type_: str, severity: str, day: Optional[int], item_ids: List[str], badge: str, title: str,
           description: str, sources: List[str], actions: Optional[List[HealthCheckAction]] = None) -> TripIssue:
    return TripIssue(id=f"{type_}-d{day}-{item_ids[0] if item_ids else 'x'}", type=type_, severity=severity, day=day,
                     item_ids=item_ids, badge=badge, title=title, description=description, sources=sources,
                     actions=actions or [])


# ---------- cross-day checks within a city ----------

async def check_hotels(stay: Stay, client: httpx.AsyncClient) -> List[TripIssue]:
    issues = []
    for d in stay.days:
        hotel = next((h for h in sorted(d.hotels, key=lambda h: h.time, reverse=True) if _coords(h)), None)
        located = [a for a in d.activities if _coords(a) and _start(a) is not None]
        if not hotel or not located:
            continue
        last = max(located, key=_start)
        travel = await maps_service.get_travel(_coords(last), _coords(hotel), client)
        if travel and travel.minutes > HOTEL_FAR_MINUTES:
            mode = MODE_ZH.get(travel.mode, travel.mode) + ("（估計）" if travel.estimated else "")
            issues.append(_issue("hotel_far", "warning", d.day, [hotel.id, last.id], "飯店較遠",
                                 f"Day {d.day} 回飯店要 {travel.minutes} 分鐘",
                                 f"最後一站 {last.title} 到 {hotel.title} {mode}約 {travel.minutes} 分鐘，晚上回去比較累，"
                                 f"可以把靠近飯店的行程排在最後。", ["Google Routes"]))
    return issues


def check_better_day(stay: Stay) -> List[TripIssue]:
    """A place much closer to another day's places (same city) than to its own day's."""
    days = [d for d in stay.days if len([a for a in d.activities if _coords(a)]) >= 2]
    if len(days) < 2:
        return []
    suggestions = []
    for d in days:
        for it in d.activities:
            p = _coords(it)
            if not p:
                continue
            own = _mean([_coords(a) for a in d.activities if a is not it and _coords(a)])
            if not own:
                continue
            own_km = haversine_km(p, own)
            best = None
            for other in days:
                if other is d:
                    continue
                c = _mean([_coords(a) for a in other.activities if _coords(a)])
                km = haversine_km(p, c)
                if best is None or km < best[1]:
                    best = (other, km)
            if best and own_km >= BETTER_DAY_MIN_DISTANCE_KM and own_km - best[1] >= BETTER_DAY_MIN_SAVING_KM:
                suggestions.append((own_km - best[1], d, it, best[0], own_km, best[1]))
    issues = []
    for saving, d, it, other, own_km, other_km in sorted(suggestions, key=lambda s: -s[0])[:2]:
        issues.append(_issue("better_day", "info", d.day, [it.id], "換天更順",
                             f"{it.title} 比較適合排在 Day {other.day}",
                             f"它離 Day {d.day} 其他行程約 {own_km:.1f} 公里，離 Day {other.day} 的行程只有約 {other_km:.1f} 公里"
                             f"（直線距離），移過去可以少繞路。移動後記得再看一下 Day {other.day} 的時間。",
                             ["地點座標"],
                             [HealthCheckAction(label=f"移到 Day {other.day}", kind="move_day",
                                                payload={"item_id": it.id, "day": other.day}, primary=True)]))
    return issues


def check_balance(stay: Stay) -> List[TripIssue]:
    if len(stay.days) < 2:
        return []

    def busy(d: DayInfo) -> int:
        return sum(a.duration for a in d.activities)

    busiest = max(stay.days, key=busy)
    lightest = min(stay.days, key=busy)
    if busy(busiest) >= BUSY_DAY_MINUTES and busy(lightest) <= LIGHT_DAY_MINUTES and busiest is not lightest:
        return [_issue("unbalanced", "info", busiest.day, [a.id for a in busiest.activities[:1]], "鬆緊不均",
                       f"Day {busiest.day} 很滿，Day {lightest.day} 很空",
                       f"Day {busiest.day} 排了 {len(busiest.activities)} 個行程（約 {busy(busiest) // 60} 小時），"
                       f"Day {lightest.day} 只有 {len(lightest.activities)} 個，可以挪幾個過去，兩天都比較從容。",
                       ["行程時間"])]
    return []


# ---------- connections between cities ----------

def check_connections(days: List[DayInfo], trip_days: int) -> List[TripIssue]:
    issues = []
    for d in days:
        for t in d.transports:
            dep, arr = _start(t), _end(t)
            if dep is None:
                continue
            kind = t.type if t.type in BUFFER_BEFORE else "transport"
            label = TRANSPORT_ZH[kind]
            before = [a for a in d.activities if _end(a) is not None and _end(a) <= dep + 1 and _start(a) < dep]
            if before:
                last = max(before, key=_end)
                gap, need = dep - _end(last), BUFFER_BEFORE[kind]
                if 0 <= gap < need:
                    shorter = last.duration - (need - gap)
                    actions = ([HealthCheckAction(label=f"{last.title} 停留改為 {shorter} 分鐘", kind="set_duration",
                                                  payload={"item_id": last.id, "duration": shorter}, primary=True)]
                               if shorter >= 30 else [])
                    where = "機場" if kind == "flight" else "車站"
                    issues.append(_issue("before_departure", "warning", d.day, [last.id, t.id], "趕車風險",
                                         f"搭 {t.title} 前只留 {gap} 分鐘",
                                         f"{last.title} {fmt(_end(last))} 結束，{label} {fmt(dep)} 出發。"
                                         f"加上去{where}和{'報到安檢' if kind == 'flight' else '找月台'}，建議至少留 {need} 分鐘。",
                                         ["行程時間"], actions))
            if arr is None or arr >= 24 * 60:
                continue
            after = [a for a in d.activities if _start(a) is not None and _start(a) >= arr - 1]
            if after:
                first = min(after, key=_start)
                gap, need = _start(first) - arr, BUFFER_AFTER[kind]
                if 0 <= gap < need:
                    new_time = fmt(round_up_5(arr + need))
                    issues.append(_issue("after_arrival", "warning", d.day, [first.id, t.id], "抵達太趕",
                                         f"{t.title} 抵達後 {gap} 分鐘就排了 {first.title}",
                                         f"{label} {fmt(arr)} 抵達，" + ("出關、領行李" if kind == "flight" else "出站、放行李") +
                                         f"通常要 {need} 分鐘以上。", ["行程時間"],
                                         [HealthCheckAction(label=f"{first.title} 改到 {new_time}", kind="shift_time",
                                                            payload={"item_id": first.id, "time": new_time}, primary=True)]))
    nights = [d.day for d in days if d.day < trip_days and (d.activities or d.transports) and not d.hotels]
    if nights:
        listed = "、".join(f"Day {n}" for n in nights)
        issues.append(_issue("no_hotel", "info", nights[0], [], "沒排住宿", f"{listed} 晚上還沒安排住宿",
                             "這幾天的行程裡沒有住宿，記得訂房並加進行程，健檢才能檢查回飯店的距離。", ["行程資料"]))
    return issues


# ---------- Gemini ----------

class _AiCityName(BaseModel):
    key: str
    name: str


class _AiText(BaseModel):
    id: str
    title: str
    description: str


class _AiExtra(BaseModel):
    group: str               # city key or "connections"
    severity: str
    day: Optional[int] = None
    badge: str
    title: str
    description: str


class _AiTrip(BaseModel):
    city_names: List[_AiCityName] = Field(default_factory=list)
    issues: List[_AiText] = Field(default_factory=list)
    extras: List[_AiExtra] = Field(default_factory=list)


def _system_instruction(language: str) -> str:
    return (
        "你是旅遊行程規劃助手。輸入是整趟行程依城市分組的資料，以及系統依 Google 資料找到的問題。\n"
        "1. city_names：把每個城市分組的 name 翻成自然的城市名稱（例如 Wien→維也納、Tokyo→東京），key 不變。\n"
        "2. issues：把每個問題的 title（25 字內）和 description（80 字內）改寫得更自然好懂，事實與數字不變，id 不變。\n"
        "3. extras：最多 4 則系統沒抓到、對旅人真的有幫助的整體建議，只能關於：各城市分配的天數是否合理、"
        "移動日行李與體力安排、連續幾天太滿。group 是城市 key 或 \"connections\"；severity 只能是 warning 或 info；"
        "badge 6 字內。沒有值得說的就回傳空陣列，不要重複 issues。\n"
        f"所有文字使用 {language}。"
    )


async def enrich(stays: List[Stay], cities: List[CityStay], connections: List[TripIssue], destination: str,
                 language: str) -> bool:
    all_issues = [i for c in cities for i in c.issues] + connections
    payload = {
        "destination": destination,
        "cities": [{
            "key": s.key, "name": s.name, "days": [d.day for d in s.days],
            "items_per_day": {d.day: [f"{a.time} {a.title}" for a in d.activities] for d in s.days},
            "moves": [f"Day {d.day} {t.title} {t.time}" for d in s.days for t in d.transports],
        } for s in stays],
        "issues": [{"id": i.id, "type": i.type, "day": i.day, "title": i.title, "description": i.description}
                   for i in all_issues],
    }
    try:
        result = await asyncio.wait_for(
            generate_structured(json.dumps(payload, ensure_ascii=False), _AiTrip,
                                system_instruction=_system_instruction(language),
                                thinking_budget=GEMINI_THINKING_BUDGET),
            timeout=GEMINI_TIMEOUT_SECONDS,
        )
    except (GeminiError, asyncio.TimeoutError) as e:
        logger.warning("Trip check Gemini step skipped: %s", e)
        return False
    except Exception as e:
        logger.warning("Trip check Gemini step failed: %s", e)
        return False

    by_key = {c.key: c for c in cities}
    for n in result.city_names:
        if n.key in by_key and n.name.strip():
            by_key[n.key].name = n.name.strip()[:30]
    by_id = {i.id: i for i in all_issues}
    for t in result.issues:
        target = by_id.get(t.id)
        if target and t.title.strip() and t.description.strip():
            target.title, target.description = t.title.strip()[:60], t.description.strip()[:200]
    for n, extra in enumerate(result.extras[:4]):
        if extra.severity not in ("warning", "info") or not extra.title.strip():
            continue
        issue = TripIssue(id=f"ai-{n}-{extra.group}", type="ai_suggestion", severity=extra.severity, day=extra.day,
                          item_ids=[], badge=extra.badge.strip()[:8] or "建議", title=extra.title.strip()[:60],
                          description=extra.description.strip()[:200], sources=["Gemini 分析"])
        if extra.group == "connections":
            connections.append(issue)
        elif extra.group in by_key:
            by_key[extra.group].issues.append(issue)
    return True


# ---------- entry point ----------

def trip_check_cost(req: TripCheckRequest) -> int:
    """Quota points: 2 per day with items, at least 3, at most 15."""
    days = {it.day for it in req.items}
    return max(3, min(15, 2 * len(days)))


async def run_trip_check(req: TripCheckRequest, start_date: str, trip_days: int, destination: str,
                         use_ai: bool = True) -> TripCheckResponse:
    by_day: Dict[int, List[TripCheckItem]] = {}
    for it in req.items:
        if 1 <= it.day <= trip_days:
            by_day.setdefault(it.day, []).append(it)
    if not by_day:
        return TripCheckResponse()

    async with httpx.AsyncClient(timeout=10) as client:
        # Where each place is (city / region), from Google; cached and shared with the day checks
        placed = [it for items in by_day.values() for it in items
                  if it.type not in TRANSPORT_TYPES and looks_like_place_id(it)]
        profiles = await asyncio.gather(*(maps_service.get_place_hours(it.place_id, client) for it in placed))
        localities = {it.id: (p.locality, p.admin_area) for it, p in zip(placed, profiles) if p}

        days: List[DayInfo] = []
        for day in sorted(by_day):
            items = by_day[day]
            d = DayInfo(day=day, items=items,
                        activities=[i for i in items if i.type not in TRANSPORT_TYPES and i.type not in SKIP_TYPES],
                        transports=[i for i in items if i.type in TRANSPORT_TYPES],
                        hotels=[i for i in items if i.type in SKIP_TYPES])
            # A travel day belongs to the city it ends in: use the places after the last arrival when there are any
            arrivals = [_end(t) for t in d.transports if _end(t) is not None]
            after = [a for a in d.activities if arrivals and _start(a) is not None and _start(a) >= max(arrivals)]
            where = after or d.activities
            d.centroid = _mean([_coords(a) for a in where if _coords(a)]) or _mean([_coords(h) for h in d.hotels if _coords(h)])
            d.names = [n for a in where for n in [(localities.get(a.id) or (None, None))[0]] if n]
            days.append(d)
        stays = group_into_stays(days)
        for s in stays:
            s.name = name_stay(s, localities)

        semaphore = asyncio.Semaphore(DAY_CHECK_CONCURRENCY)

        async def day_check(d: DayInfo, allowed: set):
            async with semaphore:
                return await run_health_check(HealthCheckRequest(day=d.day, items=d.items, language=req.language),
                                              start_date, trip_days, destination, use_ai=False,
                                              allowed_move_days=allowed)

        jobs, owners = [], []
        for s in stays:
            allowed = {d.day for d in s.days}
            for d in s.days:
                jobs.append(day_check(d, allowed))
                owners.append((s, d))
        day_results = await asyncio.gather(*jobs)
        hotel_issues = await asyncio.gather(*(check_hotels(s, client) for s in stays))

    cities, unchecked = [], []
    for s, hotel in zip(stays, hotel_issues):
        issues: List[TripIssue] = []
        for (owner, d), result in zip(owners, day_results):
            if owner is not s:
                continue
            unchecked += result.unchecked_item_ids
            for i in result.issues:
                issues.append(TripIssue(**{**i.model_dump(), "id": f"d{d.day}-{i.id}", "day": d.day}))
        issues += hotel + check_better_day(s) + check_balance(s)
        first, last = s.days[0].day, s.days[-1].day
        sd, ed = trip_date(start_date, first), trip_date(start_date, last)
        cities.append(CityStay(key=s.key, name=s.name, days=[d.day for d in s.days],
                               start_date=sd.isoformat() if sd else None, end_date=ed.isoformat() if ed else None,
                               issues=issues))
    connections = check_connections(days, trip_days)

    ai_used = await enrich(stays, cities, connections, destination, req.language) if use_ai else False

    def order(i: TripIssue):
        return (SEVERITY_ORDER[i.severity], i.day or 0)
    for c in cities:
        c.issues.sort(key=order)
    connections.sort(key=order)
    return TripCheckResponse(cities=cities, connections=connections, unchecked_item_ids=unchecked,
                             days_checked=len(days), ai_used=ai_used)
