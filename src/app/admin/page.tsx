import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { getPaidPickups } from "@/lib/admin";
import { EVENT, formatDollars } from "@/lib/config";

export const metadata: Metadata = {
  title: "Admin",
  robots: { index: false },
};

async function Pickups() {
  await connection();
  const rows = await getPaidPickups();

  if (!rows) {
    return <p>The database isn&apos;t connected yet.</p>;
  }

  const active = rows.filter((r) => r.treeStatus !== "cancelled");
  const registrations = new Map(rows.map((r) => [r.registrationId, r.registrationTotal]));
  const raised = [...registrations.values()].reduce((sum, v) => sum + v, 0);
  const average = active.length ? raised / active.length : 0;
  const changed = rows.filter((r) => r.donorUpdatedAt).length;

  return (
    <>
      <div className="admin__stats">
        <span>
          {active.length} of {EVENT.capacity} trees booked
        </span>
        <span>{formatDollars(Math.round(raised))} raised</span>
        <span>{formatDollars(Math.round(average * 100) / 100)} average per tree</span>
      </div>
      <nav className="admin__stats" aria-label="Admin tools">
        <Link href="/admin/import">Load the pickup list</Link>
        <Link href="/admin/reminders">Send pickup reminders</Link>
        <Link href="/admin/changes">Changes from donors{changed > 0 ? ` (${changed})` : ""}</Link>
        <a href="/admin/export">Download CSV for Dispatch</a>
        <Link href="/admin/emails">Preview donor emails</Link>
      </nav>
      <div className="admin__table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Address</th>
              <th>Unit</th>
              <th>Phone</th>
              <th>Email</th>
              <th>Note</th>
              <th>Donation</th>
              <th>Status</th>
              <th>Changed by donor</th>
              <th>Pickup link</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.treeId}>
                <td>
                  {r.firstName} {r.lastName}
                </td>
                <td>{r.address}</td>
                <td>{r.unit}</td>
                <td>{r.phone}</td>
                <td>{r.email}</td>
                <td>{r.note}</td>
                <td>{formatDollars(r.donationPerTree)}</td>
                <td>{r.treeStatus}</td>
                <td>
                  {r.donorUpdatedAt &&
                    new Date(r.donorUpdatedAt).toLocaleString("en-CA", {
                      timeZone: "America/Toronto",
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                </td>
                <td>
                  <a href={`/pickup/${r.token}`} target="_blank" rel="noreferrer">
                    Open
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default function AdminPage() {
  return (
    <main className="admin">
      <h1>Pickup list</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <Pickups />
      </Suspense>
    </main>
  );
}
