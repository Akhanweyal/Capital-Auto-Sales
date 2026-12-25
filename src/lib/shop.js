import { supabase } from "./db.js";

/* Repair-shop side of the business: work tickets, shop money in/out, monthly
   income per shop. Dealer-inventory tickets are tied to a car in inventory so
   the real recon cost lands on that car; outside-customer tickets are income. */

export const DEFAULT_SETTINGS = {
  laborRate: 100,
  taxRate: 6,
  shops: [
    { id: "s2", name: "Main Shop — Sayed", arrangement: "Main shop — mechanic Sayed (income split with him)", ourShare: 50 },
    { id: "s1", name: "Amigos — Rental Shop", arrangement: "Rental — rented to Amigos", ourShare: 0 },
    { id: "s3", name: "Trucks Shop", arrangement: "Works on our tow trucks — dealership-run", ourShare: 100 },
  ],
};

export const STATUSES = [
  ["open", "Open"],
  ["progress", "In progress"],
  ["parts", "Waiting on parts"],
  ["ready", "Ready"],
  ["closed", "Closed"],
  ["void", "Void"],
];
export const STATUS_LABEL = Object.fromEntries(STATUSES);
export const LINE_KINDS = [
  ["labor", "Labor"],
  ["part", "Part"],
  ["sublet", "Sublet"],
  ["fee", "Fee"],
];
export const EXP_CATS = [
  "Rent / lease",
  "Utilities",
  "Tools & equipment",
  "Shop supplies",
  "Parts (stock)",
  "Payroll",
  "Insurance",
  "Repairs to shop",
  "Disposal / environmental",
  "Other",
];
export const INC_CATS = ["Bay rent", "Scrap / core return", "Warranty reimbursement", "Other income"];

// The boxes a mechanic ticks on the printed ticket.
export const SERVICE_TYPES = [
  "Oil & filter change",
  "Brakes",
  "Tires / alignment",
  "Engine",
  "Transmission",
  "A/C & heating",
  "Electrical / battery",
  "Suspension / steering",
  "Exhaust",
  "Cooling system",
  "Diagnostic",
  "State inspection",
  "Body / paint",
  "Glass",
  "Detail / clean-up",
  "Other",
];

// The service menu: systems of the car and the work / parts under each. A ticket stores each
// pick as "System: Item" (or just "System" for a general job), and prints them as a short list.
export const SERVICE_MENU = {
  "Oil & fluids": ["Oil & filter change", "Air filter", "Cabin air filter", "Fuel filter", "Coolant flush", "Brake fluid flush", "Power steering flush", "Transmission fluid service", "Differential / transfer case fluid", "Fluid top-off / leak check"],
  Engine: ["Check-engine light diagnostic", "Spark plugs", "Ignition coils", "Timing belt / chain", "Serpentine belt / tensioner", "Valve cover gasket", "Head gasket", "Oil leak repair", "Engine mounts", "Fuel pump", "Fuel injectors", "Throttle body", "Sensors (MAF / MAP / crank / cam)", "Engine replace / rebuild"],
  "Transmission & drivetrain": ["Transmission diagnostic", "Transmission replace / rebuild", "Clutch / flywheel", "CV axle / boot", "Driveshaft / U-joint", "Differential", "Transfer case", "Axle seal", "Shifter / linkage"],
  Brakes: ["Brake inspection", "Front pads", "Rear pads", "Front rotors", "Rear rotors", "Calipers", "Brake lines / hoses", "Master cylinder", "ABS sensor / module", "Parking brake"],
  "Suspension & steering": ["Struts / shocks", "Coil springs", "Control arms", "Ball joints", "Tie rod ends", "Sway bar links / bushings", "Wheel bearings", "Power steering pump", "Steering rack", "Alignment"],
  "Tires & wheels": ["Tires — mount & balance", "Tire rotation", "Flat repair", "TPMS sensors", "Wheel / rim repair", "Lug nuts / studs"],
  "Cooling system": ["Overheating diagnostic", "Radiator", "Water pump", "Thermostat", "Hoses", "Cooling fan", "Coolant leak"],
  "A/C & heating": ["A/C recharge", "A/C compressor", "Condenser", "Evaporator", "Blower motor", "Heater core", "Blend door actuator"],
  Electrical: ["Battery", "Alternator", "Starter", "Wiring repair", "Fuses / relays", "Headlights / tail lights", "Switches", "Power windows / locks", "Instrument cluster", "Airbag / SRS light", "Key / fob"],
  "Exhaust & emissions": ["Muffler", "Exhaust pipe / flex pipe", "Catalytic converter", "O2 sensor", "EGR", "EVAP", "Emissions test"],
  "Body & glass": ["Bumper", "Fender / body panel", "Paint", "Dent repair", "Windshield", "Side / rear glass", "Mirrors", "Door handle / latch", "Hood / trunk", "Wipers", "Headlight restoration"],
  Interior: ["Seats", "Carpet / upholstery", "Dash / trim", "Seat belts", "Radio / infotainment"],
  "Inspection & prep": ["State inspection", "Pre-sale inspection", "Diagnostic", "Detail / clean-up", "Smoke / odor removal", "Other"],
};
// ["Brakes: Front pads", "Brakes: Rotors", "Diagnostic"] -> "Brakes — Front pads, Rotors · Diagnostic"
export const summarizeServices = (list) => {
  const groups = new Map();
  for (const s of list || []) {
    const i = s.indexOf(": ");
    const g = i < 0 ? s : s.slice(0, i);
    const item = i < 0 ? "" : s.slice(i + 2);
    if (!groups.has(g)) groups.set(g, []);
    if (item) groups.get(g).push(item);
  }
  return [...groups].map(([g, items]) => (items.length ? g + " — " + items.join(", ") : g)).join(" · ");
};

