from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, status

from ..models.health_check import HealthCheckRequest, HealthCheckResponse
from ..models.user import User
from ..services.health_check_service import run_health_check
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


@router.post("/{trip_id}/ai/health-check", response_model=HealthCheckResponse)
async def health_check_day(
    trip_id: str,
    request: HealthCheckRequest,
    current_user: User = Depends(get_current_user),
):
    """Check one day of the itinerary (opening hours, travel time, overlaps, route order) and suggest fixes.

    The client sends the day's items as currently shown (they may be unsaved); nothing is written.
    """
    trip = await get_trip_service().get_trip_by_id(trip_id, str(current_user.id), current_user.email)
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")
    trip_days = _trip_days(trip)
    if request.day > trip_days:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Day is outside the trip")

    return await run_health_check(
        request,
        start_date=trip.start_date,
        trip_days=trip_days,
        destination=trip.destination,
    )
