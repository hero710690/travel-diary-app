"""Request/response models for the AI trip health check."""
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

Severity = Literal["error", "warning", "info"]
ActionKind = Literal["shift_time", "shift_following", "set_duration", "move_day", "reorder"]


class HealthCheckItem(BaseModel):
    """One itinerary item of the day, as currently shown in the planner (may be unsaved)."""
    id: str
    title: str
    time: str                       # "HH:MM", local time at the destination
    duration: int = Field(default=60, ge=0, le=24 * 60)  # minutes
    type: str = "activity"          # activity / meal / transport / accommodation / flight / bus / train
    place_id: Optional[str] = None  # Google place ID when available
    lat: Optional[float] = None
    lng: Optional[float] = None


class HealthCheckRequest(BaseModel):
    day: int = Field(..., ge=1)
    items: List[HealthCheckItem] = Field(default_factory=list, max_length=40)
    language: str = "zh-TW"


class HealthCheckAction(BaseModel):
    """A concrete change the client can apply to its local itinerary when the user clicks it.

    payload by kind:
      shift_time      {"item_id", "time"}
      shift_following {"item_ids": [...], "delta_minutes"}
      set_duration    {"item_id", "duration"}
      move_day        {"item_id", "day"}
      reorder         {"times": {item_id: "HH:MM"}}
    """
    label: str
    kind: ActionKind
    payload: Dict[str, Any]
    primary: bool = False


class HealthCheckIssue(BaseModel):
    id: str
    type: str                # closed / not_open_yet / closes_during_visit / overlap / travel_tight / backtrack / ai_suggestion
    severity: Severity
    item_ids: List[str] = Field(default_factory=list)
    badge: str               # short label for the item card, e.g. "週一休館"
    title: str
    description: str
    sources: List[str] = Field(default_factory=list)
    actions: List[HealthCheckAction] = Field(default_factory=list)


class TravelSegment(BaseModel):
    from_item_id: str
    to_item_id: str
    minutes: int
    mode: str                # walk / transit / drive
    estimated: bool = False
    gap_minutes: int         # time between end of `from` and start of `to`


class HealthCheckResponse(BaseModel):
    day: int
    date: Optional[str] = None   # YYYY-MM-DD
    weekday: Optional[str] = None
    issues: List[HealthCheckIssue] = Field(default_factory=list)
    travel: List[TravelSegment] = Field(default_factory=list)
    unchecked_item_ids: List[str] = Field(default_factory=list)  # no place/coordinates, so hours/travel not checked
    ai_used: bool = False
