"""Reporter names, photos attached to help requests, and deleting check-in data."""
import base64
import json
import os
import uuid

from app.auth import hash_password
from app.database import SessionLocal
from app.models import EmergencyIncident, IncidentPhoto, IncidentUpdate, SafetyStatusUpdate, User, UserRole
from app.photos import MAX_PHOTO_BYTES
from test_phone_and_safety import _device, _incident, _phone, _report, _staff, _sync

SAFE_NOTE = "Reporter marked themselves safe"


def _jpeg(extra=64):
    """A byte string that starts like a real JPEG (all the server checks) and is unique each call."""
    return b"\xff\xd8\xff\xe0" + os.urandom(extra) + b"\xff\xd9"


def _b64(data):
    return base64.b64encode(data).decode()


def _photo_item(event_uuid, data=None, raw_b64=None):
    return ("incident_photo", {"event_uuid": event_uuid, "image_base64": raw_b64 if raw_b64 is not None else _b64(data or _jpeg())})


def _incident_with_reporter(client, headers, **extra):
    ev = str(uuid.uuid4())
    _sync(client, headers, ("incident", _report(ev, **extra)))
    return ev


# ============================================================================ names

def test_name_is_stored_cleaned_and_shown_to_staff_only(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    ev = _incident_with_reporter(client, headers, reporter_name="  Ali \t  Khan\n")
    assert _incident(client, staff, ev)["reporter_name"] == "Ali Khan"
    anonymous = [i for i in client.get("/api/incidents").json() if i["event_uuid"] == ev][0]
    citizen = [i for i in client.get("/api/incidents", headers=headers).json() if i["event_uuid"] == ev][0]
    assert anonymous["reporter_name"] is None and citizen["reporter_name"] is None


def test_non_english_names_survive(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    ev = _incident_with_reporter(client, headers, reporter_name="علی خان")
    assert _incident(client, staff, ev)["reporter_name"] == "علی خان"


def test_an_unusable_name_never_blocks_the_report(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    for bad in (12345, "\u202e\u200b", "   ", ["a"], {"x": 1}):
        ev = str(uuid.uuid4())
        result = _sync(client, headers, ("incident", _report(ev, reporter_name=bad))).json()
        assert result["accepted"] == 1 and result["rejected"] == 0, bad
        assert _incident(client, staff, ev)["reporter_name"] is None


def test_names_are_capped_and_stripped_of_tricks(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    ev = _incident_with_reporter(client, headers, reporter_name="evil\u202etxt.exe " + "x" * 100)
    name = _incident(client, staff, ev)["reporter_name"]
    assert len(name) <= 60 and "\u202e" not in name and name.startswith("eviltxt.exe")


def test_live_feed_gives_the_name_to_staff_only(client):
    headers, _ = _device(client)
    _, token = _staff(client)
    with client.websocket_connect(f"/ws/incidents?token={token}") as staff_ws, client.websocket_connect("/ws/incidents") as anon_ws:
        _incident_with_reporter(client, headers, reporter_name="Sara Ahmed")
        staff_msg, anon_msg = json.loads(staff_ws.receive_text()), json.loads(anon_ws.receive_text())
    assert staff_msg["data"]["reporter_name"] == "Sara Ahmed" and anon_msg["data"]["reporter_name"] is None


def test_im_safe_name_becomes_the_checkin_label(client):
    headers, user_id = _device(client)
    staff, _ = _staff(client)
    _sync(client, headers, ("safety_status", {"status": "SAFE", "name": "  Sara   Ahmed "}))
    row = [c for c in client.get("/api/safety/checkins", headers=staff).json() if c["user_id"] == user_id][0]
    assert row["label"] == "Sara Ahmed"
    headers2, user_id2 = _device(client)
    _sync(client, headers2, ("safety_status", {"status": "SAFE"}))
    row2 = [c for c in client.get("/api/safety/checkins", headers=staff).json() if c["user_id"] == user_id2][0]
    assert row2["label"] == f"Device user {user_id2[-4:]}"


def test_a_citizens_chosen_name_can_never_shadow_a_staff_login(client):
    """Names live in `display_name`, never `name` — org-login finds accounts by `name`, so a
    citizen calling themselves "admin" must not be able to lock the real admin out."""
    username = f"real-admin-{uuid.uuid4().hex[:8]}"
    db = SessionLocal()
    db.add(User(name=username, role=UserRole.COMMAND_CENTER_ADMIN, hashed_password=hash_password("pw12345")))
    db.commit()
    db.close()
    assert client.post("/api/auth/org-login", json={"username": username, "password": "pw12345"}).status_code == 200

    headers, user_id = _device(client)
    _sync(client, headers, ("safety_status", {"status": "SAFE", "name": username}))   # the citizen picks the admin's username
    _incident_with_reporter(client, headers, reporter_name=username)

    db = SessionLocal()
    assert db.get(User, user_id).name is None, "the citizen's row must keep no login name"
    assert db.get(User, user_id).display_name == username
    db.close()
    assert client.post("/api/auth/org-login", json={"username": username, "password": "pw12345"}).status_code == 200


# ============================================================================ photos

def test_photo_follows_the_report_and_only_staff_can_see_it(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    ev = _incident_with_reporter(client, headers)
    data = _jpeg(500)
    assert _sync(client, headers, _photo_item(ev, data)).json() == {"accepted": 1, "duplicates": 0, "rejected": 0}

    incident = _incident(client, staff, ev)
    assert len(incident["photo_ids"]) == 1
    url = f"/api/incidents/{incident['id']}/photos/{incident['photo_ids'][0]}"
    resp = client.get(url, headers=staff)
    assert resp.status_code == 200 and resp.content == data
    assert resp.headers["content-type"] == "image/jpeg" and resp.headers["x-content-type-options"] == "nosniff"
    assert "private" in resp.headers["cache-control"]

    assert client.get(url).status_code == 401                       # anonymous
    assert client.get(url, headers=headers).status_code == 403      # another citizen's phone, even the reporter's own
    assert client.get(f"/api/incidents/{incident['id']}/photos/{uuid.uuid4()}", headers=staff).status_code == 404
    assert client.get(f"/api/incidents/{uuid.uuid4()}/photos/{incident['photo_ids'][0]}", headers=staff).status_code == 404

    public = [i for i in client.get("/api/incidents").json() if i["event_uuid"] == ev][0]
    assert public["photo_ids"] == [], "the public list never even reveals that a photo exists"


def test_a_photo_that_arrives_before_its_report_waits_for_it(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    ev, data = str(uuid.uuid4()), _jpeg()
    early = _sync(client, headers, _photo_item(ev, data)).json()
    assert early["rejected"] == 1 and early["accepted"] == 0, "rejected = 'keep it queued and retry'"
    _sync(client, headers, ("incident", _report(ev)))
    assert _sync(client, headers, _photo_item(ev, data)).json()["accepted"] == 1
    assert len(_incident(client, staff, ev)["photo_ids"]) == 1


def test_unusable_photos_are_dropped_without_making_the_phone_retry_forever(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    ev = _incident_with_reporter(client, headers)
    bad_inputs = {
        "not base64": dict(raw_b64="this is !!! not base64"),
        "empty": dict(raw_b64=""),
        "not a JPEG": dict(data=b"GIF89a" + os.urandom(100)),
        "too large": dict(data=b"\xff\xd8\xff" + os.urandom(MAX_PHOTO_BYTES + 10)),
    }
    for label, kwargs in bad_inputs.items():
        result = _sync(client, headers, _photo_item(ev, **kwargs)).json()
        assert result == {"accepted": 0, "duplicates": 1, "rejected": 0}, label
    assert _incident(client, staff, ev)["photo_ids"] == []


def test_the_same_photo_is_not_stored_twice_and_each_report_is_capped(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    ev = _incident_with_reporter(client, headers)
    first = _jpeg()
    assert _sync(client, headers, _photo_item(ev, first)).json()["accepted"] == 1
    assert _sync(client, headers, _photo_item(ev, first)).json()["duplicates"] == 1  # a retry after a lost reply
    for _ in range(4):
        _sync(client, headers, _photo_item(ev, _jpeg()))
    assert len(_incident(client, staff, ev)["photo_ids"]) == 3


def test_a_new_photo_is_pushed_live_to_staff_but_not_the_public(client):
    headers, _ = _device(client)
    _, token = _staff(client)
    ev = _incident_with_reporter(client, headers)
    with client.websocket_connect(f"/ws/incidents?token={token}") as staff_ws, client.websocket_connect("/ws/incidents") as anon_ws:
        _sync(client, headers, _photo_item(ev))
        staff_msg, anon_msg = json.loads(staff_ws.receive_text()), json.loads(anon_ws.receive_text())
    assert staff_msg["event"] == anon_msg["event"] == "incident_updated"
    assert len(staff_msg["data"]["photo_ids"]) == 1 and anon_msg["data"]["photo_ids"] == []


def test_deleting_an_incident_deletes_its_photos(client):
    headers, _ = _device(client)
    staff, _ = _staff(client)
    ev = _incident_with_reporter(client, headers)
    _sync(client, headers, _photo_item(ev))
    incident = _incident(client, staff, ev)
    client.post(f"/api/incidents/{incident['id']}/updates", headers=staff, json={"update_text": "done", "status_change": "CLOSED"})
    assert client.delete(f"/api/incidents/{incident['id']}", headers=staff).status_code == 204
    db = SessionLocal()
    assert db.query(IncidentPhoto).filter_by(incident_id=incident["id"]).count() == 0
    db.close()


# ============================================================================ deleting check-in data

def _reporter_who_is_safe(client, **safe_extra):
    """A person who asked for help (sharing a phone number and name) and then tapped I'm safe."""
    headers, user_id = _device(client)
    phone = _phone()
    ev = _incident_with_reporter(client, headers, reporter_phone=phone, reporter_name="Test Person")
    _sync(client, headers, ("safety_status", {"status": "SAFE", "phone": phone, "name": "Test Person",
                                               "latitude": 24.9, "longitude": 67.1, **safe_extra}))
    return headers, user_id, phone, ev


def test_deleting_one_persons_checkin_data(client):
    headers, user_id, phone, ev = _reporter_who_is_safe(client)
    operator, op_token = _staff(client, UserRole.RESCUE_OPERATOR)
    other_headers, other_id, _, other_ev = _reporter_who_is_safe(client)
    assert _incident(client, operator, ev)["reporter_status"] == "SAFE"

    with client.websocket_connect(f"/ws/incidents?token={op_token}") as staff_ws, client.websocket_connect("/ws/incidents") as anon_ws:
        resp = client.delete(f"/api/safety/checkins/{user_id}", headers=operator)
        assert resp.status_code == 200 and resp.json()["deleted"] >= 1
        events = [json.loads(staff_ws.receive_text()) for _ in range(2)]
        client.post("/api/incidents", headers=headers, json=_report())          # marker event for the anonymous viewer
        anon_events = [json.loads(anon_ws.receive_text())["event"] for _ in range(2)]

    by_event = {e["event"]: e["data"] for e in events}
    assert by_event["incident_updated"]["reporter_status"] is None, "staff dashboards drop the SAFE badge immediately"
    assert by_event["safety_deleted"] == {"user_ids": [user_id], "cleared_all": False}
    assert "safety_deleted" not in anon_events, "anonymous viewers never learn about check-in data"

    incident = _incident(client, operator, ev)
    assert incident["reporter_status"] is None and incident["reporter_phone"] == phone, "the incident itself is untouched"
    assert user_id not in [c["user_id"] for c in client.get("/api/safety/checkins", headers=operator).json()]
    assert other_id in [c["user_id"] for c in client.get("/api/safety/checkins", headers=operator).json()], "other people are unaffected"
    assert _incident(client, operator, other_ev)["reporter_status"] == "SAFE"

    db = SessionLocal()
    assert db.query(SafetyStatusUpdate).filter_by(user_id=user_id).count() == 0
    assert db.query(IncidentUpdate).filter_by(incident_id=incident["id"], update_text=SAFE_NOTE).count() == 0
    gone = db.get(User, user_id)
    assert gone.phone is None and gone.display_name is None, "the phone and name learned from the check-in are erased too"
    db.close()

    # and the person can simply check in again later
    _sync(client, headers, ("safety_status", {"status": "SAFE", "phone": phone}))
    assert _incident(client, operator, ev)["reporter_status"] == "SAFE"


def test_who_may_delete_checkin_data(client):
    headers, user_id, _, _ = _reporter_who_is_safe(client)
    volunteer, _ = _staff(client, UserRole.VOLUNTEER)
    operator, _ = _staff(client, UserRole.RESCUE_OPERATOR)
    admin, _ = _staff(client, UserRole.COMMAND_CENTER_ADMIN)
    url = f"/api/safety/checkins/{user_id}"
    assert client.delete(url).status_code == 401
    assert client.delete(url, headers=headers).status_code == 403           # a citizen, even deleting their own
    assert client.delete(url, headers=volunteer).status_code == 403
    assert client.delete("/api/safety/checkins", headers=operator).status_code == 403   # clear-all is admins only
    assert client.delete(url, headers=operator).status_code == 200
    assert client.delete(url, headers=admin).status_code == 404             # nothing left to delete


def test_deleting_a_person_with_no_checkins_is_a_clean_404(client):
    operator, _ = _staff(client, UserRole.RESCUE_OPERATOR)
    _, lonely_id = _device(client)
    assert client.delete(f"/api/safety/checkins/{lonely_id}", headers=operator).status_code == 404
    assert client.delete(f"/api/safety/checkins/{uuid.uuid4()}", headers=operator).status_code == 404


def test_clearing_all_checkin_data(client):
    _, id_a, _, ev_a = _reporter_who_is_safe(client)
    _, id_b, _, ev_b = _reporter_who_is_safe(client)
    admin, admin_token = _staff(client, UserRole.COMMAND_CENTER_ADMIN)
    with client.websocket_connect(f"/ws/incidents?token={admin_token}") as ws:
        resp = client.delete("/api/safety/checkins", headers=admin)
        assert resp.status_code == 200 and resp.json()["people"] >= 2
        seen = {}
        while "safety_deleted" not in seen:
            msg = json.loads(ws.receive_text())
            seen[msg["event"]] = msg["data"]
    assert seen["safety_deleted"]["cleared_all"] is True
    assert client.get("/api/safety/checkins", headers=admin).json() == []
    assert _incident(client, admin, ev_a)["reporter_status"] is None and _incident(client, admin, ev_b)["reporter_status"] is None
    assert client.delete("/api/safety/checkins", headers=admin).json() == {"deleted": 0, "people": 0}  # idempotent
