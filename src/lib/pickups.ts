import { EVENT, siteUrl } from "./config";
import type { TreeInput } from "./checkout";
import { mailerReady, sendEmail } from "./mailer";
import { getAdminClient } from "./supabase";

/**
 * A donor's pickup as their private link shows it. Deliberately small: the
 * link works without signing in, so it never carries the donor's email, phone
 * or payment details.
 */
export type Pickup = {
  treeId: string;
  status: "scheduled" | "cancelled" | "collected" | "missed";
  firstName: string;
  address: string;
  unit: string;
  city: string;
  note: string;
};

export type ChangeKind = "address" | "note" | "cancel" | "restore";

const TOKEN_RE = /^[a-f0-9]{64}$/;

export function isPickupToken(value: string): boolean {
  return TOKEN_RE.test(value);
}

export function pickupUrl(token: string): string {
  return `${siteUrl()}/pickup/${token}`;
}

type TreeRecord = {
  id: string;
  status: Pickup["status"];
  address: string;
  unit: string | null;
  city: string | null;
  note: string | null;
};

function toPickup(tree: TreeRecord, firstName: string): Pickup {
  return {
    treeId: tree.id,
    status: tree.status,
    firstName,
    address: tree.address,
    unit: tree.unit ?? "",
    city: tree.city ?? "",
    note: tree.note ?? "",
  };
}

/**
 * Looks a pickup up by the secret in its link. Returns null when the link is
 * not valid, and undefined when the database can't be reached.
 */
export async function getPickupByToken(token: string): Promise<Pickup | null | undefined> {
  if (!isPickupToken(token)) return null;
  const supabase = getAdminClient();
  if (!supabase) return undefined;

  const { data, error } = await supabase
    .from("trees")
    .select("id, status, address, unit, city, note, registrations!inner(first_name, status)")
    .eq("token", token)
    .eq("registrations.status", "paid")
    .maybeSingle();
  if (error) {
    console.error("getPickupByToken failed", error.message);
    return undefined;
  }
  if (!data) return null;

  const row = data as unknown as TreeRecord & { registrations: { first_name: string } };
  return toPickup(row, row.registrations.first_name);
}

export type ChangeResult =
  | { ok: true; before: Pickup; pickup: Pickup }
  | { ok: false; reason: "not-found" | "not-open" | "failed" };

/**
 * Makes one change through a donor's link and records it. The database does
 * both in a single step, so a change can't be saved without being logged.
 */
export async function applyChange(
  token: string,
  kind: ChangeKind,
  data: Record<string, unknown> = {},
): Promise<ChangeResult> {
  if (!isPickupToken(token)) return { ok: false, reason: "not-found" };
  const supabase = getAdminClient();
  if (!supabase) return { ok: false, reason: "failed" };

  const before = await getPickupByToken(token);
  if (before === null) return { ok: false, reason: "not-found" };
  if (before === undefined) return { ok: false, reason: "failed" };

  const { data: tree, error } = await supabase.rpc("apply_tree_change", {
    p_token: token,
    p_kind: kind,
    p_data: data,
  });
  if (error) {
    if (error.message.includes("NOT_OPEN")) return { ok: false, reason: "not-open" };
    console.error("applyChange failed", error.message);
    return { ok: false, reason: "failed" };
  }
  if (!tree) return { ok: false, reason: "not-found" };

  return { ok: true, before, pickup: toPickup(tree as TreeRecord, before.firstName) };
}

export function addressChangeData(tree: TreeInput): Record<string, unknown> {
  const verified = tree.lat !== undefined && tree.lng !== undefined;
  return {
    address: tree.address,
    unit: tree.unit ?? "",
    city: tree.city ?? "",
    postal_code: tree.postalCode ?? "",
    lat: tree.lat ?? null,
    lng: tree.lng ?? null,
    place_id: tree.placeId ?? "",
    address_verified: verified,
  };
}

function oneLine(pickup: Pickup): string {
  const city =
    pickup.city && !pickup.address.toLowerCase().includes(pickup.city.toLowerCase())
      ? `, ${pickup.city}`
      : "";
  return `${pickup.address}${city}${pickup.unit ? ` (unit ${pickup.unit})` : ""}`;
}

/**
 * Tells the organisers about a change a donor just made, so it can be copied
 * into Dispatch by hand. Failing to send must never undo the donor's change,
 * so problems are logged and swallowed. The change is in /admin/changes
 * either way.
 */
export async function notifyOrganisers(
  kind: ChangeKind,
  before: Pickup,
  after: Pickup,
): Promise<void> {
  if (!mailerReady()) return;

  const headline = {
    address: "New pickup address",
    note: "Pickup instructions changed",
    cancel: "Pickup cancelled",
    restore: "Cancelled pickup booked again",
  }[kind];

  const lines =
    kind === "address"
      ? [`Was: ${oneLine(before)}`, `Now: ${oneLine(after)}`]
      : kind === "note"
        ? [
            `Address: ${oneLine(after)}`,
            `Was: ${before.note || "(no instructions)"}`,
            `Now: ${after.note || "(no instructions)"}`,
          ]
        : [`Address: ${oneLine(after)}`];

  const result = await sendEmail({
    to: EVENT.contactEmail,
    subject: `${headline}: ${oneLine(kind === "address" ? before : after)}`,
    text: [
      `${headline}. ${after.firstName || "The donor"} did this through their pickup link.`,
      "",
      ...lines,
      "",
      `Tick it off once it's in Dispatch: ${siteUrl()}/admin/changes`,
    ].join("\n"),
  });
  if (!result.ok) console.error("notifyOrganisers failed", result.error);
}
