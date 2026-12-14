import { IMPORT_HEADINGS, csvCell } from "@/lib/csv";

/** A blank pickup list with the right headings and one example row. */
export function GET() {
  const example = [
    "1892749525",
    "Maya Example",
    "maya@example.com",
    "519-555-0100",
    "184 Wortley Rd",
    "",
    "London",
    "N6C 3P7",
    "Corner lot, tree on the Elmwood Ave side",
    "",
    "",
    "30",
  ];
  const csv = [IMPORT_HEADINGS, example].map((row) => row.map(csvCell).join(",")).join("\r\n");
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="pickup-list-template.csv"',
    },
  });
}
