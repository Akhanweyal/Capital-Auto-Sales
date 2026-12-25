import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import {
  configured,
  supabase,
  fetchPublicCars,
  fetchAllCars,
  insertCar,
  findCarByVin,
  fetchAllCarCosts,
  updateCar,
  deleteCar,
  uploadPhoto,
  removePhotos,
  addCarPhotos,
  removeCarPhoto,
  setCarPhotoOrder,
  createLead,
  fetchLeads,
  updateLead,
  deleteLead,
  fetchCarCost,
  upsertCarCost,
  fetchSales,
  createSale,
  updateSale,
  deleteSale,
  signIn,
  signOut,
  fetchMyProfile,
  fetchTeam,
  setTeamRole,
} from "./lib/db.js";
import { BLANK_SALE, calcVaTax, saleTotals, salesToCsv, todayLocal, num, SERVICE_CONTRACT_TAX_RATE } from "./lib/sales.js";
import { decodeVin, isValidVinFormat, isValidVin, extractVin } from "./lib/vin.js";
import { readVehicleDocument, imagesForAI, interpretAIReading } from "./lib/auctionDoc.js";
import { DOC_CATEGORIES, uploadDocument, fetchDocuments, signedDocUrl, deleteDocument, docPerms } from "./lib/documents.js";
import { VehicleSearch, vehicleMatches } from "./VehicleSearch.jsx";
import { track, markStaffDevice } from "./lib/stats.js";
import { useSiteStats, VisitorSummary, CarViews } from "./SiteStats.jsx";
import { logTestDrive, fetchTestDrives, fetchAllTestDrives, markReturned, OPERATOR_TYPES } from "./lib/testDrives.js";
import { buildVehicleRecords, recordsToCsv, RETENTION_YEARS, STATUS_TEXT } from "./lib/records.js";
import { loadDocumentPages, printStoredDocument } from "./lib/recordsPrint.js";
import { postText } from "./lib/social.js";
import Shop from "./Shop.jsx";
import { DealFields, PartnersReport } from "./Deals.jsx";
import { blankDeal, hasDeal, saleCarId, withCarMoney } from "./lib/deals.js";
import { fetchCarRecon, linkTicketsToCar, fetchTicketsForVehicle, ticketTotals, STATUS_LABEL } from "./lib/shop.js";

/* ============================================================
   YOUR BUSINESS DETAILS — edit this block and nothing else
   ============================================================ */
export const DEALER = {
  name: "Capital Auto Sales",
  // Full registered legal entity name — used on legal paperwork (buyer's
  // order, buyer's guide); the website/texts use the shorter trade name
  // above.
  legalName: "Capital Auto Sales LLC",
  phone: "804-372-4422",
  phoneHref: "+18043724422",
  // Landline — can't receive texts. Texts go to the cell below instead.
  cellPhone: "804-292-8414",
  cellPhoneHref: "+18042928414",
  address: "8607 Oakview Ave",
  city: "Henrico, VA 23228",
  hours: "Mon–Fri 9am – 5pm  ·  Sat 10am – 2pm  ·  Sun closed — call or ask about inventory",
  // The processing fee you charge on every sale, in dollars (0 = none).
  // Va. Code § 46.2-1581(8): when a price is advertised without this fee
  // included, the fee's amount has to be shown with it — so this prints
  // next to every price on the website and pre-fills each buyer's order.
  processingFee: 299,
  // Virginia dealer license number, printed on the buyer's order.
  licenseNo: "27858-1-I-0-60707",
  // Printed on the back of the Buyers Guide; leave "" if there isn't one.
  email: "",
};

/* ---------- helpers ---------- */
const money = (n) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(
    Number(n) || 0
  );
const moneyCents = (n) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(n) || 0);
const miles = (n) => new Intl.NumberFormat("en-US").format(Number(n) || 0);
function timeAgo(ts) {
  if (!ts) return "";
  const s = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return `${d}d ago`;
}
const title = (c) => `${c.year} ${c.make} ${c.model}${c.trim ? " " + c.trim : ""}`.trim();

// The link to post on social media. X and Facebook keep the preview (photo,
// title, price) they first saw for a link for days, so a link first shared
// before the photos were added keeps showing no picture. A version number
// that changes whenever the listing is edited makes the edited listing a new
// link to them, and a fresh preview. The page itself ignores it.
const shareLink = (c) => `${window.location.origin}/car/${c.id}?v=${c.updatedAt || c.createdAt || 1}`;

// Renders children into a dedicated node appended directly to <body>,
// completely outside #root. Printable documents (buyer's order, buyer's
// guide, lot tag) all use this: the old approach hid the rest of the page
// with visibility:hidden, which keeps hidden elements' layout space intact
// and was paginating print output across several mostly-blank pages. With
// the content genuinely outside #root, @media print can just hide #root
// wholesale and show this instead — no leftover phantom space.
export function PrintPortal({ children }) {
  const elRef = useRef(null);
  if (!elRef.current) {
    elRef.current = document.createElement("div");
    elRef.current.className = "print-portal";
  }
  useEffect(() => {
    const el = elRef.current;
    document.body.appendChild(el);
    return () => {
      document.body.removeChild(el);
    };
  }, []);
  return createPortal(children, elRef.current);
}

// Which printable document is showing, if any. Clears itself once the print
// dialog closes, so picking the same document a second time prints again.
export function usePrintDoc() {
  const [printDoc, setPrintDoc] = useState(null);
  useEffect(() => {
    if (!printDoc) return;
    const done = () => setPrintDoc(null);
    window.addEventListener("afterprint", done);
    const t = setTimeout(() => window.print(), 300);
    return () => {
      clearTimeout(t);
      window.removeEventListener("afterprint", done);
    };
  }, [printDoc]);
  return [printDoc, setPrintDoc];
}

function PriceNote() {
  return (
    <p className="price-note">
      Price excludes tax, title and tags
      {DEALER.processingFee > 0 ? ` and a ${money(DEALER.processingFee)} dealer processing fee` : ""}.
    </p>
  );
}

function setPath(obj, path, value) {
  const [head, ...rest] = path.split(".");
  if (!rest.length) return { ...obj, [head]: value };
  return { ...obj, [head]: setPath(obj[head] || {}, rest.join("."), value) };
}

function loadImage(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = rej;
      img.src = r.result;
    };
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}
async function shrink(file, maxDim = 1600, quality = 0.78) {
  const img = await loadImage(file);
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, "image/jpeg", quality));
}

/* ---------- routing (no library needed) ---------- */
function useRoute() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((to) => {
    window.history.pushState({}, "", to);
    setPath(to);
    window.scrollTo({ top: 0 });
  }, []);
  return [path, go];
}

/* ---------- brand marks ---------- */
function Badge({ size = 44 }) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" style={{ display: "block" }}>
      <circle cx="50" cy="50" r="48" fill="var(--gold)" />
      <circle cx="50" cy="50" r="44.5" fill="var(--navy-700)" />
      <circle cx="50" cy="50" r="41" fill="none" stroke="var(--gold)" strokeWidth="0.7" opacity="0.85" />
      <g fill="var(--gold)">
        <path d="M39 46h4.5l3.5-7.5h13L64 46h4.5a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H39a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3z" />
        <rect x="27" y="45" width="7" height="1.6" rx="0.8" />
        <rect x="25" y="50" width="9" height="1.6" rx="0.8" />
        <rect x="28" y="55" width="7" height="1.6" rx="0.8" />
      </g>
      <circle cx="45" cy="57" r="4.6" fill="var(--gold)" />
      <circle cx="45" cy="57" r="1.6" fill="var(--navy-700)" />
      <circle cx="63" cy="57" r="4.6" fill="var(--gold)" />
      <circle cx="63" cy="57" r="1.6" fill="var(--navy-700)" />
      <rect x="30" y="68" width="40" height="0.9" fill="var(--gold)" opacity="0.8" />
      <text x="50" y="79" textAnchor="middle" fill="#fff" style={{ font: "700 12px var(--display)", letterSpacing: "0.5px" }}>
        CAS
      </text>
    </svg>
  );
}

function CarGhost() {
  return (
    <div className="ghost">
      <svg viewBox="0 0 120 60" width="96" aria-hidden="true">
        <g fill="var(--gold)" opacity="0.5">
          <path d="M28 34h6l5-11h20l5 11h6a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H28a4 4 0 0 1-4-4v-6a4 4 0 0 1 4-4z" />
          <circle cx="38" cy="48" r="6" />
          <circle cx="72" cy="48" r="6" />
        </g>
      </svg>
      <span>Photo coming soon</span>
    </div>
  );
}

function Rule() {
  return (
    <div className="rule">
      <span className="rule-line" />
      <span className="rule-dot" />
      <span className="rule-line" />
    </div>
  );
}

/* ============================================================
   APP
   ============================================================ */
