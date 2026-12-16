// Copies this season's Square orders into the private widget sheet.
//
// Called every five minutes by the database's scheduler (see the sheet_sync
// migration). Each run reads the season from Square, works out both tabs, and
// replaces them in a single write. If anything fails before that write, the
// sheet is left exactly as it was.
//
// Secrets (Supabase → Edge Functions → Secrets), never stored anywhere else:
//   SQUARE_ACCESS_TOKEN          reads orders and payments
//   GOOGLE_SERVICE_ACCOUNT_JSON  the service account's key file, whole
//
// Settings live in the private sheet_sync_config table: sheet_id, sync_key,
// function_url, season_start, location_id, and load_key while last season's
// donations are being loaded.

import { buildSheet, type DonorIndex, makeHash, type SquareOrder, type SquarePayment, toValues } from "./core.ts";

const SQUARE_API = "https://connect.squareup.com/v2";
const SQUARE_VERSION = "2025-01-23";
const MAX_PAGES = 40;

// ---- The project's own database (private tables, server key only) ----

function serverKey(): string {
  const named = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (named) {
    try {
      const keys = JSON.parse(named);
      const key = keys.default || Object.values(keys)[0];
      if (typeof key === "string" && key) return key;
    } catch { /* fall through to the legacy key */ }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
}

async function db(path: string, init: RequestInit = {}): Promise<Response> {
  const key = serverKey();
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json", ...(init.headers as Record<string, string> || {}) };
  if (key.startsWith("eyJ")) headers.Authorization = "Bearer " + key;
  return await fetch(Deno.env.get("SUPABASE_URL") + "/rest/v1/" + path, { ...init, headers });
}

async function readConfig(): Promise<Record<string, string>> {
  const res = await db("sheet_sync_config?select=key,value");
  if (!res.ok) throw new Error("Could not read the sync settings (" + res.status + ")");
  const out: Record<string, string> = {};
  for (const row of await res.json()) out[row.key] = row.value;
  return out;
}

async function readDonors(): Promise<DonorIndex> {
  const res = await db("sheet_sync_donors?select=body&limit=1");
  if (!res.ok) throw new Error("Could not read last season's donations (" + res.status + ")");
  const rows = await res.json();
  if (!rows.length) throw new Error("Last season's donations have not been loaded");
  return rows[0].body as DonorIndex;
}

async function record(run: { ok: boolean; note: string; orders?: number; raised?: number; writer?: string }) {
  try {
    await db("sheet_sync_runs", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(run) });
  } catch { /* the log is a convenience; never fail a sync over it */ }
}

// ---- Square ----

async function square(token: string, path: string, body?: unknown) {
  const res = await fetch(SQUARE_API + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token, "Square-Version": SQUARE_VERSION, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.errors) {
    const why = json?.errors?.map((e: { code?: string; detail?: string }) => e.code || e.detail).join("; ");
    throw new Error("Square answered " + res.status + (why ? ": " + why : ""));
  }
  return json;
}

// This season's orders at the campaign's location, OPEN and COMPLETED: the
// same request the season dashboard makes.
async function seasonOrders(token: string, locationId: string, since: string): Promise<SquareOrder[]> {
  const out: SquareOrder[] = [];
  let cursor: string | undefined;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error("Square has more orders than expected; nothing was written");
    const json = await square(token, "/orders/search", {
      location_ids: [locationId],
      limit: 500,
      cursor,
      query: {
        filter: { date_time_filter: { created_at: { start_at: since } }, state_filter: { states: ["OPEN", "COMPLETED"] } },
        sort: { sort_field: "CREATED_AT", sort_order: "DESC" },
      },
    });
    out.push(...(json.orders || []));
    cursor = json.cursor;
    if (!cursor) return out;
  }
}

async function seasonPayments(token: string, locationId: string, since: string): Promise<SquarePayment[]> {
  const out: SquarePayment[] = [];
  let cursor = "";
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error("Square has more payments than expected; nothing was written");
    const query = new URLSearchParams({ begin_time: since, location_id: locationId, sort_order: "DESC", limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const json = await square(token, "/payments?" + query);
    out.push(...(json.payments || []));
    cursor = json.cursor || "";
    if (!cursor) return out;
  }
}

// ---- Google Sheets, as the service account ----

const b64url = (bytes: Uint8Array | string) => {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let s = "";
  for (const b of raw) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function googleToken(account: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claim = { iss: account.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 600 };
  const unsigned = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + b64url(JSON.stringify(claim));
  const pem = account.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + b64url(signature) }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.access_token) throw new Error("Google did not accept the service account key (" + res.status + ")");
  return json.access_token;
}