export const n2 = (v) => {
  const x = parseFloat(v);
  return Number.isFinite(x) ? x : 0;
};
const round2 = (x) => Math.round(x * 100) / 100;

/* ---------- money math (pure, unit-tested) ---------- */
export function ticketTotals(t) {
  const r = { labor: 0, parts: 0, sublet: 0, fees: 0, partsCost: 0, subletCost: 0, tax: 0, sales: 0, total: 0, paid: n2(t.paidAmount), balance: 0 };
  (t.lines || []).forEach((l) => {
    const price = n2(l.qty) * n2(l.unit);
    const cost = n2(l.qty) * n2(l.cost);
    if (l.kind === "labor") r.labor += price;
    else if (l.kind === "part") {
      r.parts += price;
      r.partsCost += cost;
    } else if (l.kind === "sublet") {
      r.sublet += price;
      r.subletCost += cost;
    } else r.fees += price;
  });
  r.tax = Math.round(r.parts * n2(t.taxRate)) / 100;
  r.sales = r.labor + r.parts + r.sublet + r.fees;
  r.total = r.sales + r.tax;
  r.balance = t.source === "outside" ? Math.max(0, r.total - r.paid) : 0;
  return r;
}

const shareOf = (settings, shopId) => {
  const s = settings.shops.find((x) => x.id === shopId);
  return n2(s ? s.ourShare : 100) / 100;
};

// What a job cost THE VEHICLE: everything on the ticket — labor, parts, outside work
// and fees (plus tax if any) — no matter which shop or who did the work. This is
// what goes into the car's cost and lowers its profit when it sells.
export function carCost(t) {
  const r = ticketTotals(t);
  return round2(r.sales + r.tax);
}

// What a dealer-inventory job really paid out of our pocket (used by the shop income
// reports): parts + outside work at our cost, plus parts + sublet at our cost, plus
// the part of labor that goes to the mechanic under that shop's arrangement.
export function dealerCost(t, settings) {
  const r = ticketTotals(t);
  return round2(r.partsCost + r.subletCost + r.labor * (1 - shareOf(settings, t.shop)));
}

