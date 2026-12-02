import asyncio
import re
import secrets
from datetime import datetime, timedelta
from typing import Any, List, Literal, Optional

import httpx
from fastapi import APIRouter, HTTPException, Depends, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from ..models.user import User
from ..core.config import settings
from .auth import get_current_user
from ..database.firestore import collaborator_role, firestore_client
from ..services import maps_service

router = APIRouter(tags=["shared"])


# --- Request models ---

class CreateShareLinkRequest(BaseModel):
    is_public: bool = True
    password_protected: bool = False
    password: str = ''
    allow_editing: bool = False
    expires_in_days: int = 30
    send_email: bool = False
    email: Optional[str] = None

class CreateInviteLinkRequest(BaseModel):
    email: Optional[str] = Field(None, max_length=254)
    role: Literal['viewer', 'editor', 'admin'] = 'editor'
    message: Optional[str] = Field(None, max_length=500)
    expires_in_days: int = Field(7, ge=1, le=30)
    allow_signup: bool = True

class AcceptInviteRequest(BaseModel):
    invite_token: str = Field(..., max_length=64)


# --- Share link endpoints ---

@router.post("/trips/{trip_id}/share")
async def create_share_link(trip_id: str, req: CreateShareLinkRequest, current_user: User = Depends(get_current_user)):
    """Create a shareable link for a trip"""
    db = firestore_client.db
    doc = db.collection('trips').document(trip_id).get()
    if not doc.exists:
        raise HTTPException(status_code=404, detail="Trip not found")

    trip = doc.to_dict()
    if trip['user_id'] != str(current_user.id):
        raise HTTPException(status_code=403, detail="Only the trip owner can create share links")

    token = secrets.token_hex(12)
    now = datetime.utcnow()
    share_link = {
        'token': token,
        'created_by': str(current_user.id),
        'created_at': now.isoformat(),
        'expires_at': (now + timedelta(days=req.expires_in_days)).isoformat(),
        'settings': {
            'is_public': req.is_public,
            'password_protected': req.password_protected,
            'password': req.password,
            'allow_editing': req.allow_editing,
        },
        'permissions': {
            'can_view_itinerary': True,
            'can_view_budget': True,
            'can_edit': req.allow_editing,
        },
        'access_count': 0,
    }

    share_links = trip.get('share_links', [])
    share_links.append(share_link)
    db.collection('trips').document(trip_id).update({
        'share_links': share_links,
        'updated_at': now.isoformat()
    })

    share_url = f"https://trip-diary.web.app/shared/{token}"

    return {
        "message": "Share link created successfully",
        "share_link": {
            "token": token,
            "url": share_url,
            "settings": share_link['settings'],
            "created_at": share_link['created_at'],
            "expires_at": share_link['expires_at'],
        }
    }


@router.get("/trips/{trip_id}/share")
async def get_share_link(trip_id: str, current_user: User = Depends(get_current_user)):
    """Get existing share link for a trip"""
    db = firestore_client.db
    doc = db.collection('trips').document(trip_id).get()
    if not doc.exists:
        raise HTTPException(status_code=404, detail="Trip not found")

    trip = doc.to_dict()
    if trip.get('user_id') != str(current_user.id):
        # The response includes the share password, so only the owner (who created the link) may read it
        raise HTTPException(status_code=403, detail="Only the trip owner can view share links")
    share_links = trip.get('share_links', [])
    if not share_links:
        raise HTTPException(status_code=404, detail="No share link found")

    return _share_link_response(share_links[-1])


def _is_expired(link: dict) -> bool:
    try:
        return bool(link.get('expires_at')) and datetime.fromisoformat(link['expires_at']) < datetime.utcnow()
    except ValueError:
        return False


def _share_link_response(link: dict) -> dict:
    return {
        "token": link['token'],
        "url": f"https://trip-diary.web.app/shared/{link['token']}",
        "settings": link.get('settings', {}),
        "created_at": link.get('created_at'),
        "expires_at": link.get('expires_at'),
        "expired": _is_expired(link),
    }


def _owned_trip(trip_id: str, current_user: User):
    """(doc ref, trip) for a trip the current user owns; 404/403 otherwise."""
    ref = firestore_client.db.collection('trips').document(trip_id)
    doc = ref.get()
    if not doc.exists:
        raise HTTPException(status_code=404, detail="Trip not found")
    trip = doc.to_dict()
    if trip.get('user_id') != str(current_user.id):
        raise HTTPException(status_code=403, detail="Only the trip owner can manage share links")
    return ref, trip


