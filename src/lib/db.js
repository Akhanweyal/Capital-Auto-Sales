import { createClient } from "@supabase/supabase-js";

const URL = import.meta.env.VITE_SUPABASE_URL;
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const configured = Boolean(URL && KEY);
export const supabase = configured ? createClient(URL, KEY) : null;

const BUCKET = "car-photos";

/* ---------- shaping ---------- */
const fromRow = (r) => ({
  id: r.id,
  year: r.year,
  make: r.make,
  model: r.model,
  trim: r.trim || "",
  color: r.color || "",
  price: Number(r.price) || 0,
  wasPrice: Number(r.was_price) || 0,
  mileage: Number(r.mileage) || 0,
  condition: r.condition || "Good",
  description: r.description || "",
  vin: r.vin || "",
  published: !!r.published,
  sold: !!r.sold,
  // When it was marked sold (sold-at.sql); before that SQL is run, the last edit stands in for it.
  soldAt: r.sold ? (r.sold_at ? new Date(r.sold_at).getTime() : r.updated_at ? new Date(r.updated_at).getTime() : null) : null,
  pending: !!r.pending,
  featured: !!r.featured,
  cover: r.cover_url || "",
  photos: Array.isArray(r.photos) ? r.photos : [],
  stage: r.stage || "intake",
  safetyInspected: !!r.safety_inspected,
  safetyInspectedDate: r.safety_inspected_date || "",
  warrantyType: r.warranty_type || "as_is",
  warrantySystems: r.warranty_systems || "",
  warrantyDuration: r.warranty_duration || "",
  warrantyPctLabor: Number(r.warranty_pct_labor) || 0,
  warrantyPctParts: Number(r.warranty_pct_parts) || 0,
  createdAt: new Date(r.created_at).getTime(),
  updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : null,
  updatedBy: r.updated_by || "",
});

const toRow = (c) => ({
  year: Number(c.year),
  make: c.make,
  model: c.model,
  trim: c.trim || "",
  color: (c.color || "").trim(),
  price: Number(c.price) || 0,
  was_price: Number(c.wasPrice) || 0,
  mileage: Number(c.mileage) || 0,
  condition: c.condition,
  description: c.description || "",
  vin: c.vin || "",
  published: !!c.published,
  sold: !!c.sold,
  pending: !!c.pending,
  featured: !!c.featured,
  cover_url: c.photos && c.photos[0] ? c.photos[0].url : "",
  photos: c.photos || [],
  stage: c.stage || "intake",
  safety_inspected: !!c.safetyInspected,
  safety_inspected_date: c.safetyInspectedDate || null,
  warranty_type: c.warrantyType || "as_is",
  warranty_systems: c.warrantySystems || "",
  warranty_duration: c.warrantyDuration || "",
  warranty_pct_labor: Number(c.warrantyPctLabor) || 0,
  warranty_pct_parts: Number(c.warrantyPctParts) || 0,
});

/* ---------- cars ---------- */
export async function fetchPublicCars() {
  const { data, error } = await supabase
    .from("cars")
    .select("*")
    .eq("published", true)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data.map(fromRow);
}

// Another car already in inventory with this VIN (so one car can't be added twice).
export async function findCarByVin(vin, excludeId) {
  const v = String(vin || "").trim().toUpperCase();
  if (v.length < 11) return null;
  let q = supabase.from("cars").select("id,year,make,model,trim,sold").ilike("vin", v).limit(1);
  if (excludeId) q = q.neq("id", excludeId);
  const { data, error } = await q;
  if (error) throw error;
  return data && data[0] ? data[0] : null;
}

export async function fetchAllCars() {
  const { data, error } = await supabase
    .from("cars")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data.map(fromRow);
}

// The cars table gets a "color" column from a one-line SQL update (see
// supabase/schema.sql). Until that has been run, a write that includes it
// fails — so on that one error, save again without it rather than losing the
// whole car, and report that the color wasn't kept.
let missingCols = new Set();
const OPTIONAL = { color: /color/i, was_price: /was_price/i };
const stripMissing = (row) => {
  const r = { ...row };
  for (const c of missingCols) delete r[c];
  return r;
};

