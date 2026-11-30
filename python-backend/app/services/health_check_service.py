"""AI trip health check for one day of an itinerary.

1. Deterministic checks on real Google data (opening hours, travel time, time overlaps, route order).
   Each issue carries concrete actions the client can apply.
2. Gemini rewrites the issue texts in natural language and adds soft advice (pace, meals).
   If Gemini fails, the deterministic texts are returned as-is.
"""
import asyncio
import itertools
import json
import logging
import math
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional, Tuple

import httpx
from pydantic import BaseModel, Field

from ..models.health_check import (
    HealthCheckAction,
    HealthCheckIssue,
    HealthCheckItem,
    HealthCheckRequest,
    HealthCheckResponse,
    TravelSegment,
)
from . import maps_service
from .gemini_service import GeminiError, generate_structured
from .maps_service import PlaceHours, Travel, haversine_km

logger = logging.getLogger(__name__)

WEEKDAYS_ZH = ["週一", "週二", "週三", "週四", "週五", "週六", "週日"]  # date.weekday(): Monday = 0
TRANSPORT_TYPES = {"flight", "bus", "train", "transport"}
SKIP_TYPES = {"accommodation"}  # hotel stays span the whole day, not part of the timeline
MODE_ZH = {"walk": "步行", "transit": "大眾運輸", "drive": "開車"}
SEVERITY_ORDER = {"error": 0, "warning": 1, "info": 2}
GEMINI_TIMEOUT_SECONDS = 25
_PLACE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{20,}$")
_FAKE_PLACE_PREFIXES = ("bus_", "train_", "hotel_", "place_", "flight_")


@dataclass
class Slot:
    item: HealthCheckItem
    start: int  # minutes from midnight
    end: int

    @property
    def coords(self) -> Optional[Tuple[float, float]]:
        if self.item.lat is None or self.item.lng is None:
            return None
        return (self.item.lat, self.item.lng)

    @property
    def is_transport(self) -> bool:
        return self.item.type in TRANSPORT_TYPES


# ---------- small helpers ----------

def parse_hhmm(value: str) -> Optional[int]:
    m = re.match(r"^\s*(\d{1,2}):(\d{2})", value or "")
    if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def fmt(minutes: int) -> str:
    minutes = max(0, min(minutes, 23 * 60 + 59))
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def round_up_5(minutes: float) -> int:
    return int(math.ceil(minutes / 5.0) * 5)


def trip_date(start_date: str, day: int) -> Optional[date]:
    try:
        return datetime.strptime((start_date or "")[:10], "%Y-%m-%d").date() + timedelta(days=day - 1)
    except ValueError:
        return None


def looks_like_place_id(item: HealthCheckItem) -> bool:
    pid = item.place_id or ""
    return bool(_PLACE_ID_RE.match(pid)) and pid != item.id and not pid.startswith(_FAKE_PLACE_PREFIXES)


def open_intervals(periods: List[dict], on: date) -> List[Tuple[int, int]]:
    """Opening intervals for a date, in minutes relative to that date's midnight (may start <0 or end >1440)."""
    gday = (on.weekday() + 1) % 7  # Google: Sunday = 0
    if len(periods) == 1 and not periods[0].get("close"):
        return [(0, 24 * 60)]  # open 24 hours
    week = 7 * 24 * 60
    intervals = []
    for p in periods:
        o, c = p.get("open") or {}, p.get("close")
        if not c or "day" not in o or "day" not in c:
            continue
        start = o["day"] * 1440 + o.get("hour", 0) * 60 + o.get("minute", 0)
        end = c["day"] * 1440 + c.get("hour", 0) * 60 + c.get("minute", 0)
        if end <= start:
            end += week
        for shift in (-week, 0, week):
            s, e = start + shift - gday * 1440, end + shift - gday * 1440
            if e > 0 and s < 1440:
                intervals.append((s, e))
    return sorted(intervals)


