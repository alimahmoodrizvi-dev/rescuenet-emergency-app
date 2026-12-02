import { useEffect, useState } from "react";
import { api } from "../api/client";

// Photos the reporter attached to a help request. They're only served to logged-in staff, and an
// <img src> can't send a login header, so each photo is fetched with the staff token and shown
// from a temporary in-browser address.
export function IncidentPhotos({ incidentId, photoIds }: { incidentId: string; photoIds: string[] }) {
  const [shown, setShown] = useState<Record<string, string>>({}); // photo id -> blob url, or "error"
  const key = photoIds.join(",");

  useEffect(() => {
    let cancelled = false;
    const created: string[] = [];
    setShown({});
    photoIds.forEach(async (id) => {
      try {
        const blob = await api.fetchIncidentPhoto(incidentId, id);
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        created.push(url);
        setShown((prev) => ({ ...prev, [id]: url }));
      } catch {
        if (!cancelled) setShown((prev) => ({ ...prev, [id]: "error" }));
      }
    });
    return () => {
      cancelled = true;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incidentId, key]);

  if (photoIds.length === 0) return null;
  const box = { width: 110, height: 110, borderRadius: 8, background: "#eceff3", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#5b6577" } as const;

  return (
    <div style={{ margin: "12px 0" }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Photos from the reporter ({photoIds.length})</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {photoIds.map((id) => {
          const url = shown[id];
          if (!url) return <div key={id} style={box}>Loading…</div>;
          if (url === "error") return <div key={id} style={box}>Couldn't load</div>;
          return (
            <a key={id} href={url} target="_blank" rel="noreferrer" title="Open full size">
              <img src={url} alt="Photo from the reporter" style={{ width: 110, height: 110, objectFit: "cover", borderRadius: 8, display: "block" }} />
            </a>
          );
        })}
      </div>
    </div>
  );
}