async function writeCar(send, row) {
  let cur = stripMissing(row);
  for (let i = 0; i < 3; i++) {
    const res = await send(cur);
    if (!res.error) return { ...res, colorNotSaved: missingCols.has("color") && !!row.color };
    const msg = `${res.error.message || ""} ${res.error.details || ""}`;
    const hit = Object.keys(OPTIONAL).find((c) => c in cur && OPTIONAL[c].test(msg));
    if (!hit) return res;
    missingCols.add(hit);
    cur = stripMissing(cur);
  }
  return send(cur);
}

export async function insertCar(car) {
  const { data, error, colorNotSaved } = await writeCar(
    (r) => supabase.from("cars").insert(r).select().single(),
    toRow(car)
  );
  if (error) throw error;
  return { ...fromRow(data), colorNotSaved: !!colorNotSaved };
}

export async function updateCar(id, patch) {
  const row = {};
   const map = {
    year: "year",
    make: "make",
    model: "model",
    trim: "trim",
    color: "color",
    price: "price",
    wasPrice: "was_price",
    mileage: "mileage",
    condition: "condition",
    description: "description",
    vin: "vin",
    published: "published",
    sold: "sold",
    pending: "pending",
    featured: "featured",
    stage: "stage",
    safetyInspected: "safety_inspected",
    safetyInspectedDate: "safety_inspected_date",
    warrantyType: "warranty_type",
    warrantySystems: "warranty_systems",
    warrantyDuration: "warranty_duration",
    warrantyPctLabor: "warranty_pct_labor",
    warrantyPctParts: "warranty_pct_parts",
  };
  for (const k of Object.keys(patch)) if (map[k]) row[map[k]] = patch[k];
  if (patch.photos) {
    row.photos = patch.photos;
    row.cover_url = patch.photos[0] ? patch.photos[0].url : "";
  }
  if (!Object.keys(row).length) {
    // Nothing to change — an empty update is an error, so just return the car.
    const { data, error } = await supabase.from("cars").select("*").eq("id", id).single();
    if (error) throw error;
    return fromRow(data);
  }
  const { data, error, colorNotSaved } = await writeCar(
    (r) => supabase.from("cars").update(r).eq("id", id).select().single(),
    row
  );
  if (error) throw error;
  return { ...fromRow(data), colorNotSaved: !!colorNotSaved };
}

/* ---------- photos on a saved car ----------
   Photos are saved to the car the moment they upload, so a draft started on
   one device can be finished from another (phone photos added to a draft
   made on the computer). Each change re-reads the car's current photo list
   first and applies only its own change to it, so photos added from another
   device in the meantime aren't wiped out. */
async function currentPhotos(id) {
  const { data, error } = await supabase.from("cars").select("photos").eq("id", id).single();
  if (error) throw error;
  return Array.isArray(data.photos) ? data.photos : [];
}
const photoKey = (p) => (p && (p.path || p.url)) || "";

export async function addCarPhotos(id, shots) {
  const latest = await currentPhotos(id);
  const have = new Set(latest.map(photoKey));
  const merged = [...latest, ...shots.filter((s) => !have.has(photoKey(s)))];
  await updateCar(id, { photos: merged });
  return merged;
}

export async function removeCarPhoto(id, shot) {
  const merged = (await currentPhotos(id)).filter((p) => photoKey(p) !== photoKey(shot));
  await updateCar(id, { photos: merged });
  return merged;
}

export async function setCarPhotoOrder(id, ordered) {
  await updateCar(id, { photos: ordered });
}

export async function deleteCar(car) {
  if (car.photos && car.photos.length) await removePhotos(car.photos);
  const { error } = await supabase.from("cars").delete().eq("id", car.id);
  if (error) throw error;
}

/* ---------- photos ---------- */
export async function uploadPhoto(blob) {
  const path = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
  if (error) throw error;
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  return { url: data.publicUrl, path };
}

