// Turns Square's orders and payments into the two tabs of the widget sheet.
//
// Pure: no network, no clock and no Deno APIs, so it can be checked on its own.
// The rules mirror the season dashboard's: an order counts once it has a
// completed payment, its amount is the order total less anything refunded, and
// a donor is everything that shares an email or a Square customer.

export type SquareOrder = {
  id: string;
  created_at: string;
  total_money?: { amount?: number };
  line_items?: { modifiers?: { name?: string }[] }[];
};

export type SquarePayment = {
  order_id?: string;
  status?: string;
  refunded_money?: { amount?: number };
  buyer_email_address?: string;
  customer_id?: string;
  shipping_address?: { address_line_1?: string; address_line_2?: string };
};

// What the server keeps about past seasons. Emails, Square customers and
// addresses are stored only as salted hashes; no names are stored at all.
export type DonorIndex = {
  salt: string;
  // hashed email or Square customer -> past donor number
  keys: Record<string, number>;
  // last season's donations: donor number, when, amount, and the hashed
  // address where that donor gave more than once
  ly: [number, string, number, string | null][];
  // midnight in London, Ont. on the day last season's campaign opened
  lyStart: string;
};

export type Hash = (text: string) => Promise<string>;

export type LatestRow = { created_at: string; amount: number; ly: "new" | "more" | "same" | "less"; ly_amount: number | "" };
export type SeasonRow = { raised: number; orders: number; ly_raised: number; ly_orders: number; synced_at: string };

export const LATEST_ROWS = 40;
export const LATEST_HEADERS = ["created_at", "amount", "ly", "ly_amount"];
export const SEASON_HEADERS = ["raised", "orders", "ly_raised", "ly_orders", "synced_at"];

const lower = (s: unknown) => String(s || "").trim().toLowerCase();

// The pickup address is the text typed at checkout, kept by Square as an
// item modifier ("Pickup address: 12 Elm St"); failing that, the shipping
// address on the payment.
export function pickupAddress(order: SquareOrder, payment: SquarePayment): string {
  const typed = (order.line_items || [])
    .flatMap((l) => l.modifiers || [])
    .map((m) => String(m.name || ""))
    .find((name) => /address/i.test(name.split(":")[0]) && name.includes(": "));
  if (typed) return typed.slice(typed.indexOf(": ") + 2).trim();
  const ship = payment.shipping_address || {};
  return [ship.address_line_1, ship.address_line_2].filter(Boolean).join(" ");
}