def estimate_minutes(a: Tuple[float, float], b: Tuple[float, float]) -> int:
    """Rough city travel estimate from straight-line distance (used only to re-time a suggested order)."""
    km = haversine_km(a, b)
    return math.ceil(km * 15) if km < 1 else math.ceil(km * 4 + 10)


def _issue(type_: str, severity: str, items: List[str], badge: str, title: str, description: str,
           sources: List[str], actions: Optional[List[HealthCheckAction]] = None) -> HealthCheckIssue:
    return HealthCheckIssue(id=f"{type_}-{items[0] if items else 'day'}", type=type_, severity=severity,
                            item_ids=items, badge=badge, title=title, description=description,
                            sources=sources, actions=actions or [])


# ---------- deterministic checks ----------

def check_hours(slot: Slot, hours: PlaceHours, on: date, day: int, trip_days: int, start_date: str,
                allowed_days: Optional[set] = None) -> Optional[HealthCheckIssue]:
    it, wd = slot.item, WEEKDAYS_ZH[on.weekday()]
    src = ["Google 營業時間"]
    if hours.business_status == "CLOSED_PERMANENTLY":
        return _issue("closed", "error", [it.id], "已停業", f"{it.title} 已永久停業",
                      "Google 顯示這個地點已經永久停業，建議換成其他地點。", src)
    if hours.business_status == "CLOSED_TEMPORARILY":
        return _issue("closed", "error", [it.id], "暫停營業", f"{it.title} 目前暫停營業",
                      "Google 顯示這個地點暫停營業中，出發前請再確認。", src)
    if not hours.periods:
        return None

    intervals = open_intervals(hours.periods, on)
    containing = next((iv for iv in intervals if iv[0] <= slot.start < iv[1]), None)
    duration = slot.end - slot.start

    if not intervals:
        actions = []
        for d in sorted(range(1, trip_days + 1), key=lambda d: (abs(d - day), d < day)):
            other = trip_date(start_date, d)
            if d == day or other is None or (allowed_days is not None and d not in allowed_days):
                continue
            if any(s <= slot.start and slot.end <= e for s, e in open_intervals(hours.periods, other)):
                actions.append(HealthCheckAction(label=f"移到 Day {d}（{WEEKDAYS_ZH[other.weekday()]}有開）",
                                                 kind="move_day", payload={"item_id": it.id, "day": d},
                                                 primary=not actions))
            if len(actions) == 2:
                break
        return _issue("closed", "error", [it.id], f"{wd}公休", f"{it.title} {wd}公休",
                      f"Day {day} 是 {on.month}/{on.day}（{wd}），依 Google 營業時間這天沒有營業。", src, actions)

    if containing:
        close = containing[1]
        if slot.end > close:
            actions = []
            if close - slot.start >= 15:
                actions.append(HealthCheckAction(label=f"停留時間改為 {close - slot.start} 分鐘", kind="set_duration",
                                                 payload={"item_id": it.id, "duration": close - slot.start}, primary=True))
            earlier = max(containing[0], close - duration)
            if earlier < slot.start and earlier + duration <= close:
                actions.append(HealthCheckAction(label=f"提早到 {fmt(earlier)} 開始", kind="shift_time",
                                                 payload={"item_id": it.id, "time": fmt(earlier)}, primary=not actions))
            return _issue("closes_during_visit", "warning", [it.id], "停留中會關門", f"{it.title} {fmt(close)} 就關門",
                          f"排定 {fmt(slot.start)}–{fmt(slot.end)}，但這天 {fmt(close)} 就關門了。", src, actions)
        return None

    later_opens = [s for s, _ in intervals if s > slot.start]
    if later_opens:
        opens = min(later_opens)
        return _issue("not_open_yet", "warning", [it.id], "還沒開門", f"{it.title} {fmt(opens)} 才開門",
                      f"排定 {fmt(slot.start)} 抵達，但這天 {fmt(opens)} 才開門。", src,
                      [HealthCheckAction(label=f"改到 {fmt(opens)}", kind="shift_time",
                                         payload={"item_id": it.id, "time": fmt(opens)}, primary=True)])
    last_s, last_e = intervals[-1]
    actions = []
    latest_start = max(last_s, last_e - duration)
    if latest_start + duration <= last_e and 0 <= latest_start < slot.start:
        actions.append(HealthCheckAction(label=f"提早到 {fmt(latest_start)}", kind="shift_time",
                                         payload={"item_id": it.id, "time": fmt(latest_start)}, primary=True))
    return _issue("closed", "error", [it.id], "已經關門", f"{it.title} {fmt(slot.start)} 已經關門",
                  f"這天營業到 {fmt(last_e)}，排定的 {fmt(slot.start)} 已經過了營業時間。", src, actions)


