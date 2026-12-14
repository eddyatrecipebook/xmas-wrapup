import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { IMPORT_HEADINGS } from "@/lib/csv";

export const metadata: Metadata = {
  title: "Load the pickup list",
  robots: { index: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

async function Outcome({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const error = first(params.error);
  const problems = first(params.problems);

  if (error) {
    return (
      <p className="notice notice--error" role="alert">
        {error}
      </p>
    );
  }
  if (problems) {
    return (
      <div className="notice notice--error" role="alert">
        <strong>Nothing was imported.</strong> Fix these in the spreadsheet and upload it again:
        <ul>
          {problems.split("\n").map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (params.added === undefined) return null;

  const added = Number(first(params.added));
  const updated = Number(first(params.updated));
  const kept = Number(first(params.kept));
  const noEmail = Number(first(params.noEmail));
  return (
    <div className="notice admin__ok" role="status">
      <strong>Imported.</strong> {plural(added, "pickup", "pickups")} added and {updated} updated.
      {kept > 0 && (
        <>
          {" "}
          {plural(kept, "pickup was", "pickups were")} left alone because the donor has changed{" "}
          {kept === 1 ? "it" : "them"} through their link since.
        </>
      )}
      {noEmail > 0 && (
        <>
          {" "}
          {plural(noEmail, "row has", "rows have")} no email address, so no reminder can go to{" "}
          {noEmail === 1 ? "it" : "them"}.
        </>
      )}{" "}
      <Link href="/admin">See the pickup list</Link>
    </div>
  );
}

/** Upload form for the cleaned-up list of this year's pickups. */
export default function ImportPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main className="admin admin--narrow">
      <h1>Load the pickup list</h1>
      <p>
        Upload the cleaned-up list once registration has closed. Each row becomes a pickup with
        its own private link for the reminder email. <Link href="/admin">Back to the pickup list</Link>
      </p>

      <Suspense>
        <Outcome searchParams={searchParams} />
      </Suspense>

      <form
        className="admin__form"
        action="/admin/import/upload"
        method="post"
        encType="multipart/form-data"
      >
        <label className="field">
          <span className="field__label">Pickup list (CSV file)</span>
          <input type="file" name="file" accept=".csv,text/csv" required />
        </label>
        <button type="submit" className="btn btn--small">
          Import pickups
        </button>
      </form>

      <h2>What the file needs</h2>
      <ul>
        <li>
          A heading row. <strong>Order ID</strong>, <strong>Email</strong> and{" "}
          <strong>Address</strong> are required columns. These are optional:{" "}
          {IMPORT_HEADINGS.filter((h) => !["Order ID", "Email", "Address"].includes(h)).join(", ")}.{" "}
          <a href="/admin/import/template">Download a blank template</a>
        </li>
        <li>
          One row per tree. Two rows with the same Order ID are two trees on one order.
        </li>
        <li>
          Put the address the way a driver should read it. Add Latitude and Longitude if you have
          them, so Dispatch doesn&apos;t have to look the address up again.
        </li>
      </ul>

      <h2>Uploading again</h2>
      <p>
        It&apos;s safe to upload a corrected file. Rows are matched on Order ID: new ones are
        added and existing ones are updated. A pickup the donor has already changed through their
        link is left as the donor set it, and nothing is ever removed. To take a pickup off the
        list, cancel it from its link in the pickup list.
      </p>
    </main>
  );
}
