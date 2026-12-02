import { useEffect, useState } from "react";
import { CircleMarker, Circle, MapContainer, Marker, Popup, Tooltip, TileLayer, useMap, useMapEvents } from "react-leaflet";
import { useLocation } from "react-router-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { api, ApiError } from "../api/client";
import { pulseIcon, UNRATED_PULSE_COLOR } from "../components/pulseIcon";
import { CallButton, PhoneLink, ReporterSafeBadge, formatUtcTime } from "../components/PhoneLink";
import type {
  AffectedAreaCircle, AlertResponse, AlertSeverity, AlertType, HazardTypeResponse,
  HospitalResponse, IncidentResponse, ResourceResponse, ResourceType, SafetyCheckin, ShelterResponse, Severity,
} from "../api/types";

// Leaflet's default marker icons reference image files that Vite doesn't bundle
// automatically — inline SVG data-URIs avoid the classic "broken marker" issue entirely.
function coloredIcon(color: string) {
  return L.divIcon({
    className: "",
    html: `<div style="width:14px;height:14px;border-radius:50%;background:${color};border:2px solid white;box-shadow:0 0 0 1px rgba(0,0,0,0.2)"></div>`,
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });
}

const severityColor: Record<string, string> = {
  CRITICAL: "#e1341e",
  HIGH: "#f08a24",
  MODERATE: "#f2c230",
  RESOLVED: "#2fa84f",
};

const RESOURCE_TYPES: ResourceType[] = [
  "AMBULANCE", "RESCUE_TEAM", "FIRE_TRUCK", "BOAT", "MEDICAL_TEAM", "SHELTER", "VOLUNTEER",
];
const HAZARD_SEVERITIES: AlertSeverity[] = ["CRITICAL", "WARNING", "INFORMATION"];
const FALLBACK_HAZARD_COLOR = "#8a93a6"; // used for alerts whose hazard type was later deleted from the catalog

const KARACHI_CENTER: [number, number] = [24.8607, 67.0300];

type Mode = "view" | "add-resource" | "add-area";

function parseArea(areaGeojson: string | null): AffectedAreaCircle | null {
  if (!areaGeojson) return null;
  try {
    const parsed = JSON.parse(areaGeojson);
    if (typeof parsed.lat === "number" && typeof parsed.lng === "number" && typeof parsed.radius_km === "number") {
      return parsed as AffectedAreaCircle;
    }
  } catch {
    // not a circle we understand — skip it rather than crash the map
  }
  return null;
}

function combineToIso(date: string, time: string): string | null {
  if (!date) return null;
  const iso = new Date(`${date}T${time || "00:00"}:00`);
  return Number.isNaN(iso.getTime()) ? null : iso.toISOString();
}

