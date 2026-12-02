"""Recording "I'm safe" (and other self-reported status) so the Command Center can see it —
and deleting that data again when staff ask for it.

Used by both entry points — the direct POST /api/safety-status and the offline sync batch — so
they behave identically: store the update, remember the person's phone number and name, and for
"SAFE" leave a note on every not-yet-closed incident that person reported, so a coordinator
looking at that incident sees straight away that the person says they are safe.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app import incident_view
from app.models import (
    EmergencyIncident, IncidentStatus, IncidentUpdate, SafetyStatus, SafetyStatusUpdate, User,
)
from app.schemas import SafetyCheckinResponse, SafetyStatusRequest
from app.websocket import manager

SAFE_NOTE = "Reporter marked themselves safe"
# A second "I'm safe" within this window is stored but doesn't re-notify the Command Center.
REPEAT_WINDOW = timedelta(minutes=2)


@dataclass
class SafetyOutcome:
    user_id: str
    update_id: str
    notify: bool
    incident_ids: list[str] = field(default_factory=list)


@dataclass
class DeleteOutcome:
    user_ids: list[str]
    incident_ids: list[str]
    deleted: int                 # how many check-in records were removed
    cleared_all: bool = False


def _naive_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _reporter_incidents(db: Session, user: User):
    """Not-yet-closed incidents this person reported (by device, or by their phone number)."""
    conditions = [EmergencyIncident.reporter_id == user.id]
    if user.phone:
        conditions.append(EmergencyIncident.reporter_phone == user.phone)
    return db.query(EmergencyIncident).filter(or_(*conditions), EmergencyIncident.status != IncidentStatus.CLOSED)


def apply_status(db: Session, user: User, req: SafetyStatusRequest) -> SafetyOutcome:
    if req.phone:
        user.phone = req.phone
    if req.name:
        user.display_name = req.name  # never `user.name`: org-login looks accounts up by that

    previous = (
        db.query(SafetyStatusUpdate)
        .filter(SafetyStatusUpdate.user_id == user.id)
        .order_by(SafetyStatusUpdate.created_at.desc())
        .first()
    )
    update = SafetyStatusUpdate(
        user_id=user.id, status=req.status, latitude=req.latitude, longitude=req.longitude,
    )
    db.add(update)
    db.flush()

    is_repeat = (
        previous is not None
        and previous.status == req.status
        and update.created_at - previous.created_at < REPEAT_WINDOW
    )

    touched: list[str] = []
    if req.status == SafetyStatus.SAFE:
        for incident in _reporter_incidents(db, user).all():
            last = (
                db.query(IncidentUpdate)
                .filter(IncidentUpdate.incident_id == incident.id)
                .order_by(IncidentUpdate.created_at.desc())
                .first()
            )
            if last is not None and last.actor_id is None and last.update_text == SAFE_NOTE:
                continue  # already noted; don't pile up a note per tap
            db.add(IncidentUpdate(incident_id=incident.id, actor_id=None, update_text=SAFE_NOTE))
            incident.updated_at = _naive_now()
            touched.append(incident.id)

    return SafetyOutcome(user_id=user.id, update_id=update.id, notify=not is_repeat, incident_ids=touched)


def _label(user: User) -> str:
    return user.display_name or user.name or f"Device user {user.id[-4:]}"


def _checkin(user: User, update: SafetyStatusUpdate, open_incident: Optional[EmergencyIncident]) -> SafetyCheckinResponse:
    return SafetyCheckinResponse(
        user_id=user.id, label=_label(user), phone=user.phone, status=update.status,
        latitude=update.latitude, longitude=update.longitude, updated_at=update.created_at,
        open_incident_id=open_incident.id if open_incident else None,
        open_incident_type=open_incident.type.value if open_incident else None,
    )


def list_checkins(db: Session, limit: int = 500) -> list[SafetyCheckinResponse]:
    """The latest status of every person who has ever checked in, newest first."""
    latest = (
        db.query(SafetyStatusUpdate.user_id, func.max(SafetyStatusUpdate.created_at).label("latest_at"))
        .group_by(SafetyStatusUpdate.user_id)
        .subquery()
    )
    rows = (
        db.query(SafetyStatusUpdate, User)
        .join(latest, (SafetyStatusUpdate.user_id == latest.c.user_id) & (SafetyStatusUpdate.created_at == latest.c.latest_at))
        .join(User, User.id == SafetyStatusUpdate.user_id)
        .order_by(SafetyStatusUpdate.created_at.desc())
        .limit(limit)
        .all()
    )
    user_ids = {u.id for _, u in rows}
    phones = {u.phone for _, u in rows if u.phone}
    conditions = [EmergencyIncident.reporter_id.in_(user_ids)] if user_ids else []
    if phones:
        conditions.append(EmergencyIncident.reporter_phone.in_(phones))
    open_by_user: dict[str, EmergencyIncident] = {}
    open_by_phone: dict[str, EmergencyIncident] = {}
    if conditions:
        for incident in (
            db.query(EmergencyIncident)
            .filter(or_(*conditions), EmergencyIncident.status != IncidentStatus.CLOSED)
            .order_by(EmergencyIncident.created_at.desc())
            .all()
        ):
            open_by_user.setdefault(incident.reporter_id, incident)
            if incident.reporter_phone:
                open_by_phone.setdefault(incident.reporter_phone, incident)

    seen: set[str] = set()
    result: list[SafetyCheckinResponse] = []
    for update, user in rows:
        if user.id in seen:
            continue  # two updates tied on the same timestamp
        seen.add(user.id)
        open_incident = open_by_user.get(user.id) or (open_by_phone.get(user.phone) if user.phone else None)
        result.append(_checkin(user, update, open_incident))
    return result


# ----------------------------------------------------------------------------- deleting check-in data

def _all_reporter_incident_ids(db: Session, users: list[User]) -> list[str]:
    """Every incident (open or closed) reported by these people — they all show the person's
    "marked safe" badge, so all of them need refreshing when that data goes."""
    ids = {u.id for u in users}
    phones = {u.phone for u in users if u.phone}
    conditions = [EmergencyIncident.reporter_id.in_(ids)] if ids else []
    if phones:
        conditions.append(EmergencyIncident.reporter_phone.in_(phones))
    if not conditions:
        return []
    return [row[0] for row in db.query(EmergencyIncident.id).filter(or_(*conditions)).all()]


def _erase(db: Session, users: list[User]) -> DeleteOutcome:
    """Removes the check-in records of these people, the "marked themselves safe" notes those
    records caused on incident timelines, and the phone number / name that came with them."""
    user_ids = [u.id for u in users]
    incident_ids = _all_reporter_incident_ids(db, users)  # worked out before the phone numbers are cleared
    deleted = (
        db.query(SafetyStatusUpdate)
        .filter(SafetyStatusUpdate.user_id.in_(user_ids))
        .delete(synchronize_session=False)
    )
    if incident_ids:
        (
            db.query(IncidentUpdate)
            .filter(
                IncidentUpdate.incident_id.in_(incident_ids),
                IncidentUpdate.actor_id.is_(None),
                IncidentUpdate.update_text == SAFE_NOTE,
            )
            .delete(synchronize_session=False)
        )
    for user in users:
        user.phone = None
        user.display_name = None
    db.flush()
    return DeleteOutcome(user_ids=user_ids, incident_ids=incident_ids, deleted=deleted)


def delete_checkins_for_user(db: Session, user_id: str) -> Optional[DeleteOutcome]:
    """None if this person has no check-in data to delete."""
    user = db.get(User, user_id)
    if user is None or not db.query(SafetyStatusUpdate).filter(SafetyStatusUpdate.user_id == user_id).first():
        return None
    return _erase(db, [user])


def delete_all_checkins(db: Session) -> DeleteOutcome:
    ids = [row[0] for row in db.query(SafetyStatusUpdate.user_id).distinct().all()]
    users = db.query(User).filter(User.id.in_(ids)).all() if ids else []
    outcome = _erase(db, users) if users else DeleteOutcome(user_ids=[], incident_ids=[], deleted=0)
    outcome.cleared_all = True
    return outcome


# ----------------------------------------------------------------------------- live updates

async def broadcast_outcome(db: Session, outcome: SafetyOutcome) -> None:
    """Tell connected Command Centers. Call only after the transaction has been committed."""
    for incident_id in outcome.incident_ids:
        incident = db.get(EmergencyIncident, incident_id)
        if incident is not None:
            await incident_view.broadcast_incident(db, "incident_updated", incident)
    if not outcome.notify:
        return
    update = db.get(SafetyStatusUpdate, outcome.update_id)
    user = db.get(User, outcome.user_id)
    if update is None or user is None:
        return
    open_incident = _reporter_incidents(db, user).order_by(EmergencyIncident.created_at.desc()).first()
    # Staff only: it names a person and carries their phone number and last known position.
    await manager.broadcast("safety_status", _checkin(user, update, open_incident).model_dump(), staff_only=True)


async def broadcast_deleted(db: Session, outcome: DeleteOutcome) -> None:
    """After a delete has been committed: refresh the incidents that showed the person as safe,
    and tell staff dashboards to drop the check-ins."""
    db.expire_all()  # the bulk deletes bypassed the session, so re-read before rebuilding responses
    for incident_id in outcome.incident_ids:
        incident = db.get(EmergencyIncident, incident_id)
        if incident is not None:
            await incident_view.broadcast_incident(db, "incident_updated", incident)
    await manager.broadcast(
        "safety_deleted", {"user_ids": outcome.user_ids, "cleared_all": outcome.cleared_all}, staff_only=True
    )
