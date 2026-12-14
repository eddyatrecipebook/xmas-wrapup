import { isValidEmail } from "./checkout";

/** Splits CSV text into rows of cells, honouring quotes and line breaks inside them. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  // Spreadsheet apps often put an invisible marker at the start of the file.
  const input = text.replace(/^﻿/, "");

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** One pickup from the cleaned-up list, in the shape the database import takes. */
export type ImportRow = {
  ref: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  address: string;
  unit: string;
  city: string;
  postal_code: string;
  note: string;
  lat: number | null;
  lng: number | null;
  amount_cents: number;
};

/** Column headings we accept, compared with spaces, case and punctuation removed. */
const COLUMNS = {
  ref: ["orderid", "order", "ordernumber", "orderno", "id"],
  name: ["name", "recipientname", "customer", "customername"],
  firstName: ["firstname"],
  lastName: ["lastname"],
  email: ["email", "emailaddress", "recipientemailaddress"],
  phone: ["phone", "phonenumber", "recipientphonenumber"],
  address: ["address", "addressline1", "pickupaddress", "street"],
  unit: ["unit", "apt", "apartment", "addressline2"],
  city: ["city", "community"],
  postalCode: ["postalcode", "postal", "zip"],
  note: ["notes", "note", "instructions", "pickupinstructions"],
  lat: ["latitude", "lat"],
  lng: ["longitude", "lng", "long"],
  amount: ["donation", "donationpertree", "amount"],
} as const;

type Column = keyof typeof COLUMNS;

/** The headings shown on the import page and used in the blank template. */
export const IMPORT_HEADINGS = [
  "Order ID",
  "Name",
  "Email",
  "Phone",
  "Address",
  "Unit",
  "City",
  "Postal Code",
  "Notes",
  "Latitude",
  "Longitude",
  "Donation",
];

function normalise(heading: string): string {
  return heading.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function number(value: string): number | null {
  const cleaned = value.replace(/[$,\s]/g, "");
  if (cleaned === "") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export type ParsedImport =
  | { ok: true; rows: ImportRow[]; withoutEmail: number }
  | { ok: false; problems: string[] };

/**
 * Reads the cleaned-up pickup list. Nothing is imported unless every row is
 * usable, so a half-loaded list can't happen: the problems come back with
 * their spreadsheet row numbers instead.
 */
export function parsePickupCsv(text: string): ParsedImport {
  const table = parseCsv(text);
  if (table.length < 2) {
    return { ok: false, problems: ["The file needs a heading row and at least one pickup."] };
  }

  const headings = table[0].map(normalise);
  const at = {} as Record<Column, number>;
  for (const column of Object.keys(COLUMNS) as Column[]) {
    at[column] = headings.findIndex((h) => (COLUMNS[column] as readonly string[]).includes(h));
  }

  const missing: string[] = [];
  if (at.ref < 0) missing.push("Order ID");
  if (at.address < 0) missing.push("Address");
  if (at.email < 0) missing.push("Email");
  if (missing.length > 0) {
    return {
      ok: false,
      problems: [`The file is missing ${missing.length > 1 ? "these columns" : "this column"}: ${missing.join(", ")}.`],
    };
  }

  const problems: string[] = [];
  const rows: ImportRow[] = [];
  let withoutEmail = 0;

  table.slice(1).forEach((cells, i) => {
    const line = i + 2; // Row 1 is the headings.
    const get = (column: Column) => (at[column] < 0 ? "" : (cells[at[column]] ?? "").trim());

    const ref = get("ref");
    const address = get("address");
    const email = get("email").toLowerCase();
    if (!ref) problems.push(`Row ${line}: no Order ID.`);
    if (address.length < 5) problems.push(`Row ${line}: no pickup address.`);
    if (email && !isValidEmail(email)) {
      problems.push(`Row ${line}: "${email}" doesn't look like an email address.`);
    }
    if (!email) withoutEmail++;

    const latText = get("lat");
    const lngText = get("lng");
    const lat = number(latText);
    const lng = number(lngText);
    if ((latText && lat === null) || (lngText && lng === null) || (lat === null) !== (lng === null)) {
      problems.push(`Row ${line}: Latitude and Longitude need to both be numbers, or both be empty.`);
    }

    const amountText = get("amount");
    const amount = number(amountText);
    if (amountText && (amount === null || amount < 0)) {
      problems.push(`Row ${line}: "${amountText}" isn't a donation amount.`);
    }

    let firstName = get("firstName");
    let lastName = get("lastName");
    if (!firstName && !lastName) {
      const [first = "", ...rest] = get("name").split(/\s+/);
      firstName = first;
      lastName = rest.join(" ");
    }

    rows.push({
      ref: ref.slice(0, 120),
      first_name: firstName.slice(0, 80),
      last_name: lastName.slice(0, 80),
      email: email.slice(0, 200),
      phone: get("phone").slice(0, 40),
      address: address.slice(0, 240),
      unit: get("unit").slice(0, 40),
      city: get("city").slice(0, 80),
      postal_code: get("postalCode").toUpperCase().slice(0, 12),
      note: get("note").replace(/\s+/g, " ").slice(0, 300),
      lat,
      lng,
      amount_cents: Math.round((amount ?? 0) * 100),
    });
  });

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, rows, withoutEmail };
}

/** Quotes a value for a CSV file we hand out. */
export function csvCell(value: string | number | boolean | null): string {
  let text = value === null ? "" : String(value);
  // Stop spreadsheet apps from treating donor-typed text as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