// Both tabs in one request: Google applies all of it or none of it. RAW keeps
// the timestamps as the text they are and the amounts as numbers.
async function writeSheet(token: string, sheetId: string, data: { range: string; values: (string | number)[][] }[]) {
  const res = await fetch("https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(sheetId) + "/values:batchUpdate", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ valueInputOption: "RAW", data }),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    const why = res.status === 403 ? "the sheet is not shared with the service account, or the Sheets API is off" : res.status === 404 ? "the sheet was not found" : json?.error?.status || "";
    throw new Error("Google Sheets answered " + res.status + (why ? ": " + why : ""));
  }
}

// ---- One sync ----

const same = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

Deno.serve(async (req) => {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (req.method !== "POST") return reply(405, { ok: false });

  let config: Record<string, string>;
  try {
    config = await readConfig();
  } catch {
    return reply(500, { ok: false });
  }
  // Loading last season's donations: allowed once, with a key that is set in
  // the settings for the purpose and removed as soon as it has been used.
  if (new URL(req.url).searchParams.get("load") === "donors") {
    const loadKey = req.headers.get("x-load-key") || "";
    if (!config.load_key || !same(loadKey, config.load_key)) return reply(401, { ok: false });
    const body = await req.json().catch(() => null);
    const good = body && typeof body.salt === "string" && body.salt.length >= 32 &&
      body.keys && typeof body.keys === "object" && Object.values(body.keys).every((n) => Number.isInteger(n)) &&
      Array.isArray(body.ly) && body.ly.every((g: unknown) => Array.isArray(g) && g.length === 4 && Number.isInteger(g[0]) && !Number.isNaN(Date.parse(g[1])) && typeof g[2] === "number") &&
      !Number.isNaN(Date.parse(body.lyStart));
    if (!good) return reply(400, { ok: false });
    const saved = await db("sheet_sync_donors?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id: true, body: { salt: body.salt, keys: body.keys, ly: body.ly, lyStart: body.lyStart }, loaded_at: new Date().toISOString() }),
    });
    if (!saved.ok) return reply(500, { ok: false });
    await db("sheet_sync_config?key=eq.load_key", { method: "DELETE" });
    return reply(200, { ok: true, keys: Object.keys(body.keys).length, donations: body.ly.length });
  }

  const given = req.headers.get("x-sync-key") || "";
  if (!config.sync_key || !same(given, config.sync_key)) return reply(401, { ok: false });

  let writer = "";
  try {
    const squareToken = Deno.env.get("SQUARE_ACCESS_TOKEN");
    const accountJson = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!squareToken) throw new Error("Waiting for the Square access token");
    if (!accountJson) throw new Error("Waiting for the Google service account key");
    let account: { client_email: string; private_key: string };
    try {
      account = JSON.parse(accountJson);
    } catch {
      throw new Error("The Google service account key is not the whole JSON key file");
    }
    if (!account.client_email || !account.private_key) throw new Error("The Google service account key is missing its email or private key");
    writer = account.client_email;
    for (const k of ["sheet_id", "season_start", "location_id"]) if (!config[k]) throw new Error("Setting missing: " + k);

    const [orders, payments, index] = await Promise.all([
      seasonOrders(squareToken, config.location_id, config.season_start),
      seasonPayments(squareToken, config.location_id, config.season_start),
      readDonors(),
    ]);
    const sheet = await buildSheet({ orders, payments, index, hash: makeHash(index.salt), seasonStart: config.season_start, now: new Date() });
    // An empty season mid-campaign means Square was asked the wrong question
    // (another account, another location); keep what the sheet already has.
    if (!sheet.season.orders) throw new Error("Square returned no paid orders for this season; the sheet was left as it was");

    // Nothing has touched the sheet until here.
    await writeSheet(await googleToken(account), config.sheet_id, toValues(sheet));

    await record({ ok: true, note: "", orders: sheet.season.orders, raised: sheet.season.raised, writer });
    return reply(200, { ok: true, orders: sheet.season.orders, synced_at: sheet.season.synced_at });
  } catch (err) {
    const note = err instanceof Error ? err.message : "Sync failed";
    await record({ ok: false, note: note.slice(0, 300), writer });
    return reply(200, { ok: false, note });
  }
});