export default function App() {
  const [path, go] = useRoute();
  const [cars, setCars] = useState([]);
  const [ready, setReady] = useState(false);
  const [toast, setToast] = useState(null);
  const timer = useRef(null);

  const say = useCallback((msg) => {
    setToast(msg);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 2800);
  }, []);

  const isAdmin = path.startsWith("/admin");

  useEffect(() => {
    if (isAdmin || !configured) {
      setReady(true);
      return;
    }
    let live = true;
    fetchPublicCars()
      .then((list) => live && setCars(list))
      .catch(() => live && say("Couldn't load inventory. Refresh the page."))
      .finally(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [isAdmin, say]);

  // Visitor counts: one for the site, one per car looked at, and taps on call / text links.
  const viewedId = !isAdmin && path.startsWith("/car/") ? path.slice(5) : null;
  const viewedCar = viewedId && cars.some((c) => c.id === viewedId) ? viewedId : null;
  useEffect(() => {
    if (!isAdmin) track("site");
  }, [isAdmin]);
  useEffect(() => {
    if (viewedCar) track("car", viewedCar);
  }, [viewedCar]);
  useEffect(() => {
    if (isAdmin) return;
    const onClick = (e) => {
      const a = e.target.closest && e.target.closest('a[href^="tel:"], a[href^="sms:"]');
      if (a) track(a.getAttribute("href").startsWith("tel:") ? "call" : "text", viewedCar);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [isAdmin, viewedCar]);

  if (!configured) return <NotConfigured />;

  if (isAdmin) return <Admin go={go} say={say} />;

  const carId = path.startsWith("/car/") ? path.slice(5) : null;

  return (
    <div className="app">
      <SiteHeader go={go} />
      {carId ? (
        <CarPage car={cars.find((c) => c.id === carId)} ready={ready} go={go} />
      ) : (
        <Home cars={cars} ready={ready} open={(id) => go(`/car/${id}`)} />
      )}
      <SiteFooter go={go} />
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function NotConfigured() {
  return (
    <div className="gate">
      <div className="gate-card">
        <Badge size={64} />
        <h2>Almost there</h2>
        <p>
          This site needs its database keys. Add <code>VITE_SUPABASE_URL</code> and{" "}
          <code>VITE_SUPABASE_ANON_KEY</code> in your hosting settings, then redeploy. Setup steps are in
          the README.
        </p>
      </div>
    </div>
  );
}

/* ---------- public chrome ---------- */
function SiteHeader({ go }) {
  return (
    <header className="topbar">
      <div className="wrap topbar-in">
        <button className="brand" onClick={() => go("/")}>
          <Badge size={46} />
          <span className="brand-txt">
            <strong>CAPITAL</strong>
            <em>AUTO SALES</em>
          </span>
        </button>
        <div className="topbar-right">
          <span className="topbar-addr">
            {DEALER.address} · {DEALER.city}
          </span>
          <a className="btn btn-gold" href={`tel:${DEALER.phoneHref}`}>
            Call {DEALER.phone}
          </a>
        </div>
      </div>
    </header>
  );
}

function SiteFooter({ go }) {
  const mapsUrl =
    "https://maps.google.com/?q=" + encodeURIComponent(DEALER.address + ", " + DEALER.city);

  return (
    <footer className="foot">
      <div className="wrap foot-in">
        <div>
          <Badge size={54} />
          <p className="foot-name">{DEALER.name}</p>
          <p className="micro gold">PRE-OWNED · FINANCE · TRADE-INS</p>
        </div>
        <div>
          <p className="micro">Visit</p>
          <p>{DEALER.address}</p>
          <p>{DEALER.city}</p>
          <p>
            <a className="linkish" href={mapsUrl} target="_blank" rel="noreferrer">
              Get directions →
            </a>
          </p>
          <p className="foot-hours">{DEALER.hours}</p>
        </div>
        <div>
          <p className="micro">Talk to us</p>
          <a className="foot-phone" href={`tel:${DEALER.phoneHref}`}>
            {DEALER.phone}
          </a>
          <p>
            <a href={`sms:${DEALER.cellPhoneHref}`}>Text {DEALER.cellPhone}</a>
          </p>
        </div>
      </div>
      <div className="wrap foot-btm">
        <span>
          © {new Date().getFullYear()} {DEALER.name}. All rights reserved. Website owned by Ajmal Weyal.
        </span>
        <button className="linkish" onClick={() => go("/admin")}>
          Dealer sign in
        </button>
      </div>
    </footer>
  );
}

/* ---------- home ---------- */
const SOLD_DAYS = 3;
const EMPTY_FILTERS = { q: "", make: "", year: "", min: "", max: "", sort: "new" };

function Home({ cars: allCars, ready, open }) {
  // A sold car stays on the public list, tagged SOLD, for SOLD_DAYS days, then comes off
  // (its own link still opens, marked "No longer available").
  const cars = useMemo(() => {
    const now = Date.now();
    return allCars.filter((c) => !c.sold || (c.soldAt && now - c.soldAt < SOLD_DAYS * 86400000));
  }, [allCars]);
  const [f, setF] = useState(EMPTY_FILTERS);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const makes = useMemo(() => Array.from(new Set(cars.map((c) => c.make).filter(Boolean))).sort(), [cars]);
  const years = useMemo(
    () => Array.from(new Set(cars.map((c) => c.year).filter(Boolean))).sort((a, b) => b - a),
    [cars]
  );

  const list = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    let out = cars.filter((c) => {
      if (q) {
        const hay = `${c.year} ${c.make} ${c.model} ${c.trim} ${c.description} ${c.vin}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (f.make && c.make !== f.make) return false;
      if (f.year && String(c.year) !== String(f.year)) return false;
      if (f.min && c.price < Number(f.min)) return false;
      if (f.max && c.price > Number(f.max)) return false;
      return true;
    });
    const by = {
      new: (a, b) => b.createdAt - a.createdAt,
      priceUp: (a, b) => a.price - b.price,
      priceDown: (a, b) => b.price - a.price,
      milesUp: (a, b) => a.mileage - b.mileage,
      yearDown: (a, b) => b.year - a.year,
    };
    out = out.slice().sort(by[f.sort] || by.new);
    return out.sort(
      (a, b) => Number(!!a.sold) - Number(!!b.sold) || (b.featured ? 1 : 0) - (a.featured ? 1 : 0)
    );
  }, [cars, f]);

  const dirty = JSON.stringify(f) !== JSON.stringify(EMPTY_FILTERS);

  return (
    <main>
      <section className="hero">
        <div className="wrap hero-in">
          <p className="micro gold spaced">· PRE-OWNED · FINANCE · TRADE-INS ·</p>
          <h1>
            Every car on the lot,
            <br />
            with the price up front.
          </h1>
          <p className="hero-sub">
            Browse what's here right now. See something you like — call {DEALER.phone} or text{" "}
            {DEALER.cellPhone} and we'll have the keys ready when you pull in.
          </p>
        </div>
        <div className="wrap">
          <div className="filterbar">
            <div className="fb-search">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
                <path d="M16.5 16.5 21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
              <input value={f.q} onChange={set("q")} placeholder="Search Honda, truck, 2018…" aria-label="Search inventory" />
            </div>
            <select value={f.make} onChange={set("make")} aria-label="Make">
              <option value="">Any make</option>
              {makes.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <select value={f.year} onChange={set("year")} aria-label="Year">
              <option value="">Any year</option>
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
            <div className="fb-price">
              <input value={f.min} onChange={set("min")} inputMode="numeric" placeholder="Min $" aria-label="Minimum price" />
              <span>–</span>
              <input value={f.max} onChange={set("max")} inputMode="numeric" placeholder="Max $" aria-label="Maximum price" />
            </div>
            <select value={f.sort} onChange={set("sort")} aria-label="Sort by">
              <option value="new">Newest first</option>
              <option value="priceUp">Price: low to high</option>
              <option value="priceDown">Price: high to low</option>
              <option value="milesUp">Lowest miles</option>
              <option value="yearDown">Newest year</option>
            </select>
          </div>
        </div>
      </section>

      <section className="wrap inv">
        <div className="inv-head">
          <h2>
            {list.filter((c) => !c.sold).length} {list.filter((c) => !c.sold).length === 1 ? "car" : "cars"} available
          </h2>
          {dirty && (
            <button className="linkish" onClick={() => setF(EMPTY_FILTERS)}>
              Clear filters
            </button>
          )}
        </div>

        {!ready ? (
          <div className="grid">
            {[0, 1, 2].map((i) => (
              <div key={i} className="card skeleton" />
            ))}
          </div>
        ) : list.length === 0 ? (
          <div className="empty">
            <Badge size={64} />
            <h3>{cars.length ? "Nothing matches that search" : "Inventory is being updated"}</h3>
            <p>
              {cars.length
                ? "Try widening the price range or clearing the filters."
                : `New arrivals go up as soon as they're ready. Call ${DEALER.phone} and we'll tell you what's coming in this week.`}
            </p>
            {cars.length ? (
              <button className="btn btn-navy" onClick={() => setF(EMPTY_FILTERS)}>
                Clear filters
              </button>
            ) : (
              <a className="btn btn-navy" href={`tel:${DEALER.phoneHref}`}>
                Call {DEALER.phone}
              </a>
            )}
          </div>
        ) : (
          <div className="grid">
            {list.map((c) => (
              <CarCard key={c.id} car={c} onClick={() => open(c.id)} />
            ))}
          </div>
        )}
        {ready && list.length > 0 && <PriceNote />}
      </section>

      <section className="band">
        <div className="wrap band-in">
          <div>
            <p className="micro gold">Trade-ins welcome</p>
            <h3>Bring your car in and we'll price it while you look around.</h3>
          </div>
          <div className="band-cta">
            <a className="btn btn-gold" href={`tel:${DEALER.phoneHref}`}>
              Call {DEALER.phone}
            </a>
            <a className="btn btn-ghost" href={`sms:${DEALER.cellPhoneHref}`}>
              Send a text
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}

const isDrop = (car) => !car.sold && car.wasPrice > car.price && car.price > 0;
const isHike = (car) => !car.sold && car.wasPrice > 0 && car.wasPrice < car.price;
const priceChanged = (car) => isDrop(car) || isHike(car);
function PriceLine({ car, big }) {
  return (
    <>
      <p className={"price" + (big ? " big" : "")}>
        {money(car.price)}
        {priceChanged(car) && <s className="was-price">{money(car.wasPrice)}</s>}
      </p>
      {isDrop(car) && <p className="drop-note">Price drop — save {money(car.wasPrice - car.price)}</p>}
      {isHike(car) && <p className="drop-note hike-note">Price increased by {money(car.price - car.wasPrice)}</p>}
    </>
  );
}

function CarCard({ car, onClick }) {
  return (
    <article className={"card" + (car.sold ? " is-sold" : "") + (car.featured ? " is-feat" : "")}>
      <a
        className="card-hit"
        href={`/car/${car.id}`}
        onClick={(e) => {
          e.preventDefault();
          onClick();
        }}
        aria-label={`View ${title(car)}`}
      >
        <div className="card-img">
          {car.cover ? <img src={car.cover} alt={title(car)} loading="lazy" /> : <CarGhost />}
                    {car.sold && <span className="tag tag-sold">Sold</span>}
          {!car.sold && car.pending && <span className="tag tag-pending">Sale pending</span>}
          {!car.sold && !car.pending && isDrop(car) && <span className="tag tag-drop">Price drop</span>}
          {!car.sold && !car.pending && isHike(car) && <span className="tag tag-hike">Price increased</span>}
          {!car.sold && !car.pending && !priceChanged(car) && car.featured && <span className="tag tag-feat">Featured</span>}
        </div>
        <div className="card-body">
          <h3>{title(car)}</h3>
          <PriceLine car={car} />
          <div className="plate">
            <span>
              <em>Miles</em>
              {miles(car.mileage)}
            </span>
            <span>
              <em>Year</em>
              {car.year}
            </span>
            <span>
              <em>Condition</em>
              {car.condition}
            </span>
          </div>
        </div>
      </a>
    </article>
  );
}

/* ---------- car detail ---------- */
function CarPage({ car, ready, go }) {
  const [i, setI] = useState(0);

  useEffect(() => {
    if (car) document.title = `${title(car)} — ${DEALER.name}`;
    return () => {
      document.title = `${DEALER.name} — Quality Pre-Owned Cars in Richmond, VA`;
    };
  }, [car]);

  if (!car && !ready)
    return (
      <main className="wrap empty">
        <div className="card skeleton" style={{ width: "100%", maxWidth: 480 }} />
      </main>
    );

  if (!car)
    return (
      <main className="wrap empty">
        <h3>That listing is no longer available</h3>
        <button className="btn btn-navy" onClick={() => go("/")}>
          Back to inventory
        </button>
      </main>
    );

  const shots = car.photos.length ? car.photos.map((p) => p.url) : car.cover ? [car.cover] : [];

  return (
    <main className="detail">
      <div className="wrap">
        <button className="linkish back" onClick={() => go("/")}>
          ← All inventory
        </button>
      </div>
      <div className="wrap detail-grid">
        <div>
          <div className="stage">
            {shots.length ? <img src={shots[Math.min(i, shots.length - 1)]} alt={title(car)} /> : <CarGhost />}
            {car.sold && <span className="tag tag-sold big">Sold</span>}
            {shots.length > 1 && (
              <>
                <button className="nav prev" onClick={() => setI((i - 1 + shots.length) % shots.length)} aria-label="Previous photo">
                  ‹
                </button>
                <button className="nav next" onClick={() => setI((i + 1) % shots.length)} aria-label="Next photo">
                  ›
                </button>
              </>
            )}
          </div>
          {shots.length > 1 && (
            <div className="thumbs">
              {shots.map((s, n) => (
                <button key={n} className={n === i ? "on" : ""} onClick={() => setI(n)} aria-label={`Photo ${n + 1}`}>
                  <img src={s} alt="" />
                </button>
              ))}
            </div>
          )}

          <div className="desc">
            <p className="micro gold">About this vehicle</p>
            <p>{car.description || "Call or text us for full details on this used vehicle."}</p>
            {car.vin && (
              <p className="vin">
                <em>VIN</em> {car.vin}
              </p>
            )}
            <p className="vin">
              <em>Warranty</em> {WARRANTY_TYPES.find((w) => w.value === car.warrantyType)?.label || "AS IS — no dealer warranty"}
            </p>
          </div>
        </div>

        <aside className="panel">
          <p className="micro gold">{car.sold ? "No longer available" : "Available now"}</p>
          <h1>{title(car)}</h1>
          <PriceLine car={car} big />
          <PriceNote />
          <Rule />
          <dl className="specs">
            <div>
              <dt>Mileage</dt>
              <dd>{miles(car.mileage)} mi</dd>
            </div>
            <div>
              <dt>Year</dt>
              <dd>{car.year}</dd>
            </div>
            <div>
              <dt>Make</dt>
              <dd>{car.make}</dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd>
                {car.model}
                {car.trim ? ` ${car.trim}` : ""}
              </dd>
            </div>
            {car.color && (
              <div>
                <dt>Color</dt>
                <dd>{car.color}</dd>
              </div>
            )}
            <div>
              <dt>Condition</dt>
              <dd>{car.condition}</dd>
            </div>
          </dl>
          <div className="panel-cta">
            <a className="btn btn-gold wide" href={`tel:${DEALER.phoneHref}`}>
              Call {DEALER.phone}
            </a>
            <a
              className="btn btn-navy wide"
              href={`sms:${DEALER.cellPhoneHref}?&body=${encodeURIComponent(
                `Hi, I'm interested in the ${title(car)} listed for ${money(car.price)}.`
              )}`}
            >
              Text about this car
            </a>
          </div>
          <ShareButtons car={car} />
          <LeadForm car={car} />
          <p className="panel-addr">
            {DEALER.address} · {DEALER.city}
            <br />
            <span className="foot-hours">{DEALER.hours}</span>
          </p>
        </aside>
      </div>

      <div className="stickybar">
        <div>
          <strong>{money(car.price)}</strong>
          <span>{title(car)}</span>
        </div>
        <a className="btn btn-gold" href={`tel:${DEALER.phoneHref}`}>
          Call
        </a>
        <a className="btn btn-ghost" href={`sms:${DEALER.cellPhoneHref}`}>
          Text
        </a>
      </div>
    </main>
  );
}

/* ---------- Share this listing — opens each platform's own share dialog;
   nothing posts on its own, no credentials involved. The /car/:id route
   already serves real OG/Twitter meta tags server-side (see api/car.js),
   so the shared link renders a proper preview card with photo/price/title. */
function ShareButtons({ car }) {
  const [copied, setCopied] = useState(false);
  const url = shareLink(car);
  const text = `${title(car)} — ${money(car.price)} at ${DEALER.name}`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      // Clipboard API can be unavailable (permissions, insecure context) —
      // low-stakes convenience feature, fine to just no-op.
    }
  };

  const nativeShare = async () => {
    try {
      await navigator.share({ title: text, url });
    } catch (e) {
      // User cancelled, or the API isn't available — no-op either way.
    }
  };

  return (
    <div className="share-row">
      <span className="micro">Share this car</span>
      <div className="share-btns">
        <a
          className="mini"
          href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`}
          target="_blank"
          rel="noreferrer"
        >
          Facebook
        </a>
        <a
          className="mini"
          href={`https://twitter.com/intent/tweet?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`}
          target="_blank"
          rel="noreferrer"
        >
          X
        </a>
        {navigator.share && (
          <button type="button" className="mini" onClick={nativeShare}>
            More…
          </button>
        )}
        <button type="button" className="mini" onClick={copyLink}>
          {copied ? "Copied!" : "Copy link"}
        </button>
      </div>
    </div>
  );
}

function LeadForm({ car }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // Hidden from people; form-filling bots fill it in, and those get dropped.
  const [website, setWebsite] = useState("");

  const submit = async () => {
    if (!name.trim() || phone.replace(/\D/g, "").length < 7) {
      setErr("Add your name and a phone number we can reach you at.");
      return;
    }
    if (website) {
      setSent(true);
      return;
    }
    setErr("");
    setBusy(true);
    try {
      await createLead({
        name: name.trim().slice(0, 80),
        phone: phone.trim().slice(0, 30),
        note: note.trim().slice(0, 500),
        carId: car.id,
        carLabel: title(car),
        price: car.price,
      });
      setSent(true);
    } catch (e) {
      setErr(`That didn't send. Call ${DEALER.phone} or text ${DEALER.cellPhone} instead.`);
    }
    setBusy(false);
  };

  if (sent)
    return (
      <div className="lead done">
        <p className="micro gold">Request sent</p>
        <p>
          Thanks {name.split(" ")[0]} — we'll call you about the {car.year} {car.make} shortly. In a hurry?
          Call {DEALER.phone}.
        </p>
      </div>
    );

  return (
    <div className="lead">
      <p className="micro gold">Or have us call you</p>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Your name"
        aria-label="Your name"
        autoComplete="name"
        maxLength={80}
      />
      <input
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        placeholder="Phone number"
        type="tel"
        aria-label="Your phone number"
        autoComplete="tel"
        maxLength={30}
      />
      <input
        className="lead-trap"
        value={website}
        onChange={(e) => setWebsite(e.target.value)}
        name="website"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
      />
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={2}
        maxLength={500}
        placeholder="Best time to reach you (optional)"
        aria-label="Note"
      />
      {err && <p className="err">{err}</p>}
      <button className="btn btn-navy wide" disabled={busy} onClick={submit}>
        {busy ? "Sending…" : "Request info"}
      </button>
    </div>
  );
}

/* ============================================================
   ADMIN
   ============================================================ */
function Admin({ go, say }) {
  const [session, setSession] = useState(undefined); // undefined = still checking
  const [profile, setProfile] = useState(null);
  const [profileReady, setProfileReady] = useState(false);
  docPerms.canDelete = !!profile && profile.role === "admin";
  useEffect(() => {
    if (session) markStaffDevice();
  }, [session]);
  const [cars, setCars] = useState([]);
  const [leads, setLeads] = useState([]);
  const [sales, setSales] = useState([]);
  const [tab, setTab] = useState("inventory");
  const [editing, setEditing] = useState(null);
  const [editingSale, setEditingSale] = useState(null); // null | {} | {car} | {sale}
  const [toast, setToast] = useState(null);
  const timer = useRef(null);

  const notify = useCallback((m) => {
    setToast(m);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 7000);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  const reload = useCallback(async () => {
    try {
      const [c, l, s] = await Promise.all([fetchAllCars(), fetchLeads(), fetchSales()]);
      setCars(c);
      setLeads(l);
      setSales(s);
    } catch (e) {
      notify("Couldn't load your inventory. Check your connection.");
    }
    try {
      setProfile(await fetchMyProfile());
    } catch (e) {
      // Not fatal — the Team tab just won't show if this fails.
    }
    setProfileReady(true);
  }, [notify]);

  useEffect(() => {
    if (session) reload();
  }, [session, reload]);

  // Cost, expenses and ownership of the cars that have been sold, for the Sales and
  // Partners screens (and vehicle files). Looked up again whenever those are opened.
  const [carMoney, setCarMoney] = useState({});
  useEffect(() => {
    if (!session || editing || editingSale || !["sales", "partners", "files"].includes(tab)) return;
    let live = true;
    (async () => {
      const costs = await fetchAllCarCosts();
      const out = {};
      for (const s of sales) {
        const id = saleCarId(s, cars);
        if (!id || out[id]) continue;
        let shop = [];
        if (!num(s.car_cost)) {
          const g = await fetchCarRecon(id, s.vehicle && s.vehicle.vin).catch(() => null);
          if (g && g.cost > 0) shop = shopLines(g);
        }
        out[id] = { ...(costs[id] || { cost: 0, expenses: [], deal: null }), shop };
      }
      if (live) setCarMoney(out);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [session, tab, editing, editingSale, sales, cars]);
  const salesFull = useMemo(() => sales.map((s) => withCarMoney(s, carMoney[saleCarId(s, cars)])), [sales, cars, carMoney]);

  // Kept in a ref (not an effect dependency) so a reload() — itself
  // triggered by this same subscription — doesn't tear down and resubscribe
  // the realtime channel every time new profile data comes back.
  const profileRef = useRef(profile);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  // Live updates ride on Supabase Realtime, which can be switched off or drop
  // on a phone that was asleep. So also refresh when the app is brought back
  // to the front, and every 30 seconds while it is open — a draft started on
  // another device always shows up.
  useEffect(() => {
    if (!session) return;
    const refresh = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    const timer = setInterval(refresh, 30000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      clearInterval(timer);
    };
  }, [session, reload]);

  useEffect(() => {
    if (!session) return;
    let debounceTimer = null;
    const onChange = (table) => (payload) => {
      const actor = payload.new && payload.new.updated_by;
      const mine = profileRef.current && actor && actor === profileRef.current.email;
      if (actor && !mine) {
        notify(`${actor} updated ${table === "cars" ? "a vehicle" : "a sale"} — refreshing…`);
      }
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(reload, 400);
    };
    const channel = supabase
      .channel("admin-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "cars" }, onChange("cars"))
      .on("postgres_changes", { event: "*", schema: "public", table: "sales" }, onChange("sales"))
      .subscribe();
    return () => {
      clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [session, notify, reload]);

  if (session === undefined) return <div className="gate" />;
  if (!session) return <SignIn go={go} />;
  // Wait to learn the role, so a mechanic never glimpses the full dashboard.
  if (!profileReady) return <div className="gate" />;

  // A mechanic's login: repair tickets only.
  if (profile && profile.role === "mechanic") {
    return (
      <div className="admin">
        <header className="adbar">
          <div className="wrap adbar-in">
            <div className="brand">
              <Badge size={40} />
              <span className="brand-txt">
                <strong>SHOP</strong>
                <em>WORK TICKETS</em>
              </span>
            </div>
            <div className="adbar-right">
              <button className="btn btn-ghost" onClick={() => signOut()}>
                Sign out
              </button>
            </div>
          </div>
        </header>
        <main className="wrap adbody">
          <Shop cars={cars} notify={notify} isAdmin={false} mechanic />
        </main>
        {toast && <div className="toast">{toast}</div>}
      </div>
    );
  }

  // A lister's login: can add new cars (saved as drafts) and look at the list — nothing else.
  if (profile && profile.role === "lister") {
    return (
      <div className="admin">
        <header className="adbar">
          <div className="wrap adbar-in">
            <div className="brand">
              <Badge size={40} />
              <span className="brand-txt">
                <strong>ADD</strong>
                <em>A CAR</em>
              </span>
            </div>
            <div className="adbar-right">
              {!editing && (
                <button className="btn btn-gold" onClick={() => setEditing("new")}>
                  + Add a car
                </button>
              )}
              <button className="btn btn-ghost" onClick={() => signOut()}>
                Sign out
              </button>
            </div>
          </div>
        </header>
        <main className="wrap adbody">
          {editing ? (
            <CarForm
              car={null}
              cars={cars}
              adder
              onCancel={() => setEditing(null)}
              onSaved={(saved) => {
                setCars((cs) => (cs.some((c) => c.id === saved.id) ? cs : [saved, ...cs]));
                setEditing(null);
                notify("Car saved as a draft. The owner will review it and publish it.");
              }}
              notify={notify}
            />
          ) : (
            <>
              <p className="scan-hint">
                You can add new cars here. They are saved as drafts for the owner to review and publish. Once saved, a car can only be changed by the owner.
              </p>
              <ul className="docs-list">
                {cars.map((c) => (
                  <li key={c.id}>
                    <span className={"doc-tag " + (c.sold ? "doc-sale" : "doc-other")}>{c.sold ? "sold" : c.published ? "live" : "draft"}</span>
                    <span className="doc-name">{title(c)}{c.vin ? " · " + c.vin : ""}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </main>
        {toast && <div className="toast">{toast}</div>}
      </div>
    );
  }

  const newLeads = leads.filter((l) => !l.handled).length;

  // An open car or sale form covers the tabs' content, so leaving it has to
  // close it — after asking, since anything unsaved goes with it.
  const leaveForm = () => {
    if (!editing && !editingSale) return true;
    if (!window.confirm("Leave this form? Anything you haven't saved will be lost.")) return false;
    setEditing(null);
    setEditingSale(null);
    return true;
  };
  const openTab = (t) => {
    if (leaveForm()) setTab(t);
  };

  const patch = async (car, changes) => {
    try {
      const saved = await updateCar(car.id, changes);
      setCars((cs) => cs.map((c) => (c.id === car.id ? saved : c)));
    } catch (e) {
      notify("That change didn't save. Try again.");
    }
  };

  const remove = async (car) => {
    // A sold car, or one with a sale on file, is a record Virginia has dealers keep for
    // five years (Va. Code § 46.2-1529) — it stays, and shows in Vehicle files.
    if (car.sold || sales.some((x) => x.car_id === car.id)) {
      notify("This car has a sale on file, and Virginia has dealers keep sales records for 5 years — it can't be deleted. It stays in Vehicle files.");
      return;
    }
    if (
      !window.confirm(
        `Delete the ${title(car)}? This removes the listing and its photos. Documents already filed for it are kept, under its VIN, in Vehicle files.`
      )
    )
      return;
    try {
      await deleteCar(car);
      setCars((cs) => cs.filter((c) => c.id !== car.id));
      notify("Listing deleted.");
    } catch (e) {
      console.error("delete car failed", e);
      notify("Couldn't delete that listing" + (e && (e.message || e.details) ? " — " + (e.message || e.details) : "."));
    }
  };

  return (
    <div className="admin">
      <header className="adbar">
        <div className="wrap adbar-in">
          <div className="brand">
            <Badge size={40} />
            <span className="brand-txt">
              <strong>DEALER</strong>
              <em>DASHBOARD</em>
            </span>
          </div>
          <div className="adbar-right">
            <button className="btn btn-ghost" onClick={() => go("/")}>
              View website
            </button>
            <button className="btn btn-ghost" onClick={() => signOut()}>
              Sign out
            </button>
            <button
              className="btn btn-gold"
              onClick={() => {
                if (!leaveForm()) return;
                setEditing("new");
                setTab("inventory");
              }}
            >
              + Add a car
            </button>
          </div>
        </div>
        <div className="wrap tabs">
          <button className={tab === "inventory" ? "on" : ""} onClick={() => openTab("inventory")}>
            Inventory <span className="count">{cars.length}</span>
          </button>
          <button className={tab === "leads" ? "on" : ""} onClick={() => openTab("leads")}>
            Customer requests {newLeads > 0 && <span className="count hot">{newLeads}</span>}
          </button>
          <button className={tab === "sales" ? "on" : ""} onClick={() => openTab("sales")}>
            Sales <span className="count">{sales.length}</span>
          </button>
          <button className={tab === "documents" ? "on" : ""} onClick={() => openTab("documents")}>
            Documents
          </button>
          <button className={tab === "files" ? "on" : ""} onClick={() => openTab("files")}>
            Vehicle files
          </button>
          <button className={tab === "shop" ? "on" : ""} onClick={() => openTab("shop")}>
            Repair shops
          </button>
          <button className={tab === "partners" ? "on" : ""} onClick={() => openTab("partners")}>
            Partners
          </button>
          {profile && profile.role === "admin" && (
            <button className={tab === "team" ? "on" : ""} onClick={() => openTab("team")}>
              Team
            </button>
          )}
        </div>
      </header>

      <main className="wrap adbody">
        {editing && (
          <CarForm
            car={editing === "new" ? null : editing}
            cars={cars}
            onCancel={() => setEditing(null)}
            onSaved={(saved, isNew) => {
              // The live refresh can already have added a brand-new car by the
              // time the save finishes, so replace by id rather than prepend.
              setCars((cs) =>
                cs.some((c) => c.id === saved.id)
                  ? cs.map((c) => (c.id === saved.id ? saved : c))
                  : [saved, ...cs]
              );
              setEditing(null);
              notify(isNew ? (saved.published ? "Car published." : "Saved as a draft.") : "Changes saved.");
            }}
            notify={notify}
          />
        )}

        {editingSale && (
          <SaleForm
            initial={editingSale}
            cars={cars}
            onCancel={() => setEditingSale(null)}
            onSaved={(saved, wasFinalized) => {
              setSales((ss) => {
                const exists = ss.some((x) => x.id === saved.id);
                return exists ? ss.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...ss];
              });
              if (wasFinalized && saved.car_id) {
                setCars((cs) => cs.map((c) => (c.id === saved.car_id ? { ...c, sold: true } : c)));
              }
              setEditingSale(null);
              notify(wasFinalized ? "Sale finalized — car marked sold." : "Buyer's order saved.");
            }}
            notify={notify}
          />
        )}

        {!editing && !editingSale && tab === "inventory" && (
          <Inventory
            cars={cars}
            onEdit={setEditing}
            onAdd={() => setEditing("new")}
            onSell={(car) => {
              setEditingSale({ car });
              setTab("sales");
            }}
            patch={patch}
            remove={remove}
            notify={notify}
          />
        )}

        {!editing && !editingSale && tab === "leads" && (
          <Leads
            leads={leads}
            onToggle={async (l) => {
              try {
                await updateLead(l.id, { handled: !l.handled });
                setLeads((ls) => ls.map((x) => (x.id === l.id ? { ...x, handled: !x.handled } : x)));
              } catch (e) {
                notify("That change didn't save. Try again.");
              }
            }}
            onDelete={async (l) => {
              if (!window.confirm(`Delete the request from ${l.name}?`)) return;
              try {
                await deleteLead(l.id);
                setLeads((ls) => ls.filter((x) => x.id !== l.id));
              } catch (e) {
                notify("Couldn't delete that request.");
              }
            }}
          />
        )}

        {!editing && !editingSale && tab === "sales" && (
          <SalesList
            sales={salesFull}
            onNew={() => setEditingSale({})}
            onEdit={(sale) => setEditingSale({ sale })}
            onDelete={async (sale) => {
              if (sale.finalized) {
                notify("A finalized sale can't be deleted — Virginia has dealers keep sales records for 5 years. It stays in Vehicle files.");
                return;
              }
              if (!window.confirm("Delete this draft buyer's order? This does not un-sell the car.")) return;
              try {
                await deleteSale(sale.id);
                setSales((ss) => ss.filter((x) => x.id !== sale.id));
                notify("Buyer's order deleted.");
              } catch (e) {
                notify("Couldn't delete that record.");
              }
            }}
          />
        )}

        {!editing && !editingSale && tab === "documents" && <DocumentsAudit notify={notify} cars={cars} />}

        {!editing && !editingSale && tab === "files" && <VehicleFiles cars={cars} sales={salesFull} notify={notify} />}

        {!editing && !editingSale && tab === "shop" && <Shop cars={cars} notify={notify} isAdmin={!!profile && profile.role === "admin"} />}

        {!editing && !editingSale && tab === "partners" && (
          <PartnersReport
            sales={salesFull}
            onTogglePaid={async (sale, paid) => {
              const deal = { ...sale.buyer.deal, paid, paidDate: paid ? sale.buyer.deal.paidDate || new Date().toISOString().slice(0, 10) : "" };
              try {
                const saved = await updateSale(sale.id, { buyer: { ...sale.buyer, deal } });
                setSales((ss) => ss.map((x) => (x.id === sale.id ? saved : x)));
              } catch (e) {
                notify("That didn't save. Try again.");
              }
            }}
          />
        )}

        {!editing && !editingSale && tab === "team" && profile && profile.role === "admin" && (
          <TeamPanel notify={notify} myId={session.user.id} />
        )}
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function SignIn({ go }) {
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      await signIn(email.trim(), pw);
    } catch (e) {
      setErr("That email and password don't match an account.");
    }
    setBusy(false);
  };

  return (
    <div className="gate">
      <div className="gate-card">
        <Badge size={64} />
        <h2>Dealer sign in</h2>
        <p>Sign in to manage inventory.</p>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email"
          aria-label="Email"
          style={{ letterSpacing: "normal" }}
        />
        <input
          type="password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="Password"
          aria-label="Password"
        />
        {err && <p className="err">{err}</p>}
        <button className="btn btn-gold wide" disabled={busy} onClick={submit}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <button className="linkish" onClick={() => go("/")}>
          ← Back to the website
        </button>
      </div>
    </div>
  );
}

const INVENTORY_GROUPS = {
  live: { label: "On the website", test: (c) => c.published && !c.sold },
  drafts: { label: "Drafts", test: (c) => !c.published },
  sold: { label: "Sold", test: (c) => !!c.sold },
};

function Inventory({ cars, onEdit, onAdd, onSell, patch, remove, notify }) {
  const [show, setShow] = useState("all"); // all | live | drafts | sold
  const [q, setQ] = useState("");
  const count = (k) => cars.filter(INVENTORY_GROUPS[k].test).length;
  const inGroup = show === "all" ? cars : cars.filter(INVENTORY_GROUPS[show].test);
  const shown = inGroup.filter((c) => vehicleMatches(q, c.year, c.make, c.model, c.trim, c.color, c.vin));
  const toggle = (k) => setShow((cur) => (cur === k ? "all" : k));
  const { stats, missing: statsMissing } = useSiteStats();

  if (!cars.length)
    return (
      <div className="empty">
        <Badge size={64} />
        <h3>No cars listed yet</h3>
        <p>Add your first car — photos, price, miles. It takes about a minute.</p>
        <button className="btn btn-gold" onClick={onAdd}>
          + Add a car
        </button>
      </div>
    );

  return (
    <>
      <div className="stats">
        {Object.entries(INVENTORY_GROUPS).map(([k, g]) => (
          <button
            key={k}
            type="button"
            className={show === k ? "on" : ""}
            aria-pressed={show === k}
            onClick={() => toggle(k)}
          >
            <strong>{count(k)}</strong>
            <em>{g.label}</em>
          </button>
        ))}
      </div>

      {show !== "all" && (
        <p className="scan-hint" style={{ marginTop: -8, marginBottom: 14 }}>
          Showing {INVENTORY_GROUPS[show].label.toLowerCase()} only ({shown.length}).{" "}
          <button type="button" className="linkish" onClick={() => setShow("all")}>
            Show all {cars.length}
          </button>
        </p>
      )}

      <VisitorSummary stats={stats} missing={statsMissing} />

      <VehicleSearch value={q} onChange={setQ} shown={shown.length} total={inGroup.length} />

      <div className="rows">
        {shown.length === 0 && <p className="scan-hint">{q.trim() ? "No car matches that search." : "No cars in this group."}</p>}
        {shown.map((c) => (
          <div key={c.id} className={"row" + (c.sold ? " is-sold" : "")}>
            <div className="row-img">{c.cover ? <img src={c.cover} alt="" /> : <CarGhost />}</div>
            <div className="row-main">
              <h3>{title(c)}</h3>
              <p className="row-meta">
                {c.price ? money(c.price) : "No price yet"} · {miles(c.mileage)} mi · {c.condition}
                {c.vin ? ` · VIN ${c.vin}` : ""}
                {c.updatedBy &&
                  ` · ${c.updatedAt && c.createdAt && c.updatedAt - c.createdAt < 10000 ? "added" : "updated"} by ${c.updatedBy} ${timeAgo(c.updatedAt)}`}
              </p>
              {(c.published || (stats && stats.cars && stats.cars[c.id])) && <CarViews stats={stats} carId={c.id} />}
              <div className="chips">
                {c.sold ? (
                  <span className="chip chip-sold">Sold</span>
                ) : c.published ? (
                  <span className="chip chip-live">On the website</span>
                ) : (
                  <span className="chip">Draft</span>
                )}
                {c.featured && !c.sold && <span className="chip chip-feat">Featured</span>}
                {!c.sold && !c.published && c.stage !== "listed" && (
                  <span className="chip">{STAGES.find((st) => st.value === c.stage)?.label || c.stage}</span>
                )}
                {!c.sold && !c.safetyInspected && <span className="chip chip-warn">Not inspected</span>}
              </div>
            </div>
            <div className="row-acts">
              <button
                className="mini"
                onClick={() => {
                  if (
                    !c.published &&
                    !c.safetyInspected &&
                    !window.confirm(
                      "This car hasn't been marked as safety-inspected yet. Virginia law requires a safety " +
                        "inspection before retail sale (or a written disclosure to the buyer that it didn't " +
                        "pass). Publish anyway?"
                    )
                  ) {
                    return;
                  }
                  patch(c, { published: !c.published, stage: !c.published ? "listed" : c.stage });
                  notify(c.published ? "Taken off the website." : "Published to the website.");
                }}
              >
                {c.published ? "Unpublish" : "Publish"}
              </button>
              <button
                className="mini"
                onClick={() => {
                  patch(c, { sold: !c.sold, stage: !c.sold ? "sold" : c.stage === "sold" ? "listed" : c.stage });
                  notify(c.sold ? "Marked available again." : "Marked sold.");
                }}
              >
                {c.sold ? "Mark available" : "Mark sold"}
              </button>
                            <button
                className="mini"
                onClick={() => {
                  patch(c, { pending: !c.pending });
                  notify(c.pending ? "Back to available." : "Marked sale pending.");
                }}
              >
                {c.pending ? "Clear pending" : "Sale pending"}
              </button>
              {!c.sold && (
                <button className="mini" onClick={() => onSell(c)}>
                  Sell
                </button>
              )}
              {c.published && (
                <button
                  className="mini"
                  onClick={async () => {
                    const text = postText(c, DEALER, shareLink(c));
                    try {
                      await navigator.clipboard.writeText(text);
                      notify(
                        "Post text copied — paste it into Google, Facebook or Instagram." +
                          (c.cover ? "" : " This car has no photos yet.")
                      );
                    } catch (e) {
                      window.prompt("Copy this post text:", text);
                    }
                  }}
                >
                  Copy post
                </button>
              )}
              {c.published && (
                <button
                  className="mini"
                  onClick={async () => {
                    if (
                      !c.cover &&
                      !window.confirm(
                        "This car has no photos yet, so the post will have no picture — and X and Facebook " +
                          "remember a link's preview for days. Add photos first, or share anyway?"
                      )
                    ) {
                      return;
                    }
                    const url = shareLink(c);
                    if (navigator.share) {
                      navigator.share({ title: title(c), url }).catch(() => {});
                    } else {
                      window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`, "_blank", "noreferrer");
                    }
                  }}
                >
                  Share
                </button>
              )}
              <button className="mini" onClick={() => patch(c, { featured: !c.featured })}>
                {c.featured ? "Unfeature" : "Feature"}
              </button>
              <button className="mini" onClick={() => onEdit(c)}>
                Edit
              </button>
              <button className="mini danger" onClick={() => remove(c)}>
                Delete
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

const BLANK = {
  year: "",
  make: "",
  model: "",
  trim: "",
  color: "",
  price: "",
  wasPrice: "",
  mileage: "",
  condition: "Good",
  description: "",
  vin: "",
  featured: false,
  stage: "intake",
  safetyInspected: false,
  safetyInspectedDate: "",
  warrantyType: "as_is",
  warrantySystems: "",
  warrantyDuration: "",
  warrantyPctLabor: "",
  warrantyPctParts: "",
};

const STAGES = [
  { value: "intake", label: "Intake — just acquired" },
  { value: "recon", label: "Recon — not ready for sale" },
  { value: "ready", label: "Ready for sale" },
  { value: "listed", label: "Listed" },
  { value: "sold", label: "Sold" },
];

const WARRANTY_TYPES = [
  { value: "as_is", label: "AS IS — no dealer warranty" },
  { value: "dealer_full", label: "Dealer warranty — full" },
  { value: "dealer_limited", label: "Dealer warranty — limited" },
  { value: "implied_only", label: "Implied warranties only" },
];

/* ---------- repeatable {label, amount} rows — used for car expenses and buyer's-order line items ---------- */
function LineItems({ items, onChange, addLabel }) {
  const set = (i, key) => (e) => {
    const next = items.slice();
    next[i] = { ...next[i], [key]: e.target.value };
    onChange(next);
  };
  const add = () => onChange([...items, { label: "", amount: "" }]);
  const remove = (i) => onChange(items.filter((_, k) => k !== i));
  const total = items.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);

  return (
    <div className="lineitems">
      {items.map((it, i) => (
        <div className="lineitem" key={i}>
          <input value={it.label} onChange={set(i, "label")} placeholder="Description" />
          <input value={it.amount} onChange={set(i, "amount")} inputMode="decimal" placeholder="0.00" />
          <button type="button" onClick={() => remove(i)} aria-label="Remove line">
            ✕
          </button>
        </div>
      ))}
      <div className="lineitem-acts">
        <button type="button" className="linkish" onClick={add}>
          + {addLabel || "Add line"}
        </button>
        {items.length > 0 && <span className="lineitem-total">{money(total)}</span>}
      </div>
    </div>
  );
}

/* ---------- VIN barcode scanner (camera) ---------- */
function VinScanner({ onDetect, onClose }) {
  const videoRef = useRef(null);
  const controlsRef = useRef(null);
  const readerRef = useRef(null);
  const fileRef = useRef(null);
  const [err, setErr] = useState("");
  const [notVin, setNotVin] = useState("");
  const [busy, setBusy] = useState(false);
  const lastMisreadRef = useRef("");

  // Kept in refs (not effect deps) so a parent re-render while the modal is
  // open — e.g. the VIN-field's own onChange — can't tear down and restart
  // the live camera stream mid-scan.
  const onDetectRef = useRef(onDetect);
  onDetectRef.current = onDetect;
  const handleResultRef = useRef();
  handleResultRef.current = (text) => {
    const vin = extractVin(text);
    if (vin) {
      controlsRef.current && controlsRef.current.stop();
      onDetectRef.current(vin);
      return;
    }
    // Decoded *something*, just not a VIN — tell the user instead of staying
    // silent, but don't spam on repeated frames/attempts of the same miss.
    // Showing the raw scanned text (not just "it failed") is what lets us
    // tell a misread VIN apart from a barcode that was never the VIN at all.
    if (text && text !== lastMisreadRef.current) {
      lastMisreadRef.current = text;
      setNotVin(`Scanned "${text}" — that's not a valid VIN. Try the driver's door jamb sticker, title, or window sticker.`);
    } else if (!text) {
      setNotVin("Couldn't find a barcode in that photo. Try a closer, sharper, glare-free shot.");
    }
  };

  useEffect(() => {
    let live = true;
    Promise.all([import("@zxing/browser"), import("@zxing/library")]).then(
      ([{ BrowserMultiFormatReader }, { DecodeHintType, BarcodeFormat }]) => {
        if (!live) return;
        // VIN barcodes on door jambs/window stickers are Code 39 per the
        // automotive (AIAG) standard, with Code 128 used by some
        // dealer-installed systems. Titles often carry a PDF417 (the dense
        // 2D barcode used on driver's licenses and most state documents)
        // instead of a 1D barcode, so it has to be in this list too or
        // those scans never match anything at all.
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.CODE_39,
          BarcodeFormat.CODE_128,
          BarcodeFormat.PDF_417,
        ]);
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints);
        readerRef.current = reader;
        reader
          .decodeFromConstraints(
            {
              video: {
                facingMode: "environment",
                width: { ideal: 1920 },
                height: { ideal: 1080 },
              },
            },
            videoRef.current,
            (result) => {
              if (!live || !result) return;
              handleResultRef.current(result.getText().trim().toUpperCase());
            }
          )
          .then((controls) => {
            if (!live) controls.stop();
            else controlsRef.current = controls;
          })
          .catch(() => live && setErr("Couldn't reach the camera. Check permissions, or type the VIN instead."));
      }
    );
    return () => {
      live = false;
      controlsRef.current && controlsRef.current.stop();
    };
  }, []);

  const scanPhoto = async (file) => {
    if (!file || !readerRef.current) return;
    setErr("");
    setBusy(true);
    const url = URL.createObjectURL(file);
    try {
      const result = await readerRef.current.decodeFromImageUrl(url);
      handleResultRef.current(result.getText().trim().toUpperCase());
    } catch (e) {
      handleResultRef.current("");
    } finally {
      URL.revokeObjectURL(url);
      setBusy(false);
    }
  };

  return (
    <div className="scan-modal" onClick={onClose}>
      <div className="scan-card" onClick={(e) => e.stopPropagation()}>
        <div className="scan-head">
          <p className="micro gold">Scan the VIN barcode</p>
          <button className="linkish" onClick={onClose}>
            Close
          </button>
        </div>
        <video ref={videoRef} className="scan-video" muted playsInline />
        <p className="scan-hint">
          Hold the barcode steady in frame — door jamb sticker, title, or window sticker all work.
        </p>
        <button
          type="button"
          className="mini"
          disabled={busy}
          onClick={() => fileRef.current && fileRef.current.click()}
        >
          {busy ? "Reading photo…" : "Camera won't lock on? Take a photo instead"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files && e.target.files[0];
            e.target.value = "";
            if (f) scanPhoto(f);
          }}
        />
        {notVin && !err && <p className="scan-hint warn">{notVin}</p>}
        {err && <p className="err">{err}</p>}
      </div>
    </div>
  );
}

/* ---------- Compliance document archive (bill of sale, title, repair
   receipts, buyer's orders) — reused on both the car form and the sale
   form, and searchable fleet-wide from the Documents admin tab. Private
   storage: never shown on the public website. ---------- */
// Admin-only removal of a wrongly added document. The file and its row are deleted, but a
// log line (who, when, why, what it was) is kept so the removal itself stays on record.
async function removeDocument(d, notify) {
  if (!window.confirm(`Delete "${d.label || d.file_name}" from this vehicle's file?\n\nThe file is removed for good. A note that it was removed (who, when, why) is kept in the removal log.`)) return false;
  const reason = window.prompt("Why is it being removed? (kept in the log)", "Added to the wrong vehicle");
  if (reason === null) return false;
  try {
    await deleteDocument(d, reason.trim());
    notify("Document deleted.");
    return true;
  } catch (e) {
    const msg = (e && e.message) || "";
    notify(/does not exist|PGRST205|schema cache|42P01/.test(msg + " " + ((e && e.code) || "")) ? "Run supabase/document-delete.sql in the Supabase SQL Editor first." : msg ? "Couldn't delete that document — " + msg : "Couldn't delete that document.");
    return false;
  }
}

function DocumentsPanel({
  carId,
  saleId,
  vin,
  vehicle,
  defaultCategory = "other",
  notify,
  refreshToken,
  pendingDocs,
  onPendingChange,
  onFileAdded,
}) {
  // A brand-new, unsaved car/sale has no id yet, so there's nowhere to
  // attach a document row to. Rather than blocking upload until after save
  // (the old behavior — confusing, since photos never had that limit),
  // buffer picked files locally and let the parent upload them once save
  // gives it a real id, exactly like photos already work.
  const pendingMode = !carId && !saleId;
  const [docs, setDocs] = useState([]);
  const [loading, setLoading] = useState(!pendingMode);
  const [busy, setBusy] = useState(false);
  const [category, setCategory] = useState(defaultCategory);
  const [label, setLabel] = useState("");
  const fileRef = useRef(null);

  // Only a complete VIN counts (so typing one doesn't refetch on every
  // keystroke, or match half a VIN).
  const vinKey = isValidVinFormat(vin) ? String(vin).toUpperCase() : "";

  const load = useCallback(async () => {
    if (pendingMode) return;
    setLoading(true);
    try {
      // When a car is known (true for a sale tied to one), scope by the car
      // — its record and its VIN — so this shows that one vehicle's full
      // document history (intake, inspection, repair and the sale) and
      // nothing from any other vehicle.
      const rows = await fetchDocuments(carId ? { carId, vin: vinKey } : { saleId });
      setDocs(rows);
    } catch (e) {
      notify("Couldn't load documents.");
    }
    setLoading(false);
  }, [carId, saleId, vinKey, notify, pendingMode]);

  useEffect(() => {
    load();
  }, [load, refreshToken]);

  const addFile = async (file) => {
    if (pendingMode) {
      onPendingChange((prev) => [...prev, { tempId: `${Date.now()}-${Math.random()}`, file, category, label }]);
      setLabel("");
      if (onFileAdded) onFileAdded(file, category);
      return;
    }
    setBusy(true);
    try {
      const doc = await uploadDocument(file, { carId, saleId, category, label, vin, vehicle });
      setDocs((d) => [doc, ...d]);
      setLabel("");
      notify("Document saved.");
      if (onFileAdded) onFileAdded(file, category);
    } catch (e) {
      notify("Couldn't save that document. Try again.");
    }
    setBusy(false);
  };

  const removePending = (tempId) => {
    onPendingChange((prev) => prev.filter((p) => p.tempId !== tempId));
  };

  const view = async (doc) => {
    try {
      const url = await signedDocUrl(doc.path);
      window.open(url, "_blank", "noopener");
    } catch (e) {
      notify("Couldn't open that document.");
    }
  };

  const printDocFile = async (doc) => {
    notify("Getting it ready to print…");
    try {
      await printStoredDocument(doc);
    } catch (e) {
      notify("Couldn't print that one here — use View and print it from there.");
    }
  };

  const list = pendingMode ? pendingDocs || [] : docs;

  return (
    <div className="docs-panel">
      <p className="micro gold">Documents</p>
      <p className="scan-hint">
        {pendingMode
          ? "Attached now, saved once you save this record below."
          : "Kept on file for a dealer-board inquiry. If one was added by mistake, an admin can delete it — the removal is logged."}
      </p>
      <div className="docs-add-row">
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {DOC_CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Label (optional) — e.g. “Brake job, Joe's Garage”"
        />
        <button
          type="button"
          className="mini"
          disabled={busy}
          onClick={() => fileRef.current && fileRef.current.click()}
        >
          {busy ? "Saving…" : "+ Add document"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files && e.target.files[0];
            e.target.value = "";
            if (f) addFile(f);
          }}
        />
      </div>

      {pendingMode ? (
        list.length === 0 ? (
          <p className="scan-hint">No documents attached yet.</p>
        ) : (
          <ul className="docs-list">
            {list.map((p) => (
              <li key={p.tempId}>
                <span className={`doc-tag doc-${p.category}`}>{p.category}</span>
                <span className="doc-name">{p.label || p.file.name}</span>
                <span className="doc-date">pending save</span>
                <button type="button" className="linkish danger" onClick={() => removePending(p.tempId)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )
      ) : loading ? (
        <p className="scan-hint">Loading…</p>
      ) : docs.length === 0 ? (
        <p className="scan-hint">No documents saved yet.</p>
      ) : (
        <ul className="docs-list">
          {docs.map((d) => (
            <li key={d.id}>
              <span className={`doc-tag doc-${d.category}`}>{d.category}</span>
              <span className="doc-name">{d.label || d.file_name}</span>
              <span className="doc-date">{new Date(d.created_at).toLocaleDateString()}</span>
              <button type="button" className="linkish" onClick={() => view(d)}>
                View
              </button>
              <button type="button" className="linkish" onClick={() => printDocFile(d)}>
                Print
              </button>
              {docPerms.canDelete && (
                <button type="button" className="linkish danger" onClick={async () => (await removeDocument(d, notify)) && setDocs((x) => x.filter((y) => y.id !== d.id))}>
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- Dealer-tag test drive log — one record per trip, per vehicle,
   for liability if something happens while a car's out on dealer plates. */
const BLANK_TRIP = {
  operatorType: "prospective_purchaser",
  driverName: "",
  driverAddress: "",
  driverCity: "",
  driverState: "VA",
  driverZip: "",
  driverPhone: "",
  driverEmail: "",
  driverLicense: "",
  driverLicenseState: "VA",
  buyerName: "",
  dealerTag: "",
  salesperson: "",
  notes: "",
};

function TestDrivePanel({ carId, vin, vehicle, notify }) {
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(BLANK_TRIP);
  const type = OPERATOR_TYPES.find((t) => t.value === form.operatorType) || OPERATOR_TYPES[0];

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setTrips(await fetchTestDrives(carId));
    } catch (e) {
      notify("Couldn't load the test drive log.");
    }
    setLoading(false);
  }, [carId, notify]);

  useEffect(() => {
    load();
  }, [load]);

  const set = (k) => (e) => setForm((prev) => ({ ...prev, [k]: e.target.value }));

  const submit = async () => {
    if (!form.driverName.trim()) {
      notify(type.needsForm ? "Add the driver's name first." : "Add the salesperson's name first.");
      return;
    }
    if (type.needsForm && !form.dealerTag.trim()) {
      notify("Add the dealer plate number — DSD 27 requires it.");
      return;
    }
    setBusy(true);
    try {
      const trip = await logTestDrive({ carId, vin, vehicle, ...form });
      setTrips((t) => [trip, ...t]);
      setForm(BLANK_TRIP);
      notify("Test drive logged.");
    } catch (e) {
      notify("Couldn't log that test drive. Try again.");
    }
    setBusy(false);
  };

  const returned = async (id) => {
    try {
      const trip = await markReturned(id);
      setTrips((t) => t.map((x) => (x.id === id ? trip : x)));
    } catch (e) {
      notify("Couldn't mark that returned.");
    }
  };

  return (
    <div className="docs-panel">
      <p className="micro gold">Dealer tag test drive log</p>
      <p className="scan-hint">
        A DSD 27 ("Permission for Use of Dealer's License Plates") is only required when the
        customer — not a salesperson — is the one driving. Pick which applies below.
      </p>
      <div className="fields">
        <label className="full">
          <span>Who's driving?</span>
          <select value={form.operatorType} onChange={set("operatorType")}>
            {OPERATOR_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span>{type.needsForm ? "Driver name" : "Salesperson name"}</span>
          <input value={form.driverName} onChange={set("driverName")} />
        </label>

        {type.needsForm ? (
          <>
            <label>
              <span>Street address</span>
              <input value={form.driverAddress} onChange={set("driverAddress")} />
            </label>
            <label>
              <span>City</span>
              <input value={form.driverCity} onChange={set("driverCity")} />
            </label>
            <label>
              <span>State</span>
              <input value={form.driverState} onChange={set("driverState")} />
            </label>
            <label>
              <span>ZIP</span>
              <input value={form.driverZip} onChange={set("driverZip")} />
            </label>
            <label>
              <span>Phone</span>
              <input value={form.driverPhone} onChange={set("driverPhone")} />
            </label>
            <label>
              <span>Email</span>
              <input value={form.driverEmail} onChange={set("driverEmail")} />
            </label>
            <label>
              <span>Dealer plate #</span>
              <input value={form.dealerTag} onChange={set("dealerTag")} />
            </label>
            <label>
              <span>Driver's license # (optional, not on DSD 27)</span>
              <input value={form.driverLicense} onChange={set("driverLicense")} />
            </label>
            <label>
              <span>License state</span>
              <input value={form.driverLicenseState} onChange={set("driverLicenseState")} />
            </label>
            {form.operatorType === "prospective_purchaser" && (
              <label>
                <span>Salesperson who issued this</span>
                <input value={form.salesperson} onChange={set("salesperson")} />
              </label>
            )}
          </>
        ) : (
          <label>
            <span>Customer riding along (optional)</span>
            <input value={form.buyerName} onChange={set("buyerName")} />
          </label>
        )}

        <label className="full">
          <span>Notes</span>
          <input value={form.notes} onChange={set("notes")} placeholder="Local roads only, highway demo, etc." />
        </label>
      </div>
      {type.needsForm && (
        <p className="scan-hint">
          Valid up to {type.maxHours === 24 ? "24 hours" : `${type.maxHours / 24} days`} per DSD 27 —
          expiry is set automatically when you log this.
        </p>
      )}
      <button type="button" className="mini" disabled={busy} onClick={submit} style={{ marginTop: 10 }}>
        {busy ? "Logging…" : "Log test drive"}
      </button>

      {loading ? (
        <p className="scan-hint" style={{ marginTop: 12 }}>
          Loading…
        </p>
      ) : trips.length === 0 ? (
        <p className="scan-hint" style={{ marginTop: 12 }}>
          No test drives logged yet.
        </p>
      ) : (
        <ul className="docs-list" style={{ marginTop: 12 }}>
          {trips.map((t) => (
            <li key={t.id}>
              <span className="doc-name">
                {t.driver_name} {t.dealer_tag && `· plate ${t.dealer_tag}`}
                {t.buyer_name && ` · with ${t.buyer_name}`}
                {t.operator_type === "salesperson_driving" && " · salesperson driving, no DSD 27"}
              </span>
              <span className="doc-date">
                out {new Date(t.out_at).toLocaleString()}
                {t.in_at ? ` · back ${new Date(t.in_at).toLocaleString()}` : ""}
                {!t.in_at && t.expires_at && ` · expires ${new Date(t.expires_at).toLocaleString()}`}
              </span>
              {!t.in_at && (
                <button type="button" className="linkish" onClick={() => returned(t.id)}>
                  Mark returned
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Expense lines that always get their own box on the car form.
const FEE_LINE = "Dealer / auction fee";
const TRANSPORT_LINE = "Transport";
const FIXES_LINE = "Repairs / fixes";
const FIXED_LINES = [FEE_LINE, TRANSPORT_LINE, FIXES_LINE];

function CarForm({ car, cars = [], onCancel, onSaved, notify, adder = false }) {
  const [v, setV] = useState(car ? { ...BLANK, ...car, wasPrice: car.wasPrice ? String(car.wasPrice) : "" } : BLANK);
  const [deal, setDeal] = useState(null);
  const [dragFrom, setDragFrom] = useState(null);
  const [dragOver, setDragOver] = useState(null);
  const [photos, setPhotos] = useState(car ? car.photos : []);
  const [cost, setCost] = useState("");
  const [expenses, setExpenses] = useState([]);
  const [recon, setRecon] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [drag, setDrag] = useState(false);
  const [err, setErr] = useState("");
  const [scanOpen, setScanOpen] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const fileRef = useRef(null);
  const [auctionUrl, setAuctionUrl] = useState("");
  const [auctionBusy, setAuctionBusy] = useState(false);
  const [auctionErr, setAuctionErr] = useState("");
  const [auctionImages, setAuctionImages] = useState([]);
  const [auctionSelected, setAuctionSelected] = useState(() => new Set());
  const [auctionImporting, setAuctionImporting] = useState(false);
  const [docBusy, setDocBusy] = useState(false);
  const [docPreview, setDocPreview] = useState("");
  const [docReport, setDocReport] = useState(null); // { lines, file, category, canAI }
  const [docProgress, setDocProgress] = useState("");
  const [descMsg, setDescMsg] = useState("");
  const [docsRefreshToken, setDocsRefreshToken] = useState(0);
  const [printDoc, setPrintDoc] = usePrintDoc(); // null | 'buyersGuide' | 'notReady'
  const [suggestingDesc, setSuggestingDesc] = useState(false);
  const [pendingDocs, setPendingDocs] = useState([]);
  const docFileRef = useRef(null);
  const savingRef = useRef(false);
  const vinTyped = (v.vin || "").trim().toUpperCase();
  const dupeCar = vinTyped.length >= 11 ? cars.find((c) => c.id !== (car && car.id) && (c.vin || "").toUpperCase() === vinTyped) : null;

  // Looks a VIN up and fills year/make/model/trim into whatever is still
  // blank. Used by the typed VIN, the barcode scanner and "Decode VIN".
  const runDecode = async (vin) => {
    if (!isValidVinFormat(vin)) {
      notify("That doesn't look like a complete 17-character VIN.");
      return null;
    }
    setDecoding(true);
    let decoded = null;
    try {
      const info = await decodeVin(vin);
      decoded = info;
      setV((prev) => {
        const next = { ...prev, vin };
        const fill = (key, val) => {
          if (val && !String(prev[key] || "").trim()) next[key] = val;
        };
        fill("year", info.year);
        fill("make", info.make);
        fill("model", info.model);
        fill("trim", info.trim);
        return next;
      });
      notify(
        info.clean
          ? `Decoded: ${info.year} ${info.make} ${info.model}`.trim()
          : `${info.year} ${info.make} ${info.model}`.trim() +
              " — but the VIN lookup reports problems with this VIN. Check every character against the car."
      );
    } catch (e) {
      notify("Couldn't decode that VIN. Check each character, or fill the fields by hand.");
    }
    setDecoding(false);
    return decoded;
  };

  const handleScanned = (vin) => {
    setScanOpen(false);
    setV((prev) => ({ ...prev, vin }));
    runDecode(vin);
  };

  // Puts what a document said into the form — only into fields that are
  // still blank, never over something already typed — and returns a plain
  // list of what was found and what is still missing, shown under the button.
  const applyReading = (info, category) => {
    const lines = [];
    const add = (ok, text) => lines.push({ ok, text });
    const cur = (k) => String(v[k] || "").trim();
    const currentVin = cur("vin").toUpperCase();

    if (info.vin && currentVin && info.vin !== currentVin) {
      add(false, `This document is for VIN ${info.vin}, but this car's VIN is ${currentVin}. Nothing was filled in.`);
      return lines;
    }

    const patch = {};
    if (info.vin) {
      if (!currentVin) patch.vin = info.vin;
      add(true, `VIN ${info.vin}${currentVin ? " (matches this car)" : ""}`);
    } else if (info.vinRejected) {
      add(false, `A VIN was read as ${info.vinRejected}, but it isn't a valid VIN for a real vehicle — probably a misread, so it was not used.`);
    }

    const veh = info.vehicle;
    const fields = info.fields || {};
    if (veh && (veh.make || veh.year)) {
      for (const k of ["year", "make", "model", "trim"]) if (veh[k] && !cur(k)) patch[k] = veh[k];
      add(true, `${veh.year} ${veh.make} ${veh.model}${veh.trim ? " " + veh.trim : ""} — from the VIN`);
    } else if (fields.year || fields.make || fields.model) {
      for (const k of ["year", "make", "model", "trim"]) if (fields[k] && !cur(k)) patch[k] = String(fields[k]);
      add(true, `${[fields.year, fields.make, fields.model].filter(Boolean).join(" ")} — printed on the document, check it`);
    }
    if (fields.color && !cur("color")) {
      patch.color = fields.color;
      add(true, `Color: ${fields.color}`);
    }
    if (info.mileage && !cur("mileage")) {
      patch.mileage = info.mileage;
      add(true, `Mileage ${Number(info.mileage).toLocaleString()}`);
    }

    const inspection = category === "inspection" || info.isInspection || info.inspection;
    const failed = info.rejected || info.inspection === "failed";
    if (inspection && failed) {
      add(false, "This looks like a rejected inspection, so the car was NOT marked as inspected.");
    } else if (inspection) {
      patch.safetyInspected = true;
      if (info.date && !cur("safetyInspectedDate")) patch.safetyInspectedDate = info.date;
      add(true, `Passed state inspection${info.date ? " " + info.date : ""}`);
    }

    setV((prev) => {
      const next = { ...prev };
      for (const [k, val] of Object.entries(patch)) {
        if (k === "safetyInspected") next[k] = true;
        else if (!String(prev[k] || "").trim()) next[k] = val;
      }
      return next;
    });

    // The money side, from a purchase document only: a repair receipt's total
    // is not what was paid for the car.
    if (!adder && !inspection && (!category || category === "intake")) {
      if (info.price && !String(cost).trim()) {
        setCost((prev) => (String(prev).trim() ? prev : info.price));
        add(true, `Purchase price ${moneyCents(Number(info.price))}`);
      } else if (info.price) {
        add(true, `Purchase price on the document: ${moneyCents(Number(info.price))} — kept what you already entered`);
      } else if (!String(cost).trim()) {
        add(false, "Purchase price not found — type it in under Cost & expenses");
      }
      for (const [label, amount] of [[FEE_LINE, info.fee], [TRANSPORT_LINE, info.transport]]) {
        if (!amount) continue;
        if (expenses.some((x) => x.label === label)) {
          add(true, `${label} on the document: ${moneyCents(Number(amount))} — kept what you already entered`);
        } else {
          setExpenses((prev) => (prev.some((x) => x.label === label) ? prev : [...prev, { label, amount }]));
          add(true, `${label} ${moneyCents(Number(amount))}`);
        }
      }
    }

    const after = (k) => cur(k) || patch[k];
    const missing = [
      !after("vin") && "VIN",
      !after("year") && "year",
      !after("make") && "make",
      !after("model") && "model",
      !after("mileage") && "mileage",
    ].filter(Boolean);
    if (missing.length) add(false, `Still missing: ${missing.join(", ")}`);
    return lines;
  };

  // Reads a document (photo or PDF) on this device and fills in whatever
  // the form is still missing. `category` is what the file was filed as,
  // when it came from the Documents list.
  const readDocument = async (file, category) => {
    setDocBusy(true);
    setDocPreview("");
    setDocReport(null);
    setDocProgress("Reading…");
    let info = null;
    try {
      info = await readVehicleDocument(file, { onProgress: setDocProgress });
      const lines = applyReading(info, category);
      const canAI = lines.some((l) => !l.ok && /Still missing: .*(VIN|year|make|model)|Purchase price not found/.test(l.text));
      setDocReport({ lines, file, category, canAI });
      // Showing what was actually read is what lets us tell bad OCR apart
      // from a photo that's missing or cropping the VIN.
      if (!info.vin) setDocPreview(info.text.slice(0, 300) || "(nothing readable came out of that file)");
    } catch (e) {
      setDocReport({
        lines: [{ ok: false, text: "Couldn't read that file. Try a clearer, straight-on photo, or fill the fields by hand." }],
        file,
        category,
        canAI: true,
      });
    }
    setDocProgress("");
    setDocBusy(false);
    return info;
  };

  // The photo is sent to an AI service only when this button is clicked.
  const readWithAI = async () => {
    if (!docReport || docBusy) return;
    const { file, category } = docReport;
    setDocBusy(true);
    setDocProgress("Sending the document to the AI…");
    try {
      const images = await imagesForAI(file);
      const headers = { "Content-Type": "application/json", ...(await authHeaders()) };
      const r = await fetch("/api/read-document", { method: "POST", headers, body: JSON.stringify({ images }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.error) {
        setDocReport((prev) => ({
          ...prev,
          lines: [...prev.lines, { ok: false, text: data.error || "The AI reading didn't work. Try again, or fill the fields by hand." }],
        }));
      } else {
        setDocProgress("Checking the VIN…");
        const info = await interpretAIReading(data);
        const lines = applyReading(info, category);
        lines.push({ ok: true, text: `Read by AI${data.usedFallback ? " (Gemini)" : ""} — check each value against the car.` });
        setDocReport({ lines, file, category, canAI: false });
      }
    } catch (e) {
      setDocReport((prev) => ({
        ...prev,
        lines: [...prev.lines, { ok: false, text: "Couldn't reach the server. Check your connection and try again." }],
      }));
    }
    setDocProgress("");
    setDocBusy(false);
  };

  const importAuctionDoc = async (file) => {
    const info = await readDocument(file);
    const inspection = !!(info && info.isInspection);
    const meta = {
      category: inspection ? "inspection" : "intake",
      label: inspection ? "Safety inspection" : "Purchase document",
    };
    // Archive the original file, not just the data pulled from it — a
    // dealer-board inquiry wants the actual document. If this car already
    // has an id, save it right away; otherwise queue it, and it gets
    // uploaded once the car is saved.
    if (car && car.id) {
      try {
        await uploadDocument(file, {
          carId: car.id,
          ...meta,
          vin: (info && info.vin) || v.vin || "",
          vehicle: `${v.year || ""} ${v.make || ""} ${v.model || ""}`.trim(),
        });
        setDocsRefreshToken((k) => k + 1);
      } catch (e) {
        notify("Filled the form, but couldn't save a copy of the document.");
      }
    } else {
      setPendingDocs((prev) => [...prev, { tempId: `${Date.now()}-${Math.random()}`, file, ...meta }]);
    }
  };

  const [costLoaded, setCostLoaded] = useState(!car);
  useEffect(() => {
    if (!car) return;
    fetchCarCost(car.id)
      .then((c) => {
        if (c) {
          setCost(c.cost || "");
          setExpenses(c.expenses || []);
          if (c.deal) setDeal({ ...blankDeal(), ...c.deal });
        }
      })
      .catch(() => {})
      .then(() => setCostLoaded(true));
  }, [car]);

  // Shop tickets for this car (linked, or entered with its VIN): looked up when the
  // car is opened and whenever its VIN changes, and listed below as one expense per ticket.
  useEffect(() => {
    if (adder) return;
    const t = setTimeout(() => {
      fetchCarRecon(car && car.id, v.vin).then((r) => setRecon(r || { cost: 0, items: [], tickets: [] })).catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [car, v.vin, adder]);

  useEffect(() => {
    if (adder || !costLoaded || recon === null) return;
    const fresh = recon && recon.items ? shopLines(recon) : [];
    setExpenses((prev) => {
      const have = prev.filter(isShopLine);
      if (JSON.stringify(have) === JSON.stringify(fresh)) return prev;
      return [...prev.filter((x) => !isShopLine(x)), ...fresh];
    });
  }, [recon, costLoaded, adder]);

  const set = (k) => (e) =>
    setV({ ...v, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  const fixedAmount = (label) => {
    const line = expenses.find((x) => x.label === label);
    return line ? line.amount : "";
  };
  const setFixedAmount = (label) => (e) => {
    const amount = e.target.value;
    setExpenses((prev) => {
      if (!amount) return prev.filter((x) => x.label !== label);
      return prev.some((x) => x.label === label)
        ? prev.map((x) => (x.label === label ? { ...x, amount } : x))
        : [...prev, { label, amount }];
    });
  };
  const totalIn = (Number(cost) || 0) + expenses.reduce((n, x) => n + (Number(x.amount) || 0), 0);

  // A car that is already saved keeps its photos the moment they upload — so
  // photos added from a phone land on the draft started on the computer, and
  // nothing is lost if the form is closed without pressing Save. A brand-new
  // car has no record yet, so its photos wait for the first Save.
  const keepPhotos = async (shots) => {
    if (!car || !car.id) {
      setPhotos((p) => [...p, ...shots]);
      return;
    }
    try {
      setPhotos(await addCarPhotos(car.id, shots));
    } catch (e) {
      setPhotos((p) => [...p, ...shots]);
      notify("The photo uploaded but couldn't be saved to the car yet — press Save to keep it.");
    }
  };

  const addFiles = async (files) => {
    const list = Array.from(files)
      .filter((f) => f.type.startsWith("image/"))
      .slice(0, 15 - photos.length);
    if (!list.length) return;
    setUploading(list.length);
    for (const f of list) {
      try {
        const blob = await shrink(f);
        const shot = await uploadPhoto(blob);
        await keepPhotos([shot]);
      } catch (e) {
        notify("A photo didn't upload. Try again.");
      }
      setUploading((n) => n - 1);
    }
  };

  const authHeaders = async () => {
    const { data } = await supabase.auth.getSession();
    const token = data && data.session && data.session.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const suggestDescription = async () => {
    setDescMsg("");
    if (!v.year || !v.make || !v.model) {
      const m =
        "The description is written from the year, make and model, and some of those are blank. " +
        'Fill them in above — "Fill from a document" or "Decode VIN" can do it from the VIN.';
      setDescMsg(m);
      notify("Add year, make, and model first.");
      return;
    }
    setSuggestingDesc(true);
    try {
      const headers = { "Content-Type": "application/json", ...(await authHeaders()) };
      const r = await fetch("/api/suggest-description", {
        method: "POST",
        headers,
        body: JSON.stringify({
          year: v.year,
          make: v.make,
          model: v.model,
          trim: v.trim,
          mileage: v.mileage,
          condition: v.condition,
          dealer: { name: DEALER.name, address: DEALER.address, city: DEALER.city },
        }),
      });
      const data = await r.json();
      if (data.description) {
        setV((prev) => ({ ...prev, description: data.description }));
        notify(
          data.usedFallback
            ? "Description suggested (via free fallback — Claude was unavailable). Edit as you like."
            : "Description suggested — edit as you like before publishing."
        );
      } else {
        const m = data.error || "Couldn't generate a description.";
        setDescMsg(m);
        notify(m);
      }
    } catch (e) {
      const m = "Couldn't reach the server. Check your connection.";
      setDescMsg(m);
      notify(m);
    }
    setSuggestingDesc(false);
  };

  const findAuctionPhotos = async () => {
    const url = auctionUrl.trim();
    if (!url) return;
    setAuctionBusy(true);
    setAuctionErr("");
    setAuctionImages([]);
    setAuctionSelected(new Set());
    try {
      const headers = await authHeaders();
      const r = await fetch(`/api/auction-photos?url=${encodeURIComponent(url)}`, { headers });
      const data = await r.json();
      if (!r.ok) {
        setAuctionErr(data.error || "Couldn't check that listing.");
      } else {
        setAuctionImages(data.images || []);
        if (data.error) setAuctionErr(data.error);
      }
    } catch (e) {
      setAuctionErr("Couldn't reach the server. Check your connection and try again.");
    }
    setAuctionBusy(false);
  };

  const toggleAuctionPick = (url) => {
    setAuctionSelected((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const importSelectedAuctionPhotos = async () => {
    const picks = [...auctionSelected].slice(0, 15 - photos.length);
    if (!picks.length) return;
    setAuctionImporting(true);
    const headers = { "Content-Type": "application/json", ...(await authHeaders()) };
    let failed = 0;
    for (const url of picks) {
      try {
        const r = await fetch("/api/import-photo", { method: "POST", headers, body: JSON.stringify({ url }) });
        const data = await r.json();
        if (!r.ok || data.error || !data.url) {
          failed++;
          continue;
        }
        await keepPhotos([{ url: data.url, path: data.path }]);
      } catch (e) {
        failed++;
      }
    }
    if (failed) notify(`${failed} photo${failed > 1 ? "s" : ""} couldn't be imported.`);
    setAuctionImages([]);
    setAuctionSelected(new Set());
    setAuctionUrl("");
    setAuctionImporting(false);
  };

  const dropPhoto = async (n) => {
    const gone = photos[n];
    setPhotos(photos.filter((_, k) => k !== n));
    if (car && car.id) {
      try {
        setPhotos(await removeCarPhoto(car.id, gone));
      } catch (e) {
        notify("Couldn't remove that photo from the car. Press Save to keep the change.");
      }
    }
    removePhotos([gone]).catch(() => {});
  };

  const move = (from, to) => {
    if (to < 0 || to >= photos.length) return;
    const next = photos.slice();
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    setPhotos(next);
    if (car && car.id) setCarPhotoOrder(car.id, next).catch(() => {});
  };

  const dropOn = (to) => {
    const from = dragFrom;
    setDragFrom(null);
    setDragOver(null);
    if (from === null || from === to) return;
    move(from, to);
  };

  const save = async (publish) => {
    if (savingRef.current) return; // a second tap while the first is still saving
    if (!v.year || !v.make || !v.model) {
      setErr("Fill in year, make and model.");
      return;
    }
    if (publish && (v.price === "" || v.mileage === "")) {
      setErr("To publish, also fill in the price and mileage — or save it as a draft and finish later.");
      return;
    }
    // One car, one listing: a VIN already in inventory can't be used again (checked against
    // the loaded list and against the database, in case this screen is out of date).
    const vinNow = (v.vin || "").trim().toUpperCase();
    if (vinNow && (!car || vinNow !== String(car.vin || "").toUpperCase())) {
      savingRef.current = true;
      setBusy(true);
      let dupe = cars.find((c) => c.id !== (car && car.id) && (c.vin || "").toUpperCase() === vinNow);
      if (!dupe) dupe = await findCarByVin(vinNow, car && car.id).catch(() => null);
      savingRef.current = false;
      setBusy(false);
      if (dupe) {
        setErr(`This VIN is already in inventory as the ${title(dupe)}${dupe.sold ? " (sold)" : ""}. A car can only be added once — open that one from Inventory instead.`);
        return;
      }
    }
    savingRef.current = true;
    setErr("");
    setBusy(true);
    const newPrice = Number(String(v.price).replace(/[^0-9.]/g, ""));
    let wasPrice = Number(String(v.wasPrice || "").replace(/[^0-9.]/g, "")) || 0;
    const typedWas = String(v.wasPrice || "") !== (car && car.wasPrice ? String(car.wasPrice) : "");
    if (car && !typedWas && car.price > 0 && newPrice !== car.price) {
      // The price changed here: remember what it was. A second drop in a row
      // keeps the highest earlier price; a raise remembers the last price.
      wasPrice = newPrice < car.price ? Math.max(car.price, car.wasPrice > car.price ? car.wasPrice : 0) : car.price;
    }
    if (wasPrice === newPrice) wasPrice = 0;
    const payload = {
      ...v,
      year: Number(v.year),
      price: newPrice,
      wasPrice,
      mileage: Number(String(v.mileage).replace(/[^0-9.]/g, "")),
      make: v.make.trim(),
      model: v.model.trim(),
      trim: (v.trim || "").trim(),
      vin: (v.vin || "").trim(),
      description: (v.description || "").trim(),
      published: adder ? false : publish,
      sold: car ? car.sold : false,
      photos,
    };
    // For a car that already exists, send only what this device changed, so
    // saving here doesn't overwrite something edited on another device.
    let toSend = payload;
    if (car) {
      toSend = {};
      for (const k of Object.keys(payload)) {
        if (JSON.stringify(payload[k]) !== JSON.stringify(car[k])) toSend[k] = payload[k];
      }
    }
    try {
      const saved = car ? await updateCar(car.id, toSend) : await insertCar(payload);
      if (saved.colorNotSaved) {
        notify(
          'Saved — but the color wasn\'t kept: the database is missing its "color" column. Run the one-line ' +
            "update from supabase/schema.sql in the Supabase SQL Editor."
        );
      }
      try {
        if (!adder) {
          await linkTicketsToCar(saved.id, payload.vin).catch(() => {});
          await upsertCarCost(saved.id, { cost: Number(cost) || 0, expenses, deal: hasDeal(deal) ? deal : null });
        }
      } catch (e) {
        notify(/deal column/.test((e && e.message) || "") ? "Saved — but the ownership/split wasn't kept: run supabase/partner-deals.sql in the Supabase SQL Editor first." : "Saved the car, but the cost/expenses didn't save. Edit the car again to retry.");
      }
      if (!adder && pendingDocs.length) {
        const vehicleLabel = `${payload.year} ${payload.make} ${payload.model}`.trim();
        let failed = 0;
        for (const p of pendingDocs) {
          try {
            await uploadDocument(p.file, {
              carId: saved.id,
              category: p.category,
              label: p.label,
              vin: payload.vin,
              vehicle: vehicleLabel,
            });
          } catch (e) {
            failed++;
          }
        }
        if (failed) notify(`${failed} attached document${failed > 1 ? "s" : ""} couldn't be saved.`);
      }
      onSaved(saved, !car);
    } catch (e) {
      setErr("That didn't save. Check your connection and try again.");
    }
    savingRef.current = false;
    setBusy(false);
  };

  return (
    <div className="form">
      <div className="form-head">
        <h2>{car ? "Edit listing" : "Add a car"}</h2>
        <button className="linkish" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {car && car.updatedBy && (
        <p className="scan-hint" style={{ marginTop: -12, marginBottom: 16 }}>
          Last updated by {car.updatedBy} {timeAgo(car.updatedAt)}.
        </p>
      )}

      <div
        className={"drop" + (drag ? " over" : "")}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          addFiles(e.dataTransfer.files);
        }}
        onClick={() => fileRef.current && fileRef.current.click()}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <p className="micro gold">Photos</p>
        <p className="drop-title">Drag photos here, or tap to choose</p>
        <p className="drop-sub">
          {uploading > 0
            ? `Uploading ${uploading} more…`
            : `First photo is the one customers see in the grid — drag a photo to the front, or tap "Make main". Up to 15 — ${photos.length} added.` +
              (car ? " Photos save to this car as soon as they upload." : " Tip: save as a draft first, then add photos from your phone.")}
        </p>
      </div>

      {photos.length > 0 && (
        <div className="shots">
          {photos.map((p, n) => (
            <div
              key={p.path || n}
              className={"shot draggable" + (dragFrom === n ? " dragging" : "") + (dragOver === n && dragFrom !== n ? " over" : "")}
              draggable
              onDragStart={(e) => {
                setDragFrom(n);
                e.dataTransfer.effectAllowed = "move";
                try { e.dataTransfer.setData("text/plain", String(n)); } catch (_) {}
              }}
              onDragOver={(e) => {
                if (dragFrom === null) return;
                e.preventDefault();
                e.stopPropagation();
                setDragOver(n);
              }}
              onDrop={(e) => {
                if (dragFrom === null) return;
                e.preventDefault();
                e.stopPropagation();
                dropOn(n);
              }}
              onDragEnd={() => { setDragFrom(null); setDragOver(null); }}
            >
              <img src={p.url} alt="" draggable={false} />
              {n === 0 ? <span className="shot-tag">Main photo</span> : <button type="button" className="shot-main" onClick={() => move(n, 0)}>★ Make main</button>}
              <div className="shot-acts">
                <button onClick={() => move(n, n - 1)} aria-label="Move left">
                  ‹
                </button>
                <button onClick={() => dropPhoto(n)} aria-label="Remove photo">
                  ✕
                </button>
                <button onClick={() => move(n, n + 1)} aria-label="Move right">
                  ›
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="auction-import">
        <p className="micro gold">Pull photos from an auction listing</p>
        <div className="auction-import-row">
          <input
            value={auctionUrl}
            onChange={(e) => setAuctionUrl(e.target.value)}
            placeholder="Paste the auction lot page link"
            disabled={auctionBusy || photos.length >= 15}
          />
          <button
            type="button"
            className="mini"
            disabled={auctionBusy || !auctionUrl.trim() || photos.length >= 15}
            onClick={findAuctionPhotos}
          >
            {auctionBusy ? "Looking…" : "Find photos"}
          </button>
        </div>
        <p className="scan-hint">
          Many auction sites need you to be logged in to see photos, so this won't always find
          them — if it comes up empty, save the photos to your device and use the upload area
          above instead.
        </p>
        {auctionErr && <p className="scan-hint warn">{auctionErr}</p>}

        {auctionImages.length > 0 && (
          <>
            <div className="shots auction-pick-grid">
              {auctionImages.map((url) => (
                <div
                  key={url}
                  className={"shot pick" + (auctionSelected.has(url) ? " picked" : "")}
                  onClick={() => toggleAuctionPick(url)}
                >
                  <img src={url} alt="" loading="lazy" />
                  <span className="pick-check">{auctionSelected.has(url) ? "✓" : ""}</span>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="mini"
              disabled={!auctionSelected.size || auctionImporting}
              onClick={importSelectedAuctionPhotos}
            >
              {auctionImporting
                ? "Adding…"
                : `Add ${auctionSelected.size || ""} selected photo${auctionSelected.size === 1 ? "" : "s"}`}
            </button>
          </>
        )}
      </div>

      <div className="fields">
        <label>
          <span>Year</span>
          <input value={v.year} onChange={set("year")} inputMode="numeric" placeholder="2018" />
        </label>
        <label>
          <span>Make</span>
          <input value={v.make} onChange={set("make")} placeholder="Honda" />
        </label>
        <label>
          <span>Model</span>
          <input value={v.model} onChange={set("model")} placeholder="Accord" />
        </label>
        <label>
          <span>Trim (optional)</span>
          <input value={v.trim} onChange={set("trim")} placeholder="EX-L" />
        </label>
        <label>
          <span>Color (optional)</span>
          <input value={v.color || ""} onChange={set("color")} placeholder="White" />
        </label>
        <label>
          <span>Price</span>
          <input value={v.price} onChange={set("price")} inputMode="numeric" placeholder="14500" />
        </label>
        <label>
          <span>Previous price (shows a price drop or increase)</span>
          <input value={v.wasPrice || ""} onChange={set("wasPrice")} inputMode="numeric" placeholder="Leave blank if none" />
          <em className="scan-hint">Change the price above and save — the old price is remembered automatically, and the site shows a drop or an increase. Clear this to remove the badge.</em>
        </label>
        <label>
          <span>Mileage</span>
          <input value={v.mileage} onChange={set("mileage")} inputMode="numeric" placeholder="86000" />
        </label>
        <label>
          <span>Condition</span>
          <select value={v.condition} onChange={set("condition")}>
            <option>Excellent</option>
            <option>Good</option>
            <option>Fair</option>
          </select>
        </label>
        <label className="full">
          <span>VIN (optional)</span>
          <div className="vin-row">
            <input
              value={v.vin}
              onChange={set("vin")}
              placeholder="1HGCV1F34JA000000"
              maxLength={17}
              style={{ textTransform: "uppercase" }}
            />
            <button type="button" className="mini" onClick={() => setScanOpen(true)}>
              📷 Scan barcode
            </button>
            <button
              type="button"
              className="mini"
              disabled={decoding || !v.vin}
              onClick={() => runDecode((v.vin || "").trim().toUpperCase())}
            >
              {decoding ? "Decoding…" : "Decode VIN"}
            </button>
            <button
              type="button"
              className="mini"
              disabled={docBusy}
              onClick={() => docFileRef.current && docFileRef.current.click()}
            >
              {docBusy ? "Reading…" : "📄 Fill from a document"}
            </button>
            <input
              ref={docFileRef}
              type="file"
              accept="application/pdf,image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files && e.target.files[0];
                e.target.value = "";
                if (f) importAuctionDoc(f);
              }}
            />
          </div>
          {dupeCar && (
            <p className="scan-hint warn">
              This VIN is already in inventory as the {title(dupeCar)}
              {dupeCar.sold ? " (sold)" : ""}. It can't be added twice — open that car from Inventory.
            </p>
          )}
          <p className="scan-hint">
            Upload a photo or PDF of the auction invoice, condition report, title or inspection
            receipt. It is read on this device, and the VIN, year, make, model, mileage and
            inspection date found in it fill in below. From a bill of sale or auction invoice, the
            purchase price and dealer fee go into Cost &amp; expenses. The file is kept in this
            car's documents. Check every number; the asking price and condition still need you.
          </p>
        </label>

        {docProgress && <p className="scan-hint full">{docProgress}</p>}
        {docReport && (
          <div className="doc-report full">
            <p className="micro gold">What was read from that document</p>
            <ul>
              {docReport.lines.map((l, i) => (
                <li key={i} className={l.ok ? "ok" : "no"}>
                  <b>{l.ok ? "✓" : "✗"}</b> {l.text}
                </li>
              ))}
            </ul>
            {docPreview && (
              <p className="scan-hint">
                What the reader saw: <em>"{docPreview}"</em>
              </p>
            )}
            {docReport.canAI && (
              <>
                <button type="button" className="mini" disabled={docBusy} onClick={readWithAI}>
                  {docBusy ? "Reading…" : "🤖 Read with AI instead"}
                </button>
                <p className="scan-hint">
                  Reading a photo on this device is hit-or-miss. This sends the picture to an AI service
                  (Google Gemini, or Claude if it is set up) to read it. It is only sent when you click
                  this.
                </p>
              </>
            )}
          </div>
        )}
        <label className="full">
          <span>Short description</span>
          <textarea
            value={v.description}
            onChange={set("description")}
            rows={3}
            placeholder="One owner, clean inside and out, new tires, runs great."
          />
          <button
            type="button"
            className="mini"
            disabled={suggestingDesc}
            onClick={suggestDescription}
            style={{ marginTop: 6 }}
          >
            {suggestingDesc ? "Writing…" : "✨ Suggest description"}
          </button>
          {descMsg && <p className="scan-hint warn">{descMsg}</p>}
        </label>
        <label className="check full">
          <input type="checkbox" checked={!!v.featured} onChange={set("featured")} />
          <span>Feature this car at the top of the website</span>
        </label>
      </div>

      {scanOpen && <VinScanner onDetect={handleScanned} onClose={() => setScanOpen(false)} />}

      <div className="cost-section">
        <p className="micro gold">Listing readiness &amp; warranty disclosure</p>
        <div className="fields">
          <label>
            <span>Stage</span>
            <select value={v.stage} onChange={set("stage")}>
              {STAGES.map((st) => (
                <option key={st.value} value={st.value}>
                  {st.label}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={!!v.safetyInspected} onChange={set("safetyInspected")} />
            <span>Passed VA safety inspection</span>
          </label>
          {v.safetyInspected && (
            <label>
              <span>Inspection date</span>
              <input type="date" value={v.safetyInspectedDate} onChange={set("safetyInspectedDate")} />
            </label>
          )}
          <label>
            <span>Warranty (for the Buyer's Guide)</span>
            <select value={v.warrantyType} onChange={set("warrantyType")}>
              {WARRANTY_TYPES.map((w) => (
                <option key={w.value} value={w.value}>
                  {w.label}
                </option>
              ))}
            </select>
          </label>
          {v.warrantyType === "dealer_limited" && (
            <>
              <label>
                <span>% of labor dealer pays</span>
                <input value={v.warrantyPctLabor} onChange={set("warrantyPctLabor")} inputMode="numeric" />
              </label>
              <label>
                <span>% of parts dealer pays</span>
                <input value={v.warrantyPctParts} onChange={set("warrantyPctParts")} inputMode="numeric" />
              </label>
            </>
          )}
          {(v.warrantyType === "dealer_full" || v.warrantyType === "dealer_limited") && (
            <>
              <label>
                <span>Systems covered</span>
                <input value={v.warrantySystems} onChange={set("warrantySystems")} placeholder="Engine, transmission" />
              </label>
              <label>
                <span>Duration</span>
                <input value={v.warrantyDuration} onChange={set("warrantyDuration")} placeholder="30 days / 1,000 miles" />
              </label>
            </>
          )}
        </div>
        {v.stage !== "listed" && v.stage !== "sold" && !v.safetyInspected && (
          <p className="scan-hint warn">
            Virginia law requires a safety inspection between intake and retail sale — this car can't
            honestly move to "Ready for sale" until that's checked off (or a written not-passed
            disclosure is given to the buyer instead).
          </p>
        )}
        <div className="docs-add-row" style={{ marginTop: 10 }}>
          <button type="button" className="mini" onClick={() => setPrintDoc("buyersGuide")}>
            Print Buyer's Guide
          </button>
          <button type="button" className="mini" onClick={() => setPrintDoc("odometer")}>
            Print odometer statement
          </button>
          <button type="button" className="mini" onClick={() => setPrintDoc("notReady")}>
            Print "Not Ready" lot tag
          </button>
        </div>
      </div>

      <div className="cost-section" style={adder ? { display: "none" } : undefined}>
        <p className="micro gold">Cost &amp; expenses — private, never shown on the website</p>
        <div className="fields">
          <label>
            <span>What you paid for this car</span>
            <input value={cost} onChange={(e) => setCost(e.target.value)} inputMode="decimal" placeholder="0.00" />
          </label>
          {FIXED_LINES.map((label) => (
            <label key={label}>
              <span>{label}</span>
              <input value={fixedAmount(label)} onChange={setFixedAmount(label)} inputMode="decimal" placeholder="0.00" />
            </label>
          ))}
        </div>
        <p className="micro" style={{ marginTop: 14 }}>
          Other expenses (detailing, parts, shop tickets…)
        </p>
        <LineItems
          items={expenses.filter((x) => !FIXED_LINES.includes(x.label))}
          onChange={(rest) => setExpenses((prev) => [...prev.filter((x) => FIXED_LINES.includes(x.label)), ...rest])}
          addLabel="Add expense"
        />
        <p className="micro" style={{ marginTop: 10 }}>Total cost into this car: <b>{moneyCents(totalIn)}</b></p>
        {recon && recon.cost > 0 && (
          <p className="scan-hint" style={{ marginTop: 10 }}>
            The “Shop ticket” lines above come from the Repair shops tab (tickets {recon.tickets.join(", ")}) — each at its full labor + parts + outside-work total, <b>{moneyCents(recon.cost)}</b> in all. They update by themselves; don't type them again. Press Save to keep them on the car.
          </p>
        )}
      </div>

      <div className="cost-section" style={adder ? { display: "none" } : undefined}>
        <p className="micro gold">Ownership &amp; profit split — private, never shown on the website or printed</p>
        <p className="scan-hint">
          Set this once when you add the car. The buyer's order picks it up by itself when the car is sold, and the Partners tab uses it for the year-end report.
        </p>
        <DealFields deal={deal} onChange={setDeal} />
      </div>

      <div className="cost-section" style={adder ? { display: "none" } : undefined}>
        <p className="micro gold">
          Document archive — bill of sale, title, repair receipts — private, never shown on the
          website
        </p>
        <DocumentsPanel
          carId={car && car.id}
          vin={v.vin}
          vehicle={`${v.year || ""} ${v.make || ""} ${v.model || ""}`.trim()}
          defaultCategory="intake"
          notify={notify}
          refreshToken={docsRefreshToken}
          pendingDocs={pendingDocs}
          onPendingChange={setPendingDocs}
          onFileAdded={(file, category) => {
            if (category !== "repair" && category !== "sale") readDocument(file, category);
          }}
        />
      </div>

      <div className="cost-section" style={adder ? { display: "none" } : undefined}>
        <p className="micro gold">Test drives — private, never shown on the website</p>
        {car && car.id ? (
          <TestDrivePanel
            carId={car.id}
            vin={v.vin}
            vehicle={`${v.year || ""} ${v.make || ""} ${v.model || ""}`.trim()}
            notify={notify}
          />
        ) : (
          <p className="scan-hint">Save this car once, then come back to log test drives.</p>
        )}
      </div>

      {err && <p className="err">{err}</p>}

      <div className="form-acts">
        {!adder && (
          <button className="btn btn-gold" disabled={busy || uploading > 0} onClick={() => save(true)}>
            {busy ? "Saving…" : car ? "Save and publish" : "Publish to the website"}
          </button>
        )}
        <button className={"btn " + (adder ? "btn-gold" : "btn-navy")} disabled={busy || uploading > 0} onClick={() => save(false)}>
          {adder ? (busy ? "Saving…" : "Save car") : "Save as draft"}
        </button>
        <button className="linkish" onClick={onCancel}>
          Cancel
        </button>
      </div>

      {printDoc === "buyersGuide" && (
        <PrintPortal>
          <BuyerGuideDocument
            vehicle={v}
            warranty={{
              type: v.warrantyType,
              systems: v.warrantySystems,
              duration: v.warrantyDuration,
              pctLabor: v.warrantyPctLabor,
              pctParts: v.warrantyPctParts,
            }}
          />
        </PrintPortal>
      )}
      {printDoc === "odometer" && (
        <PrintPortal>
          <OdometerStatement vehicle={v} />
        </PrintPortal>
      )}
      {printDoc === "notReady" && (
        <PrintPortal>
          <NotReadyTag car={v} />
        </PrintPortal>
      )}
    </div>
  );
}

function Leads({ leads, onToggle, onDelete }) {
  if (!leads.length)
    return (
      <div className="empty">
        <Badge size={64} />
        <h3>No customer requests yet</h3>
        <p>When someone asks about a car on the website, their name and number land here.</p>
      </div>
    );

  const clean = (p) => p.replace(/[^0-9+]/g, "");

  return (
    <div className="rows">
      {leads.map((l) => (
        <div key={l.id} className={"row lead-row" + (l.handled ? " done" : "")}>
          <div className="row-main">
            <h3>{l.name}</h3>
            <p className="row-meta">
              <a href={`tel:${clean(l.phone)}`}>{l.phone}</a> · about the {l.carLabel} ({money(l.price)})
            </p>
            {l.note && <p className="lead-note">“{l.note}”</p>}
            <p className="micro">{new Date(l.at).toLocaleString()}</p>
          </div>
          <div className="row-acts">
            <a className="mini" href={`tel:${clean(l.phone)}`}>
              Call
            </a>
            <a className="mini" href={`sms:${clean(l.phone)}`}>
              Text
            </a>
            <button className="mini" onClick={() => onToggle(l)}>
              {l.handled ? "Mark new" : "Followed up"}
            </button>
            <button className="mini danger" onClick={() => onDelete(l)}>
              Delete
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ============================================================
   SALES — buyer's orders + records
   ============================================================ */
function SalesList({ sales: allSales, onNew, onEdit, onDelete }) {
  const [q, setQ] = useState("");
  const sales = allSales.filter((s) => {
    const v = s.vehicle || {};
    return vehicleMatches(q, v.year, v.make, v.model, v.trim, v.vin, s.buyer && s.buyer.name);
  });
  const finalizedSales = sales.filter((s) => s.finalized);
  const totalRevenue = finalizedSales.reduce((sum, s) => sum + saleTotals(s).totalDue, 0);
  const totalProfit = finalizedSales.reduce((sum, s) => sum + saleTotals(s).netProfit, 0);

  const exportCsv = () => {
    const csv = salesToCsv(sales);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `capital-auto-sales-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (!allSales.length)
    return (
      <div className="empty">
        <Badge size={64} />
        <h3>No sales recorded yet</h3>
        <p>Start a buyer's order from a car in Inventory, or start a blank one here.</p>
        <button className="btn btn-gold" onClick={onNew}>
          + New buyer's order
        </button>
      </div>
    );

  return (
    <>
      <div className="stats">
        <div>
          <strong>{finalizedSales.length}</strong>
          <em>Cars sold</em>
        </div>
        <div>
          <strong>{moneyCents(totalRevenue)}</strong>
          <em>Total collected</em>
        </div>
        <div>
          <strong>{moneyCents(totalProfit)}</strong>
          <em>Net profit</em>
        </div>
      </div>

      <div className="inv-head">
        <button className="btn btn-gold" onClick={onNew}>
          + New buyer's order
        </button>
        <button className="linkish" onClick={exportCsv}>
          Export CSV for taxes
        </button>
      </div>

      <VehicleSearch value={q} onChange={setQ} shown={sales.length} total={allSales.length} />

      <div className="rows">
        {sales.length === 0 && <p className="scan-hint">No sale matches that search.</p>}
        {sales.map((s) => {
          const t = saleTotals(s);
          const v = s.vehicle || {};
          return (
            <div key={s.id} className="row">
              <div className="row-main">
                <h3>
                  {v.year} {v.make} {v.model}
                  {v.trim ? ` ${v.trim}` : ""}
                </h3>
                <p className="row-meta">
                  {(s.buyer && s.buyer.name) || "No buyer name yet"} · {s.sale_date} · Total{" "}
                  {moneyCents(t.totalDue)} · Profit {moneyCents(t.netProfit)}
                  {s.updated_by &&
                    ` · ${s.updated_at && s.created_at && new Date(s.updated_at) - new Date(s.created_at) < 10000 ? "added" : "updated"} by ${s.updated_by} ${timeAgo(s.updated_at)}`}
                </p>
                <div className="chips">
                  {!(num(s.car_cost) > 0) && <span className="chip chip-warn">No purchase cost — profit too high</span>}
                  {s.finalized ? (
                    <span className="chip chip-live">Finalized</span>
                  ) : (
                    <span className="chip">Draft</span>
                  )}
                  {s.finalized && s.buyer && s.buyer.ownDmv ? (
                    <span className="chip">Buyer handles DMV</span>
                  ) : s.finalized && (s.buyer && s.buyer.dmvPaid ? (
                    <span className="chip chip-live">DMV paid{s.buyer.dmvPaidDate ? " " + s.buyer.dmvPaidDate : ""}</span>
                  ) : (
                    <span className="chip">DMV not yet paid</span>
                  ))}
                </div>
              </div>
              <div className="row-acts">
                <button className="mini" onClick={() => onEdit(s)}>
                  {s.finalized ? "View / print" : "Continue"}
                </button>
                <button className="mini danger" onClick={() => onDelete(s)}>
                  Delete
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/* ---------- Fleet-wide document search — for a dealer-board inquiry that
   isn't about one car in particular: pull everything by VIN, category, or
   date range, across every car and sale, including ones no longer listed. */
function DocumentsAudit({ notify, cars = [] }) {
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [docs, setDocs] = useState(null);
  const [loading, setLoading] = useState(false);

  const run = async (override) => {
    setLoading(true);
    try {
      const pick = cars.find((c) => c.id === (override !== undefined ? override : vehicleId));
      const rows = await fetchDocuments({
        carId: pick ? pick.id : undefined,
        vin: pick ? pick.vin : undefined,
        q: q.trim() || undefined,
        category: category || undefined,
        from: from ? `${from}T00:00:00` : undefined,
        to: to ? `${to}T23:59:59` : undefined,
      });
      setDocs(rows);
    } catch (e) {
      notify("Couldn't search documents.");
    }
    setLoading(false);
  };

  useEffect(() => {
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const view = async (doc) => {
    try {
      const url = await signedDocUrl(doc.path);
      window.open(url, "_blank", "noopener");
    } catch (e) {
      notify("Couldn't open that document.");
    }
  };

  const printDocFile = async (doc) => {
    notify("Getting it ready to print…");
    try {
      await printStoredDocument(doc);
    } catch (e) {
      notify("Couldn't print that one here — use View and print it from there.");
    }
  };

  return (
    <div className="form">
      <p className="micro gold">Search every document on file</p>
      <p className="scan-hint" style={{ marginBottom: 12 }}>
        For a dealer-board inquiry — finds documents by VIN, vehicle, or label, even for cars no
        longer in inventory.
      </p>
      <div className="docs-audit-filters">
        <select
          value={vehicleId}
          onChange={(e) => {
            setVehicleId(e.target.value);
            run(e.target.value);
          }}
          aria-label="Vehicle"
        >
          <option value="">All vehicles</option>
          {cars.map((c) => (
            <option key={c.id} value={c.id}>
              {title(c)}
              {c.vin ? ` — ${c.vin}` : ""}
              {c.sold ? " (sold)" : !c.published ? " (draft)" : ""}
            </option>
          ))}
        </select>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search VIN, vehicle, or label…"
          onKeyDown={(e) => e.key === "Enter" && run()}
        />
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {DOC_CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <span className="micro">to</span>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <button type="button" className="mini" onClick={run} disabled={loading}>
          {loading ? "Searching…" : "Search"}
        </button>
      </div>

      {docs === null || loading ? (
        <p className="scan-hint">Loading…</p>
      ) : docs.length === 0 ? (
        <p className="scan-hint">No documents match that search.</p>
      ) : (
        groupByVehicle(docs).map((g) => (
          <div key={g.key}>
            <p className="docs-group">
              {g.vehicle || "Not linked to a vehicle"}
              {g.vin && <em>VIN {g.vin}</em>}
              <em>
                {g.docs.length} document{g.docs.length === 1 ? "" : "s"}
              </em>
            </p>
            <ul className="docs-list">
              {g.docs.map((d) => (
                <li key={d.id}>
                  <span className={`doc-tag doc-${d.category}`}>{d.category}</span>
                  <span className="doc-name">{d.label || d.file_name}</span>
                  <span className="doc-date">{new Date(d.created_at).toLocaleDateString()}</span>
                  <button type="button" className="linkish" onClick={() => view(d)}>
                    View
                  </button>
                  <button type="button" className="linkish" onClick={() => printDocFile(d)}>
                    Print
                  </button>
                  {docPerms.canDelete && (
                    <button type="button" className="linkish danger" onClick={async () => (await removeDocument(d, notify)) && setDocs((x) => x.filter((y) => y.id !== d.id))}>
                      Delete
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}

// One group per vehicle, in the order each vehicle's newest document appears
// (the list arrives newest first). Documents are keyed by VIN, falling back to
// the car record, so a vehicle's paperwork stays together even when some of it
// was filed without the car's id.
function groupByVehicle(docs) {
  const groups = new Map();
  for (const d of docs) {
    const key = (d.vin || "").toUpperCase() || d.car_id || "none";
    if (!groups.has(key)) groups.set(key, { key, vehicle: d.vehicle || "", vin: d.vin || "", docs: [] });
    const g = groups.get(key);
    if (!g.vehicle && d.vehicle) g.vehicle = d.vehicle;
    g.docs.push(d);
  }
  return [...groups.values()];
}

/* ---------- Vehicle files — everything held on one vehicle, in one place.
   Va. Code § 46.2-1529 has dealers keep sales, purchases, titles, odometer
   statements and inspections for five years in a form that can be retrieved.
   This gathers a vehicle's buyer's order, documents, inspection and test
   drives under its VIN, so the file is still here after the car is sold or
   taken out of inventory, and can be printed as one packet. ---------- */
const dateText = (v) => {
  if (!v) return "";
  const s = String(v);
  const d = new Date(s.length === 10 ? `${s}T12:00:00` : s);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};

const STATUS_CHIP = { sold: "chip chip-sold", stock: "chip chip-live", removed: "chip chip-warn", unlinked: "chip" };

function vehicleFacts(rec) {
  const car = rec.car;
  const sv = (rec.sales[0] && rec.sales[0].vehicle) || {};
  const warranty = car ? car.warrantyType : rec.sales[0] && rec.sales[0].warranty_type;
  return [
    ["Year / make / model", car ? `${car.year} ${car.make} ${car.model}${car.trim ? " " + car.trim : ""}` : `${sv.year || ""} ${sv.make || ""} ${sv.model || ""}`.trim() || rec.label],
    ["VIN", rec.vin || "—"],
    ["Color", (car && car.color) || sv.color1 || "—"],
    ["Mileage", car ? miles(car.mileage) : sv.mileage ? miles(sv.mileage) : "—"],
    ["State safety inspection", car ? (car.safetyInspected ? `Passed${car.safetyInspectedDate ? " " + dateText(car.safetyInspectedDate) : ""}` : "Not recorded") : sv.stateInspectionNo ? `No. ${sv.stateInspectionNo}` : "—"],
    ["Warranty disclosed", (WARRANTY_TYPES.find((w) => w.value === warranty) || {}).label || "—"],
  ];
}

function VehicleFiles({ cars, sales, notify }) {
  const [docs, setDocs] = useState(null);
  const [drives, setDrives] = useState([]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [openKey, setOpenKey] = useState(null);

  useEffect(() => {
    let live = true;
    Promise.all([fetchDocuments({}), fetchAllTestDrives()])
      .then(([d, t]) => {
        if (!live) return;
        setDocs(d);
        setDrives(t);
      })
      .catch(() => {
        if (!live) return;
        notify("Couldn't load the document records.");
        setDocs([]);
      });
    return () => {
      live = false;
    };
  }, [notify]);

  const records = useMemo(
    () => (docs ? buildVehicleRecords({ cars, sales, documents: docs, drives }) : []),
    [cars, sales, docs, drives]
  );

  const open = openKey && records.find((r) => r.key === openKey);
  if (open) return <VehicleFile rec={open} onBack={() => setOpenKey(null)} notify={notify} onDocDeleted={(id) => setDocs((ds) => ds.filter((x) => x.id !== id))} />;

  const needle = q.trim().toLowerCase();
  const shown = records.filter((r) => {
    if (status && r.status !== status) return false;
    if (!needle) return true;
    const hay = [r.label, r.vin, r.buyer, ...r.docs.map((d) => `${d.label} ${d.file_name}`)].join(" ").toLowerCase();
    return hay.includes(needle);
  });

  const exportCsv = () => {
    const blob = new Blob([recordsToCsv(shown)], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vehicle-records-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="form">
      <p className="micro gold">Vehicle files</p>
      <p className="scan-hint" style={{ marginBottom: 12 }}>
        Everything held on one vehicle, in one place — the buyer's order, documents, inspection and
        test drives — and still here after it is sold or taken out of inventory. Virginia has dealers
        keep these records for {RETENTION_YEARS} years (Va. Code § 46.2-1529), and a sold car or a
        finalized sale can't be deleted from this site.
      </p>
      <div className="docs-audit-filters">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search VIN, vehicle, buyer or document…" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All vehicles</option>
          <option value="sold">Sold</option>
          <option value="stock">In inventory</option>
          <option value="removed">Removed from inventory</option>
        </select>
        <button type="button" className="mini" onClick={exportCsv} disabled={!shown.length}>
          Export list (CSV)
        </button>
      </div>

      {docs === null ? (
        <p className="scan-hint">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="scan-hint">No vehicle files match.</p>
      ) : (
        <div className="rows" style={{ marginTop: 14 }}>
          {shown.map((r) => (
            <div key={r.key} className="row">
              <div className="row-main">
                <h3>{r.label}</h3>
                <p className="row-meta">
                  {r.vin ? `VIN ${r.vin} · ` : ""}
                  {r.docs.length} document{r.docs.length === 1 ? "" : "s"} · {r.drives.length} test drive
                  {r.drives.length === 1 ? "" : "s"}
                  {r.saleDate ? ` · sold ${dateText(r.saleDate)}${r.buyer ? " to " + r.buyer : ""}` : ""}
                  {r.keepUntil ? ` · keep until ${dateText(r.keepUntil)}` : ""}
                </p>
                <div className="chips">
                  <span className={STATUS_CHIP[r.status]}>{STATUS_TEXT[r.status]}</span>
                </div>
              </div>
              <div className="row-acts">
                <button className="mini" onClick={() => setOpenKey(r.key)}>
                  Open file
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function VehicleFile({ rec, onBack, notify, onDocDeleted }) {
  const [printDoc, setPrintDoc] = usePrintDoc();
  const [loaded, setLoaded] = useState([]);
  const [prep, setPrep] = useState("");
  const [shopTickets, setShopTickets] = useState(null);
  useEffect(() => {
    let live = true;
    fetchTicketsForVehicle((rec.cars || []).map((c) => c.id), rec.vin)
      .then((t) => live && setShopTickets(t))
      .catch(() => live && setShopTickets([]));
    return () => {
      live = false;
    };
  }, [rec]);

  const view = async (d) => {
    try {
      window.open(await signedDocUrl(d.path), "_blank", "noopener");
    } catch (e) {
      notify("Couldn't open that document.");
    }
  };

  const printDocFile = async (d) => {
    notify("Getting it ready to print…");
    try {
      await printStoredDocument(d);
    } catch (e) {
      notify("Couldn't print that one here — use View and print it from there.");
    }
  };

  const partsOf = (sale) => {
    const s = { ...BLANK_SALE, ...sale };
    return { s, totals: saleTotals(s) };
  };

  // Every stored document becomes printable pages first (a photo is one page,
  // a PDF one per page), so the whole file prints in one go.
  const printWholeFile = async () => {
    const out = [];
    for (let i = 0; i < rec.docs.length; i++) {
      setPrep(`Loading document ${i + 1} of ${rec.docs.length}…`);
      try {
        out.push({ doc: rec.docs[i], ...(await loadDocumentPages(rec.docs[i])) });
      } catch (e) {
        out.push({ doc: rec.docs[i], pages: [], error: true });
      }
    }
    setLoaded(out);
    setPrep("");
    const failed = out.filter((x) => x.error).length;
    if (failed) {
      notify(`${failed} document${failed > 1 ? "s" : ""} couldn't be loaded for printing — they're listed on the cover sheet; print those from their View link.`);
    }
    setPrintDoc({ kind: "packet" });
  };

  const byCategory = DOC_CATEGORIES.map((c) => ({ ...c, items: rec.docs.filter((d) => d.category === c.value) })).filter((c) => c.items.length);
  const known = new Set(DOC_CATEGORIES.map((c) => c.value));
  const otherDocs = rec.docs.filter((d) => !known.has(d.category));
  if (otherDocs.length) byCategory.push({ value: "x", label: "Other", items: otherDocs });

  return (
    <div className="form">
      <div className="form-head">
        <h2>{rec.label}</h2>
        <button className="linkish" onClick={onBack}>
          ← All vehicle files
        </button>
      </div>
      <p className="scan-hint" style={{ marginTop: -10 }}>
        {rec.vin ? `VIN ${rec.vin}` : "No VIN on file"} · {STATUS_TEXT[rec.status]}
        {rec.keepUntil
          ? ` · keep until ${dateText(rec.keepUntil)} (${RETENTION_YEARS} years from the sale date — confirm the starting date with the Dealer Board)`
          : ""}
      </p>

      <div className="form-acts" style={{ marginTop: 10 }}>
        <button className="btn btn-gold" disabled={!!prep} onClick={printWholeFile}>
          {prep || "Print complete file"}
        </button>
      </div>
      <p className="scan-hint">
        Prints a cover sheet, the buyer's order and Buyers Guide, the test-drive log, and every stored
        document. In the print window choose "Save as PDF" to keep a digital copy.
      </p>

      <div className="cost-section">
        <p className="micro gold">Vehicle</p>
        <dl className="rec-dl">
          {vehicleFacts(rec).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="cost-section">
        <p className="micro gold">Sale — buyer's order</p>
        {rec.sales.length === 0 ? (
          <p className="scan-hint">No sale on file for this vehicle.</p>
        ) : (
          <ul className="docs-list">
            {rec.sales.map((sale) => {
              const { totals } = partsOf(sale);
              return (
                <li key={sale.id}>
                  <span className={"doc-tag " + (sale.finalized ? "doc-sale" : "doc-other")}>{sale.finalized ? "finalized" : "draft"}</span>
                  <span className="doc-name">
                    {(sale.buyer && sale.buyer.name) || "No buyer name"} · {dateText(sale.sale_date)} · total {moneyCents(totals.totalPrice)} ·{" "}
                    {sale.payment_type === "finance" ? "financed" : "cash"}
                  </span>
                  <button type="button" className="linkish" onClick={() => setPrintDoc({ kind: "order", sale })}>
                    Print buyer's order
                  </button>
                  <button type="button" className="linkish" onClick={() => setPrintDoc({ kind: "guide", sale })}>
                    Print Buyers Guide
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="cost-section">
        <p className="micro gold">Documents ({rec.docs.length})</p>
        {rec.docs.length === 0 ? (
          <p className="scan-hint">No documents filed for this vehicle yet. Add them from the car or sale form.</p>
        ) : (
          byCategory.map((c) => (
            <div key={c.value}>
              <p className="docs-group" style={{ marginTop: 12 }}>
                {c.label}
                <em>{c.items.length}</em>
              </p>
              <ul className="docs-list">
                {c.items.map((d) => (
                  <li key={d.id}>
                    <span className="doc-name">{d.label || d.file_name}</span>
                    <span className="doc-date">
                      filed {dateText(d.created_at)}
                      {d.uploaded_by ? ` by ${d.uploaded_by}` : ""}
                    </span>
                    <button type="button" className="linkish" onClick={() => view(d)}>
                      View
                    </button>
                    <button type="button" className="linkish" onClick={() => printDocFile(d)}>
                      Print
                    </button>
                    {docPerms.canDelete && (
                      <button type="button" className="linkish danger" onClick={async () => (await removeDocument(d, notify)) && onDocDeleted && onDocDeleted(d.id)}>
                        Delete
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </div>

      <div className="cost-section">
        <p className="micro gold">Shop &amp; repair tickets ({shopTickets ? shopTickets.length : "…"})</p>
        {shopTickets && shopTickets.length === 0 ? (
          <p className="scan-hint">No shop tickets for this vehicle.</p>
        ) : (
          <ul className="docs-list">
            {(shopTickets || []).map((t) => (
              <li key={t.id}>
                <span className="doc-name">
                  {t.num} · {STATUS_LABEL[t.status] || t.status}
                  {t.concern ? ` · ${t.concern.slice(0, 80)}` : ""}
                </span>
                <span className="doc-date">
                  {t.date}
                  {t.source === "outside" ? "" : ` · ${moneyCents(ticketTotals(t).total)}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="cost-section">
        <p className="micro gold">Test drives ({rec.drives.length})</p>
        {rec.drives.length === 0 ? (
          <p className="scan-hint">No test drives logged.</p>
        ) : (
          <ul className="docs-list">
            {rec.drives.map((t) => (
              <li key={t.id}>
                <span className="doc-name">
                  {t.driver_name || "—"}
                  {t.dealer_tag ? ` · plate ${t.dealer_tag}` : ""}
                  {t.salesperson ? ` · salesperson ${t.salesperson}` : ""}
                </span>
                <span className="doc-date">
                  out {new Date(t.out_at).toLocaleString()}
                  {t.in_at ? ` · back ${new Date(t.in_at).toLocaleString()}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {printDoc && printDoc.kind === "order" && (
        <PrintPortal>
          <SaleDocument s={partsOf(printDoc.sale).s} totals={partsOf(printDoc.sale).totals} />
        </PrintPortal>
      )}
      {printDoc && printDoc.kind === "guide" && (
        <PrintPortal>
          {(() => {
            const s = partsOf(printDoc.sale).s;
            return (
              <BuyerGuideDocument
                vehicle={s.vehicle}
                warranty={{ type: s.warranty_type, systems: s.warranty_systems, duration: s.warranty_duration, pctLabor: s.warranty_pct_labor, pctParts: s.warranty_pct_parts }}
                serviceContract={num(s.service_contract_amount) > 0}
              />
            );
          })()}
        </PrintPortal>
      )}
      {printDoc && printDoc.kind === "packet" && (
        <PrintPortal>
          <RecordPacket rec={rec} loaded={loaded} partsOf={partsOf} />
        </PrintPortal>
      )}
    </div>
  );
}

// The printed packet: cover sheet with an index, then the buyer's order and
// Buyers Guide for each sale, the test-drive log, and every stored document,
// each on its own page(s).
function RecordPacket({ rec, loaded, partsOf }) {
  const failed = loaded.filter((x) => x.error);
  return (
    <div className="print-area rec-packet">
      <section className="rec-cover">
        <p className="rec-dealer">
          {DEALER.legalName} — {DEALER.address}, {DEALER.city}
          {DEALER.licenseNo ? ` — VA Dealer Lic # ${DEALER.licenseNo}` : ""}
        </p>
        <h1>VEHICLE RECORD FILE</h1>
        <table>
          <tbody>
            {vehicleFacts(rec).map(([k, v]) => (
              <tr key={k}>
                <th>{k}</th>
                <td>{v}</td>
              </tr>
            ))}
            <tr>
              <th>Status</th>
              <td>{STATUS_TEXT[rec.status]}</td>
            </tr>
            {rec.saleDate && (
              <tr>
                <th>Sold</th>
                <td>
                  {dateText(rec.saleDate)}
                  {rec.buyer ? ` to ${rec.buyer}` : ""}
                </td>
              </tr>
            )}
            {rec.keepUntil && (
              <tr>
                <th>Keep until</th>
                <td>{dateText(rec.keepUntil)} ({RETENTION_YEARS} years from the sale date, Va. Code § 46.2-1529)</td>
              </tr>
            )}
          </tbody>
        </table>

        <h2>Contents</h2>
        <ol>
          {rec.sales.map((sale) => (
            <li key={sale.id}>
              Buyer's order and Buyers Guide — {(sale.buyer && sale.buyer.name) || "no buyer name"}, {dateText(sale.sale_date)}
              {sale.finalized ? "" : " (draft, not finalized)"}
            </li>
          ))}
          {rec.drives.length > 0 && <li>Test-drive log ({rec.drives.length})</li>}
          {loaded.map(({ doc, pages, total, truncated, error }) => (
            <li key={doc.id}>
              {doc.label || doc.file_name} — {doc.category}, filed {dateText(doc.created_at)}
              {doc.uploaded_by ? ` by ${doc.uploaded_by}` : ""}
              {error ? " — NOT PRINTED: could not be loaded; print it from its View link" : ` — ${pages.length} page${pages.length === 1 ? "" : "s"}`}
              {truncated ? ` (first ${pages.length} of ${total} pages)` : ""}
            </li>
          ))}
          {rec.sales.length === 0 && rec.drives.length === 0 && loaded.length === 0 && <li>No records have been filed for this vehicle.</li>}
        </ol>
        {failed.length > 0 && <p className="rec-warn">{failed.length} document(s) above could not be loaded for printing.</p>}
        <p className="rec-foot">Printed {new Date().toLocaleString()}</p>
      </section>

      {rec.sales.map((sale) => {
        const { s, totals } = partsOf(sale);
        return (
          <React.Fragment key={sale.id}>
            <div className="rec-section">
              <SaleDocument s={s} totals={totals} />
            </div>
            <div className="rec-section">
              <BuyerGuideDocument
                vehicle={s.vehicle}
                warranty={{ type: s.warranty_type, systems: s.warranty_systems, duration: s.warranty_duration, pctLabor: s.warranty_pct_labor, pctParts: s.warranty_pct_parts }}
                serviceContract={num(s.service_contract_amount) > 0}
              />
            </div>
          </React.Fragment>
        );
      })}

      {rec.drives.length > 0 && (
        <section className="rec-section">
          <h2>Test-drive log</h2>
          <table className="rec-table">
            <thead>
              <tr>
                <th>Out</th>
                <th>Back</th>
                <th>Driver</th>
                <th>Plate</th>
                <th>Who drove</th>
                <th>Salesperson</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {rec.drives.map((t) => (
                <tr key={t.id}>
                  <td>{new Date(t.out_at).toLocaleString()}</td>
                  <td>{t.in_at ? new Date(t.in_at).toLocaleString() : "—"}</td>
                  <td>{t.driver_name || "—"}</td>
                  <td>{t.dealer_tag || "—"}</td>
                  <td>{(OPERATOR_TYPES.find((o) => o.value === t.operator_type) || {}).label || t.operator_type}</td>
                  <td>{t.salesperson || "—"}</td>
                  <td>{t.notes || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {loaded.flatMap(({ doc, pages, total }) =>
        pages.map((src, p) => (
          <section key={`${doc.id}-${p}`} className="rec-section rec-docpage">
            <p className="rec-cap">
              {doc.label || doc.file_name} · {doc.category} · filed {dateText(doc.created_at)}
              {doc.uploaded_by ? ` by ${doc.uploaded_by}` : ""} · page {p + 1} of {total}
            </p>
            <img src={src} alt="" />
          </section>
        ))
      )}
    </div>
  );
}

/* ---------- Team roster — admin-only. Adding/removing people is done in
   the Supabase dashboard (no separate invite flow, so no new credential
   this app needs to hold) — this just lets the admin see who has access
   and flip someone between partner and admin. */
function TeamPanel({ notify, myId }) {
  const [team, setTeam] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      setTeam(await fetchTeam());
    } catch (e) {
      notify("Couldn't load the team list.");
    }
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleRole = async (person, nextRole) => {
    if (nextRole === person.role) return;
    if (
      person.id === myId &&
      nextRole !== "admin" &&
      !window.confirm("This removes your own admin access. Continue?")
    ) {
      return;
    }
    setBusyId(person.id);
    try {
      await setTeamRole(person.id, nextRole);
      setTeam((t) => t.map((p) => (p.id === person.id ? { ...p, role: nextRole } : p)));
      notify(`${person.email || "That user"} is now ${nextRole}.`);
    } catch (e) {
      notify("Couldn't change that role.");
    }
    setBusyId(null);
  };

  return (
    <div className="form">
      <p className="micro gold">Team</p>
      <p className="scan-hint" style={{ marginBottom: 12 }}>
        <b>Partners</b> can add cars, run sales, and see everything you can — the only thing kept
        admin-only is this screen. A <b>mechanic</b> sees repair work tickets only (no sales, costs, documents or
        money). To add someone, create their login in the Supabase dashboard (Authentication → Users → Add
        user); they show up here as a partner — switch them to Mechanic or Lister right away if that is what they are. A <b>lister</b> can only add new cars (saved as drafts) — they cannot change or delete anything.
      </p>
      {team === null ? (
        <p className="scan-hint">Loading…</p>
      ) : (
        <ul className="docs-list">
          {team.map((p) => (
            <li key={p.id}>
              <span className={"doc-tag " + (p.role === "admin" ? "doc-sale" : "doc-other")}>{p.role}</span>
              <span className="doc-name">
                {p.email || p.id} {p.id === myId && <em>(you)</em>}
              </span>
              <span className="doc-date">joined {new Date(p.created_at).toLocaleDateString()}</span>
              <select value={p.role} disabled={busyId === p.id} onChange={(e) => toggleRole(p, e.target.value)} aria-label="Role">
                <option value="admin">Admin</option>
                <option value="partner">Partner</option>
                <option value="mechanic">Mechanic</option>
                <option value="lister">Lister (add cars only)</option>
              </select>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CarPicker({ cars, onPick }) {
  const [q, setQ] = useState("");
  const matches = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return [];
    return cars
      .filter((c) => `${c.year} ${c.make} ${c.model} ${c.trim} ${c.vin}`.toLowerCase().includes(query))
      .slice(0, 8);
  }, [cars, q]);

  return (
    <div className="carpicker">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search your inventory by year, make, model or VIN…"
      />
      {matches.length > 0 && (
        <div className="carpicker-list">
          {matches.map((c) => (
            <button key={c.id} type="button" onClick={() => onPick(c)}>
              {title(c)} — {money(c.price)}
              {c.sold ? " (sold)" : ""}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// One expense line per shop ticket, so each ticket and its price is visible on the sale.
export const isShopLine = (x) => { const l = (x && x.label) || ""; return l.startsWith("Shop work (tickets") || l.startsWith("Shop ticket "); };
const shopLines = (g) => g.items.map((i) => ({ label: `Shop ticket ${i.num}${i.desc ? " — " + i.desc : ""}`, amount: i.amount }));

function SaleForm({ initial, cars, onCancel, onSaved, notify }) {
  const existing = initial.sale || null;
  const [s, setS] = useState(() =>
    existing
      ? { ...BLANK_SALE, ...existing }
      : { ...BLANK_SALE, sale_date: todayLocal(), processing_fee: DEALER.processingFee || "" }
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [printDoc, setPrintDoc] = usePrintDoc(); // null | 'buyersOrder' | 'buyersGuide'
  const [pendingDocs, setPendingDocs] = useState([]);
  const startedFromCar = useRef(false);

  const pickCar = useCallback((car) => {
    setS((prev) => ({
      ...prev,
      car_id: car.id,
      vehicle: {
        ...prev.vehicle,
        year: car.year,
        make: car.make,
        model: car.model,
        trim: car.trim || "",
        color1: car.color || prev.vehicle.color1 || "",
        vin: car.vin || "",
        mileage: car.mileage,
      },
      vehicle_price: car.price,
      // Freeze the car's current disclosed warranty terms onto this sale —
      // if the terms change later for the next buyer, this sale keeps what
      // actually applied at the time.
      warranty_type: car.warrantyType || "as_is",
      warranty_systems: car.warrantySystems || "",
      warranty_duration: car.warrantyDuration || "",
      warranty_pct_labor: car.warrantyPctLabor || 0,
      warranty_pct_parts: car.warrantyPctParts || 0,
    }));
    fetchCarCost(car.id)
      .then((c) => {
        if (c) setS((prev) => ({ ...prev, car_cost: c.cost || 0, car_expenses: c.expenses || [], buyer: c.deal && !(prev.buyer && prev.buyer.deal) ? { ...prev.buyer, deal: c.deal } : prev.buyer }));
      })
      .catch(() => {})
      // Shop work done on this car in our own repair bays: its real cost counts
      // against the profit. It's a normal expense line — delete it if the same
      // repair was already entered by hand on the car. (Runs after the cost
      // above has loaded so it isn't overwritten.)
      .then(() => fetchCarRecon(car.id, car.vin))
      .then((g) => {
        if (!g || !(g.cost > 0)) {
          setS((prev) => ((prev.car_expenses || []).some(isShopLine) ? { ...prev, car_expenses: prev.car_expenses.filter((x) => !isShopLine(x)) } : prev));
          return;
        }
        setS((prev) => {
          return { ...prev, car_expenses: [...(prev.car_expenses || []).filter((x) => !isShopLine(x)), ...shopLines(g)] };
        });
      })
      .catch(() => {});
  }, []);

  // Pull the shop-ticket cost for this car into the expenses again (e.g. a ticket was
  // saved after this sale was started). Replaces the earlier "Shop work" line.
  const refreshShopCost = async () => {
    if (!s.car_id) return;
    try {
      const g = await fetchCarRecon(s.car_id, s.vehicle && s.vehicle.vin);
      setS((prev) => {
        const rest = (prev.car_expenses || []).filter((x) => !isShopLine(x));
        if (!g || !(g.cost > 0)) {
          notify("No shop-ticket cost found for this car. Check the ticket is a Dealer-inventory ticket linked to this car, and that parts have an “our cost each”.");
          return { ...prev, car_expenses: rest };
        }
        notify(`${g.items.length} shop ticket${g.items.length === 1 ? "" : "s"} added — ${moneyCents(g.cost)} in all.`);
        return { ...prev, car_expenses: [...rest, ...shopLines(g)] };
      });
    } catch (e) {
      notify("Couldn't read the shop tickets.");
    }
  };

  useEffect(() => {
    if (existing || startedFromCar.current) return;
    if (initial.car) {
      startedFromCar.current = true;
      pickCar(initial.car);
    }
  }, [existing, initial.car, pickCar]);

  // Keep the VA sales tax in sync with the taxable sale price. A finalized
  // sale keeps the tax it was written with — reopening it to print must not
  // change the figure the buyer signed.
  const locked = !!(existing && existing.finalized);
  // The buyer may choose to pay the 4.15% tax to DMV himself when he titles the
  // car, instead of paying it to us on this order. Then it isn't collected here
  // (tax of 0 on the order); the estimate is still printed for his information.
  const atDmv = !!(s.buyer && s.buyer.taxAtDmv);
  // A finalized sale keeps its tax figure, except when the "buyer pays at DMV"
  // box is changed on it (e.g. tax was collected by mistake and is being returned).
  const wasAtDmv = !!(existing && existing.buyer && existing.buyer.taxAtDmv);
  useEffect(() => {
    let tax;
    if (locked) {
      if (atDmv === wasAtDmv) tax = Number(existing.sales_tax) || 0;
      else tax = atDmv ? 0 : calcVaTax(num(s.vehicle_price) + num(s.accessories) + num(s.processing_fee));
    } else {
      tax = atDmv ? 0 : calcVaTax(num(s.vehicle_price) + num(s.accessories) + num(s.processing_fee));
    }
    setS((prev) => (Number(prev.sales_tax) === tax ? prev : { ...prev, sales_tax: tax }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, atDmv, wasAtDmv, s.vehicle_price, s.accessories, s.processing_fee]);

  const set = (path) => (e) =>
    setS((prev) => setPath(prev, path, e.target.type === "checkbox" ? e.target.checked : e.target.value));
  const totals = saleTotals(s);

  const buildPayload = () => ({
    car_id: s.car_id,
    sale_date: s.sale_date,
    stock_number: s.stock_number,
    vehicle: s.vehicle,
    buyer: s.buyer,
    co_buyer_name: s.co_buyer_name,
    trade_in: s.trade_in,
    insurance: s.insurance,
    lien_holder: s.lien_holder,
    remarks: s.remarks,
    salesperson: s.salesperson,
    vehicle_price: num(s.vehicle_price),
    accessories: num(s.accessories),
    service_contract_amount: num(s.service_contract_amount),
    processing_fee: num(s.processing_fee),
    gross_trade_allowance: num(s.gross_trade_allowance),
    trade_payoff: num(s.trade_payoff),
    sales_tax: num(s.sales_tax),
    license_fee: num(s.license_fee),
    title_fee: num(s.title_fee),
    registration_fee: num(s.registration_fee),
    highway_use_fee: num(s.highway_use_fee),
    dealer_biz_tax: num(s.dealer_biz_tax),
    online_filing_fee: num(s.online_filing_fee),
    other_charges: s.other_charges,
    deposit: num(s.deposit),
    down_payment: num(s.down_payment),
    payment_type: s.payment_type,
    car_cost: num(s.car_cost),
    car_expenses: s.car_expenses,
    uninsured_motor_vehicle_fee: num(s.uninsured_motor_vehicle_fee),
    warranty_type: s.warranty_type || "as_is",
    warranty_systems: s.warranty_systems || "",
    warranty_duration: s.warranty_duration || "",
    warranty_pct_labor: num(s.warranty_pct_labor),
    warranty_pct_parts: num(s.warranty_pct_parts),
    buyers_guide_signed: !!s.buyers_guide_signed,
  });

  const save = async (finalize) => {
    if (finalize && !(s.buyer.name || "").trim()) {
      setErr("Add the buyer's name before finalizing.");
      return;
    }
    setErr("");
    setBusy(true);
    const payload = { ...buildPayload(), finalized: finalize || !!(existing && existing.finalized) };
    try {
      const saved = existing ? await updateSale(existing.id, payload) : await createSale(payload);
      if (finalize && saved.car_id) {
        try {
          await updateCar(saved.car_id, { sold: true, stage: "sold" });
        } catch (e) {
          notify("Sale saved, but couldn't mark the car sold — do it from Inventory.");
        }
      }
      if (pendingDocs.length) {
        const v = saved.vehicle || {};
        const vehicleLabel = `${v.year || ""} ${v.make || ""} ${v.model || ""}`.trim();
        let failed = 0;
        for (const p of pendingDocs) {
          try {
            await uploadDocument(p.file, {
              saleId: saved.id,
              carId: saved.car_id || null,
              category: p.category,
              label: p.label,
              vin: v.vin || "",
              vehicle: vehicleLabel,
            });
          } catch (e) {
            failed++;
          }
        }
        if (failed) notify(`${failed} attached document${failed > 1 ? "s" : ""} couldn't be saved.`);
      }
      onSaved(saved, finalize);
    } catch (e) {
      setErr("That didn't save. Check your connection and try again.");
    }
    setBusy(false);
  };

  return (
    <div className="form saleform">
      <div className="form-head">
        <h2>{existing ? "Buyer's order" : "New buyer's order"}</h2>
        <button className="linkish" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {s.updated_by && (
        <p className="scan-hint" style={{ marginTop: -12, marginBottom: 16 }}>
          Last updated by {s.updated_by} {timeAgo(s.updated_at)}.
        </p>
      )}

      {!s.car_id && (
        <div className="sale-section">
          <p className="micro gold">Pick the car being sold</p>
          <CarPicker cars={cars} onPick={pickCar} />
        </div>
      )}

      <div className="sale-grid">
        <div>
          <div className="sale-section">
            <p className="micro gold">Order</p>
            <div className="fields">
              <label>
                <span>Date</span>
                <input type="date" value={s.sale_date} onChange={set("sale_date")} />
              </label>
              <label>
                <span>Stock #</span>
                <input value={s.stock_number} onChange={set("stock_number")} />
              </label>
              <label>
                <span>Salesperson</span>
                <input value={s.salesperson} onChange={set("salesperson")} />
              </label>
            </div>
          </div>

          <div className="sale-section">
            <p className="micro gold">Buyer information</p>
            <div className="fields">
              <label className="full">
                <span>Name</span>
                <input value={s.buyer.name} onChange={set("buyer.name")} />
              </label>
              <label className="full">
                <span>Address</span>
                <input value={s.buyer.address} onChange={set("buyer.address")} />
              </label>
              <label>
                <span>City</span>
                <input value={s.buyer.city} onChange={set("buyer.city")} />
              </label>
              <label>
                <span>State</span>
                <input value={s.buyer.state} onChange={set("buyer.state")} />
              </label>
              <label>
                <span>Zip</span>
                <input value={s.buyer.zip} onChange={set("buyer.zip")} />
              </label>
              <label>
                <span>Email</span>
                <input value={s.buyer.email} onChange={set("buyer.email")} />
              </label>
              <label>
                <span>Home phone</span>
                <input value={s.buyer.homePhone} onChange={set("buyer.homePhone")} />
              </label>
              <label>
                <span>Cell phone</span>
                <input value={s.buyer.cellPhone} onChange={set("buyer.cellPhone")} />
              </label>
              <label>
                <span>Work phone</span>
                <input value={s.buyer.workPhone} onChange={set("buyer.workPhone")} />
              </label>
              <label>
                <span>DL / State ID #</span>
                <input value={s.buyer.dlNumber} onChange={set("buyer.dlNumber")} />
              </label>
              <label>
                <span>DL state</span>
                <input value={s.buyer.dlState} onChange={set("buyer.dlState")} />
              </label>
              <label>
                <span>DOB</span>
                <input type="date" value={s.buyer.dob} onChange={set("buyer.dob")} />
              </label>
              <label>
                <span>County</span>
                <input value={s.buyer.county} onChange={set("buyer.county")} />
              </label>
              <label>
                <span>DL exp. date</span>
                <input type="date" value={s.buyer.dlExp} onChange={set("buyer.dlExp")} />
              </label>
              <label className="full">
                <span>Co-buyer name (optional)</span>
                <input value={s.co_buyer_name} onChange={set("co_buyer_name")} />
              </label>
            </div>
          </div>

          <div className="sale-section">
            <p className="micro gold">Vehicle information</p>
            <div className="fields">
              <label>
                <span>New / Used / Demo</span>
                <select value={s.vehicle.newUsed} onChange={set("vehicle.newUsed")}>
                  <option>Used</option>
                  <option>New</option>
                  <option>Demo</option>
                </select>
              </label>
              <label>
                <span>Year</span>
                <input value={s.vehicle.year} onChange={set("vehicle.year")} inputMode="numeric" />
              </label>
              <label>
                <span>Make</span>
                <input value={s.vehicle.make} onChange={set("vehicle.make")} />
              </label>
              <label>
                <span>Model</span>
                <input value={s.vehicle.model} onChange={set("vehicle.model")} />
              </label>
              <label>
                <span>Trim</span>
                <input value={s.vehicle.trim} onChange={set("vehicle.trim")} />
              </label>
              <label>
                <span>Body</span>
                <input value={s.vehicle.body} onChange={set("vehicle.body")} placeholder="Sedan, SUV…" />
              </label>
              <label>
                <span>Color 1</span>
                <input value={s.vehicle.color1} onChange={set("vehicle.color1")} />
              </label>
              <label>
                <span>Color 2</span>
                <input value={s.vehicle.color2} onChange={set("vehicle.color2")} />
              </label>
              <label>
                <span>Style</span>
                <input value={s.vehicle.style} onChange={set("vehicle.style")} />
              </label>
              <label>
                <span>Cylinders</span>
                <input value={s.vehicle.cyl} onChange={set("vehicle.cyl")} />
              </label>
              <label>
                <span>Transmission</span>
                <input value={s.vehicle.trans} onChange={set("vehicle.trans")} placeholder="Automatic" />
              </label>
              <label>
                <span>Mileage</span>
                <input value={s.vehicle.mileage} onChange={set("vehicle.mileage")} inputMode="numeric" />
              </label>
              <label className="full">
                <span>VIN</span>
                <input value={s.vehicle.vin} onChange={set("vehicle.vin")} />
              </label>
              <label>
                <span>Vehicle garaged in (locality)</span>
                <input value={s.vehicle.garaged} onChange={set("vehicle.garaged")} placeholder="Henrico County" />
              </label>
              <label>
                <span>Delivery date</span>
                <input type="date" value={s.vehicle.deliveryDate} onChange={set("vehicle.deliveryDate")} />
              </label>
              <label>
                <span>State inspection #</span>
                <input value={s.vehicle.stateInspectionNo} onChange={set("vehicle.stateInspectionNo")} />
              </label>
              <label>
                <span>Transfer tag #</span>
                <input value={s.vehicle.transferTagNo} onChange={set("vehicle.transferTagNo")} />
              </label>
              <label>
                <span>Temporary tag #</span>
                <input value={s.vehicle.tempTagNo} onChange={set("vehicle.tempTagNo")} />
              </label>
              <label className="full">
                <span>Modifications</span>
                <input value={s.vehicle.modifications} onChange={set("vehicle.modifications")} />
              </label>
            </div>
          </div>

          <div className="sale-section">
            <p className="micro gold">Trade-in (optional)</p>
            <div className="fields">
              <label>
                <span>Year</span>
                <input value={s.trade_in.year} onChange={set("trade_in.year")} inputMode="numeric" />
              </label>
              <label>
                <span>Make</span>
                <input value={s.trade_in.make} onChange={set("trade_in.make")} />
              </label>
              <label>
                <span>Model</span>
                <input value={s.trade_in.model} onChange={set("trade_in.model")} />
              </label>
              <label>
                <span>Body</span>
                <input value={s.trade_in.body} onChange={set("trade_in.body")} />
              </label>
              <label>
                <span>Color</span>
                <input value={s.trade_in.color} onChange={set("trade_in.color")} />
              </label>
              <label>
                <span>Mileage</span>
                <input value={s.trade_in.mileage} onChange={set("trade_in.mileage")} inputMode="numeric" />
              </label>
              <label className="full">
                <span>VIN</span>
                <input value={s.trade_in.vin} onChange={set("trade_in.vin")} />
              </label>
              <label>
                <span>Fuel type</span>
                <input value={s.trade_in.fuelType} onChange={set("trade_in.fuelType")} />
              </label>
              <label>
                <span>Title #</span>
                <input value={s.trade_in.titleNo} onChange={set("trade_in.titleNo")} />
              </label>
              <label>
                <span>Balance owed to</span>
                <input value={s.trade_in.balanceOwedTo} onChange={set("trade_in.balanceOwedTo")} />
              </label>
              <label>
                <span>Balance owed</span>
                <input value={s.trade_in.balanceOwed} onChange={set("trade_in.balanceOwed")} inputMode="decimal" />
              </label>
              <label>
                <span>Lien account #</span>
                <input value={s.trade_in.accountNo} onChange={set("trade_in.accountNo")} />
              </label>
              <label>
                <span>Additional liens</span>
                <input value={s.trade_in.additionalLiens} onChange={set("trade_in.additionalLiens")} />
              </label>
              <label>
                <span>Good through</span>
                <input type="date" value={s.trade_in.goodThrough} onChange={set("trade_in.goodThrough")} />
              </label>
              <label>
                <span>Quoted by</span>
                <input value={s.trade_in.quotedBy} onChange={set("trade_in.quotedBy")} />
              </label>
            </div>
          </div>

          <div className="sale-section">
            <p className="micro gold">Insurance (optional)</p>
            <div className="fields">
              <label>
                <span>Company</span>
                <input value={s.insurance.company} onChange={set("insurance.company")} />
              </label>
              <label>
                <span>Policy #</span>
                <input value={s.insurance.policy} onChange={set("insurance.policy")} />
              </label>
              <label>
                <span>Agent</span>
                <input value={s.insurance.agent} onChange={set("insurance.agent")} />
              </label>
              <label>
                <span>Contact</span>
                <input value={s.insurance.contact} onChange={set("insurance.contact")} />
              </label>
              <label>
                <span>Phone</span>
                <input value={s.insurance.phone} onChange={set("insurance.phone")} />
              </label>
              <label>
                <span>Expiration date</span>
                <input type="date" value={s.insurance.expDate} onChange={set("insurance.expDate")} />
              </label>
            </div>
          </div>

          <div className="sale-section">
            <p className="micro gold">Lien holder (if financed)</p>
            <div className="fields">
              <label className="full">
                <span>Company</span>
                <input value={s.lien_holder.company} onChange={set("lien_holder.company")} />
              </label>
              <label className="full">
                <span>Street</span>
                <input value={s.lien_holder.street} onChange={set("lien_holder.street")} />
              </label>
              <label className="full">
                <span>City, state, zip</span>
                <input value={s.lien_holder.cityStateZip} onChange={set("lien_holder.cityStateZip")} />
              </label>
            </div>
          </div>

          <div className="sale-section">
            <p className="micro gold">Remarks</p>
            <textarea value={s.remarks} onChange={set("remarks")} rows={3} />
          </div>
        </div>

        <aside className="settle">
          <p className="micro gold">Settlement</p>

          <label>
            <span>Vehicle price</span>
            <input value={s.vehicle_price} onChange={set("vehicle_price")} inputMode="decimal" />
          </label>
          <label>
            <span>Accessories</span>
            <input value={s.accessories} onChange={set("accessories")} inputMode="decimal" />
          </label>
          <label>
            <span>Processing fee</span>
            <input value={s.processing_fee} onChange={set("processing_fee")} inputMode="decimal" />
          </label>
          <div className="settle-row strong">
            <span>Cash price</span>
            <strong>{moneyCents(totals.cashPrice)}</strong>
          </div>

          <label>
            <span>Gross trade-in allowance</span>
            <input value={s.gross_trade_allowance} onChange={set("gross_trade_allowance")} inputMode="decimal" />
          </label>
          <label>
            <span>Less payoff</span>
            <input value={s.trade_payoff} onChange={set("trade_payoff")} inputMode="decimal" />
          </label>
          <div className="settle-row strong">
            <span>Net trade-in allowance</span>
            <strong>{moneyCents(totals.netTradeAllowance)}</strong>
          </div>
          <div className="settle-row strong">
            <span>Subtotal</span>
            <strong>{moneyCents(totals.subtotal)}</strong>
          </div>

          <Rule />
          <p className="micro">Taxes &amp; fees</p>
          <div className="settle-row">
            <span>{atDmv ? "VA sales & use tax — buyer pays DMV directly" : "4.15% VA sales & use tax"}</span>
            <strong>{moneyCents(s.sales_tax)}</strong>
          </div>
          <label className="check" style={{ gridColumn: "1 / -1" }}>
            <input
              type="checkbox"
              checked={!!(s.buyer && s.buyer.ownDmv)}
              onChange={(e) => {
                const on = e.target.checked;
                setS((prev) => ({
                  ...prev,
                  buyer: { ...prev.buyer, ownDmv: on, taxAtDmv: on },
                  title_fee: on ? 0 : 15,
                  registration_fee: on ? 0 : 30.75,
                }));
              }}
            />
            <span>Customer does their own DMV work — tax, title and registration paid by the buyer at DMV (none collected here). Prints the remark with dealer &amp; buyer initials.</span>
          </label>
          <label className="check" style={{ gridColumn: "1 / -1" }}>
            <input type="checkbox" checked={atDmv} onChange={set("buyer.taxAtDmv")} />
            <span>Buyer will pay the sales &amp; use tax to DMV himself (not collected on this order)</span>
          </label>
          <p className="scan-hint" style={{ marginTop: -4 }}>
            {atDmv
              ? `Left off this order's total. DMV will charge him about ${moneyCents(calcVaTax(totals.cashPrice))} when he titles the car; the order says so.`
              : "Figured on the full cash price above ($75 minimum). Virginia gives no tax credit for a trade-in, so the trade doesn't lower this."}
          </p>
          {locked && atDmv !== wasAtDmv && (
            <p className="scan-hint warn">
              This sale was already finalized, so this changes the signed order. Click “Save without finalizing” (it stays finalized), then print a corrected Buyer's Order for the buyer to sign. Keep the old signed copy in the file, and note the refund of the tax in the Document archive.
            </p>
          )}
          <label>
            <span>License fee</span>
            <input value={s.license_fee} onChange={set("license_fee")} inputMode="decimal" />
          </label>
          <label>
            <span>Title fee</span>
            <input value={s.title_fee} onChange={set("title_fee")} inputMode="decimal" />
          </label>
          <label>
            <span>Registration fee</span>
            <input value={s.registration_fee} onChange={set("registration_fee")} inputMode="decimal" />
          </label>
          <p className="scan-hint" style={{ gridColumn: "1 / -1", marginTop: -8 }}>
            $30.75 default is for a passenger vehicle 4,000 lbs or less (current VA DMV fee chart).
            4,001–6,500 lbs is $35.75; pickups 6,501–10,000 lbs are $44.75 — adjust above if this
            vehicle is heavier.
          </p>
          <label>
            <span>Highway use fee</span>
            <input value={s.highway_use_fee} onChange={set("highway_use_fee")} inputMode="decimal" />
          </label>
          <p className="scan-hint" style={{ gridColumn: "1 / -1", marginTop: -8 }}>
            Only applies to vehicles rated 25+ combined MPG and EVs, and the amount depends on the
            vehicle's fuel economy. DMV resets the chart every July 1. Leave at 0 unless this vehicle
            qualifies; look up the exact figure at dmv.virginia.gov/vehicles/taxes-fees/highway-use.
          </p>
          <label>
            <span>Dealer's business license tax</span>
            <input value={s.dealer_biz_tax} onChange={set("dealer_biz_tax")} inputMode="decimal" />
          </label>
          <label>
            <span>On-line systems filing fee</span>
            <input value={s.online_filing_fee} onChange={set("online_filing_fee")} inputMode="decimal" />
          </label>
          <label>
            <span>Service contract amount</span>
            <input value={s.service_contract_amount} onChange={set("service_contract_amount")} inputMode="decimal" />
          </label>
          {Number(s.service_contract_amount) > 0 && (
            <p className="scan-hint" style={{ marginTop: -6 }}>
              Sales tax on service contract: {moneyCents(totals.serviceContractTax)} (
              {SERVICE_CONTRACT_TAX_RATE * 100}% retail sales tax on half the price). A contract issued
              by a licensed insurance company isn't taxed — enter that one under Other charges instead.
            </p>
          )}
          <p className="micro" style={{ marginTop: 10 }}>
            Other charges
          </p>
          <LineItems items={s.other_charges} onChange={(v) => setS((prev) => ({ ...prev, other_charges: v }))} addLabel="Add charge" />

          <div className="settle-row strong big">
            <span>Total due</span>
            <strong>{moneyCents(totals.totalDue)}</strong>
          </div>

          <Rule />
          <p className="micro">Credit</p>
          <label>
            <span>Deposit</span>
            <input value={s.deposit} onChange={set("deposit")} inputMode="decimal" />
          </label>
          <label>
            <span>Total down payment</span>
            <input value={s.down_payment} onChange={set("down_payment")} inputMode="decimal" />
          </label>
          {s.payment_type !== "finance" && totals.balanceDue > 0.005 && (
            <button
              type="button"
              className="mini"
              onClick={() =>
                setS((prev) => ({ ...prev, down_payment: String(Math.round((num(prev.down_payment) + saleTotals(prev).balanceDue) * 100) / 100) }))
              }
            >
              Customer paid the full balance — add it as payment
            </button>
          )}
          <div className="settle-row strong">
            <span>Total credit</span>
            <strong>{moneyCents(totals.totalCredit)}</strong>
          </div>
          <div className="settle-row strong big">
            <span>Balance due</span>
            <strong>{moneyCents(totals.balanceDue)}</strong>
          </div>

          <label>
            <span>Payment type</span>
            <select value={s.payment_type} onChange={set("payment_type")}>
              <option value="cash">Cash</option>
              <option value="finance">Finance</option>
            </select>
          </label>

          {s.car_id && (
            <>
              <Rule />
              <p className="micro gold">Our cost on this car — private, not printed on the buyer's order</p>
              <label>
                <span>What we paid for the car</span>
                <input value={s.car_cost || ""} onChange={set("car_cost")} inputMode="decimal" placeholder="0.00" />
              </label>
              <p className="micro">Repair, cleaning, auction fees &amp; other expenses</p>
              <LineItems items={s.car_expenses || []} onChange={(v) => setS((prev) => ({ ...prev, car_expenses: v }))} addLabel="Add expense" />
              <button type="button" className="mini" onClick={refreshShopCost}>
                Add / refresh shop-ticket cost
              </button>
              {!(num(s.car_cost) > 0) && (
                <p className="scan-hint warn">No purchase cost is entered, so the whole sale shows as profit. Enter what you paid for the car.</p>
              )}
              <p className="micro" style={{ marginTop: 14 }}>
                Est. net profit: <strong>{moneyCents(totals.netProfit)}</strong>
              </p>
            </>
          )}
        </aside>
      </div>

      <div className="cost-section">
        <p className="micro gold">DMV — title &amp; registration (private, not printed)</p>
        <p className="scan-hint">
          Tick this when you've applied at DMV for the buyer's title and plates and paid the sales tax and fees you collected.
        </p>
        <div className="fields">
          <label className="check full">
            <input type="checkbox" checked={!!s.buyer.dmvPaid} onChange={set("buyer.dmvPaid")} />
            <span>DMV application made and fees paid</span>
          </label>
          <label>
            <span>Date paid</span>
            <input type="date" value={s.buyer.dmvPaidDate || ""} onChange={set("buyer.dmvPaidDate")} />
          </label>
          <label>
            <span>Amount paid to DMV ($)</span>
            <input value={s.buyer.dmvAmount || ""} onChange={set("buyer.dmvAmount")} inputMode="decimal" />
          </label>
          <label className="full">
            <span>Receipt / note</span>
            <input value={s.buyer.dmvNote || ""} onChange={set("buyer.dmvNote")} placeholder="e.g. receipt #, tax $323.66 + registration $30.75 + title $15" />
          </label>
        </div>
        <p className="scan-hint">Scan the DMV receipt into the Document archive below.</p>
      </div>

      <div className="cost-section">
        <p className="micro gold">Warranty disclosed to this buyer</p>
        <p className="scan-hint">
          Pulled in from the car's listing terms when you picked the vehicle — adjust here if this
          particular sale's terms are different. This drives both the Buyer's Order's warranty
          clause and the printable Buyer's Guide below.
        </p>
        <div className="fields">
          <label>
            <span>Warranty</span>
            <select value={s.warranty_type} onChange={set("warranty_type")}>
              {WARRANTY_TYPES.map((w) => (
                <option key={w.value} value={w.value}>
                  {w.label}
                </option>
              ))}
            </select>
          </label>
          {s.warranty_type === "dealer_limited" && (
            <>
              <label>
                <span>% of labor dealer pays</span>
                <input value={s.warranty_pct_labor} onChange={set("warranty_pct_labor")} inputMode="numeric" />
              </label>
              <label>
                <span>% of parts dealer pays</span>
                <input value={s.warranty_pct_parts} onChange={set("warranty_pct_parts")} inputMode="numeric" />
              </label>
            </>
          )}
          {(s.warranty_type === "dealer_full" || s.warranty_type === "dealer_limited") && (
            <>
              <label>
                <span>Systems covered</span>
                <input value={s.warranty_systems} onChange={set("warranty_systems")} placeholder="Engine, transmission" />
              </label>
              <label>
                <span>Duration</span>
                <input value={s.warranty_duration} onChange={set("warranty_duration")} placeholder="30 days / 1,000 miles" />
              </label>
            </>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={!!s.buyers_guide_signed}
              onChange={set("buyers_guide_signed")}
            />
            <span>Signed Buyer's Guide collected and attached</span>
          </label>
        </div>
      </div>

      <div className="cost-section">
        <p className="micro gold">Document archive — buyer's order, odometer disclosure, etc.</p>
        <DocumentsPanel
          saleId={s.id}
          carId={s.car_id || null}
          vin={s.vehicle && s.vehicle.vin}
          vehicle={s.vehicle && `${s.vehicle.year || ""} ${s.vehicle.make || ""} ${s.vehicle.model || ""}`.trim()}
          defaultCategory="sale"
          notify={notify}
          pendingDocs={pendingDocs}
          onPendingChange={setPendingDocs}
        />
      </div>

      {err && <p className="err">{err}</p>}

      <div className="form-acts">
        <button className="btn btn-gold" disabled={busy} onClick={() => save(true)}>
          {busy ? "Saving…" : "Finalize sale"}
        </button>
        <button className="btn btn-navy" disabled={busy} onClick={() => save(false)}>
          Save without finalizing
        </button>
        <button className="linkish" onClick={() => setPrintDoc("buyersOrder")}>
          Print Buyer's Order
        </button>
        <button className="linkish" onClick={() => setPrintDoc("buyersGuide")}>
          Print Buyer's Guide
        </button>
        <button className="linkish" onClick={() => setPrintDoc("odometer")}>
          Print odometer statement
        </button>
        <button className="linkish" onClick={onCancel}>
          Cancel
        </button>
      </div>

      {printDoc === "buyersOrder" && (
        <PrintPortal>
          <SaleDocument s={s} totals={totals} />
        </PrintPortal>
      )}
      {printDoc === "odometer" && (
        <PrintPortal>
          <OdometerStatement vehicle={s.vehicle} buyer={s.buyer} date={s.sale_date} />
        </PrintPortal>
      )}
      {printDoc === "buyersGuide" && (
        <PrintPortal>
          <BuyerGuideDocument
            vehicle={s.vehicle}
            warranty={{ type: s.warranty_type, systems: s.warranty_systems, duration: s.warranty_duration, pctLabor: s.warranty_pct_labor, pctParts: s.warranty_pct_parts }}
            serviceContract={num(s.service_contract_amount) > 0}
          />
        </PrintPortal>
      )}
    </div>
  );
}

const WARRANTY_DOC_LABEL = {
  as_is: "AS IS — NO DEALER WARRANTY",
  dealer_full: "DEALER WARRANTY — FULL",
  dealer_limited: "DEALER WARRANTY — LIMITED",
  implied_only: "IMPLIED WARRANTIES ONLY",
};

// A label-above-value cell, bordered on the right — the reference form's
// basic building block, repeated for every field.
function VF({ label, value, full, children }) {
  return (
    <div className={"vf" + (full ? " vf-full" : "")}>
      <span className="vf-label">{label}</span>
      <span className="vf-val">{children || value || " "}</span>
    </div>
  );
}

// One numbered settlement line. `none` is for the two lines the Dealer
// Board's checklist (MVDB-44) wants marked "NONE" when nothing is charged:
// the processing fee and the dealer's business license tax.
function VN({ n, label, value, strong, none }) {
  const shown =
    none && !Number(value) ? "NONE" : value === "" || value == null ? "" : moneyCents(value);
  return (
    <div className={"vn" + (strong ? " vn-strong" : "")}>
      <span className="vn-label">{label}</span>
      <span className="vn-num">({n})</span>
      <span className="vn-val">{shown}</span>
    </div>
  );
}

// Buyer's order contents follow Va. Code § 46.2-1530(A) and the Dealer
// Board's MVDB-44 checklist. Text marked "statutory" below is required
// wording — don't reword it, and don't shrink the vo-legal type sizes, which
// are the statute's minimums.
export function SaleDocument({ s, totals }) {
  const v = s.vehicle || {};
  const b = s.buyer || {};
  const t = s.trade_in || {};
  const ins = s.insurance || {};
  const lien = s.lien_holder || {};
  const hasTrade = t.year || t.make || t.vin;
  const warranty = WARRANTY_DOC_LABEL[s.warranty_type] ? s.warranty_type : "as_is";
  const financed = s.payment_type === "finance";
  const others = (s.other_charges || []).filter((c) => c.label || Number(c.amount));

  return (
    <div className="print-area vo-doc">
      <div className="vo-top">
        <h2 className="vo-title">BUYERS ORDER</h2>
        <div className="vo-stockbox">
          <div>
            <span className="vf-label">Stock No.</span>
            <span>{s.stock_number}</span>
          </div>
          <div>
            <span className="vf-label">Date</span>
            <span>{s.sale_date}</span>
          </div>
        </div>
      </div>
      <p className="vo-letterhead">
        {DEALER.legalName} — {DEALER.address}, {DEALER.city} — {DEALER.phone}
        {DEALER.licenseNo ? ` — VA Dealer Lic # ${DEALER.licenseNo}` : ""}
      </p>

      <div className="vo-grid">
        <div className="vo-col">
          <div className="vf-row">
            <VF label="Purchaser's Name" value={b.name} full />
          </div>
          <div className="vf-row">
            <VF label="Co-Purchaser's Name" value={s.co_buyer_name} full />
          </div>
          <div className="vf-row">
            <VF label="Please enter my order for" full>
              <span className="vo-checks">
                <b>{v.newUsed === "New" ? "☒" : "☐"}</b> NEW &nbsp;&nbsp;
                <b>{v.newUsed === "Used" ? "☒" : "☐"}</b> USED &nbsp;&nbsp;
                <b>{v.newUsed === "Demo" ? "☒" : "☐"}</b> DEMO
              </span>
            </VF>
          </div>
          <div className="vf-row">
            <VF label="Year" value={v.year} />
            <VF label="Make" value={v.make} />
            <VF label="Model" value={v.model} />
            <VF label="Body Style" value={v.body} />
          </div>
          <div className="vf-row">
            <VF label="Color" value={v.color1} />
            <VF label="VIN" value={v.vin} full />
          </div>
          <div className="vf-row">
            <VF label="Modifications" value={v.modifications} full />
          </div>

          <div className="vf-row vo-asis">
            <div className="vf vf-full">
              <span className="vf-label">{WARRANTY_DOC_LABEL[warranty]}</span>
              {warranty === "as_is" ? (
                <>
                  {/* Statutory — Va. Code § 46.2-1529.1(B): exact words, on
                      the front, bold, at least 10-point, signed by the buyer. */}
                  <p className="vo-legal">
                    I understand that this vehicle is being sold "AS IS" with all faults and is not covered
                    by any dealer warranty. I understand that the dealer is not required to make any repairs
                    after I buy this vehicle. I will have to pay for any repairs this vehicle will need.
                  </p>
                  <p className="vo-sign">Buyer's Signature: X ______________________ Date: __________</p>
                </>
              ) : warranty === "implied_only" ? (
                <p className="vo-legal">
                  The dealer doesn't make any promises to fix things that need repair when you buy the
                  vehicle or afterward. But implied warranties under your state's laws may give you some
                  rights to have the dealer take care of serious problems that were not apparent when you
                  bought the vehicle.
                </p>
              ) : (
                <p className="vo-legal">
                  {warranty === "dealer_full"
                    ? "FULL WARRANTY. "
                    : `LIMITED WARRANTY. The dealer will pay ${num(s.warranty_pct_labor)}% of the labor and ${num(
                        s.warranty_pct_parts
                      )}% of the parts for the covered systems that fail during the warranty period. `}
                  Systems covered: {s.warranty_systems || "________________"}. Duration:{" "}
                  {s.warranty_duration || "________________"}. See the Buyers Guide for this vehicle.
                </p>
              )}
              {/* Statutory — 16 C.F.R. § 455.3(b): exact words, conspicuous. */}
              <p className="vo-legal">
                The information you see on the window form for this vehicle is part of this contract.
                Information on the window form overrides any contrary provisions in the contract of sale.
              </p>
              {/* § 46.2-1529.1(C) requires notice of the buyer's remedy to be
                  part of the warranty/"AS IS" disclosure itself. */}
              <p className="vo-notice">
                A fully completed Buyers Guide, signed and dated by the buyer, is incorporated as part of
                this buyer's order. NOTICE (Va. Code § 46.2-1529.1): if the dealer fails to provide the
                disclosure above as the law requires, the dealer is subject to a civil penalty of no more
                than $1,000 and the buyer may cancel the sale within 30 days. In that case the buyer has
                the right to return the vehicle to the dealer and obtain a full refund of all payments
                made toward the purchase, less any damage to the vehicle incurred while the buyer owned
                it, and less a reasonable amount for its use not to exceed one-half the IRS mileage rate
                for business use of a personal vehicle.
              </p>
              <p className="vo-notice">
                Buyers Guide:{" "}
                {s.buyers_guide_signed ? "☒ attached, signed and dated by buyer" : "☐ attach signed, dated copy before delivery"}
              </p>
            </div>
          </div>

          {hasTrade && (
            <>
              <div className="vf-row">
                <VF label="Trade-In Year" value={t.year} />
                <VF label="Trade-In Make" value={t.make} />
                <VF label="Trade-In Model" value={t.model} />
                <VF label="Trade-In Body Style" value={t.body} />
              </div>
              <div className="vf-row">
                <VF label="Trade-In VIN" value={t.vin} full />
                <VF label="Color" value={t.color} />
              </div>
              <div className="vf-row">
                <VF label="Mileage" value={t.mileage && miles(t.mileage)} />
                <VF label="Fuel Type" value={t.fuelType} />
                <VF label="Title No." value={t.titleNo} />
              </div>
              <div className="vf-row">
                <VF label="Existing Lien Holder" value={t.balanceOwedTo} />
                <VF label="Account No." value={t.accountNo} />
              </div>
              <div className="vf-row">
                <VF label="Quoted By" value={t.quotedBy} />
                <VF label="Good Until" value={t.goodThrough} />
                <VF label="Additional Liens" value={t.additionalLiens} />
              </div>
            </>
          )}

          {/* Statutory — § 46.2-1530(A): boldface, no smaller than 18-point,
              on the face of the order. */}
          <div className="vo-noliab">NO LIABILITY INSURANCE INCLUDED</div>
          {b.ownDmv && (
            <div className="vo-dmvnote">
              <p>
                <b>REMARKS:</b> Customer to do their own DMV work — title, registration and VA sales &amp; use tax are paid by the
                buyer directly to DMV. None of these were collected by the dealer.
              </p>
              <p className="vo-init">
                Dealer initials: ________ &nbsp;&nbsp;&nbsp; Buyer initials: ________
              </p>
            </div>
          )}
        </div>

        <div className="vo-col">
          <div className="vf-row">
            <VF label="Address" value={b.address} full />
          </div>
          <div className="vf-row">
            <VF label="City" value={b.city} />
            <VF label="State" value={b.state} />
            <VF label="Zip" value={b.zip} />
          </div>
          <div className="vf-row">
            <VF label="Vehicle Garaged" value={v.garaged} />
            <VF label="E-Mail" value={b.email} />
          </div>
          <div className="vf-row">
            <VF label="Home Phone" value={b.homePhone} />
            <VF label="Work Phone" value={b.workPhone} />
            <VF label="Mobile Phone" value={b.cellPhone} />
          </div>
          <div className="vf-row">
            <VF label="Mileage" value={v.mileage && miles(v.mileage)} />
            <VF label="Delivery Date" value={v.deliveryDate} />
            <VF label="State Inspection No." value={v.stateInspectionNo} />
          </div>

          {/* § 46.2-1530(A)(8): every tax and fee listed and identified on
              its own line — don't merge these. */}
          <VN n={1} label="Sale Price of Vehicle" value={s.vehicle_price} />
          <VN n={2} label="Accessories" value={s.accessories} />
          <VN n={3} label="Processing Fee" value={s.processing_fee} none />
          <VN n={4} label="Taxable Sale Price (1+2+3)" value={totals.cashPrice} strong />
          {b.taxAtDmv ? (
            <VN n={5} label={`VA Motor Vehicle Sales & Use Tax (4.15%) — Buyer pays directly to DMV at titling, est. ${moneyCents(calcVaTax(totals.cashPrice))} (not included in this total)`} value={0} none />
          ) : (
            <VN n={5} label="VA Motor Vehicle Sales & Use Tax (4.15%)" value={s.sales_tax} />
          )}
          <VN n={6} label="Title Fee" value={s.title_fee} />
          <VN n={7} label="Registration Fee" value={s.registration_fee} />
          <VN n={8} label="License Fee" value={s.license_fee} />
          <VN n={9} label="Highway Use Fee" value={s.highway_use_fee} />
          <VN n={10} label="On-Line Systems Filing Fee" value={s.online_filing_fee} />
          <VN n={11} label="Dealer's Business License Tax" value={s.dealer_biz_tax} none />
          <VN n={12} label="Service Contract" value={s.service_contract_amount} />
          <VN n={13} label="Sales Tax on Service Contract" value={totals.serviceContractTax} />
          {Number(s.uninsured_motor_vehicle_fee) > 0 && (
            <VN n={14} label="Uninsured Motor Vehicle Fee" value={s.uninsured_motor_vehicle_fee} />
          )}
          {others.length ? (
            others.map((c, i) => <VN key={i} n={14} label={c.label || "Other charge"} value={c.amount} />)
          ) : (
            <VN n={14} label="Other Charges" value="" />
          )}
          <VN n={15} label="TOTAL PRICE (4 through 14)" value={totals.totalPrice} strong />
          <VN n={16} label="Trade-In Allowance" value={s.gross_trade_allowance} />
          <VN n={17} label="Less Payoff on Trade-In (approx.)" value={s.trade_payoff} />
          <VN n={18} label="Net Trade-In Credit (16−17)" value={totals.netTradeAllowance} />
          <VN n={19} label="Cash Deposit with Order" value={s.deposit} />
          <VN n={20} label="Cash Paid at Delivery / Down Payment" value={s.down_payment} />
          <VN n={21} label="Total Credits (18+19+20)" value={totals.netTradeAllowance + totals.totalCredit} strong />
          <VN
            n={22}
            label={"NET BALANCE DUE AT SETTLEMENT (15−21)" + (financed ? " — TO BE FINANCED" : totals.balanceDue <= 0.005 ? " — PAID IN FULL" : "")}
            value={totals.balanceDue}
            strong
          />
          <p className="vo-notice vo-pay">
            Payment: {financed ? "Finance — read the financing notice on page 2" : "Cash"}
          </p>

          <div className="vf-row">
            <VF label="Lien Holder" value={lien.company} />
            <VF label="Address" value={[lien.street, lien.cityStateZip].filter(Boolean).join(", ")} />
          </div>
          <div className="vf-row">
            <VF label="Transfer Tag No." value={v.transferTagNo} />
            <VF label="Temporary Tag No." value={v.tempTagNo} />
          </div>
          <div className="vf-row">
            <VF label="Insurance Company" value={ins.company} />
            <VF label="Policy No." value={ins.policy} />
          </div>
          <div className="vf-row">
            <VF label="Agent / Contact" value={[ins.agent, ins.contact].filter(Boolean).join(" / ")} />
            <VF label="Phone No." value={ins.phone} />
            <VF label="Exp. Date" value={ins.expDate} />
          </div>
          <div className="vf-row">
            <VF label="Salesperson" value={s.salesperson} full />
          </div>
          {s.remarks && (
            <div className="vf-row">
              <VF label="Remarks" value={s.remarks} full />
            </div>
          )}
        </div>
      </div>

      <p className="doc-legal">
        This Order, the Buyers Guide, and the other documents signed by the Purchaser(s) in connection with
        it, including any retail installment sales contract, are the entire agreement for this purchase; no
        oral agreement or understanding is binding. If this Order conflicts with another document signed
        by the Purchaser(s), this Order controls. Purchaser(s) had the opportunity to review every document
        before signing, signed none in blank, have read and agree to the terms on both pages of this Order,
        received a completed copy, and are 18 years of age or older.
      </p>

      <div className="doc-signatures">
        <div>
          <span className="doc-sign-line">X ___________________________ ___________</span>
          <span className="micro">
            PURCHASER · DRIVERS LIC # {b.dlNumber ? `${b.dlNumber}${b.dlState ? " " + b.dlState : ""}` : "____________"} · DATE
          </span>
        </div>
        <div>
          <span className="doc-sign-line">X ___________________________ ___________</span>
          <span className="micro">CO-PURCHASER · DRIVERS LIC # ____________ · DATE</span>
        </div>
        <div>
          <span className="doc-sign-line">X ___________________________ ___________</span>
          <span className="micro">AUTHORIZED REPRESENTATIVE OF DEALERSHIP · DATE</span>
        </div>
      </div>

      <p className="doc-foot">
        {DEALER.legalName} — {DEALER.address}, {DEALER.city} — {DEALER.phone} · Page 1 of 2
      </p>

      {/* Independently written to cover the same substantive ground a
          standard VA buyer's order addresses (trade condition, default/
          cancellation remedies, warranty disclaimer, title handling) — not
          copied from any dealer association's copyrighted form. */}
      <div className="doc-terms">
        <p className="doc-terms-title">ADDITIONAL TERMS AND CONDITIONS</p>
        <ol>
          <li>
            Any trade-in allowance stated in this Order reflects the vehicle's value as appraised at
            the time this Order is written, on condition it is delivered to the Dealer in that same
            condition and with the same equipment. If the trade-in's condition changes before
            delivery, the Dealer may reappraise it and adjust the allowance accordingly.
          </li>
          <li>
            Purchaser warrants that they own the trade-in vehicle and will deliver it to the Dealer
            free of any lien, defect, or condition (including salvage, flood, or prior taxi/police
            use, or a mileage reading known to be inaccurate) not disclosed on this Order. If a
            trade-in payoff is higher than estimated here, Purchaser agrees to pay the Dealer the
            difference; if lower, the Dealer will refund the difference to Purchaser.
          </li>
          <li>
            If Purchaser fails or refuses to take delivery of the vehicle as agreed, the Dealer may
            retain any deposit paid under this Order to the extent of its actual costs, expenses, or
            losses resulting from that failure or refusal.
          </li>
          <li>
            The Dealer may cancel this Order if Purchaser's financing is not approved on the terms
            stated, if the trade-in's title or equipment is not delivered as agreed, or if Purchaser
            fails to sign the documents necessary to complete this sale.
          </li>
          <li>
            The Dealer is not responsible for any delay in delivering the vehicle described in this
            Order where the delay is caused by circumstances beyond the Dealer's reasonable control.
          </li>
          {/* The disclaimer only goes on an "AS IS" sale: disclaiming implied
              warranties on a sale that carries them would contradict the
              Buyers Guide, which 16 C.F.R. § 455.4 prohibits. */}
          {warranty === "as_is" ? (
            <li>
              This vehicle is sold "AS IS", WITHOUT ANY WARRANTY, EXPRESS OR IMPLIED, INCLUDING ANY
              IMPLIED WARRANTY OF MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE, as disclosed on
              the front of this Order and on the Buyers Guide.
            </li>
          ) : (
            <li>
              The only warranties the Dealer gives on this vehicle are those stated on the front of
              this Order and on the Buyers Guide for this vehicle.
            </li>
          )}
          <li>
            To the extent the law allows, Purchaser is not entitled to recover consequential damages,
            loss of use, loss of income, or other incidental damages from the Dealer in connection
            with this sale. This Order is governed by the laws of the Commonwealth of Virginia.
          </li>
          <li>
            For a cash transaction, title to the vehicle described in this Order does not pass to
            Purchaser until the Dealer has received payment in full of the amount due on delivery.
          </li>
          <li>
            Any amount shown on this Order as approximate is based on the best information available
            when this Order was written and is subject to correction once the actual amount is
            known.
          </li>
          <li>
            The Buyers Guide for this vehicle, signed and dated by Purchaser, is incorporated into and
            made part of this Order.
          </li>
        </ol>
        {financed && (
          // Statutory — Va. Code § 46.2-1530(A)(12): exact words and
          // punctuation, bold, at least 10-point.
          <p className="vo-legal vo-finance">
            IF YOU ARE FINANCING THIS VEHICLE, PLEASE READ THIS NOTICE: YOU ARE PROPOSING TO ENTER INTO A
            RETAIL INSTALLMENT SALES CONTRACT WITH THE DEALER. PART OF YOUR CONTRACT INVOLVES FINANCING THE
            PURCHASE OF YOUR VEHICLE. IF YOU ARE FINANCING THIS VEHICLE AND THE DEALER INTENDS TO TRANSFER
            YOUR FINANCING TO A FINANCE PROVIDER SUCH AS A BANK, CREDIT UNION OR OTHER LENDER, YOUR VEHICLE
            PURCHASE DEPENDS ON THE FINANCE PROVIDER'S APPROVAL OF YOUR PROPOSED RETAIL INSTALLMENT SALES
            CONTRACT. IF YOUR RETAIL INSTALLMENT SALES CONTRACT IS APPROVED WITHOUT A CHANGE THAT INCREASES
            THE COST OR RISK TO YOU OR THE DEALER, YOUR PURCHASE CANNOT BE CANCELLED. IF YOUR RETAIL
            INSTALLMENT SALES CONTRACT IS NOT APPROVED, THE DEALER WILL NOTIFY YOU VERBALLY OR IN WRITING.
            YOU CAN THEN DECIDE TO PAY FOR THE VEHICLE IN SOME OTHER WAY OR YOU OR THE DEALER CAN CANCEL
            YOUR PURCHASE. IF THE SALE IS CANCELLED, YOU NEED TO RETURN THE VEHICLE TO THE DEALER WITHIN 24
            HOURS OF VERBAL OR WRITTEN NOTICE IN THE SAME CONDITION IT WAS GIVEN TO YOU, EXCEPT FOR NORMAL
            WEAR AND TEAR. ANY DOWN PAYMENT OR TRADE-IN YOU GAVE THE DEALER WILL BE RETURNED TO YOU. IF YOU
            DO NOT RETURN THE VEHICLE WITHIN 24 HOURS OF VERBAL OR WRITTEN NOTICE OF CANCELLATION, THE
            DEALER MAY LOCATE THE VEHICLE AND TAKE IT BACK WITHOUT FURTHER NOTICE TO YOU AS LONG AS THE
            DEALER FOLLOWS THE LAW AND DOES NOT CAUSE A BREACH OF THE PEACE WHEN TAKING THE VEHICLE BACK. IF
            THE DEALER DOES NOT RETURN YOUR DOWN PAYMENT AND ANY TRADE-IN WHEN THE DEALER GETS THE VEHICLE
            BACK IN THE SAME CONDITION IT WAS GIVEN TO YOU, EXCEPT FOR NORMAL WEAR AND TEAR, THE DEALER MAY
            BE LIABLE TO YOU UNDER THE VIRGINIA CONSUMER PROTECTION ACT.
          </p>
        )}
      </div>

      <p className="doc-foot">
        {DEALER.legalName} — {DEALER.address}, {DEALER.city} — {DEALER.phone} · Page 2 of 2
      </p>
    </div>
  );
}

// Back of the Buyers Guide — the FTC's list, word for word (Figure 3 to
// 16 C.F.R. Part 455).
const BG_DEFECTS = [
  [
    ["Frame & Body", ["Frame-cracks, corrective welds, or rusted through", "Dog tracks—bent or twisted frame"]],
    [
      "Engine",
      [
        "Oil leakage, excluding normal seepage",
        "Cracked block or head",
        "Belts missing or inoperable",
        "Knocks or misses related to camshaft lifters and push rods",
        "Abnormal exhaust discharge",
      ],
    ],
    [
      "Transmission & Drive Shaft",
      [
        "Improper fluid level or leakage, excluding normal seepage",
        "Cracked or damaged case which is visible",
        "Abnormal noise or vibration caused by faulty transmission or drive shaft",
        "Improper shifting or functioning in any gear",
        "Manual clutch slips or chatters",
      ],
    ],
    [
      "Differential",
      [
        "Improper fluid level or leakage, excluding normal seepage",
        "Cracked or damaged housing which is visible",
        "Abnormal noise or vibration caused by faulty differential",
      ],
    ],
  ],
  [
    ["Cooling System", ["Leakage including radiator", "Improperly functioning water pump"]],
    ["Electrical System", ["Battery leakage", "Improperly functioning alternator, generator, battery, or starter"]],
    ["Fuel System", ["Visible leakage"]],
    ["Inoperable Accessories", ["Gauges or warning devices", "Air conditioner", "Heater & Defroster"]],
    [
      "Brake System",
      [
        "Failure warning light broken",
        "Pedal not firm under pressure (DOT spec.)",
        "Not enough pedal reserve (DOT spec.)",
        "Does not stop vehicle in straight line (DOT spec.)",
        "Hoses damaged",
        "Drum or rotor too thin (Mfgr. Specs)",
        "Lining or pad thickness less than 1/32 inch",
        "Power unit not operating or leaking",
        "Structural or mechanical parts damaged",
      ],
    ],
    ["Air Bags", []],
  ],
  [
    [
      "Steering System",
      [
        "Too much free play at steering wheel (DOT specs.)",
        "Free play in linkage more than 1/4 inch",
        "Steering gear binds or jams",
        "Front wheels aligned improperly (DOT specs.)",
        "Power unit belts cracked or slipping",
        "Power unit fluid level improper",
      ],
    ],
    [
      "Suspension System",
      [
        "Ball joint seals damaged",
        "Structural parts bent or damaged",
        "Stabilizer bar disconnected",
        "Spring broken",
        "Shock absorber mounting loose",
        "Rubber bushings damaged or missing",
        "Radius rod damaged or missing",
        "Shock absorber leaking or functioning improperly",
      ],
    ],
    ["Tires", ["Tread depth less than 2/32 inch", "Sizes mismatched", "Visible damage"]],
    ["Wheels", ["Visible cracks, damage or repairs", "Mounting bolts loose or missing"]],
    ["Exhaust System", ["Leakage", "Catalytic Converter"]],
  ],
];

function BgBox({ on, big }) {
  return <span className={"bg-box" + (big ? " bg-box-big" : "")}>{on ? "X" : ""}</span>;
}

// FTC Used Car Rule Buyers Guide (16 C.F.R. Part 455). The Rule requires the
// form's wording, capitalization and punctuation to be exactly the FTC's, in
// black ink, so the text below is the FTC's own (Figures 1–3) — don't reword
// it. Prints the "AS IS" version (Figure 1) unless the car is offered with
// implied warranties only, which has its own version (Figure 2).
export function BuyerGuideDocument({ vehicle, warranty, serviceContract }) {
  const v = vehicle || {};
  const w = warranty || {};
  const type = w.type || "as_is";
  const dealerWarranty = type === "dealer_full" || type === "dealer_limited";
  const limited = type === "dealer_limited";

  return (
    <div className="print-area buyers-guide">
      <section className="bg-page">
        <h2 className="bg-title">BUYERS GUIDE</h2>
        <p className="bg-important">
          <strong>IMPORTANT:</strong> Spoken promises are difficult to enforce. Ask the dealer to put all
          promises in writing. Keep this form.
        </p>
        <div className="bg-vehicle-row">
          <div>
            <span className="bg-fill">{v.make}</span>
            <span className="bg-cap">VEHICLE MAKE</span>
          </div>
          <div>
            <span className="bg-fill">
              {v.model}
              {v.trim ? ` ${v.trim}` : ""}
            </span>
            <span className="bg-cap">MODEL</span>
          </div>
          <div>
            <span className="bg-fill">{v.year}</span>
            <span className="bg-cap">YEAR</span>
          </div>
          <div className="bg-vin">
            <span className="bg-fill">{v.vin}</span>
            <span className="bg-cap">VEHICLE IDENTIFICATION NUMBER (VIN)</span>
          </div>
        </div>

        <p className="bg-section-title">WARRANTIES FOR THIS VEHICLE:</p>

        {type === "implied_only" ? (
          <div className="bg-option">
            <p className="bg-head">
              <BgBox on big /> IMPLIED WARRANTIES ONLY
            </p>
            <p>
              The dealer doesn't make any promises to fix things that need repair when you buy the vehicle
              or afterward. But <strong>implied warranties</strong> under your state's laws may give you
              some rights to have the dealer take care of serious problems that were not apparent when you
              bought the vehicle.
            </p>
          </div>
        ) : (
          <div className="bg-option">
            <p className="bg-head">
              <BgBox on={type === "as_is"} big /> AS IS - NO DEALER WARRANTY
            </p>
            <p>THE DEALER DOES NOT PROVIDE A WARRANTY FOR ANY REPAIRS AFTER SALE.</p>
          </div>
        )}

        <div className="bg-option">
          <p className="bg-head">
            <BgBox on={dealerWarranty} big /> DEALER WARRANTY
          </p>
          <p>
            <BgBox on={type === "dealer_full"} /> <strong>FULL</strong> WARRANTY.
          </p>
          <p>
            <BgBox on={limited} /> <strong>LIMITED</strong> WARRANTY. The dealer will pay{" "}
            {limited ? num(w.pctLabor) : "____"}% of the labor and {limited ? num(w.pctParts) : "____"}% of
            the parts for the covered systems that fail during the warranty period. Ask the dealer for a
            copy of the warranty, and for any documents that explain warranty coverage, exclusions, and the
            dealer's repair obligations. <strong>Implied warranties</strong> under your state's laws may
            give you additional rights.
          </p>
          <div className="bg-systems">
            <div>
              <strong>SYSTEMS COVERED:</strong>
              <span className="bg-lines">{dealerWarranty ? w.systems : ""}</span>
            </div>
            <div>
              <strong>DURATION:</strong>
              <span className="bg-lines">{dealerWarranty ? w.duration : ""}</span>
            </div>
          </div>
        </div>

        <p className="bg-section-title">NON-DEALER WARRANTIES FOR THIS VEHICLE:</p>
        <p>
          <BgBox /> MANUFACTURER'S WARRANTY STILL APPLIES. The manufacturer's original warranty has not
          expired on some components of the vehicle.
        </p>
        <p>
          <BgBox /> MANUFACTURER'S USED VEHICLE WARRANTY APPLIES.
        </p>
        <p>
          <BgBox /> OTHER USED VEHICLE WARRANTY APPLIES.
        </p>
        <p>
          Ask the dealer for a copy of the warranty document and an explanation of warranty coverage,
          exclusions, and repair obligations.
        </p>
        <p className="bg-service">
          <BgBox on={!!serviceContract} /> <strong>SERVICE CONTRACT.</strong> A service contract on this
          vehicle is available for an extra charge. Ask for details about coverage, deductible, price, and
          exclusions. If you buy a service contract within 90 days of your purchase of this vehicle,{" "}
          <strong>implied warranties</strong> under your state's laws may give you additional rights.
        </p>

        <div className="bg-bottom">
          <p>
            <strong>ASK THE DEALER IF YOUR MECHANIC CAN INSPECT THE VEHICLE ON OR OFF THE LOT.</strong>
          </p>
          <p>
            <strong>OBTAIN A VEHICLE HISTORY REPORT AND CHECK FOR OPEN SAFETY RECALLS.</strong> For
            information on how to obtain a vehicle history report, visit <strong>ftc.gov/usedcars</strong>.
            To check for open safety recalls, visit <strong>safercar.gov.</strong> You will need the vehicle
            identification number (VIN) shown above to make the best use of the resources on these sites.
          </p>
          <p>
            <strong>SEE OTHER SIDE</strong> for important additional information, including a list of major
            defects that may occur in used motor vehicles.
          </p>
          <p>
            Si el concesionario gestiona la venta en español, pídale una copia de la Guía del Comprador en
            español.
          </p>
        </div>
      </section>

      <section className="bg-page bg-back">
        <p className="bg-defects-title">Here is a list of some major defects that may occur in used vehicles.</p>
        <div className="bg-defects-grid">
          {BG_DEFECTS.map((col, i) => (
            <div key={i}>
              {col.map(([head, items]) => (
                <div key={head} className="bg-defect">
                  <strong>{head}</strong>
                  {items.map((it) => (
                    <span key={it}>{it}</span>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>

        <div className="bg-dealer">
          <div>
            <span className="bg-fill">{DEALER.legalName}</span>
            <span className="bg-cap">DEALER NAME</span>
          </div>
          <div>
            <span className="bg-fill">
              {DEALER.address}, {DEALER.city}
            </span>
            <span className="bg-cap">ADDRESS</span>
          </div>
          <div className="bg-two">
            <div>
              <span className="bg-fill">{DEALER.phone}</span>
              <span className="bg-cap">TELEPHONE</span>
            </div>
            <div>
              <span className="bg-fill">{DEALER.email}</span>
              <span className="bg-cap">EMAIL</span>
            </div>
          </div>
          <div>
            <span className="bg-fill">
              {DEALER.legalName} — {DEALER.phone}
            </span>
            <span className="bg-cap">FOR COMPLAINTS AFTER SALE, CONTACT:</span>
          </div>
          {/* The optional signature line 16 C.F.R. § 455.2(f) allows, with
              its required sentence. Virginia (§ 46.2-1529.1) needs the guide
              signed and dated by the buyer, so it isn't optional here. */}
          <div className="bg-two">
            <div>
              <span className="bg-fill">X</span>
              <span className="bg-cap">BUYER'S SIGNATURE</span>
            </div>
            <div>
              <span className="bg-fill" />
              <span className="bg-cap">DATE</span>
            </div>
          </div>
          <p className="bg-ack">I hereby acknowledge receipt of the Buyers Guide at the closing of this sale.</p>
        </div>

        <p className="bg-final">
          <strong>IMPORTANT:</strong> The information on this form is part of any contract to buy this
          vehicle. Removing this label before consumer purchase (except for purpose of test-driving)
          violates federal law (16 C.F.R. 455).
        </p>
      </section>
    </div>
  );
}

// Odometer disclosure statement (federal wording, 49 CFR 580.5): the seller
// states the mileage and the buyer acknowledges it. Printed with each car so it
// can go to DMV with the title paperwork and stay in the car's file. The buyer
// part is blank unless a sale is passed in.
export function OdometerStatement({ vehicle, buyer, date }) {
  const v = vehicle || {};
  const b = buyer || {};
  const miles = v.mileage ? Number(String(v.mileage).replace(/[^0-9]/g, "")).toLocaleString("en-US") : "";
  const buyerAddr = [b.address, [b.city, b.state, b.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const L = ({ label, children, w }) => (
    <div className="odo-f" style={w ? { flex: w } : undefined}>
      <span className="odo-l">{label}</span>
      <span className="odo-v">{children || " "}</span>
    </div>
  );
  return (
    <div className="print-area sale-doc odo-doc">
      <h2>ODOMETER DISCLOSURE STATEMENT</h2>
      <p className="odo-sub">Federal law (and State law, if applicable) requires that you state the mileage upon transfer of ownership.</p>

      <p className="odo-h">Vehicle</p>
      <div className="odo-row">
        <L label="Year">{v.year}</L>
        <L label="Make">{v.make}</L>
        <L label="Model / body type" w={2}>{[v.model, v.trim].filter(Boolean).join(" ")}</L>
      </div>
      <div className="odo-row">
        <L label="Vehicle Identification Number (VIN)" w={3}>{v.vin}</L>
        <L label="Date of statement">{date || ""}</L>
      </div>

      <p className="odo-h">Seller (transferor)</p>
      <div className="odo-row">
        <L label="Printed name" w={2}>{DEALER.legalName}</L>
        <L label="Address" w={3}>{`${DEALER.address}, ${DEALER.city}`}</L>
      </div>

      <p className="odo-cert">
        I, the seller named above, state that the odometer of the vehicle described above now reads{" "}
        <b className="odo-miles">{miles || "____________"}</b> miles (no tenths) and to the best of my knowledge it reflects the
        actual mileage of the vehicle, unless one of the following statements is checked:
      </p>
      <p className="odo-chk">☐ (1) I hereby certify that to the best of my knowledge the odometer reading reflects the amount of mileage in excess of its mechanical limits.</p>
      <p className="odo-chk">☐ (2) I hereby certify that the odometer reading is NOT the actual mileage. <b>WARNING — ODOMETER DISCREPANCY.</b></p>

      <div className="odo-row odo-sig">
        <L label="Seller's signature" w={3}> </L>
        <L label="Printed name of person signing" w={2}> </L>
        <L label="Date"> </L>
      </div>

      <p className="odo-h">Buyer (transferee)</p>
      <div className="odo-row">
        <L label="Printed name" w={2}>{b.name}</L>
        <L label="Address" w={3}>{buyerAddr}</L>
      </div>
      <p className="odo-cert">I, the buyer, acknowledge the mileage stated above.</p>
      <div className="odo-row odo-sig">
        <L label="Buyer's signature" w={3}> </L>
        <L label="Printed name" w={2}>{b.name}</L>
        <L label="Date"> </L>
      </div>
    </div>
  );
}

// Internal lot sign, not a legally-mandated form — just a plain way to keep
// a not-yet-ready car from getting shown or test-driven by mistake while it
// sits on the same lot as published inventory.
function NotReadyTag({ car }) {
  return (
    <div className="print-area sale-doc tag-doc">
      <h2>NOT READY FOR SALE</h2>
      <p>Do not show or test-drive this vehicle.</p>
      <p>
        {car.year} {car.make} {car.model} {car.trim}
      </p>
      <p>Status: {STAGES.find((s) => s.value === car.stage)?.label || car.stage}</p>
      {!car.safetyInspected && <p>Safety inspection: not yet completed</p>}
      <p className="tag-vin">VIN {car.vin || "—"}</p>
    </div>
  );
}
