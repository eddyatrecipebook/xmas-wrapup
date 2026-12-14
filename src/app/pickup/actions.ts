"use server";

import { refresh } from "next/cache";
import { after } from "next/server";
import { EVENT, changesAreOpen } from "@/lib/config";
import { parseTree } from "@/lib/checkout";
import {
  type ChangeKind,
  addressChangeData,
  applyChange,
  notifyOrganisers,
} from "@/lib/pickups";

/**
 * What a donor can do from their pickup link. The secret in the link is the
 * only proof of who they are, so every action checks it again on the server.
 */

export type ActionResult = { ok: true } | { ok: false; error: string };

const CLOSED = `Changes closed at ${EVENT.changesCloseLabel}. Please email ${EVENT.contactEmail} and we'll do our best.`;
const FAILED = `Something went wrong on our side and nothing was changed. Please try again, or email ${EVENT.contactEmail}.`;

async function change(
  token: unknown,
  kind: ChangeKind,
  data: Record<string, unknown> = {},
): Promise<ActionResult> {
  if (typeof token !== "string") return { ok: false, error: FAILED };
  if (!changesAreOpen()) return { ok: false, error: CLOSED };

  const result = await applyChange(token, kind, data);
  if (!result.ok) {
    if (result.reason === "not-open") {
      // The pickup changed under them, for example cancelled in another tab.
      refresh();
      return {
        ok: false,
        error: "This pickup has changed since the page loaded. Here is how it stands now.",
      };
    }
    return { ok: false, error: FAILED };
  }

  after(() => notifyOrganisers(kind, result.before, result.pickup));
  refresh();
  return { ok: true };
}

export async function saveAddress(token: string, input: unknown): Promise<ActionResult> {
  const parsed = parseTree(input);
  if (!parsed.ok) {
    return {
      ok: false,
      error:
        parsed.problem === "missing"
          ? "Please enter the pickup address."
          : `This address looks a little far outside London. Email ${EVENT.contactEmail} and we'll let you know if we can reach you.`,
    };
  }
  return change(token, "address", addressChangeData(parsed.tree));
}

export async function saveInstructions(token: string, note: unknown): Promise<ActionResult> {
  const text = typeof note === "string" ? note.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return change(token, "note", { note: text });
}

export async function cancelPickup(token: string): Promise<ActionResult> {
  return change(token, "cancel");
}

export async function restorePickup(token: string): Promise<ActionResult> {
  return change(token, "restore");
}