// The house number and the first word of the street, enough to tell one
// donor's addresses apart: "12b Elm St., London" and "12B ELM STREET" agree.
export function addressCore(text: string): string {
  const words = String(text || "")
    .toUpperCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`.]/g, "")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .split(" ");
  const at = words.findIndex((w) => /^\d+[A-Z]?$/.test(w));
  if (at < 0) return "";
  const street = words.slice(at + 1).find((w) => /^[A-Z]/.test(w));
  return street ? words[at] + " " + street : "";
}

export async function buildSheet(input: {
  orders: SquareOrder[];
  payments: SquarePayment[];
  index: DonorIndex;
  hash: Hash;
  seasonStart: string;
  now: Date;
}): Promise<{ latest: LatestRow[]; season: SeasonRow }> {
  const { orders, payments, index, hash, now } = input;

  // The payment that settles each order. Square lists payments newest first,
  // and as on the dashboard the last one read for an order is the one used.
  const paid = new Map<string, SquarePayment>();
  for (const p of payments) {
    if ((p.status === "COMPLETED" || p.status === "APPROVED") && p.order_id) paid.set(p.order_id, p);
  }

  // One donor = everything joined by an email or a Square customer, this
  // season or before.
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = k;
    while (parent.get(c) !== r) { const n = parent.get(c)!; parent.set(c, r); c = n; }
    return r;
  };
  const join = (a: string, b: string) => {
    for (const k of [a, b]) if (!parent.has(k)) parent.set(k, k);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const mine: { order: SquareOrder; payment: SquarePayment; cents: number; key: string }[] = [];
  for (const order of orders) {
    const payment = paid.get(order.id);
    if (!payment) continue;
    const cents = (order.total_money?.amount || 0) - (payment.refunded_money?.amount || 0);
    if (!(cents > 0)) continue; // fully refunded
    const email = lower(payment.buyer_email_address);
    const keys: string[] = [];
    if (email) keys.push(await hash("e:" + email));
    if (payment.customer_id) keys.push(await hash("c:" + payment.customer_id));
    if (!keys.length) keys.push("o:" + order.id);
    for (const k of keys) {
      join(keys[0], k);
      const past = index.keys[k];
      if (past !== undefined) join(k, "p:" + past);
    }
    mine.push({ order, payment, cents, key: keys[0] });
  }

  // Last season's donations of the donors seen this season.
  const lastSeason = new Map<string, { at: string; amount: number; address: string | null }[]>();
  for (const [donor, at, amount, address] of index.ly) {
    const node = "p:" + donor;
    if (!parent.has(node)) continue;
    const root = find(node);
    if (!lastSeason.has(root)) lastSeason.set(root, []);
    lastSeason.get(root)!.push({ at, amount, address });
  }

  const rows: LatestRow[] = [];
  let raisedCents = 0;
  for (const m of mine) {
    raisedCents += m.cents;
    const amount = m.cents / 100;
    const gifts = lastSeason.get(find(m.key)) || [];
    let row: LatestRow = { created_at: new Date(m.order.created_at).toISOString(), amount, ly: "new", ly_amount: "" };
    if (gifts.length) {
      // Compared with last season's donation by the same donor, at this
      // address if they gave more than once, otherwise their latest.
      let pool = gifts;
      if (gifts.length > 1) {
        const core = addressCore(pickupAddress(m.order, m.payment));
        const here = core ? await hash("a:" + core) : "";
        const same = here ? gifts.filter((g) => g.address === here) : [];
        if (same.length) pool = same;
      }
      const ref = pool.reduce((a, g) => (g.at > a.at ? g : a));
      row = { ...row, ly: amount > ref.amount ? "more" : amount < ref.amount ? "less" : "same", ly_amount: ref.amount };
    }
    rows.push(row);
  }
  rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));

  // Last season at the same point in its campaign: as far past its opening
  // day as this season is past its own.
  const elapsed = now.getTime() - new Date(input.seasonStart).getTime();
  const cutoff = new Date(new Date(index.lyStart).getTime() + elapsed).toISOString();
  let lyCents = 0, lyOrders = 0;
  for (const [, at, amount] of index.ly) {
    if (new Date(at).toISOString() <= cutoff) { lyCents += Math.round(amount * 100); lyOrders++; }
  }

  return {
    latest: rows.slice(0, LATEST_ROWS),
    season: { raised: raisedCents / 100, orders: mine.length, ly_raised: lyCents / 100, ly_orders: lyOrders, synced_at: now.toISOString() },
  };
}

// The cells to write: always the full block, so rows left over from a longer
// list are cleared in the same write that puts the new ones in.
export function toValues(sheet: { latest: LatestRow[]; season: SeasonRow }) {
  const latest: (string | number)[][] = [LATEST_HEADERS];
  for (let i = 0; i < LATEST_ROWS; i++) {
    const r = sheet.latest[i];
    latest.push(r ? [r.created_at, r.amount, r.ly, r.ly_amount] : ["", "", "", ""]);
  }
  const s = sheet.season;
  return [
    { range: "Latest!A1:D" + (LATEST_ROWS + 1), values: latest },
    { range: "Season!A1:E2", values: [SEASON_HEADERS, [s.raised, s.orders, s.ly_raised, s.ly_orders, s.synced_at]] },
  ];
}

// Salted SHA-256, shortened. The same function hashes past seasons when the
// donor index is built and this season's payments on every sync.
export function makeHash(salt: string): Hash {
  const seen = new Map<string, string>();
  return async (text) => {
    let out = seen.get(text);
    if (!out) {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + "\n" + text));
      out = Array.from(new Uint8Array(bytes).slice(0, 10), (b) => b.toString(16).padStart(2, "0")).join("");
      seen.set(text, out);
    }
    return out;
  };
}