def _following_ids(timeline: List[Slot], index: int) -> List[str]:
    """Items from `index` onward that can be shifted together (stops at a fixed transport item)."""
    ids = []
    for s in timeline[index:]:
        if s.is_transport:
            break
        ids.append(s.item.id)
    return ids


def check_pair(timeline: List[Slot], i: int, travel: Optional[Travel]) -> Optional[HealthCheckIssue]:
    a, b = timeline[i - 1], timeline[i]
    gap = b.start - a.end
    need = travel.minutes if travel else 0
    route_src = ["Google Routes（估計）" if travel and travel.estimated else "Google Routes"] if travel else []

    if gap < 0:
        if not b.is_transport:
            delta = round_up_5(need - gap)
            following = _following_ids(timeline, i)
            actions = [HealthCheckAction(label=f"{b.item.title} 之後的行程延後 {delta} 分鐘", kind="shift_following",
                                         payload={"item_ids": following, "delta_minutes": delta}, primary=True)]
            if len(following) > 1:
                actions.append(HealthCheckAction(label=f"只把 {b.item.title} 改到 {fmt(b.start + delta)}", kind="shift_time",
                                                 payload={"item_id": b.item.id, "time": fmt(b.start + delta)}))
        else:
            new_duration = b.start - need - a.start
            actions = ([HealthCheckAction(label=f"{a.item.title} 停留改為 {new_duration} 分鐘", kind="set_duration",
                                          payload={"item_id": a.item.id, "duration": new_duration}, primary=True)]
                       if new_duration >= 15 and not a.is_transport else [])
        return _issue("overlap", "error", [b.item.id, a.item.id], "時間重疊", f"{a.item.title} 和 {b.item.title} 時間重疊",
                      f"{a.item.title} 排到 {fmt(a.end)}，但 {b.item.title} {fmt(b.start)} 就開始了。", ["行程時間"], actions)

    if travel and travel.minutes > gap and not b.is_transport:
        delta = round_up_5(travel.minutes - gap)
        following = _following_ids(timeline, i)
        mode = MODE_ZH.get(travel.mode, travel.mode) + ("（估計）" if travel.estimated else "")
        actions = [HealthCheckAction(label=f"{b.item.title} 改到 {fmt(b.start + delta)}", kind="shift_time",
                                     payload={"item_id": b.item.id, "time": fmt(b.start + delta)}, primary=True)]
        if len(following) > 1:
            actions.append(HealthCheckAction(label=f"之後的行程全部延後 {delta} 分鐘", kind="shift_following",
                                             payload={"item_ids": following, "delta_minutes": delta}))
        return _issue("travel_tight", "warning", [b.item.id], "交通時間不夠", f"{a.item.title} → {b.item.title} 交通時間不夠",
                      f"{mode}約 {travel.minutes} 分鐘，但中間只留了 {gap} 分鐘。", route_src, actions)
    return None