export function periodReport(tickets, ledger, settings, from, to) {
  const ids = [...settings.shops.map((s) => s.id), "gen"];
  const rows = Object.fromEntries(
    ids.map((id) => [id, { id, dCount: 0, oCount: 0, sales: 0, tax: 0, cost: 0, mech: 0, dealerBilled: 0, dealerCost: 0, unpaid: 0, income: 0, spend: 0, net: 0 }])
  );
  tickets.forEach((t) => {
    if (t.status === "void" || !t.date || t.date < from || t.date > to) return;
    const row = rows[t.shop] || rows.gen;
    const r = ticketTotals(t);
    const mech = r.labor * (1 - shareOf(settings, t.shop));
    if (t.source !== "outside") {
      row.dCount++;
      row.dealerBilled += r.sales;
      row.dealerCost += r.partsCost + r.subletCost + mech;
    } else {
      row.oCount++;
      row.sales += r.sales;
      row.tax += r.tax;
      row.cost += r.partsCost + r.subletCost;
      row.mech += mech;
      row.unpaid += r.balance;
    }
  });
  ledger.forEach((x) => {
    if (!x.date || x.date < from || x.date > to) return;
    const row = rows[x.shop] || rows.gen;
    if (x.kind === "income") row.income += n2(x.amount);
    else row.spend += n2(x.amount);
  });
  const list = ids.map((id) => rows[id]).filter((r) => r.id !== "gen" || r.income || r.spend);
  list.forEach((r) => {
    r.net = r.sales - r.cost - r.mech + r.income - r.spend - r.dealerCost;
  });
  const tot = { dCount: 0, oCount: 0, sales: 0, tax: 0, cost: 0, mech: 0, dealerBilled: 0, dealerCost: 0, unpaid: 0, income: 0, spend: 0, net: 0 };
  list.forEach((r) => Object.keys(tot).forEach((k) => (tot[k] += r[k])));
  return { from, to, list, tot };
}

const pad = (n) => String(n).padStart(2, "0");
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// One row per month of a year: what each shop made, and the total.
export function monthlyTable(tickets, ledger, settings, year) {
  return MONTH_NAMES.map((name, i) => {
    const from = `${year}-${pad(i + 1)}-01`;
    const last = new Date(year, i + 1, 0).getDate();
    const to = `${year}-${pad(i + 1)}-${pad(last)}`;
    const rep = periodReport(tickets, ledger, settings, from, to);
    return { month: i + 1, name, from, to, rep, byShop: Object.fromEntries(rep.list.map((r) => [r.id, r.net])) };
  });
}

// Real shop cost of each inventory car, keyed by car id.
export function reconByCar(tickets, settings) {
  const out = {};
  tickets.forEach((t) => {
    if (t.source !== "dealer" || t.status === "void" || !t.carId) return;
    const g = out[t.carId] || (out[t.carId] = { cost: 0, billed: 0, tickets: [], items: [] });
    g.cost = round2(g.cost + carCost(t));
    g.billed = round2(g.billed + ticketTotals(t).sales);
    g.tickets.push(t.num);
    const work = (t.lines || []).map((l) => (l.desc || "").trim()).filter(Boolean).join(", ") || (t.concern || "").trim();
    g.items.push({ num: t.num, amount: carCost(t), desc: work.slice(0, 60) });
  });
  return out;
}

// Ticket numbers stay short. A longer one (a phone or VIN typed into the number box) is
// ignored here, so it can't drag every later ticket up with it.
export const MAX_TICKET_DIGITS = 6;
export function nextTicketNumber(tickets) {
  let max = 1000;
  tickets.forEach((t) => {
    const m = /(\d+)$/.exec(t.num || "");
    if (m && m[1].length <= MAX_TICKET_DIGITS) max = Math.max(max, +m[1]);
  });
  return "T-" + (max + 1);
}

