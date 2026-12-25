import React, { useMemo, useState, useEffect } from "react";
import { supabase } from "./lib/db.js";
import { VehicleSearch, vehicleMatches } from "./VehicleSearch.jsx";
import { blankDeal, dealSplit, hasDeal, fetchDealPeople } from "./lib/deals.js";

export function useDealPeople() {
  const [people, setPeople] = useState([]);
  useEffect(() => {
    let on = true;
    fetchDealPeople(supabase).then((p) => on && setPeople(p)).catch(() => {});
    return () => {
      on = false;
    };
  }, []);
  return people;
}

const m = (x) => (Number(x) || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });

// Pick who owns the car and how profit is shared. Used on the car form and the buyer's order.
// `sale` (optional) adds a live "who gets what" preview and the paid tracking.
export function DealFields({ deal, onChange, sale }) {
  const people = useDealPeople();
  const d = deal || { ...blankDeal(), type: "" };
  const set = (patch) => onChange(patch.type === "" ? null : { ...d, ...patch });
  const split = sale ? dealSplit({ ...sale, buyer: { ...(sale.buyer || {}), deal: d } }, people) : null;
  return (
    <div className="deal-box">
      <div className="fields">
        <label>
          <span>Whose money is in this car? (internal only — on paper it is always the dealership's car)</span>
          <select value={d.type} onChange={(e) => set({ type: e.target.value })}>
            <option value="">Not set</option>
            <option value="dealer">Dealership's own money (profit shared equally with the dealer{people.some((p) => p.sharer) ? ": " + people.filter((p) => p.sharer).map((p) => p.name).join(", ") : ""})</option>
            <option value="owner">An investor's money — friend / partner (dealer takes a % of the profit)</option>
          </select>
        </label>
        {d.type === "owner" && (
          <>
            <label>
              <span>Investor's name</span>
              <input
                list="deal-owners"
                value={d.owner || ""}
                onChange={(e) => {
                  const name = e.target.value;
                  const known = people.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
                  set(known ? { owner: name, pct: known.pct } : { owner: name });
                }}
                placeholder="Investor name"
              />
              <datalist id="deal-owners">
                {people.map((p) => (
                  <option key={p.name} value={p.name} />
                ))}
              </datalist>
            </label>
            <label>
              <span>Dealer's % of the profit</span>
              <input value={d.pct} onChange={(e) => set({ pct: e.target.value })} inputMode="decimal" />
            </label>
          </>
        )}
      </div>
      {split && (
        <div className="deal-split">
          <p>
            Profit (price − cost − expenses): <b>{m(split.profit)}</b> · Processing fee to dealer: <b>{m(split.fee)}</b>
          </p>
          <p>
            Dealer share{split.type === "owner" ? ` (${split.pct}%)` : ""}: <b>{m(split.dealerShare)}</b> → Dealer total <b>{m(split.dealerTotal)}</b>
            {split.type === "dealer" ? " (includes cost back and fee)" : " (profit share + fee)"}
          </p>
          {split.people.map((p) => (
            <p key={p.name}>
              {p.name}: share <b>{m(p.share)}</b>
              {split.type === "owner" && (
                <>
                  {" "}
                  · <b>payout {m(p.payout)}</b> (cost + share)
                </>
              )}
            </p>
          ))}
          <div className="fields" style={{ marginTop: 8 }}>
            <label className="check full">
              <input type="checkbox" checked={!!d.paid} onChange={(e) => set({ paid: e.target.checked, paidDate: e.target.checked && !d.paidDate ? new Date().toISOString().slice(0, 10) : d.paidDate })} />
              <span>Everyone has been paid their share</span>
            </label>
            <label>
              <span>Date paid</span>
              <input type="date" value={d.paidDate || ""} onChange={(e) => set({ paidDate: e.target.value })} />
            </label>
            <label>
              <span>Note</span>
              <input value={d.paidNote || ""} onChange={(e) => set({ paidNote: e.target.value })} placeholder="e.g. check #, Zelle" />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

const csvCell = (v) => {
  const t = String(v == null ? "" : v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const esc = (t) => String(t == null ? "" : t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function printHtml(title, body) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const d = frame.contentDocument;
  d.open();
  d.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>` +
      `@page{margin:.5in}body{font-family:Arial,Helvetica,sans-serif;font-size:11pt;color:#000}h1{font-size:18pt;margin:0 0 4px}` +
      `table{width:100%;border-collapse:collapse;margin:12px 0}th,td{border:1px solid #000;padding:4px 6px;text-align:left;font-size:10pt}` +
      `.n{text-align:right}tfoot td{font-weight:700}p{margin:4px 0}.small{font-size:9pt;color:#333}</style></head><body>${body}</body></html>`
  );
  d.close();
  setTimeout(() => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 120000);
  }, 300);
}

// Everyone's totals from finalized sales that have a deal, by year, with a printable
// statement per person and a CSV of everything for the year-end books.
export function PartnersReport({ sales, onTogglePaid }) {
  const peopleList = useDealPeople();
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [carQ, setCarQ] = useState("");

  const all = useMemo(
    () =>
      sales
        .filter((s) => s.finalized)
        .map((s) => ({ s, x: dealSplit(s, peopleList) }))
        .filter((r) => r.x),
    [sales, peopleList]
  );
  const years = useMemo(() => {
    const ys = new Set(all.map((r) => String(r.s.sale_date || "").slice(0, 4)).filter(Boolean));
    ys.add(String(new Date().getFullYear()));
    return [...ys].sort().reverse();
  }, [all]);
  const rows = useMemo(() => all.filter((r) => year === "all" || String(r.s.sale_date || "").slice(0, 4) === year), [all, year]);
  const carRows = rows.filter(({ s, x }) => {
    const v = s.vehicle || {};
    return vehicleMatches(carQ, v.year, v.make, v.model, v.trim, v.vin, x.ownerLabel);
  });
  const unset = sales.filter(
    (s) => s.finalized && !hasDeal(s.buyer && s.buyer.deal) && (year === "all" || String(s.sale_date || "").slice(0, 4) === year)
  );
  const missing = unset.length;
  const drafts = sales.filter((s) => !s.finalized).length;
  const carName = (s) => [s.vehicle && s.vehicle.year, s.vehicle && s.vehicle.make, s.vehicle && s.vehicle.model].filter(Boolean).join(" ") || "Vehicle not entered";
  const noCost = rows.filter(({ s }) => !(Number(s.car_cost) > 0));

  // One line per person per car.
  const entries = useMemo(() => {
    const out = [];
    for (const { s, x } of rows) {
      const v = s.vehicle || {};
      const base = {
        date: s.sale_date || "",
        car: [v.year, v.make, v.model].filter(Boolean).join(" "),
        vin: v.vin || "",
        price: Number(s.vehicle_price) || 0,
        cost: x.cost,
        profit: x.profit,
        paid: x.paid,
        paidDate: (s.buyer.deal && s.buyer.deal.paidDate) || "",
        saleId: s.id,
      };
      x.people.forEach((p) =>
        out.push({ ...base, name: p.name, role: x.type === "dealer" ? "Profit share (dealership car)" : "Investor — profit + cost back", share: p.share, fee: 0, owed: p.payout })
      );
      out.push({ ...base, name: "Dealership", role: x.type === "dealer" ? "Dealer share + fee + cost back" : `Dealer ${x.pct}% + fee`, share: x.dealerShare, fee: x.fee, owed: x.dealerTotal });
    }
    return out;
  }, [rows]);

  const people = useMemo(() => {
    const map = new Map();
    for (const e of entries) {
      const p = map.get(e.name) || { name: e.name, cars: 0, share: 0, owed: 0, paid: 0 };
      p.cars += 1;
      p.share += e.share;
      p.owed += e.owed;
      if (e.paid) p.paid += e.owed;
      map.set(e.name, p);
    }
    return [...map.values()].sort((a, b) => (a.name === "Dealership" ? -1 : b.name === "Dealership" ? 1 : a.name.localeCompare(b.name)));
  }, [entries]);

  const label = year === "all" ? "All years" : year;
  const exportCsv = () => {
    const head = ["Year/Date", "Person", "Role", "Vehicle", "VIN", "Sale price", "Cost + expenses", "Profit", "Their profit share", "Processing fee", "Total owed", "Paid", "Date paid"];
    const lines = [head, ...entries.map((e) => [e.date, e.name, e.role, e.car, e.vin, e.price, e.cost, e.profit, e.share, e.fee, e.owed, e.paid ? "Yes" : "No", e.paidDate])];
    const blob = new Blob([lines.map((r) => r.map(csvCell).join(",")).join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `partner-report-${year}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const printStatement = (name) => {
    const list = entries.filter((e) => e.name === name);
    const tot = list.reduce((t, e) => ({ share: t.share + e.share, fee: t.fee + e.fee, owed: t.owed + e.owed, paid: t.paid + (e.paid ? e.owed : 0) }), { share: 0, fee: 0, owed: 0, paid: 0 });
    printHtml(
      `${name} ${label}`,
      `<h1>Capital Auto Sales — statement for ${esc(name)}</h1><p>${esc(label)} · prepared ${new Date().toLocaleDateString()}</p>` +
        `<table><thead><tr><th>Date</th><th>Vehicle</th><th>VIN</th><th class="n">Sale price</th><th class="n">Cost + exp.</th><th class="n">Profit</th><th>Basis</th><th class="n">Share</th><th class="n">Owed</th><th>Paid</th></tr></thead><tbody>` +
        list
          .map(
            (e) =>
              `<tr><td>${esc(e.date)}</td><td>${esc(e.car)}</td><td>${esc(e.vin)}</td><td class="n">${m(e.price)}</td><td class="n">${m(e.cost)}</td><td class="n">${m(e.profit)}</td><td>${esc(e.role)}</td><td class="n">${m(e.share)}</td><td class="n">${m(e.owed)}</td><td>${e.paid ? "Paid " + esc(e.paidDate) : "Not yet"}</td></tr>`
          )
          .join("") +
        `</tbody><tfoot><tr><td colspan="7">Total (${list.length} car${list.length === 1 ? "" : "s"})</td><td class="n">${m(tot.share)}</td><td class="n">${m(tot.owed)}</td><td>Paid ${m(tot.paid)}</td></tr></tfoot></table>` +
        `<p class="small">Internal summary of profit shares and payouts from the dealership's sales records. It is not a tax form — give it to your tax preparer.</p>`
    );
  };

  const yearPicker = (
    <div className="fields" style={{ marginBottom: 12 }}>
      <label>
        <span>Year</span>
        <select value={year} onChange={(e) => setYear(e.target.value)}>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
          <option value="all">All years</option>
        </select>
      </label>
    </div>
  );

  if (!all.length)
    return (
      <div className="empty">
        <h3>No investor / profit-split deals yet</h3>
        <p>
          A sale shows here once it is finalized and its car says whose money is in it (Inventory → Edit → Ownership &amp; profit split → Save). On file now:{" "}
          {sales.length - drafts} finalized, {drafts} still draft.
        </p>
        {unset.length > 0 && <p>Finalized, but no ownership set: {unset.map(carName).join(", ")}.</p>}
      </div>
    );

  return (
    <div className="partners">
      {yearPicker}
      {!peopleList.length && (
        <p className="scan-hint warn">The list of partners and percentages hasn't been set up in the database, so nobody is getting a share of dealership cars.</p>
      )}
      {noCost.length > 0 && (
        <p className="scan-hint warn">No purchase cost entered for: {noCost.map(({ s }) => carName(s)).join(", ")}. Their profit is too high until you add it on the car.</p>
      )}
      <p className="scan-hint">
        Built automatically from finalized sales — nothing to re-type. "Owed" is the profit share plus, for an investor's car, their money back;
        the dealership line includes the processing fee{rows.some((r) => r.x.type === "dealer") ? " and the cost back on dealership-funded cars" : ""}.
        {missing > 0 && ` ${missing} finalized sale${missing === 1 ? " has" : "s have"} no split set and ${missing === 1 ? "isn't" : "aren't"} counted.`}
      </p>
      <div className="row-acts" style={{ margin: "8px 0" }}>
        <button type="button" className="mini" onClick={exportCsv}>
          Download {label} report (CSV)
        </button>
      </div>
      <table className="rep-table">
        <thead>
          <tr>
            <th>Person</th>
            <th className="n">Cars</th>
            <th className="n">Profit share</th>
            <th className="n">Owed</th>
            <th className="n">Paid</th>
            <th className="n">Still to pay</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.name}>
              <td>{p.name}</td>
              <td className="n">{p.cars}</td>
              <td className="n">{m(p.share)}</td>
              <td className="n">{m(p.owed)}</td>
              <td className="n">{m(p.paid)}</td>
              <td className="n"><b>{m(p.owed - p.paid)}</b></td>
              <td>
                <button type="button" className="mini" onClick={() => printStatement(p.name)}>
                  Print statement
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 style={{ marginTop: 24 }}>By car</h3>
      <VehicleSearch value={carQ} onChange={setCarQ} shown={carRows.length} total={rows.length} />
      <table className="rep-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Car</th>
            <th>Funded by</th>
            <th className="n">Profit</th>
            <th className="n">Dealer total</th>
            <th>Paid</th>
          </tr>
        </thead>
        <tbody>
          {carRows.map(({ s, x }) => {
            const v = s.vehicle || {};
            return (
              <tr key={s.id}>
                <td>{s.sale_date || ""}</td>
                <td>{[v.year, v.make, v.model].filter(Boolean).join(" ")}</td>
                <td>{x.ownerLabel}</td>
                <td className="n">{m(x.profit)}</td>
                <td className="n">{m(x.dealerTotal)}</td>
                <td>
                  <label className="check">
                    <input type="checkbox" checked={x.paid} onChange={(e) => onTogglePaid(s, e.target.checked)} />
                    <span>{x.paid ? `Paid${s.buyer.deal.paidDate ? " " + s.buyer.deal.paidDate : ""}` : "Not yet"}</span>
                  </label>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
