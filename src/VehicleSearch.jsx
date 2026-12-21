import React from "react";

// Every word typed must appear somewhere in the vehicle's text, so "honda civic",
// "2015 civic", a full VIN or just its last 6 digits all find the car.
export function vehicleMatches(q, ...parts) {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = parts.flat().filter((x) => x != null && x !== "").join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

export function VehicleSearch({ value, onChange, shown, total }) {
  return (
    <div className="vsearch">
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search by VIN, make, model or year…"
        aria-label="Search vehicles"
      />
      {value.trim() && (
        <>
          <span className="scan-hint">
            {shown} of {total}
          </span>
          <button type="button" className="linkish" onClick={() => onChange("")}>
            Clear
          </button>
        </>
      )}
    </div>
  );
}
