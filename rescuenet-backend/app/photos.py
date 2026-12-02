"""Photos a reporter attaches to a help request.

They travel separately from the report itself (as their own queued item), so a slow or failed
photo upload can never hold up or lose the report. Stored in the database and only ever served
to logged-in staff (see the photo endpoint in routers/incidents.py).
"""
from __future__ import annotations

import base64
import binascii
import enum
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.models import EmergencyIncident, IncidentPhoto

MAX_PHOTO_BYTES = 600_000          # the app shrinks photos to ~300 KB; this is a safety ceiling
MAX_PHOTOS_PER_INCIDENT = 3
_JPEG_MAGIC = b"\xff\xd8\xff"


class PhotoResult(enum.Enum):
    STORED = "stored"
    NO_INCIDENT = "no_incident"    # the report hasn't arrived (yet): the phone should retry later
    DUPLICATE = "duplicate"        # the same image is already attached (a retry after a lost reply)
    INVALID = "invalid"            # not a usable JPEG: retrying can never help
    LIMIT_REACHED = "limit"        # already has the maximum number of photos


def decode_jpeg(image_base64: Any) -> Optional[bytes]:
    """The raw JPEG bytes, or None if this isn't a plausible photo."""
    if not isinstance(image_base64, str) or not image_base64:
        return None
    try:
        data = base64.b64decode(image_base64, validate=True)
    except (binascii.Error, ValueError):
        return None
    if not data or len(data) > MAX_PHOTO_BYTES or not data.startswith(_JPEG_MAGIC):
        return None
    return data


def store_photo(db: Session, event_uuid: str, image_base64: Any) -> tuple[PhotoResult, Optional[EmergencyIncident]]:
    incident = db.query(EmergencyIncident).filter(EmergencyIncident.event_uuid == event_uuid).first()
    if incident is None:
        return PhotoResult.NO_INCIDENT, None

    data = decode_jpeg(image_base64)
    if data is None:
        return PhotoResult.INVALID, incident

    existing = db.query(IncidentPhoto).filter(IncidentPhoto.incident_id == incident.id).all()
    if any(photo.data == data for photo in existing):
        return PhotoResult.DUPLICATE, incident
    if len(existing) >= MAX_PHOTOS_PER_INCIDENT:
        return PhotoResult.LIMIT_REACHED, incident

    db.add(IncidentPhoto(incident_id=incident.id, content_type="image/jpeg", data=data))
    db.flush()
    return PhotoResult.STORED, incident