def check_route_order(timeline: List[Slot]) -> Optional[HealthCheckIssue]:
    """Suggest a shorter visiting order (first and last stops fixed) when the current one zig-zags."""
    if any(s.is_transport for s in timeline):
        return None
    stops = [s for s in timeline if s.coords]
    if len(stops) != len(timeline) or not 4 <= len(stops) <= 8:
        return None

    def total(order: List[Slot]) -> float:
        return sum(haversine_km(order[k].coords, order[k + 1].coords) for k in range(len(order) - 1))

    first, middle, last = stops[0], stops[1:-1], stops[-1]
    current = total(stops)
    best = min((list(p) for p in itertools.permutations(middle)), key=lambda p: total([first, *p, last]))
    best_km = total([first, *best, last])
    if best == middle or current - best_km < 3 or best_km > current * 0.75:
        return None

    times: Dict[str, str] = {}
    prev, cursor = first, first.end
    for s in best:
        start = round_up_5(cursor + estimate_minutes(prev.coords, s.coords))
        times[s.item.id] = fmt(start)
        prev, cursor = s, start + (s.end - s.start)
    if cursor + estimate_minutes(prev.coords, last.coords) > last.start + 15:
        return None  # the new order would not fit before the last stop

    old = " → ".join(s.item.title for s in stops)
    new = " → ".join(s.item.title for s in [first, *best, last])
    return _issue("backtrack", "warning", [s.item.id for s in middle], "路線繞路", "路線來回繞路",
                  f"目前是 {old}。改成 {new}，移動距離約少 {current - best_km:.0f} 公里。",
                  ["直線距離估算"],
                  [HealthCheckAction(label="套用建議順序", kind="reorder", payload={"times": times}, primary=True)])


# ---------- Gemini enrichment ----------

class _AiIssueText(BaseModel):
    id: str
    title: str
    description: str


class _AiExtra(BaseModel):
    severity: str = Field(description="warning or info")
    item_ids: List[str]
    badge: str
    title: str
    description: str


class _AiResult(BaseModel):
    issues: List[_AiIssueText] = Field(default_factory=list)
    extras: List[_AiExtra] = Field(default_factory=list)


def _system_instruction(language: str) -> str:
    return (
        "你是旅遊行程健檢助手。你會收到一天的行程與系統已經用 Google 資料檢查出的問題。\n"
        "1. 改寫每個 issue 的 title（20 字內）與 description（70 字內），語氣自然、直接，保留具體時間與數字。"
        "只能使用提供的事實，不可編造營業時間、價格、人潮或評價。id 必須原樣保留。\n"
        "2. extras：最多 3 則系統沒抓到、但對旅人真的有幫助的建議，只能關於：行程太滿或缺少休息、"
        "用餐時段沒有安排、太晚結束。item_ids 必須來自行程清單；badge 6 字內；severity 只能是 warning 或 info。"
        "沒有值得說的就回傳空陣列，不要重複 issues 已經講過的事。\n"
        f"所有文字使用 {language}。"
    )


async def enrich_with_gemini(issues: List[HealthCheckIssue], timeline: List[Slot], travel: List[TravelSegment],
                             destination: str, on: Optional[date], language: str) -> bool:
    payload = {
        "destination": destination,
        "date": on.isoformat() if on else None,
        "weekday": WEEKDAYS_ZH[on.weekday()] if on else None,
        "items": [{"id": s.item.id, "title": s.item.title, "type": s.item.type,
                   "start": fmt(s.start), "end": fmt(s.end)} for s in timeline],
        "travel": [t.model_dump() for t in travel],
        "issues": [{"id": i.id, "type": i.type, "severity": i.severity, "title": i.title,
                    "description": i.description} for i in issues],
    }
    try:
        result = await asyncio.wait_for(
            generate_structured(json.dumps(payload, ensure_ascii=False), _AiResult,
                                system_instruction=_system_instruction(language)),
            timeout=GEMINI_TIMEOUT_SECONDS,
        )
    except (GeminiError, asyncio.TimeoutError) as e:
        logger.warning("Health check Gemini enrichment skipped: %s", e)
        return False
    except Exception as e:  # e.g. missing credentials; never fail the whole check because of AI wording
        logger.warning("Health check Gemini enrichment failed: %s", e)
        return False

    by_id = {i.id: i for i in issues}
    for text in result.issues:
        target = by_id.get(text.id)
        if target and text.title.strip() and text.description.strip():
            target.title = text.title.strip()[:60]
            target.description = text.description.strip()[:200]

    known_ids = {s.item.id for s in timeline}
    for extra in result.extras[:3]:
        ids = [i for i in extra.item_ids if i in known_ids]
        if extra.severity not in ("warning", "info") or not ids or not extra.title.strip():
            continue
        issues.append(HealthCheckIssue(id=f"ai-{len(issues)}-{ids[0]}", type="ai_suggestion", severity=extra.severity,
                                       item_ids=ids, badge=extra.badge.strip()[:8] or "建議",
                                       title=extra.title.strip()[:60], description=extra.description.strip()[:200],
                                       sources=["Gemini 分析"]))
    return True


