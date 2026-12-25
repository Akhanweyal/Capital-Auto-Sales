/* Anonymous website counting (supabase/site-stats.sql). Devices that have signed in to the
   dealer dashboard are never counted. Failures are ignored: counting must never get in a
   visitor's way. */
import { supabase, configured } from "./db.js";

const STAFF = "cas-staff-device";
const VISITOR = "cas-visitor";

export function markStaffDevice() {
  try {
    localStorage.setItem(STAFF, "1");
  } catch {
    // private browsing
  }
}

function visitorId() {
  let id = localStorage.getItem(VISITOR);
  if (!id) {
    id = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    localStorage.setItem(VISITOR, id);
  }
  return id;
}

export async function track(kind, carId) {
  try {
    if (!configured || navigator.webdriver || localStorage.getItem(STAFF)) return;
    const { data } = await supabase.auth.getSession();
    if (data && data.session) return markStaffDevice();
    // A repeat visit the same day is refused by the database, which is what we want.
    await supabase.from("site_events").insert({ kind, car_id: carId || null, visitor: visitorId() });
  } catch {
    // ignore
  }
}

export async function fetchSiteStats() {
  const { data, error } = await supabase.rpc("site_stats");
  if (error) throw error;
  return data;
}
