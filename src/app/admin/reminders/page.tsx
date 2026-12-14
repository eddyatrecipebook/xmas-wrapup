import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { getPaidPickups, groupForReminders, needsReminder } from "@/lib/admin";
import { EVENT, siteUrl } from "@/lib/config";
import { emailFrom, mailerReady } from "@/lib/mailer";

export const metadata: Metadata = {
  title: "Send pickup reminders",
  robots: { index: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

async function Reminders({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const params = await searchParams;
  const rows = await getPaidPickups();
  if (!rows) return <p>The database isn&apos;t connected yet.</p>;

  const { groups, withoutEmail } = groupForReminders(rows);
  const waiting = groups.filter(needsReminder).length;
  const ready = mailerReady();
  const error = first(params.error);
  const test = first(params.test);

  return (
    <>
      {error && (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      )}
      {test && (
        <p className="notice admin__ok" role="status">
          <strong>Test sent to {test}.</strong>{" "}
          {first(params.real) === "1"
            ? "That address has a pickup on the list, so this is its real reminder and the buttons work. Anything you change with them is a real change."
            : "That address isn't on the pickup list, so the email shows a made-up donor and its buttons lead nowhere."}
        </p>
      )}
      {params.sent !== undefined && (
        <p className="notice admin__ok" role="status">
          <strong>{first(params.sent)} sent.</strong>{" "}
          {Number(first(params.left)) > 0
            ? `${first(params.left)} still to go: press send again to carry on.`
            : waiting === 0
              ? "Every donor on the list has had their reminder."
              : ""}
        </p>
      )}

      <div className="admin__stats">
        <span>
          {waiting} {waiting === 1 ? "donor" : "donors"} still to email
        </span>
        <span>{groups.length - waiting} already sent</span>
        {withoutEmail > 0 && (
          <span>
            {withoutEmail} {withoutEmail === 1 ? "pickup has" : "pickups have"} no email address
          </span>
        )}
      </div>

      <dl className="admin__facts">
        <dt>Email sending</dt>
        <dd>{ready ? "Ready" : "Not set up yet. Add RESEND_API_KEY in Vercel."}</dd>
        <dt>Sent from</dt>
        <dd>{emailFrom()}</dd>
        <dt>Pickup links start with</dt>
        <dd>{siteUrl()}/pickup/…</dd>
        <dt>Donors can make changes until</dt>
        <dd>{EVENT.changesCloseLabel}</dd>
      </dl>

      <h2>1. Send yourself a test</h2>
      <p>
        To try the buttons for real, add yourself to the pickup list first and send the test to
        that same address.
      </p>
      <form className="admin__form admin__form--row" action="/admin/reminders/send" method="post">
        <input type="hidden" name="mode" value="test" />
        <label className="field">
          <span className="field__label">Send the test to</span>
          <input className="input" type="email" name="to" required placeholder="you@example.com" />
        </label>
        <button type="submit" className="btn btn--small" disabled={!ready}>
          Send test
        </button>
      </form>

      <h2>2. Send to everyone</h2>
      <p>
        Each donor gets one email listing every pickup they still have. Donors who have already
        had it are skipped, so it&apos;s safe to press again if it stops part-way.
      </p>
      <form className="admin__form" action="/admin/reminders/send" method="post">
        <input type="hidden" name="mode" value="all" />
        <label className="checkbox">
          <input type="checkbox" name="confirm" value="yes" required />
          <span>
            I&apos;ve checked the test email, and I want to email {waiting} donor
            {waiting === 1 ? "" : "s"} now.
          </span>
        </label>
        <button type="submit" className="btn btn--small" disabled={!ready || waiting === 0}>
          Send {waiting} reminder{waiting === 1 ? "" : "s"}
        </button>
      </form>
    </>
  );
}

/** Where the day-before reminder is tested and then sent to every donor. */
export default function RemindersPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main className="admin admin--narrow">
      <h1>Send pickup reminders</h1>
      <p>
        The reminder shows each donor their pickup address and instructions, with buttons to
        change either or cancel. <Link href="/admin/emails">Preview the email</Link> ·{" "}
        <Link href="/admin">Back to the pickup list</Link>
      </p>
      <Suspense fallback={<p>Loading…</p>}>
        <Reminders searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
