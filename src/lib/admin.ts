import { getAdminClient } from "./supabase";

export type PickupRow = {
  treeId: string;
  registrationId: string;
  registeredAt: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  smsOptIn: boolean;
  address: string;
  unit: string;
  city: string;
  postalCode: string;
  note: string;
  lat: number | null;
  lng: number | null;
  treeStatus: string;
  donationPerTree: number;
  registrationTotal: number;
  /** The order number from the other system, for pickups loaded from a list. */
  orderRef: string;
  /** The secret in the donor's pickup link. */
  token: string;
  /** When the donor last changed this pickup through their link, if ever. */
  donorUpdatedAt: string | null;
  reminderSentAt: string | null;
};

type TreeRecord = {
  id: string;
  position: number;
  status: string;
  address: string;
  unit: string | null;
  city: string | null;
  postal_code: string | null;
  note: string | null;
  lat: number | null;
  lng: number | null;
  token: string;
  donor_updated_at: string | null;
  reminder_sent_at: string | null;
  registrations: {
    id: string;
    created_at: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string;
    sms_opt_in: boolean;
    amount_per_tree_cents: number;
    total_cents: number;
    status: string;
    external_ref: string | null;
  } | null;
};

/** One row per tree for every paid registration, oldest first. */
export async function getPaidPickups(): Promise<PickupRow[] | null> {
  const supabase = getAdminClient();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from("trees")
    .select(
      "id, position, status, address, unit, city, postal_code, note, lat, lng, token, donor_updated_at, reminder_sent_at, registrations!inner(id, created_at, first_name, last_name, email, phone, sms_opt_in, amount_per_tree_cents, total_cents, status, external_ref)",
    )
    .eq("registrations.status", "paid")
    .limit(5000);

  if (error) {
    console.error("getPaidPickups failed", error.message);
    return null;
  }

  const rows = (data as unknown as TreeRecord[])
    .filter((t) => t.registrations)
    .map((t) => {
      const r = t.registrations!;
      return {
        treeId: t.id,
        registrationId: r.id,
        registeredAt: r.created_at,
        firstName: r.first_name,
        lastName: r.last_name,
        email: r.email,
        phone: r.phone,
        smsOptIn: r.sms_opt_in,
        address: t.address,
        unit: t.unit ?? "",
        city: t.city ?? "",
        postalCode: t.postal_code ?? "",
        note: t.note ?? "",
        lat: t.lat,
        lng: t.lng,
        treeStatus: t.status,
        donationPerTree: r.amount_per_tree_cents / 100,
        registrationTotal: r.total_cents / 100,
        orderRef: r.external_ref ?? "",
        token: t.token,
        donorUpdatedAt: t.donor_updated_at,
        reminderSentAt: t.reminder_sent_at,
      };
    });

  rows.sort((a, b) => a.registeredAt.localeCompare(b.registeredAt));
  return rows;
}

/**
 * True when a form was posted from one of our own admin pages. The browser
 * sends the admin sign-in along with any request to this site, even one
 * started by another site, so every admin action checks this first.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Sends the browser back to an admin page after a form has been handled. */
export function backTo(request: Request, path: string, params: Record<string, string | number> = {}): Response {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  ).toString();
  // A relative address keeps this working behind any domain or proxy.
  return new Response(null, {
    status: 303,
    headers: { Location: `${path}${query ? `?${query}` : ""}` },
  });
}

export type ChangeRow = {
  id: string;
  createdAt: string;
  kind: "address" | "note" | "cancel" | "restore";
  before: Record<string, string | null>;
  after: Record<string, string | null>;
  handledAt: string | null;
  name: string;
  orderRef: string;
  /** The pickup as it stands now. */
  address: string;
  unit: string;
  status: string;
};

type ChangeRecord = {
  id: string;
  created_at: string;
  kind: ChangeRow["kind"];
  before: Record<string, string | null>;
  after: Record<string, string | null>;
  handled_at: string | null;
  trees: {
    address: string;
    unit: string | null;
    status: string;
    registrations: { first_name: string; last_name: string; external_ref: string | null } | null;
  } | null;
};

/** Everything donors have changed through their links, newest first. */
export async function getChanges(): Promise<ChangeRow[] | null> {
  const supabase = getAdminClient();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from("tree_changes")
    .select(
      "id, created_at, kind, before, after, handled_at, trees!inner(address, unit, status, registrations!inner(first_name, last_name, external_ref))",
    )
    .order("created_at", { ascending: false })
    .limit(2000);
  if (error) {
    console.error("getChanges failed", error.message);
    return null;
  }

  return (data as unknown as ChangeRecord[]).map((c) => ({
    id: c.id,
    createdAt: c.created_at,
    kind: c.kind,
    before: c.before ?? {},
    after: c.after ?? {},
    handledAt: c.handled_at,
    name: `${c.trees?.registrations?.first_name ?? ""} ${c.trees?.registrations?.last_name ?? ""}`.trim(),
    orderRef: c.trees?.registrations?.external_ref ?? "",
    address: c.trees?.address ?? "",
    unit: c.trees?.unit ?? "",
    status: c.trees?.status ?? "",
  }));
}

/** Ticks a change off once it has been copied into Dispatch, or unticks it. */
export async function setChangeHandled(id: string, handled: boolean): Promise<boolean> {
  const supabase = getAdminClient();
  if (!supabase) return false;
  const { error } = await supabase
    .from("tree_changes")
    .update({ handled_at: handled ? new Date().toISOString() : null })
    .eq("id", id);
  if (error) console.error("setChangeHandled failed", error.message);
  return !error;
}

/** One donor's reminder: every pickup they still have, under one email address. */
export type ReminderGroup = {
  email: string;
  firstName: string;
  /** Empty for pickups loaded from a list: they have no confirmation number. */
  registrationId: string;
  trees: {
    id: string;
    token: string;
    address: string;
    unit: string;
    city: string;
    note: string;
    reminderSentAt: string | null;
  }[];
};

/**
 * Pickups that are still going ahead, grouped by the donor's email address so
 * someone with two orders gets one email that lists both.
 */
export function groupForReminders(rows: PickupRow[]): {
  groups: ReminderGroup[];
  withoutEmail: number;
} {
  const groups = new Map<string, ReminderGroup>();
  let withoutEmail = 0;
  for (const r of rows) {
    if (r.treeStatus !== "scheduled") continue;
    const email = r.email.trim().toLowerCase();
    if (!email) {
      withoutEmail++;
      continue;
    }
    let group = groups.get(email);
    if (!group) {
      group = {
        email,
        firstName: r.firstName,
        registrationId: r.orderRef ? "" : r.registrationId,
        trees: [],
      };
      groups.set(email, group);
    }
    group.trees.push({
      id: r.treeId,
      token: r.token,
      address: r.address,
      unit: r.unit,
      city: r.city,
      note: r.note,
      reminderSentAt: r.reminderSentAt,
    });
  }
  return { groups: [...groups.values()], withoutEmail };
}

/** A donor still needs their reminder until every one of their pickups has had it. */
export function needsReminder(group: ReminderGroup): boolean {
  return group.trees.some((tree) => !tree.reminderSentAt);
}

export async function markReminderSent(treeIds: string[]): Promise<boolean> {
  const supabase = getAdminClient();
  if (!supabase) return false;
  const { error } = await supabase
    .from("trees")
    .update({ reminder_sent_at: new Date().toISOString() })
    .in("id", treeIds);
  if (error) console.error("markReminderSent failed", error.message);
  return !error;
}
