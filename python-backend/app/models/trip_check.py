"""Request/response models for the whole-trip health check grouped by city (整趟健檢)."""
from typing import List, Optional

from pydantic import BaseModel, Field

from .health_check import HealthCheckIssue, HealthCheckItem


class TripCheckItem(HealthCheckItem):
    day: int = Field(..., ge=1)
    arrival_city: Optional[str] = None    # transport: where it arrives (e.g. "Budapest")
    departure_city: Optional[str] = None


class TripCheckRequest(BaseModel):
    items: List[TripCheckItem] = Field(default_factory=list, max_length=300)  # the whole trip as currently shown
    language: str = "zh-TW"


class TripIssue(HealthCheckIssue):
    day: Optional[int] = None


class CityStay(BaseModel):
    key: str                      # stable id, e.g. "c1"
    name: str                     # e.g. 維也納
    days: List[int]
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    issues: List[TripIssue] = Field(default_factory=list)


class TripCheckResponse(BaseModel):
    cities: List[CityStay] = Field(default_factory=list)
    connections: List[TripIssue] = Field(default_factory=list)  # between cities: transport buffers, nights without a hotel
    unchecked_item_ids: List[str] = Field(default_factory=list)
    days_checked: int = 0
    ai_used: bool = False
