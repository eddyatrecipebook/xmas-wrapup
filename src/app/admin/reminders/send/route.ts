import {
  type ReminderGroup,
  backTo,
  getPaidPickups,
  groupForReminders,
  isSameOrigin,
  markReminderSent,
  needsReminder,
} from "@/lib/admin";
import { isValidEmail } from "@/lib/checkout";
import { siteUrl } from "@/lib/config";
import { mailerReady, sendEmail } from "@/lib/mailer";
import { pickupUrl } from "@/lib/pickups";
import { pickupReminderEmail } from "@/emails/pickupReminder";
import { buildPreview } from "@/emails/samples";

const PAGE = "/admin/reminders";

// Sending a few hundred emails one at a time takes a couple of minutes.
export const maxDuration = 300;
/** Stop a little early, so the page can say how many are left instead of timing out. */
const TIME_BUDGET_MS = 240_000;
/** Resend allows 10 requests a second; this stays well under it. */
const GAP_MS = 150;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function build(group: ReminderGroup) {
  return pickupReminderEmail(
    {
      firstName: group.firstName,
      registrationId: group.registrationId || undefined,
      trees: group.trees.map((tree) => ({
        address: tree.address,
        unit: tree.unit,
        city: tree.city,
        note: tree.note,
        manageUrl: pickupUrl(tree.token),
      })),
    },
    { assetBase: siteUrl() },
  );
}

/** Sends one reminder to the address typed in, without marking anything as sent. */
async function sendTest(request: Request, to: string, groups: ReminderGroup[]) {
  if (!isValidEmail(to)) {
    return backTo(request, PAGE, { error: "Please enter the email address to send the test to." });
  }
  // If that address has a pickup on the list, send its real reminder, working
  // links and all. Otherwise send the made-up sample from the preview page.
  const own = groups.find((group) => group.email === to);
  const email = own ? build(own) : buildPreview("reminder", "one-tree", { assetBase: siteUrl() });
  if (!email) return backTo(request, PAGE, { error: "The reminder email couldn't be built." });

  const result = await sendEmail({
    to,
    subject: `[Test] ${email.subject}`,
    html: email.html,
    text: email.text,
  });
  if (!result.ok) return backTo(request, PAGE, { error: `The test didn't send: ${result.error}` });
  return backTo(request, PAGE, { test: to, real: own ? 1 : 0 });
}

/** Sends the reminder to every donor who hasn't had it yet. */
async function sendAll(request: Request, groups: ReminderGroup[]) {
  const started = Date.now();
  const todo = groups.filter(needsReminder);
  let sent = 0;
  const failed: string[] = [];
  let problem = "";

  for (const group of todo) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    const email = build(group);
    const send = () =>
      sendEmail({
        to: group.email,
        subject: email.subject,
        html: email.html,
        text: email.text,
        // One key per donor, so pressing the button twice can't email them twice.
        idempotencyKey: `reminder-${group.trees[0].id}`,
      });

    const began = Date.now();
    let result = await send();
    if (!result.ok && result.status === 429) {
      await wait(1500);
      result = await send();
    }

    // 409 means Resend has already taken this exact reminder in the last day.
    if (result.ok || result.status === 409) {
      if (await markReminderSent(group.trees.map((tree) => tree.id))) sent++;
      else {
        problem = "Emails went out but couldn't be marked as sent. Don't press send again; check the database first.";
        break;
      }
    } else if ([0, 401, 403, 429].includes(result.status)) {
      // The key, the sending domain or the plan's limit: no point carrying on.
      problem = result.error;
      break;
    } else {
      // Something about this one address. Note it and carry on with the rest.
      failed.push(`${group.email} (${result.error})`);
      console.error("reminder failed", group.email, result.error);
    }

    const took = Date.now() - began;
    if (took < GAP_MS) await wait(GAP_MS - took);
  }

  if (failed.length > 0 && !problem) {
    const shown = failed.slice(0, 5).join("; ");
    const more = failed.length > 5 ? `; and ${failed.length - 5} more` : "";
    problem = `Couldn't send to ${shown}${more}. Fix the address in the pickup list, or contact them another way.`;
  }
  return backTo(request, PAGE, {
    sent,
    left: todo.length - sent - failed.length,
    ...(problem ? { error: problem } : {}),
  });
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return new Response("Please use the buttons on the reminders page.", { status: 403 });
  }
  if (!mailerReady()) {
    return backTo(request, PAGE, { error: "Email sending isn't set up yet." });
  }

  const form = await request.formData().catch(() => null);
  const rows = await getPaidPickups();
  if (!rows) return backTo(request, PAGE, { error: "The database isn't connected yet." });
  const { groups } = groupForReminders(rows);

  if (form?.get("mode") === "test") {
    return sendTest(request, String(form.get("to") ?? "").trim().toLowerCase(), groups);
  }
  if (form?.get("mode") === "all" && form.get("confirm") === "yes") {
    return sendAll(request, groups);
  }
  return backTo(request, PAGE, { error: "Tick the box to confirm before sending to everyone." });
}
