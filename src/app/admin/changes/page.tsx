import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { type ChangeRow, getChanges } from "@/lib/admin";

export const metadata: Metadata = {
  title: "Changes from donors",
  robots: { index: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const KIND_LABEL: Record<ChangeRow["kind"], string> = {
  address: "New address",
  note: "Instructions",
  cancel: "Cancelled",
  restore: "Booked again",
};

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-CA", {
    timeZone: "America/Toronto",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function addressOf(value: Record<string, string | null>): string {
  return [value.address, value.unit ? `unit ${value.unit}` : "", value.postal_code]
    .filter(Boolean)
    .join(", ");
}

function Detail({ change }: { change: ChangeRow }) {
  if (change.kind === "address") {
    return (
      <>
        <s>{addressOf(change.before)}</s>
        <br />
        <strong>{addressOf(change.after)}</strong>
      </>
    );
  }
  if (change.kind === "note") {
    return (
      <>
        {change.before.note && (
          <>
            <s>{change.before.note}</s>
            <br />
          </>
        )}
        <strong>{change.after.note || "(instructions removed)"}</strong>
      </>
    );
  }
  return <>{change.kind === "cancel" ? "Don't collect this tree." : "Collect this tree after all."}</>;
}

async function Changes({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const error = (await searchParams).error;
  const changes = await getChanges();

  if (!changes) return <p>The database isn&apos;t connected yet.</p>;
  if (changes.length === 0) return <p>No donor has changed anything yet.</p>;

  const waiting = changes.filter((c) => !c.handledAt).length;
  return (
    <>
      {error && (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      )}
      <div className="admin__stats">
        <span>
          {waiting === 0 ? "Everything is in Dispatch" : `${waiting} still to make in Dispatch`}
        </span>
        <span>{changes.length} changes in all</span>
      </div>
      <div className="admin__table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Change</th>
              <th>Pickup now</th>
              <th>What changed</th>
              <th>Donor</th>
              <th>In Dispatch?</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((change) => (
              <tr key={change.id} className={change.handledAt ? "admin__done" : undefined}>
                <td>{when(change.createdAt)}</td>
                <td>{KIND_LABEL[change.kind]}</td>
                <td>
                  {change.address}
                  {change.unit && `, unit ${change.unit}`}
                  {change.status === "cancelled" && " (cancelled)"}
                </td>
                <td>
                  <Detail change={change} />
                </td>
                <td>
                  {change.name}
                  {change.orderRef && (
                    <>
                      <br />
                      Order {change.orderRef}
                    </>
                  )}
                </td>
                <td>
                  <form action="/admin/changes/handled" method="post">
                    <input type="hidden" name="id" value={change.id} />
                    <input type="hidden" name="handled" value={change.handledAt ? "no" : "yes"} />
                    <button type="submit" className="text-button">
                      {change.handledAt ? `Done ${when(change.handledAt)} · Undo` : "Mark as done"}
                    </button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** What donors changed through their pickup links, to copy into Dispatch by hand. */
export default function ChangesPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main className="admin">
      <h1>Changes from donors</h1>
      <p>
        Every address change, instruction and cancellation a donor makes through their pickup
        link, newest first. Once the stops are in Dispatch, make each change there and mark it
        done here. <Link href="/admin">Back to the pickup list</Link>
      </p>
      <Suspense fallback={<p>Loading…</p>}>
        <Changes searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