// Flies the map to an incident when the user arrives from the new-request pop-up
// ("View on live map"). Runs once per navigation, not on every incident update.
function FocusOn({ target, navKey }: { target: [number, number] | null; navKey: string }) {
  const map = useMap();
  useEffect(() => {
    if (target) map.flyTo(target, 16, { duration: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navKey]);
  return null;
}

function ClickCapture({ active, onClick }: { active: boolean; onClick: (lat: number, lng: number) => void }) {
  useMapEvents({
    click(e) {
      if (active) onClick(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

const SAFE_GREEN = "#2fa84f";

export function MapPage({
  incidents, checkins, onIncidentDeleted, onIncidentUpdated,
}: {
  incidents: IncidentResponse[];
  checkins: SafetyCheckin[];
  onIncidentDeleted: (id: string) => void;
  onIncidentUpdated: (incident: IncidentResponse) => void;
}) {
  const [resources, setResources] = useState<ResourceResponse[]>([]);
  const [shelters, setShelters] = useState<ShelterResponse[]>([]);
  const [hospitals, setHospitals] = useState<HospitalResponse[]>([]);
  const [alerts, setAlerts] = useState<AlertResponse[]>([]);
  const [hazardTypes, setHazardTypes] = useState<HazardTypeResponse[]>([]);

  const location = useLocation();
  const navState = location.state as { focusIncidentId?: string; focusLat?: number; focusLng?: number } | null;
  const focusId = navState?.focusIncidentId;
  const focusIncident = focusId ? incidents.find((i) => i.id === focusId) : undefined;
  const focusTarget: [number, number] | null =
    focusIncident && focusIncident.latitude != null && focusIncident.longitude != null
      ? [focusIncident.latitude, focusIncident.longitude]
      : navState?.focusLat != null && navState?.focusLng != null
        ? [navState.focusLat, navState.focusLng]
        : null;

  const [mode, setMode] = useState<Mode>("view");
  const [pendingLatLng, setPendingLatLng] = useState<{ lat: number; lng: number } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // add-resource form state
  const [resName, setResName] = useState("");
  const [resType, setResType] = useState<ResourceType>("AMBULANCE");
  const [resCapacity, setResCapacity] = useState(1);

  // add-area form state
  const [hazardType, setHazardType] = useState<AlertType>("");
  const [hazardSeverity, setHazardSeverity] = useState<AlertSeverity>("WARNING");
  const [hazardRadiusKm, setHazardRadiusKm] = useState(1);
  const [hazardMessage, setHazardMessage] = useState("");
  const [hazardIsDemo, setHazardIsDemo] = useState(true);
  const [hazardEndDate, setHazardEndDate] = useState("");
  const [hazardEndTime, setHazardEndTime] = useState("");

  function refreshResources() {
    api.listResources().then(setResources).catch(() => {});
  }
  function refreshAlerts() {
    api.listAlerts().then(setAlerts).catch(() => {});
  }
  function refreshHazardTypes() {
    api.listHazardTypes().then((types) => {
      setHazardTypes(types);
      setHazardType((current) => (types.some((t) => t.name === current) ? current : (types[0]?.name ?? "")));
    }).catch(() => {});
  }

  useEffect(() => {
    refreshResources();
    api.listShelters().then(setShelters).catch(() => {});
    api.listHospitals().then(setHospitals).catch(() => {});
    refreshAlerts();
    refreshHazardTypes();
  }, []);

  // Looks up a hazard's display color from the live catalog, falling back gracefully if the
  // catalog entry was deleted after the alert was created.
  function colorForHazard(name: string): string {
    return hazardTypes.find((t) => t.name === name)?.color ?? FALLBACK_HAZARD_COLOR;
  }

  const located = incidents.filter((i) => i.latitude != null && i.longitude != null);

  function handleMapClick(lat: number, lng: number) {
    setFormError(null);
    setPendingLatLng({ lat, lng });
  }

  function cancelPending() {
    setPendingLatLng(null);
    setFormError(null);
    setResName("");
    setHazardMessage("");
    setHazardEndDate("");
    setHazardEndTime("");
  }

  async function submitResource() {
    if (!pendingLatLng) return;
    if (!resName.trim()) {
      setFormError("Enter a name first.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await api.createResource(resName.trim(), resType, pendingLatLng.lat, pendingLatLng.lng, resCapacity, "");
      refreshResources();
      cancelPending();
      setMode("view");
    } catch (err) {
      setFormError(err instanceof ApiError && err.status === 403
        ? "You need Rescue Operator or Admin role to add resources."
        : "Couldn't add resource. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function submitArea() {
    if (!pendingLatLng) return;
    if (!hazardType) {
      setFormError("Add a hazard type on the Alerts page first.");
      return;
    }
    if (!hazardMessage.trim()) {
      setFormError("Enter a short description first.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const area: AffectedAreaCircle = { lat: pendingLatLng.lat, lng: pendingLatLng.lng, radius_km: hazardRadiusKm };
      const expiresAt = combineToIso(hazardEndDate, hazardEndTime);
      await api.createAlert(hazardType, hazardSeverity, hazardMessage.trim(), hazardIsDemo, JSON.stringify(area), expiresAt);
      refreshAlerts();
      cancelPending();
      setMode("view");
    } catch (err) {
      setFormError(err instanceof ApiError && err.status === 403
        ? "You need Rescue Operator or Admin role to mark an affected area."
        : "Couldn't save affected area. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAcknowledgeIncident(incident: IncidentResponse) {
    try {
      const updated = await api.updateIncident(incident.id, "Acknowledged from the live map", "ACKNOWLEDGED");
      onIncidentUpdated(updated);
    } catch {
      alert("Couldn't acknowledge this incident. You need Rescue Operator or Admin role.");
    }
  }

  async function handleDeleteIncident(incident: IncidentResponse) {
    if (!confirm(`Delete this closed ${incident.type.replace("_", " ").toLowerCase()} incident? This can't be undone.`)) return;
    try {
      await api.deleteIncident(incident.id);
      onIncidentDeleted(incident.id);
    } catch {
      alert("Couldn't delete this incident. It must be Closed, and you need Rescue Operator or Admin role.");
    }
  }

  async function handleClearAlert(id: string) {
    if (!confirm("Clear this affected area? This can't be undone.")) return;
    try {
      await api.clearAlert(id);
      setAlerts((prev) => prev.filter((a) => a.id !== id));
    } catch {
      alert("Couldn't clear this area. You may need Rescue Operator or Admin role.");
    }
  }

  return (
    <div>
      <div className="page-header">
        <h1>Live Map</h1>
      </div>

      <div className="card" style={{ padding: 8, marginBottom: 16 }}>
        <Legend />
      </div>

      <div className="card" style={{ padding: 12, marginBottom: 16, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button
          className={mode === "view" ? "btn btn-primary" : "btn"}
          onClick={() => { setMode("view"); cancelPending(); }}
        >
          Browse
        </button>
        <button
          className={mode === "add-resource" ? "btn btn-primary" : "btn"}
          onClick={() => { setMode("add-resource"); cancelPending(); }}
        >
          Add resource
        </button>
        <button
          className={mode === "add-area" ? "btn btn-primary" : "btn"}
          onClick={() => { setMode("add-area"); cancelPending(); }}
        >
          Mark affected area
        </button>
        {mode !== "view" && (
          <span style={{ fontSize: 12, color: "var(--text-dim)" }}>
            Click anywhere on the map to place it. Click an existing marker to edit or clear it.
          </span>
        )}
      </div>

      {pendingLatLng && mode === "add-resource" && (
        <div className="card" style={{ padding: 16, marginBottom: 16 }}>
          <h3 style={{ marginTop: 0 }}>New resource</h3>
          <p style={{ fontSize: 12, color: "var(--text-dim)" }}>
            Location: {pendingLatLng.lat.toFixed(4)}, {pendingLatLng.lng.toFixed(4)}
          </p>
          <label style={{ fontSize: 12, display: "block", marginBottom: 4 }}>Name</label>
          <input
            value={resName}
            onChange={(e) => setResName(e.target.value)}
            placeholder="Ambulance 4"
            style={{ width: "100%", marginBottom: 10 }}
          />
          <label style={{ fontSize: 12, display: "block", marginBottom: 4 }}>Type</label>
          <select value={resType} onChange={(e) => setResType(e.target.value as ResourceType)} style={{ width: "100%", marginBottom: 10 }}>
            {RESOURCE_TYPES.map((t) => (
              <option key={t} value={t}>{t.replace("_", " ")}</option>
            ))}
          </select>
          <label style={{ fontSize: 12, display: "block", marginBottom: 4 }}>Capacity</label>
          <input
            type="number"
            min={1}
            value={resCapacity}
            onChange={(e) => setResCapacity(Math.max(1, Number(e.target.value)))}
            style={{ width: "100%", marginBottom: 10 }}
          />
          {formError && <p className="error-text">{formError}</p>}
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-primary" disabled={busy} onClick={submitResource}>
              {busy ? "Saving…" : "Save resource"}
            </button>
            <button className="btn" onClick={cancelPending}>Cancel</button>
          </div>
        </div>
      )}

      {pendingLatLng && mode === "add-area" && (
        <div className="card" style={{ padding: 16, marginBottom: 16 }}>
          <h3 style={{ marginTop: 0 }}>New affected area</h3>
          <p style={{ fontSize: 12, color: "var(--text-dim)" }}>
            Center: {pendingLatLng.lat.toFixed(4)}, {pendingLatLng.lng.toFixed(4)}
          </p>
          <label style={{ fontSize: 12, display: "block", marginBottom: 4 }}>Hazard type</label>
          <select value={hazardType} onChange={(e) => setHazardType(e.target.value)} style={{ width: "100%", marginBottom: 10 }}>
            {hazardTypes.length === 0 && <option value="">No hazard types yet — add one on the Alerts page</option>}
            {hazardTypes.map((t) => (
              <option key={t.id} value={t.name}>{t.name.replace(/_/g, " ")}</option>
            ))}
          </select>
          <label style={{ fontSize: 12, display: "block", marginBottom: 4 }}>Severity</label>
          <select value={hazardSeverity} onChange={(e) => setHazardSeverity(e.target.value as AlertSeverity)} style={{ width: "100%", marginBottom: 10 }}>
            {HAZARD_SEVERITIES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <label style={{ fontSize: 12, display: "block", marginBottom: 4 }}>
            Radius: {hazardRadiusKm} km
          </label>
          <input
            type="range"
            min={0.1}
            max={20}
            step={0.1}
            value={hazardRadiusKm}
            onChange={(e) => setHazardRadiusKm(Number(e.target.value))}
            style={{ width: "100%", marginBottom: 10 }}
          />
          <label style={{ fontSize: 12, display: "block", marginBottom: 4 }}>Description</label>
          <textarea
            rows={2}
            value={hazardMessage}
            onChange={(e) => setHazardMessage(e.target.value)}
            placeholder="Rising water level near riverside colony"
            style={{ width: "100%", marginBottom: 10 }}
          />
          <label style={{ fontSize: 12, display: "block", marginBottom: 4 }}>
            Auto-clear on (optional) — leave blank to clear it manually instead
          </label>
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <input
              type="date"
              value={hazardEndDate}
              onChange={(e) => setHazardEndDate(e.target.value)}
              style={{ flex: 1 }}
            />
            <input
              type="time"
              value={hazardEndTime}
              onChange={(e) => setHazardEndTime(e.target.value)}
              style={{ flex: 1 }}
            />
          </div>
          <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6, marginBottom: 12 }}>
            <input type="checkbox" checked={hazardIsDemo} onChange={(e) => setHazardIsDemo(e.target.checked)} />
            Mark as demo/test
          </label>
          {formError && <p className="error-text">{formError}</p>}
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-primary" disabled={busy} onClick={submitArea}>
              {busy ? "Saving…" : "Save affected area"}
            </button>
            <button className="btn" onClick={cancelPending}>Cancel</button>
          </div>
        </div>
      )}

      <MapContainer center={KARACHI_CENTER} zoom={12} scrollWheelZoom>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        <FocusOn target={focusTarget} navKey={location.key} />
        <ClickCapture active={mode !== "view"} onClick={handleMapClick} />

        {alerts.map((a) => {
          const area = parseArea(a.area_geojson);
          if (!area) return null;
          const color = colorForHazard(a.type);
          return (
            <Circle
              key={a.id}
              center={[area.lat, area.lng]}
              radius={area.radius_km * 1000}
              pathOptions={{ color, fillColor: color, fillOpacity: 0.15, weight: 2 }}
            >
              <Popup>
                <AlertPopupContent alert={a} radiusKm={area.radius_km} onClear={handleClearAlert} />
              </Popup>
            </Circle>
          );
        })}

        {pendingLatLng && mode === "add-area" && (
          <Circle
            center={[pendingLatLng.lat, pendingLatLng.lng]}
            radius={hazardRadiusKm * 1000}
            pathOptions={{ color: colorForHazard(hazardType), fillColor: colorForHazard(hazardType), fillOpacity: 0.2, weight: 2, dashArray: "6 4" }}
          />
        )}

        {pendingLatLng && mode === "add-resource" && (
          <Marker position={[pendingLatLng.lat, pendingLatLng.lng]} icon={coloredIcon("#0fa3a3")} />
        )}

        {located.map((i) => {
          const popup = (
            <Popup>
              {i.reporter_name && <div style={{ fontSize: 15, fontWeight: 700 }}>{i.reporter_name}</div>}
              <strong>{i.type.replace("_", " ")}</strong> — {i.severity ?? "unanalyzed"}
              <br />
              {i.people_count} people · {i.status.replace("_", " ")}
              <br />
              <span style={{ color: "#666" }}>{i.description}</span>
              <div style={{ marginTop: 6 }}>
                <strong>Phone:</strong> <PhoneLink phone={i.reporter_phone} />
                {i.reporter_status === "SAFE" && <ReporterSafeBadge at={i.reporter_status_at} />}
              </div>
              {i.reporter_phone && (
                <div style={{ marginTop: 6 }}><CallButton phone={i.reporter_phone} small /></div>
              )}
              {i.status === "OPEN" && (
                <div style={{ marginTop: 8 }}>
                  <button className="btn btn-primary" style={{ fontSize: 12 }} onClick={() => handleAcknowledgeIncident(i)}>
                    Acknowledge (stop blinking)
                  </button>
                </div>
              )}
              {i.status === "CLOSED" && (
                <div style={{ marginTop: 8 }}>
                  <button className="btn" style={{ fontSize: 12, color: "#d8261c" }} onClick={() => handleDeleteIncident(i)}>
                    Delete closed incident
                  </button>
                </div>
              )}
            </Popup>
          );

          // OPEN = nobody has acknowledged it yet, so it blinks until someone does.
          if (i.status === "OPEN") {
            const color = i.reporter_status === "SAFE"
              ? SAFE_GREEN
              : i.severity ? severityColor[i.severity] ?? UNRATED_PULSE_COLOR : UNRATED_PULSE_COLOR;
            return (
              <Marker key={i.id} position={[i.latitude as number, i.longitude as number]} icon={pulseIcon(color)}>
                {/* The name floats beside the blinking dot so a coordinator can see *who* at a glance. */}
                {i.reporter_name && (
                  <Tooltip permanent direction="top" offset={[0, -12]}>{i.reporter_name}</Tooltip>
                )}
                {popup}
              </Marker>
            );
          }

          return (
            <CircleMarker
              key={i.id}
              center={[i.latitude as number, i.longitude as number]}
              radius={9}
              pathOptions={{
                color: "white",
                weight: 2,
                fillColor: severityColor[i.severity ?? "MODERATE"] ?? "#8a93a6",
                fillOpacity: 0.9,
              }}
            >
              {popup}
            </CircleMarker>
          );
        })}

        {checkins
          .filter((c) => c.status === "SAFE" && c.latitude != null && c.longitude != null)
          .map((c) => (
            <CircleMarker
              key={`checkin-${c.user_id}`}
              center={[c.latitude as number, c.longitude as number]}
              radius={8}
              pathOptions={{ color: "white", weight: 2, fillColor: SAFE_GREEN, fillOpacity: 1 }}
            >
              <Popup>
                <strong>✓ {c.label}</strong> marked themselves SAFE
                <br />
                <span style={{ color: "#666" }}>{formatUtcTime(c.updated_at)}</span>
                <div style={{ marginTop: 6 }}>
                  <strong>Phone:</strong> <PhoneLink phone={c.phone} />
                </div>
                {c.phone && <div style={{ marginTop: 6 }}><CallButton phone={c.phone} small /></div>}
              </Popup>
            </CircleMarker>
          ))}

        {resources
          .filter((r) => r.latitude != null && r.longitude != null)
          .map((r) => (
            <Marker key={r.id} position={[r.latitude as number, r.longitude as number]} icon={coloredIcon("#0fa3a3")}>
              <Popup minWidth={220}>
                <ResourceEditForm resource={r} onSaved={refreshResources} onDeleted={refreshResources} />
              </Popup>
            </Marker>
          ))}

        {shelters.map((s) => (
          <Marker key={s.id} position={[s.latitude, s.longitude]} icon={coloredIcon("#0b1f3a")}>
            <Popup>
              <strong>{s.name}</strong>
              <br />
              Shelter · {s.current_occupancy}/{s.capacity}
            </Popup>
          </Marker>
        ))}

        {hospitals.map((h) => (
          <Marker key={h.id} position={[h.latitude, h.longitude]} icon={coloredIcon("#8a2be2")}>
            <Popup>
              <strong>{h.name}</strong>
              <br />
              Hospital · {h.capabilities}
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}

function AlertPopupContent({
  alert, radiusKm, onClear,
}: { alert: AlertResponse; radiusKm: number; onClear: (id: string) => void }) {
  return (
    <div style={{ minWidth: 180 }}>
      <strong>{alert.type.replace("_", " ")}</strong> — {alert.severity}
      <br />
      {alert.message}
      <br />
      <span style={{ color: "#666" }}>{radiusKm} km radius</span>
      <br />
      {alert.expires_at && (
        <span style={{ color: "#666" }}>
          Auto-clears {new Date(alert.expires_at).toLocaleString()}
        </span>
      )}
      <div style={{ marginTop: 8 }}>
        <button className="btn" style={{ fontSize: 12 }} onClick={() => onClear(alert.id)}>
          Clear (emergency over)
        </button>
      </div>
    </div>
  );
}

function ResourceEditForm({
  resource, onSaved, onDeleted,
}: { resource: ResourceResponse; onSaved: () => void; onDeleted: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(resource.name);
  const [type, setType] = useState<ResourceType>(resource.type);
  const [status, setStatus] = useState(resource.status);
  const [capacity, setCapacity] = useState(resource.capacity);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!editing) {
    return (
      <div style={{ minWidth: 180 }}>
        <strong>{resource.name}</strong>
        <br />
        {resource.type.replace("_", " ")} · {resource.status}
        <br />
        Capacity: {resource.capacity}
        <div style={{ marginTop: 8, display: "flex", gap: 6 }}>
          <button className="btn" style={{ fontSize: 12 }} onClick={() => setEditing(true)}>Edit</button>
        </div>
      </div>
    );
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.updateResource(resource.id, { name: name.trim(), type, status, capacity });
      onSaved();
      setEditing(false);
    } catch {
      setError("Couldn't save. Check your role/permissions.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm(`Remove "${resource.name}"? This can't be undone.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteResource(resource.id);
      onDeleted();
    } catch {
      setError("Couldn't remove. Check your role/permissions.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ minWidth: 200 }}>
      <input value={name} onChange={(e) => setName(e.target.value)} style={{ width: "100%", marginBottom: 6 }} />
      <select value={type} onChange={(e) => setType(e.target.value as ResourceType)} style={{ width: "100%", marginBottom: 6 }}>
        {RESOURCE_TYPES.map((t) => (
          <option key={t} value={t}>{t.replace("_", " ")}</option>
        ))}
      </select>
      <select value={status} onChange={(e) => setStatus(e.target.value as ResourceResponse["status"])} style={{ width: "100%", marginBottom: 6 }}>
        <option value="AVAILABLE">AVAILABLE</option>
        <option value="BUSY">BUSY</option>
        <option value="UNAVAILABLE">UNAVAILABLE</option>
      </select>
      <input
        type="number"
        min={1}
        value={capacity}
        onChange={(e) => setCapacity(Math.max(1, Number(e.target.value)))}
        style={{ width: "100%", marginBottom: 6 }}
      />
      {error && <p className="error-text" style={{ fontSize: 12 }}>{error}</p>}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <button className="btn btn-primary" style={{ fontSize: 12 }} disabled={busy} onClick={save}>Save</button>
        <button className="btn" style={{ fontSize: 12 }} onClick={() => setEditing(false)}>Cancel</button>
        <button className="btn" style={{ fontSize: 12, color: "#d8261c" }} disabled={busy} onClick={remove}>Delete</button>
      </div>
    </div>
  );
}

function Legend() {
  const items: { label: string; color: string; severity?: Severity }[] = [
    { label: "Critical", color: severityColor.CRITICAL },
    { label: "High", color: severityColor.HIGH },
    { label: "Moderate", color: severityColor.MODERATE },
    { label: "Resolved", color: severityColor.RESOLVED },
  ];
  return (
    <div style={{ display: "flex", gap: 16, fontSize: 12, flexWrap: "wrap", padding: "4px 8px" }}>
      {items.map((it) => (
        <span key={it.label} style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 10, height: 10, borderRadius: "50%", background: it.color, display: "inline-block" }} />
          {it.label} incident
        </span>
      ))}
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: "50%", background: "#e1341e", display: "inline-block", opacity: 0.5 }} />
        Blinking = awaiting acknowledgement
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: "50%", background: "#2fa84f", display: "inline-block" }} />
        Person marked safe
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: "50%", background: "#0fa3a3", display: "inline-block" }} />
        Resource (click to edit)
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: "50%", background: "#0b1f3a", display: "inline-block" }} />
        Shelter
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: "50%", background: "#8a2be2", display: "inline-block" }} />
        Hospital
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: "50%", background: "#d8261c", display: "inline-block" }} />
        Affected area (click to clear)
      </span>
    </div>
  );
}