class ShareSettingsUpdate(BaseModel):
    is_public: Optional[bool] = None
    password: Optional[str] = None          # empty / missing = no password
    allow_editing: Optional[bool] = None
    expires_in_days: int = Field(default=30, ge=1, le=365)


class UpdateShareLinkRequest(BaseModel):
    settings: ShareSettingsUpdate


@router.put("/trips/{trip_id}/share")
async def update_share_link(trip_id: str, req: UpdateShareLinkRequest, current_user: User = Depends(get_current_user)):
    """Change the latest share link's settings and renew its expiry. The token (the URL people have) stays the same."""
    ref, trip = _owned_trip(trip_id, current_user)
    share_links = trip.get('share_links', [])
    if not share_links:
        raise HTTPException(status_code=404, detail="No share link found")

    link = share_links[-1]
    settings_ = dict(link.get('settings', {}))
    new = req.settings
    if new.is_public is not None:
        settings_['is_public'] = new.is_public
    if new.allow_editing is not None:
        settings_['allow_editing'] = new.allow_editing
    settings_['password'] = (new.password or '').strip()
    settings_['password_protected'] = bool(settings_['password'])
    link['settings'] = settings_
    link['permissions'] = {**link.get('permissions', {}), 'can_edit': bool(settings_.get('allow_editing'))}
    now = datetime.utcnow()
    link['expires_at'] = (now + timedelta(days=new.expires_in_days)).isoformat()
    share_links[-1] = link
    ref.update({'share_links': share_links, 'updated_at': now.isoformat()})
    return _share_link_response(link)


@router.delete("/trips/{trip_id}/share")
async def revoke_share_links(trip_id: str, current_user: User = Depends(get_current_user)):
    """Revoke every share link of the trip; their URLs stop working immediately."""
    ref, trip = _owned_trip(trip_id, current_user)
    revoked = len(trip.get('share_links', []))
    ref.update({'share_links': [], 'updated_at': datetime.utcnow().isoformat()})
    return {"message": "Share links revoked", "revoked": revoked}


# --- Invite link endpoints ---

@router.post("/trips/{trip_id}/invite-link")
async def create_invite_link(trip_id: str, req: CreateInviteLinkRequest, current_user: User = Depends(get_current_user)):
    """Create an invitation link. Only the owner or an admin collaborator can invite.

    With an email the link is for that person only (single use); without one, anyone who
    opens the link before it expires can join with the given role.
    """
    ref, trip = _inviting_trip(trip_id, current_user)
    email = _norm_email(req.email)
    if email and email == _norm_email(current_user.email):
        raise HTTPException(status_code=400, detail="You can't invite yourself")
    if email:
        for collab in trip.get('collaborators', []):
            if _norm_email(collab.get('email')) == email and collab.get('status') in ('pending', 'accepted'):
                raise HTTPException(status_code=400, detail="This user is already invited to the trip")

    token = secrets.token_urlsafe(18)
    now = datetime.utcnow()
    invitation = {
        'token': token,
        'trip_id': trip_id,
        'invited_by': str(current_user.id),
        'inviter_name': current_user.full_name or current_user.username,
        'inviter_email': current_user.email,
        'email': email,
        'role': req.role,
        'message': req.message or '',
        'created_at': now.isoformat(),
        'expires_at': (now + timedelta(days=req.expires_in_days)).isoformat(),
        'allow_signup': req.allow_signup,
        'status': 'pending',
    }

    collaborators = trip.get('collaborators', [])
    if email:
        collaborators.append({
            'email': email,
            'user_id': '',
            'role': req.role,
            'status': 'pending',
            'invited_at': now.isoformat(),
            'invited_by': str(current_user.id),
            'invite_token': token,
            'name': email.split('@')[0],
            'permissions': _role_permissions(req.role),
        })

    ref.update({
        'collaborators': collaborators,
        'invitations': trip.get('invitations', []) + [invitation],
        'updated_at': now.isoformat(),
    })
    return {"message": "Invitation created successfully", "invitation": _invitation_payload(trip, invitation)}


@router.get("/invite/{token}/details")
async def get_invite_details(token: str):
    """Public: what an invitation is for, so the invitee can decide to join."""
    trip, inv = _find_invitation(token)
    db = firestore_client.db
    owner_name = 'Unknown'
    owner_id = trip.get('user_id')
    if owner_id:
        try:
            owner_doc = db.collection('users').document(owner_id).get()
            if owner_doc.exists:
                owner = owner_doc.to_dict()
                owner_name = owner.get('full_name') or owner.get('username') or 'Unknown'
        except Exception:
            pass
    role = inv.get('role', 'viewer')
    return {
        "invitation": _invitation_payload(trip, inv),
        "trip": {
            "id": trip['id'],
            "title": trip.get('title', ''),
            "description": trip.get('description', ''),
            "destination": trip.get('destination', ''),
            "start_date": trip.get('start_date', ''),
            "end_date": trip.get('end_date', ''),
            "owner_name": owner_name,
        },
        "permissions": _invite_permissions(role),
    }


