import { backTo, isSameOrigin, setChangeHandled } from "@/lib/admin";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ticks a donor's change off once it's been made in Dispatch (or unticks it). */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return new Response("Please use the buttons on the changes page.", { status: 403 });
  }
  const form = await request.formData().catch(() => null);
  const id = String(form?.get("id") ?? "");
  if (!UUID_RE.test(id)) return backTo(request, "/admin/changes");

  const ok = await setChangeHandled(id, form?.get("handled") === "yes");
  return backTo(request, "/admin/changes", ok ? {} : { error: "That didn't save. Please try again." });
}
