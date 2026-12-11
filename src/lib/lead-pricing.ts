// Prices for bought leads. The price per lead depends on how many leads the team has bought in the calendar month,
// including the order itself, and the whole order gets that price. The database sets the final price when an order
// is completed (nordcall.complete_lead_order); keep the two in sync.
export const MIN_ORDER = 100;
export const MAX_ORDER = 5000;

export const priceTiers = [
  { from: 2000, price: 1 },
  { from: 1000, price: 1.5 },
  { from: 0, price: 2 },
] as const;

export function unitPrice(monthLeadsIncludingOrder: number) {
  return priceTiers.find((tier) => monthLeadsIncludingOrder >= tier.from)!.price;
}

export function quote(quantity: number, boughtThisMonth: number) {
  const unit = unitPrice(boughtThisMonth + quantity);
  const total = boughtThisMonth + quantity;
  // The next cheaper tier this month, if there is one.
  const cheaper = [...priceTiers].reverse().find((tier) => tier.from > total);
  const next = cheaper ? { from: cheaper.from, unit: cheaper.price, missing: cheaper.from - total } : null;
  return { quantity, unit_price: unit, total_price: Math.round(unit * quantity * 100) / 100, bought_this_month: boughtThisMonth, next };
}

export const kr = (amount: number) => `${amount.toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kr.`;

/** The first day of the current month in Copenhagen time, as YYYY-MM-DD (matches billing_month in the database). */
export function billingMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year")}-${get("month")}-01`;
}