@router.post("/invite/accept")
async def accept_invite(req: AcceptInviteRequest, current_user: User = Depends(get_current_user)):
    """Join a trip through an invitation link."""
    trip, inv = _find_invitation(req.invite_token)
    user_id, user_email = str(current_user.id), _norm_email(current_user.email)
    role = inv.get('role', 'viewer')
    result = {"trip_id": trip['id'], "trip_title": trip.get('title', ''), "role": role,
              "permissions": _invite_permissions(role)}
    if trip.get('user_id') == user_id:
        return {**result, "role": "owner", "permissions": _invite_permissions('admin')}

    invited_email = _norm_email(inv.get('email'))
    if invited_email and invited_email != user_email:
        raise HTTPException(status_code=403, detail=f"This invitation was sent to {_mask_email(invited_email)}. "
                                                    "Log in with that account to accept it.")

    now = datetime.utcnow().isoformat()
    collaborators = trip.get('collaborators', [])
    mine = next((c for c in collaborators if c.get('user_id') == user_id), None) \
        or next((c for c in collaborators if c.get('invite_token') == req.invite_token), None) \
        or next((c for c in collaborators if _norm_email(c.get('email')) == user_email and not c.get('user_id')), None)
    if mine and mine.get('status') == 'accepted' and mine.get('user_id') == user_id:
        # Already a member: keep the higher role
        if ROLE_RANK.get(role, 0) > ROLE_RANK.get(mine.get('role'), 0):
            mine['role'], mine['permissions'] = role, _role_permissions(role)
    else:
        if not mine:
            mine = {'invited_at': inv.get('created_at', now), 'invited_by': inv.get('invited_by', '')}
            collaborators.append(mine)
        mine.update({
            'email': current_user.email,
            'user_id': user_id,
            'role': role,
            'status': 'accepted',
            'accepted_at': now,
            'invite_token': req.invite_token,
            'name': current_user.full_name or current_user.username,
            'permissions': _role_permissions(role),
        })

    invitations = trip.get('invitations', [])
    for i in invitations:
        if i.get('token') == req.invite_token:
            i['accepted_count'] = int(i.get('accepted_count', 0)) + 1
            if invited_email:
                i['status'] = 'accepted'     # an email invitation is single use
    firestore_client.db.collection('trips').document(trip['id']).update({
        'collaborators': collaborators,
        'invitations': invitations,
        'updated_at': now,
    })
    return {**result, "role": mine['role'], "permissions": _invite_permissions(mine['role'])}


ROLE_RANK = {'viewer': 1, 'editor': 2, 'admin': 3}


def _norm_email(email: Optional[str]) -> str:
    return (email or '').strip().lower()


def _mask_email(email: str) -> str:
    name, _, domain = email.partition('@')
    return f"{name[:2]}***@{domain}" if domain else "another account"


def _role_permissions(role: str) -> dict:
    return {
        'view_trip': True,
        'edit_itinerary': role in ('editor', 'admin'),
        'invite_others': role == 'admin',
        'manage_settings': role == 'admin',
    }


def _invite_permissions(role: str) -> dict:
    return {
        "can_view": True,
        "can_edit": role in ('editor', 'admin'),
        "can_invite": role == 'admin',
        "can_manage": role == 'admin',
    }


def _invite_url(token: str) -> str:
    return f"https://trip-diary.web.app/invite/{token}"


def _invitation_payload(trip: dict, inv: dict) -> dict:
    return {
        "id": inv['token'],
        "token": inv['token'],
        "url": _invite_url(inv['token']),
        "trip_id": trip['id'],
        "trip_title": trip.get('title', ''),
        "inviter_name": inv.get('inviter_name', ''),
        "role": inv.get('role', 'viewer'),
        "message": inv.get('message', ''),
        "expires_at": inv.get('expires_at', ''),
        "created_at": inv.get('created_at', ''),
        "requires_signup": False,
        "invited_email": _mask_email(inv['email']) if inv.get('email') else '',
    }


def _inviting_trip(trip_id: str, current_user: User):
    """(doc ref, trip) when the current user may invite people: the owner or an admin collaborator."""
    ref = firestore_client.db.collection('trips').document(trip_id)
    doc = ref.get()
    if not doc.exists:
        raise HTTPException(status_code=404, detail="Trip not found")
    trip = doc.to_dict()
    uid = str(current_user.id)
    if trip.get('user_id') != uid and collaborator_role(trip, uid) != 'admin':
        raise HTTPException(status_code=403, detail="Only the trip owner or an admin can invite collaborators")
    return ref, trip