# ---------- entry point ----------

async def run_health_check(req: HealthCheckRequest, start_date: str, trip_days: int, destination: str,
                           use_ai: bool = True, allowed_move_days: Optional[set] = None) -> HealthCheckResponse:
    """`allowed_move_days` limits "move to Day N" suggestions (e.g. to the days spent in the same city)."""
    on = trip_date(start_date, req.day)
    timeline: List[Slot] = []
    for it in req.items:
        start = parse_hhmm(it.time)
        if start is None or it.type in SKIP_TYPES:
            continue
        timeline.append(Slot(item=it, start=start, end=start + it.duration))
    timeline.sort(key=lambda s: s.start)

    unchecked = [s.item.id for s in timeline
                 if not s.is_transport and s.coords is None and not looks_like_place_id(s.item)]

    async with httpx.AsyncClient(timeout=10) as client:
        hour_slots = [s for s in timeline if not s.is_transport and looks_like_place_id(s.item)] if on else []
        pairs = [i for i in range(1, len(timeline))
                 if timeline[i - 1].coords and timeline[i].coords
                 and not timeline[i - 1].is_transport and not timeline[i].is_transport]
        hours_results, travel_results = await asyncio.gather(
            asyncio.gather(*(maps_service.get_place_hours(s.item.place_id, client) for s in hour_slots)),
            asyncio.gather(*(maps_service.get_travel(timeline[i - 1].coords, timeline[i].coords, client) for i in pairs)),
        )

    issues: List[HealthCheckIssue] = []
    for slot, hours in zip(hour_slots, hours_results):
        if hours:
            issue = check_hours(slot, hours, on, req.day, trip_days, start_date, allowed_move_days)
            if issue:
                issues.append(issue)

    travel_by_index = dict(zip(pairs, travel_results))
    segments: List[TravelSegment] = []
    for i in range(1, len(timeline)):
        travel = travel_by_index.get(i)
        if travel:
            segments.append(TravelSegment(from_item_id=timeline[i - 1].item.id, to_item_id=timeline[i].item.id,
                                          minutes=travel.minutes, mode=travel.mode, estimated=travel.estimated,
                                          gap_minutes=timeline[i].start - timeline[i - 1].end))
        issue = check_pair(timeline, i, travel)
        if issue:
            issues.append(issue)

    route_issue = check_route_order(timeline)
    if route_issue:
        issues.append(route_issue)

    ai_used = False
    if use_ai and timeline:
        ai_used = await enrich_with_gemini(issues, timeline, segments, destination, on, req.language)

    start_of = {s.item.id: s.start for s in timeline}
    issues.sort(key=lambda i: (SEVERITY_ORDER[i.severity], min((start_of.get(x, 9999) for x in i.item_ids), default=9999)))
    return HealthCheckResponse(day=req.day, date=on.isoformat() if on else None,
                               weekday=WEEKDAYS_ZH[on.weekday()] if on else None,
                               issues=issues, travel=segments, unchecked_item_ids=unchecked, ai_used=ai_used)
