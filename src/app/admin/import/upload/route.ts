import { backTo, isSameOrigin } from "@/lib/admin";
import { parsePickupCsv } from "@/lib/csv";
import { getAdminClient } from "@/lib/supabase";

const PAGE = "/admin/import";
const MAX_BYTES = 2_000_000;
const MAX_PROBLEMS = 12;

/** Loads the cleaned-up pickup list. Safe to repeat with a corrected file. */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return new Response("Please use the form on the import page.", { status: 403 });
  }
  const supabase = getAdminClient();
  if (!supabase) return backTo(request, PAGE, { error: "The database isn't connected yet." });

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return backTo(request, PAGE, { error: "Please choose a CSV file first." });
  }
  if (file.size > MAX_BYTES) {
    return backTo(request, PAGE, { error: "That file is too big to be a pickup list." });
  }

  const parsed = parsePickupCsv(await file.text());
  if (!parsed.ok) {
    const shown = parsed.problems.slice(0, MAX_PROBLEMS);
    const more = parsed.problems.length - shown.length;
    if (more > 0) shown.push(`…and ${more} more.`);
    return backTo(request, PAGE, { problems: shown.join("\n") });
  }

  const { data, error } = await supabase.rpc("import_pickups", { payload: parsed.rows });
  if (error) {
    console.error("import_pickups failed", error.message);
    return backTo(request, PAGE, {
      error: error.message.includes("REF_IN_USE")
        ? "One of the Order IDs belongs to a registration taken on this site, so nothing was imported."
        : "The import failed and nothing was changed. Please try again.",
    });
  }

  const result = data as { added: number; updated: number; kept: number };
  return backTo(request, PAGE, {
    added: result.added,
    updated: result.updated,
    kept: result.kept,
    noEmail: parsed.withoutEmail,
  });
}