def _find_invitation(token: str):
    """(trip, invitation) for a usable invitation token; 404 when unknown, used up or expired."""
    if not token or len(token) > 64:
        raise HTTPException(status_code=404, detail="Invitation not found or expired")
    for doc in firestore_client.db.collection('trips').get():
        trip = doc.to_dict()
        for inv in trip.get('invitations', []):
            if inv.get('token') != token:
                continue
            if inv.get('status') in ('revoked', 'accepted') or _is_expired(inv):
                raise HTTPException(status_code=404, detail="This invitation has expired or was already used")
            return trip, inv
    raise HTTPException(status_code=404, detail="Invitation not found or expired")



# --- Shared trips listing ---

@router.get("/trips/shared", response_model=list)
async def get_shared_trips(current_user: User = Depends(get_current_user)):
    """Get all trips where current user is a collaborator"""
    try:
        db = firestore_client.db
        user_id = str(current_user.id)
        user_email = current_user.email

        all_trips = db.collection('trips').get()
        shared_trips = []

        for doc in all_trips:
            trip = doc.to_dict()
            # Skip trips the user owns
            if trip.get('user_id') == user_id:
                continue

            collaborators = trip.get('collaborators', [])
            user_collab = None
            for collab in collaborators:
                if collab.get('user_id') == user_id or collab.get('email') == user_email:
                    user_collab = collab
                    break

            if user_collab:
                owner_info = {'name': 'Unknown', 'email': 'unknown@example.com'}
                owner_id = trip.get('user_id')
                if owner_id:
                    try:
                        owner_doc = db.collection('users').document(owner_id).get()
                        if owner_doc.exists:
                            owner = owner_doc.to_dict()
                            owner_info = {
                                'name': owner.get('username', owner.get('full_name', owner.get('email', 'Unknown'))),
                                'email': owner.get('email', 'unknown@example.com')
                            }
                    except Exception:
                        pass

                shared_trips.append({
                    'id': trip['id'],
                    'title': trip.get('title', 'Untitled Trip'),
                    'description': trip.get('description', ''),
                    'destination': trip.get('destination', 'Unknown'),
                    'start_date': trip.get('start_date'),
                    'end_date': trip.get('end_date'),
                    'owner': owner_info,
                    'collaboration': {
                        'role': user_collab.get('role', 'viewer'),
                        'invited_at': user_collab.get('invited_at'),
                        'accepted_at': user_collab.get('accepted_at'),
                        'status': user_collab.get('status', 'pending')
                    },
                    'itinerary_count': len(trip.get('itinerary', [])),
                    'collaborators_count': len(collaborators)
                })

        shared_trips.sort(key=lambda x: x['collaboration'].get('invited_at', ''), reverse=True)
        return shared_trips

    except Exception as e:
        print(f"Get shared trips error: {e}")
        raise HTTPException(status_code=500, detail="Failed to fetch shared trips")


@router.get("/shared/{share_token}")
async def get_shared_trip(share_token: str, password: Optional[str] = None):
    """Get a shared trip by share token (public; the link must not be expired, and needs its password if set)"""
    try:
        target_trip, target_link = _resolve_share(share_token, password)
        return {'trip': _shared_trip_payload(target_trip, target_link, share_token)}

    except HTTPException:
        raise
    except Exception as e:
        print(f"Get shared trip error: {e}")
        raise HTTPException(status_code=500, detail="Failed to fetch shared trip")


def _can_edit(link: dict) -> bool:
    return bool((link.get('settings') or {}).get('allow_editing'))


def _shared_trip_payload(target_trip: dict, target_link: dict, share_token: str) -> dict:
    permissions = target_link.get('permissions', target_link.get('settings', {}))
    return {
        'id': target_trip['id'],
        'title': target_trip.get('title', 'Untitled Trip'),
        'description': target_trip.get('description', ''),
        'destination': target_trip.get('destination', ''),
        'start_date': target_trip.get('start_date'),
        'end_date': target_trip.get('end_date'),
        'status': target_trip.get('status', 'planning'),
        'duration': target_trip.get('duration', 1),
        'total_budget': target_trip.get('total_budget', 0),
        'currency': target_trip.get('currency', 'USD'),
        'itinerary': target_trip.get('itinerary', []),
        'dayNotes': target_trip.get('dayNotes', []),
        'collaborators': target_trip.get('collaborators', []),
        'user_id': target_trip.get('user_id', ''),
        'created_at': target_trip.get('created_at', ''),
        'updated_at': target_trip.get('updated_at', ''),
        'share_link': {
            'token': share_token,
            'permissions': permissions
        }
    }


