// Builds what the sheet sync keeps about past seasons, from the same
// past-donations file the season dashboard reads.
//
//   node scripts/sheet-sync/build-donor-index.mjs <past_donations.json> <out.json> <last season's opening day, e.g. 2025-11-24T05:00:00Z>
//
// The output holds no names, emails or addresses: emails, Square customers
// and addresses go in only as salted hashes. It still describes real donors,
// so it is loaded into the private sheet_sync_donors table and never committed.

import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { addressCore, makeHash } from "../../supabase/functions/sheet-sync/core.ts";

const [, , inPath, outPath, lyStart] = process.argv;
if (!inPath || !outPath || !lyStart || Number.isNaN(Date.parse(lyStart))) {
  console.error("usage: build-donor-index.mjs <past_donations.json> <out.json> <last season opening, ISO>");
  process.exit(1);
}

const past = JSON.parse(readFileSync(inPath, "utf8"));
const lower = (s) => String(s || "").trim().toLowerCase();

// One donor = everything that shares an email or a Square customer.
const parent = new Map();
const find = (k) => { let r = k; while (parent.get(r) !== r) r = parent.get(r); parent.set(k, r); return r; };
const keysOf = (d) => {
  const keys = [lower(d.email) && "e:" + lower(d.email), d.customer_id && "c:" + d.customer_id].filter(Boolean);
  return keys.length ? keys : ["o:" + d.order_id];
};
for (const d of past) {
  const keys = keysOf(d);
  for (const k of keys) if (!parent.has(k)) parent.set(k, k);
  for (const k of keys.slice(1)) { const a = find(keys[0]), b = find(k); if (a !== b) parent.set(b, a); }
}
const numbers = new Map();
const donor = (k) => { const r = find(k); if (!numbers.has(r)) numbers.set(r, numbers.size + 1); return numbers.get(r); };

const salt = randomBytes(24).toString("hex");
const hash = makeHash(salt);

const keys = {};
for (const k of parent.keys()) if (!k.startsWith("o:")) keys[await hash(k)] = donor(k);

const lastSeason = past.reduce((m, d) => (d.season > m ? d.season : m), "");
const gifts = past.filter((d) => d.season === lastSeason);
const perDonor = new Map();
for (const d of gifts) { const n = donor(keysOf(d)[0]); perDonor.set(n, (perDonor.get(n) || 0) + 1); }
const ly = [];
for (const d of gifts) {
  const n = donor(keysOf(d)[0]);
  const core = perDonor.get(n) > 1 ? addressCore(d.address) : "";
  ly.push([n, new Date(d.date).toISOString(), +d.amount, core ? await hash("a:" + core) : null]);
}

writeFileSync(outPath, JSON.stringify({ salt, keys, ly, lyStart: new Date(lyStart).toISOString() }));
console.log(`${lastSeason}: ${ly.length} donations from ${perDonor.size} donors; ${Object.keys(keys).length} donor keys from ${past.length} past donations`);
