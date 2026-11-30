from .auth import router as auth_router
from .trips import router as trips_router
from .users import router as users_router
from .shared import router as shared_router
from .ai import router as ai_router

__all__ = ["auth_router", "trips_router", "users_router", "shared_router", "ai_router"]