/* ---------- database ---------- */
const ticketFromRow = (r) => ({
  id: r.id,
  num: r.num,
  date: r.ticket_date,
  shop: r.shop,
  source: r.source,
  status: r.status,
  carId: r.car_id || null,
  customer: { name: r.customer_name || "", phone: r.customer_phone || "", address: (r.vehicle && r.vehicle.custAddress) || "", company: (r.vehicle && r.vehicle.custCompany) || "", ein: (r.vehicle && r.vehicle.custEin) || "" },
  vehicle: { year: "", make: "", model: "", trim: "", color: "", vin: "", miles: "", ...(r.vehicle || {}) },
  concern: r.concern || "",
  services: Array.isArray(r.services) ? r.services : [],
  tech: r.tech || "",
  lines: Array.isArray(r.lines) ? r.lines : [],
  taxRate: n2(r.tax_rate),
  paidAmount: n2(r.paid_amount),
  paidMethod: r.paid_method || "",
  notes: r.notes || "",
  closedAt: r.closed_at || null,
  updatedBy: r.updated_by || "",
});
const ticketToRow = (t) => ({
  num: t.num,
  ticket_date: t.date,
  shop: t.shop,
  source: t.source,
  status: t.status,
  car_id: t.source === "dealer" ? t.carId || null : null,
  customer_name: t.source === "outside" ? t.customer.name : "",
  customer_phone: t.source === "outside" ? t.customer.phone : "",
  vehicle: { ...t.vehicle, custAddress: t.source === "outside" ? (t.customer.address || "") : "", custCompany: t.source === "outside" ? (t.customer.company || "") : "", custEin: t.source === "outside" ? (t.customer.ein || "") : "" },
  concern: t.concern,
  services: t.services,
  tech: t.tech,
  lines: t.lines,
  tax_rate: t.taxRate,
  paid_amount: t.source === "outside" ? n2(t.paidAmount) : 0,
  paid_method: t.source === "outside" ? t.paidMethod || "" : "",
  notes: t.notes,
  closed_at: t.status === "closed" ? t.closedAt || new Date().toISOString() : t.closedAt || null,
});

// True when the shop tables haven't been created yet in Supabase.
export const tablesMissing = (e) => !!e && (e.code === "42P01" || e.code === "PGRST205" || /shop_(tickets|ledger|settings)/.test(e.message || ""));

export async function fetchTickets() {
  const { data, error } = await supabase.from("shop_tickets").select("*").order("ticket_date", { ascending: false });
  if (error) throw error;
  return (data || []).map(ticketFromRow);
}
export async function saveTicket(t) {
  const row = ticketToRow(t);
  const q = t.id ? supabase.from("shop_tickets").update(row).eq("id", t.id) : supabase.from("shop_tickets").insert(row);
  const { data, error } = await q.select().single();
  if (error) throw error;
  return ticketFromRow(data);
}
// Every ticket for a vehicle: linked to the car, or entered with its VIN.
export async function fetchTicketsForVehicle(carIds, vin) {
  const ids = (carIds || []).filter(Boolean);
  const v = String(vin || "").trim().toUpperCase();
  const queries = [];
  if (ids.length) queries.push(supabase.from("shop_tickets").select("*").in("car_id", ids));
  if (v.length >= 11) queries.push(supabase.from("shop_tickets").select("*").filter("vehicle->>vin", "eq", v));
  const found = new Map();
  for (const r of await Promise.all(queries)) {
    if (r.error) throw r.error;
    for (const row of r.data || []) found.set(row.id, row);
  }
  return [...found.values()].map(ticketFromRow).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}
export async function deleteTicket(id) {
  const { error } = await supabase.from("shop_tickets").delete().eq("id", id);
  if (error) throw error;
}

const ledgerFromRow = (r) => ({
  id: r.id,
  kind: r.kind,
  date: r.entry_date,
  shop: r.shop,
  category: r.category || "",
  amount: n2(r.amount),
  method: r.method || "",
  vendor: r.vendor || "",
  note: r.note || "",
});
export async function fetchLedger() {
  const { data, error } = await supabase.from("shop_ledger").select("*").order("entry_date", { ascending: false });
  if (error) throw error;
  return (data || []).map(ledgerFromRow);
}
export async function addLedger(e) {
  const { data, error } = await supabase
    .from("shop_ledger")
    .insert({ kind: e.kind, entry_date: e.date, shop: e.shop, category: e.category, amount: e.amount, method: e.method, vendor: e.vendor, note: e.note })
    .select()
    .single();
  if (error) throw error;
  return ledgerFromRow(data);
}
export async function deleteLedger(id) {
  const { error } = await supabase.from("shop_ledger").delete().eq("id", id);
  if (error) throw error;
}

