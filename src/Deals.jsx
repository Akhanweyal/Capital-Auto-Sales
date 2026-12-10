import React, { useMemo, useState, useEffect } from "react";
import { supabase } from "./lib/db.js";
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

// Everyone's totals from finalized sales that have a deal.
export function PartnersReport({ sales, onTogglePaid }) {
  const peopleList = useDealPeople();
  const rows = useMemo(
    () =>
      sales
        .filter((s) => s.finalized)
        .map((s) => ({ s, x: dealSplit(s, peopleList) }))
        .filter((r) => r.x),
    [sales, peopleList]
  );
  const missing = sales.filter((s) => s.finalized && !hasDeal(s.buyer && s.buyer.deal)).length;

  const people = useMemo(() => {
    const map = new Map();
    const add = (name, k, v) => {
      const p = map.get(name) || { name, cars: 0, share: 0, owed: 0, paid: 0 };
      p.cars += k === "car" ? 1 : 0;
      if (k === "pay") {
        p.share += v.share;
        p.owed += v.payout;
        if (v.paid) p.paid += v.payout;
      }
      map.set(name, p);
    };
    for (const { x } of rows) {
      x.people.forEach((p) => {
        add(p.name, "car");
        add(p.name, "pay", { share: p.share, payout: p.payout, paid: x.paid });
      });
      add("Dealership", "car");
      add("Dealership", "pay", { share: x.dealerShare, payout: x.dealerTotal, paid: x.paid });
    }
    return [...map.values()].sort((a, b) => (a.name === "Dealership" ? -1 : b.name === "Dealership" ? 1 : a.name.localeCompare(b.name)));
  }, [rows]);

  if (!rows.length)
    return (
      <div className="empty">
        <h3>No partner deals yet</h3>
        <p>Set who owns a car (and the split) on the car form or on its buyer's order. Finalized sales then show up here.</p>
      </div>
    );

  return (
    <div className="partners">
      <p className="scan-hint">
        Totals from finalized sales. "Owed" is the profit share plus, for a partner's or friend's car, their cost back. The dealership's line
        includes the processing fee{rows.some((r) => r.x.type === "dealer") ? " and the cost back on dealership cars" : ""}.
        {missing > 0 && ` ${missing} finalized sale${missing === 1 ? " has" : "s have"} no deal set and ${missing === 1 ? "isn't" : "aren't"} counted.`}
      </p>
      <table className="rep-table">
        <thead>
          <tr>
            <th>Person</th>
            <th className="n">Cars</th>
            <th className="n">Profit share</th>
            <th className="n">Owed</th>
            <th className="n">Paid</th>
            <th className="n">Still to pay</th>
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
            </tr>
          ))}
        </tbody>
      </table>

      <h3 style={{ marginTop: 24 }}>By car</h3>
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
          {rows.map(({ s, x }) => {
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