export async function removePhotos(photos) {
  const paths = photos.map((p) => p.path).filter(Boolean);
  if (!paths.length) return;
  await supabase.storage.from(BUCKET).remove(paths);
}

/* ---------- leads ---------- */
export async function createLead(lead) {
  const { error } = await supabase.from("leads").insert({
    name: lead.name,
    phone: lead.phone,
    note: lead.note || "",
    car_id: lead.carId,
    car_label: lead.carLabel,
    price: lead.price,
  });
  if (error) throw error;
}

export async function fetchLeads() {
  const { data, error } = await supabase
    .from("leads")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data.map((l) => ({
    id: l.id,
    name: l.name,
    phone: l.phone,
    note: l.note || "",
    carLabel: l.car_label || "",
    price: Number(l.price) || 0,
    handled: !!l.handled,
    at: new Date(l.created_at).getTime(),
  }));
}

export async function updateLead(id, patch) {
  const { error } = await supabase.from("leads").update(patch).eq("id", id);
  if (error) throw error;
}

export async function deleteLead(id) {
  const { error } = await supabase.from("leads").delete().eq("id", id);
  if (error) throw error;
}

/* ---------- what a car cost you (private) ---------- */
export async function fetchCarCost(carId) {
  const { data, error } = await supabase.from("car_costs").select("*").eq("car_id", carId).maybeSingle();
  if (error) throw error;
  return data;
}

export async function upsertCarCost(carId, { cost, expenses, deal }) {
  const row = { car_id: carId, cost: Number(cost) || 0, expenses: expenses || [], updated_at: new Date().toISOString() };
  if (deal !== undefined) row.deal = deal;
  let { error } = await supabase.from("car_costs").upsert(row);
  // The deal column comes from supabase/partner-deals.sql; until that has been run, save the rest.
  if (error && "deal" in row && /\bdeal\b/i.test(error.message || "")) {
    delete row.deal;
    ({ error } = await supabase.from("car_costs").upsert(row));
    if (!error) throw new Error("deal column missing");
  }
  if (error) throw error;
}

// Every car's cost record, keyed by car id (staff only, like fetchCarCost).
export async function fetchAllCarCosts() {
  const { data, error } = await supabase.from("car_costs").select("*");
  if (error) throw error;
  const out = {};
  for (const r of data || []) out[r.car_id] = { cost: Number(r.cost) || 0, expenses: Array.isArray(r.expenses) ? r.expenses : [], deal: r.deal || null };
  return out;
}

/* ---------- buyer's orders / sales records (private) ---------- */
export async function fetchSales() {
  const { data, error } = await supabase.from("sales").select("*").order("created_at", { ascending: false });
  if (error) throw error;
  return data;
}

export async function createSale(row) {
  const { data, error } = await supabase.from("sales").insert(row).select().single();
  if (error) throw error;
  return data;
}

export async function updateSale(id, patch) {
  const { data, error } = await supabase.from("sales").update(patch).eq("id", id).select().single();
  if (error) throw error;
  return data;
}

export async function deleteSale(id) {
  const { error } = await supabase.from("sales").delete().eq("id", id);
  if (error) throw error;
}

/* ---------- dealer sign in ---------- */
export async function signIn(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
}
export async function signOut() {
  await supabase.auth.signOut();
}
export async function currentSession() {
  const { data } = await supabase.auth.getSession();
  return data.session;
}

/* ---------- team: admin vs partner ---------- */
export async function fetchMyProfile() {
  const { data: userData } = await supabase.auth.getUser();
  const uid = userData && userData.user && userData.user.id;
  if (!uid) return null;
  const { data, error } = await supabase.from("profiles").select("*").eq("id", uid).maybeSingle();
  if (error) throw error;
  return data;
}

export async function fetchTeam() {
  const { data, error } = await supabase.from("profiles").select("*").order("created_at", { ascending: true });
  if (error) throw error;
  return data;
}

export async function setTeamRole(id, role) {
  const { error } = await supabase.from("profiles").update({ role }).eq("id", id);
  if (error) throw error;
}