@router.get("/shared/{share_token}/permissions")
async def get_shared_trip_permissions(share_token: str, password: Optional[str] = None):
    """The shared trip plus what the link allows (used by the edit-link page)."""
    trip, link = _resolve_share(share_token, password)
    return {
        'trip': _shared_trip_payload(trip, link, share_token),
        'permissions': {'can_view': True, 'can_edit': _can_edit(link)},
    }


class SharedItineraryUpdate(BaseModel):
    itinerary: List[Any] = Field(..., max_length=500)


@router.put("/shared/{share_token}/itinerary")
async def update_shared_itinerary(share_token: str, body: SharedItineraryUpdate, password: Optional[str] = None):
    """Save the itinerary through an edit-enabled share link (no login; the link and its password are the key)."""
    trip, link = _resolve_share(share_token, password)
    if not _can_edit(link):
        raise HTTPException(status_code=403, detail="This share link is view-only")
    firestore_client.db.collection('trips').document(trip['id']).update({
        'itinerary': body.itinerary,
        'updated_at': datetime.utcnow().isoformat(),
    })
    return {"message": "Itinerary updated successfully", "itinerary": body.itinerary}


# --- Itinerary sheet photos ---

MAX_SHEET_PHOTOS = 80
SHEET_PHOTO_WIDTH = 800
_PHOTO_CACHE_HEADER = "public, max-age=3600, s-maxage=21600"  # Firebase CDN keeps it 6h, so repeat views are free


def _find_active_share(share_token: str):
    """(trip, link) for a share token that exists and hasn't expired, else (None, None)."""
    for doc in firestore_client.db.collection('trips').get():
        trip = doc.to_dict()
        for link in trip.get('share_links', []):
            if link.get('token') != share_token:
                continue
            expires_at = link.get('expires_at')
            try:
                if expires_at and datetime.fromisoformat(expires_at) < datetime.utcnow():
                    return None, None
            except ValueError:
                pass
            return trip, link
    return None, None


def _resolve_share(share_token: str, password: Optional[str]):
    """(trip, link) for a usable share link: 404 if missing/expired, 401 if its password is missing or wrong."""
    trip, link = _find_active_share(share_token)
    if not trip:
        raise HTTPException(status_code=404, detail="Share link not found or expired")
    settings_ = link.get('settings', {}) or {}
    expected = settings_.get('password') or ''
    if settings_.get('password_protected') and expected:
        if not password:
            raise HTTPException(status_code=401, detail="Password required")
        if not secrets.compare_digest(password.encode(), expected.encode()):
            raise HTTPException(status_code=401, detail="Incorrect password")
    return trip, link


@router.get("/shared/{share_token}/photos")
async def get_shared_trip_photos(share_token: str, password: Optional[str] = None, v: Optional[str] = None):
    """One Google photo per place in a shared trip, for the itinerary sheet (public via the share link).

    Only places that are in the trip are looked up, so the endpoint can't be used to fetch arbitrary photos.
    `v` is ignored here: the client sets it from the trip's places, so the CDN copy changes when places change.
    """
    trip, link = _resolve_share(share_token, password)

    place_ids = []
    for item in trip.get('itinerary', []):
        pid = ((item or {}).get('place') or {}).get('place_id') or ''
        if re.match(r'^[A-Za-z0-9_-]{20,}$', pid) and not pid.startswith(('bus_', 'train_', 'hotel_', 'place_', 'flight_')):
            if pid not in place_ids:
                place_ids.append(pid)
    place_ids = place_ids[:MAX_SHEET_PHOTOS]

    semaphore = asyncio.Semaphore(8)

    async def fetch(pid, client):
        async with semaphore:
            return await maps_service.get_place_photo(pid, SHEET_PHOTO_WIDTH, client)

    async with httpx.AsyncClient(timeout=10) as client:
        results = await asyncio.gather(*(fetch(pid, client) for pid in place_ids))
    photos = {pid: {"url": p.url, "attribution": p.attribution} for pid, p in zip(place_ids, results) if p}
    # A lookup that failed (timeout, rate limit) would otherwise stay missing in the CDN copy for hours
    failed = any(p is None and not maps_service.place_photo_settled(pid, SHEET_PHOTO_WIDTH)
                 for pid, p in zip(place_ids, results))
    return JSONResponse({"photos": photos}, headers={"Cache-Control": "no-store" if failed else _PHOTO_CACHE_HEADER})
