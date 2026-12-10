import { lineTotal } from "./sales.js";

/* Who owns a car and how its profit is shared (private, staff only).

   deal = { type: "dealer" | "owner", owner: "", pct: 35, paid: false, paidDate: "", paidNote: "" }
   - "dealer": the dealership owns the car. Profit splits equally between the dealer
     and the people marked "sharer". The dealer also keeps the processing fee and gets its
     cost back.
   - "owner": a partner / friend owns the car. The dealer takes `pct`% of the profit
     plus the processing fee; the owner keeps the rest and gets their cost back. */

// The people list (names, each one's dealer %, who shares equally on dealership cars) is kept in
// the private deal_people table, never in this code. people = [{ name, pct, sharer }].
export async function fetchDealPeople(supabase) {
  const { data, error } = await supabase.from("deal_people").select("*").order("name");
  if (error) return [];
  return (data || []).map((r) => ({ name: r.name, pct: Number(r.pct) || 0, sharer: !!r.sharer }));
}

export const blankDeal = () => ({ type: "dealer", owner: "", pct: 35, paid: false, paidDate: "", paidNote: "" });
export const hasDeal = (d) => !!d && (d.type === "dealer" || (d.type === "owner" && !!(d.owner || "").trim()));

const num = (x) => Number(String(x == null ? "" : x).replace(/[^0-9.\-]/g, "")) || 0;
const r2 = (x) => Math.round(x * 100) / 100;

// One sale's money, split. `sale` is a sales row (vehicle_price, processing_fee, car_cost, car_expenses, buyer.deal).
export function dealSplit(sale, people = []) {
  const d = sale && sale.buyer && sale.buyer.deal;
  if (!hasDeal(d)) return null;
  const cost = num(sale.car_cost) + lineTotal(sale.car_expenses);
  const profit = r2(num(sale.vehicle_price) - cost);
  const fee = num(sale.processing_fee);
  if (d.type === "dealer") {
    const sharers = people.filter((p) => p.sharer).map((p) => p.name);
    const each = r2(profit / (sharers.length + 1));
    const shares = sharers.map((name) => ({ name, share: each, payout: each }));
    const dealerShare = r2(profit - each * sharers.length);
    return { type: "dealer", cost, profit, fee, dealerShare, people: shares, dealerTotal: r2(dealerShare + fee + cost), ownerLabel: "Dealership", paid: !!d.paid };
  }
  const pct = num(d.pct);
  const dealerShare = r2((profit * pct) / 100);
  const ownerShare = r2(profit - dealerShare);
  return {
    type: "owner",
    cost,
    profit,
    fee,
    pct,
    dealerShare,
    people: [{ name: d.owner.trim(), share: ownerShare, payout: r2(cost + ownerShare) }],
    dealerTotal: r2(dealerShare + fee),
    ownerLabel: d.owner.trim(),
    paid: !!d.paid,
  };
}