export async function fetchSettings() {
  const { data, error } = await supabase.from("shop_settings").select("data").eq("id", "main").maybeSingle();
  if (error) throw error;
  const d = data && data.data;
  if (d && Array.isArray(d.shops) && d.shops.length) {
    const OLD = { s1: ["Shop 1 · Rental", "Rented to tenant mechanic"], s2: ["Shop 2 · Shared Mechanic", "Shared with mechanic"], s3: ["Shop 3 · Heavy Duty", "Dealership-run"], s4: ["Shop 4 · Body Shop", "Dealership-run"] };
    // Earlier built-in names (Shop 1 … Shop 4) become the real shops; the unused body shop goes away.
    const PLACEHOLDER = /^Shop [1-4]( · (Rental|Shared Mechanic|Heavy Duty|Body Shop))?$/;
    const order = DEFAULT_SETTINGS.shops.map((x) => x.id);
    const shops = d.shops
      .filter((sh) => !(sh.id === "s4" && PLACEHOLDER.test(sh.name || "")))
      .map((sh) => {
        const def = DEFAULT_SETTINGS.shops.find((x) => x.id === sh.id);
        const old = OLD[sh.id];
        if (!def) return sh;
        if (PLACEHOLDER.test(sh.name || "")) return { ...sh, name: def.name, arrangement: def.arrangement };
        if (!old) return sh;
        return { ...sh, name: sh.name === old[0] ? def.name : sh.name, arrangement: sh.arrangement === old[1] ? def.arrangement : sh.arrangement };
      })
      .sort((a, b) => (order.indexOf(a.id) < 0 ? 99 : order.indexOf(a.id)) - (order.indexOf(b.id) < 0 ? 99 : order.indexOf(b.id)));
    return { laborRate: n2(d.laborRate) || DEFAULT_SETTINGS.laborRate, taxRate: d.taxRate == null ? DEFAULT_SETTINGS.taxRate : n2(d.taxRate), shops };
  }
  return DEFAULT_SETTINGS;
}
export async function saveSettings(s) {
  const { error } = await supabase.from("shop_settings").upsert({ id: "main", data: s });
  if (error) throw error;
}

// Real shop cost of one inventory car (used by the car and sale forms).
// All dealer tickets for one car: the ones linked to it, plus any entered with just
// its VIN that were never linked (so work done before the car was added still counts).
export async function fetchCarRecon(carId, vin) {
  const v = (vin || "").trim().toUpperCase();
  const queries = [];
  if (carId) queries.push(supabase.from("shop_tickets").select("*").eq("car_id", carId).eq("source", "dealer"));
  if (v.length >= 11) queries.push(supabase.from("shop_tickets").select("*").is("car_id", null).eq("source", "dealer").filter("vehicle->>vin", "eq", v));
  if (!queries.length) return null;
  const [settings, ...res] = await Promise.all([fetchSettings().catch(() => DEFAULT_SETTINGS), ...queries]);
  const byId = new Map();
  res.forEach((r) => {
    if (r.error) throw r.error;
    (r.data || []).forEach((row) => byId.set(row.id, row));
  });
  const list = [...byId.values()].map(ticketFromRow).sort((a, b) => String(a.num).localeCompare(String(b.num), undefined, { numeric: true }));
  const key = carId || "vin";
  return reconByCar(list.map((t) => ({ ...t, carId: key })), settings)[key] || null;
}

// Attach never-linked dealer tickets that carry this VIN to the car.
export async function linkTicketsToCar(carId, vin) {
  const v = (vin || "").trim().toUpperCase();
  if (!carId || v.length < 11) return;
  await supabase.from("shop_tickets").update({ car_id: carId }).is("car_id", null).eq("source", "dealer").filter("vehicle->>vin", "eq", v);
}
