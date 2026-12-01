from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, status

from ..models.gap_suggestion import GapSuggestionRequest, GapSuggestionResponse
from ..models.health_check import HealthCheckRequest, HealthCheckResponse
from ..models.rain_plan import RainPlanRequest, RainPlanResponse
from ..models.route_plan import DayRouteRequest, DayRouteResponse
from ..models.trip_check import TripCheckRequest, TripCheckResponse
from ..models.user import User
from ..services.ai_quota_service import AiQuota
from ..services.gap_suggestion_service import run_gap_suggestions
from ..services.health_check_service import run_health_check
from ..services.rain_plan_service import run_rain_plan
from ..services.route_plan_service import run_day_route
from ..services.trip_check_service import run_trip_check, trip_check_cost
from ..services.service_factory import get_trip_service
from .auth import get_current_user

router = APIRouter(prefix="/trips", tags=["ai"])


def _trip_days(trip) -> int:
    """Number of days from the trip dates; the stored `duration` can be stale after dates are edited."""
    try:
        start = datetime.strptime((trip.start_date or "")[:10], "%Y-%m-%d")
        end = datetime.strptime((trip.end_date or "")[:10], "%Y-%m-%d")
        return max((end - start).days + 1, 1)
    except (ValueError, TypeError, AttributeError):
        return max(getattr(trip, "duration", 1) or 1, 1)


async def _load_trip_day(trip_id: str, day: int, current_user: User):
    """The trip if the user can access it and `day` is inside it; 404/422 otherwise."""
    trip = await get_trip_service().get_trip_by_id(trip_id, str(current_user.id), current_user.email)
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")
    trip_days = _trip_days(trip)
    if day > trip_days:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Day is outside the trip")
    return trip, trip_days


@router.post("/{trip_id}/ai/health-check", response_model=HealthCheckResponse)
async def health_check_day(
    trip_id: str,
    request: HealthCheckRequest,
    current_user: User = Depends(get_current_user),
):
    """Check one day of the itinerary (opening hours, travel time, overlaps, route order) and suggest fixes.

    The client sends the day's items as currently shown (they may be unsaved); nothing is written.
    """
    trip, trip_days = await _load_trip_day(trip_id, request.day, current_user)
    async with AiQuota(current_user, "health_check"):
        return await run_health_check(
            request,
            start_date=trip.start_date,
            trip_days=trip_days,
            destination=trip.destination,
        )


@router.post("/{trip_id}/ai/gap-suggestions", response_model=GapSuggestionResponse)
async def gap_suggestions(
    trip_id: str,
    request: GapSuggestionRequest,
    current_user: User = Depends(get_current_user),
):
    """Suggest real places that fit a free slot between two items (travel time and opening hours checked).

    Nothing is written; the client adds a suggestion to its local itinerary when the user clicks.
    """
    trip, _ = await _load_trip_day(trip_id, request.day, current_user)
    async with AiQuota(current_user, "gap_suggestions"):
        return await run_gap_suggestions(request, start_date=trip.start_date, destination=trip.destination)


@router.post("/{trip_id}/ai/rain-plan", response_model=RainPlanResponse)
async def rain_plan(
    trip_id: str,
    request: RainPlanRequest,
    current_user: User = Depends(get_current_user),
):
    """Indoor alternatives for the day's outdoor items, plus the weather forecast within 10 days. Nothing is stored."""
    trip, _ = await _load_trip_day(trip_id, request.day, current_user)
    async with AiQuota(current_user, "rain_plan"):
        return await run_rain_plan(request, start_date=trip.start_date, destination=trip.destination)


@router.post("/{trip_id}/ai/trip-check", response_model=TripCheckResponse)
async def trip_check(
    trip_id: str,
    request: TripCheckRequest,
    current_user: User = Depends(get_current_user),
):
    """Check the whole trip grouped by city: every day, cross-day suggestions per city, connections between cities."""
    trip, trip_days = await _load_trip_day(trip_id, 1, current_user)
    async with AiQuota(current_user, "trip_check", cost=trip_check_cost(request)):
        return await run_trip_check(request, start_date=trip.start_date, trip_days=trip_days,
                                    destination=trip.destination)


@router.post("/{trip_id}/ai/day-route", response_model=DayRouteResponse)
async def day_route(
    trip_id: str,
    request: DayRouteRequest,
    current_user: User = Depends(get_current_user),
):
    """Suggest a shorter visiting order for one day (real travel times, opening hours, fixed items kept). Nothing is stored."""
    trip, _ = await _load_trip_day(trip_id, request.day, current_user)
    async with AiQuota(current_user, "day_route"):
        return await run_day_route(request, start_date=trip.start_date)
