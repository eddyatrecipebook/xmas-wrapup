# Xmas Tree Wrap-Up

Website for the annual London, Ontario Christmas tree pickup fundraiser in
support of the London Food Bank. Donors give online, book a curbside pickup,
and the site keeps a live count of the remaining pickup spots.

Built with Next.js (hosted on Vercel), Supabase (database) and Stripe
(payments, including Apple Pay and Google Pay).

## What's here

| Path | What it does |
| --- | --- |
| `src/lib/config.ts` | Pickup date, tree cap, donation amounts, tax-receipt threshold, pickup radius. Change these each year. |
| `src/app/page.tsx` | Home page. `TOTAL_RAISED` and `SPONSORS` are at the top of the file. |
| `src/app/register/` | Registration form, address check, donation picker, payment, waitlist and confirmation page. |
| `src/app/api/checkout/` | Reserves pickup spots and creates the Stripe payment. |
| `src/app/api/stripe/webhook/` | Stripe calls this when a payment succeeds. |
| `src/app/admin/` | Password-protected pickup list and CSV export for Dispatch. |
| `supabase/migrations/` | Database tables and the spot-counting rules. |
| `supabase/functions/sheet-sync/` | Copies this season's Square orders into the private widget sheet every five minutes. |

## Setting up

1. Create a Supabase project and run the SQL in `supabase/migrations/`.
2. Copy `.env.example` to `.env.local` and fill it in. The same variables go
   into Vercel under Project → Settings → Environment Variables.
3. In Stripe, add a webhook endpoint for
   `https://<your-domain>/api/stripe/webhook` listening for
   `payment_intent.succeeded` and `payment_intent.canceled`, and copy its
   signing secret into `STRIPE_WEBHOOK_SECRET`.
4. In Stripe → Settings → Payment method domains, add the site's domain so
   Apple Pay and Google Pay appear.

The site runs without any of these set: the counter shows the cap instead of a
live number, and the payment step says it isn't switched on yet.

## Running locally

```bash
npm install
npm run dev
```

## How the 500-tree cap works

Pressing pay reserves the donor's spots for 20 minutes while the payment goes
through. Paid trees, and unpaid trees still inside that hold, count as taken.
If the payment is never completed the spots are released automatically. The
cap and the hold time live in the `settings` table, so they can be changed
without a redeploy; set `registration_open` to `false` there to close
registration early.

## The widget sheet

While registration runs on Square, `supabase/functions/sheet-sync` keeps a
private Google Sheet up to date for an iPhone Home Screen widget. Every five
minutes the database's scheduler calls the function; it reads the season's
orders and payments from Square, works out both tabs, and replaces them in one
write. If Square or Google fails, the sheet keeps what it had.

- **Latest**: the newest 40 paid orders, newest first: `created_at` (UTC),
  `amount` (net of refunds), `ly` (`new`, `more`, `same` or `less` against the
  same donor's donation last season) and `ly_amount`.
- **Season**: `raised`, `orders`, last season's `ly_raised` and `ly_orders` at
  the same point in its campaign, and `synced_at`.

No names, emails, addresses or order numbers reach the sheet. The rules for
which orders count and who is the same donor are the season dashboard's.

Two secrets, set in Supabase under Edge Functions → Secrets and nowhere else:
`SQUARE_ACCESS_TOKEN` and `GOOGLE_SERVICE_ACCOUNT_JSON` (the service account's
whole key file). The sheet is shared with that service account as an editor
and with nobody else.

Settings are rows in the private `sheet_sync_config` table: `sheet_id`,
`location_id`, `season_start` (midnight on opening day), `function_url` and
`sync_key`. `sheet_sync_runs` has one line per sync for the past week.

For a new season: set `season_start`, then rebuild what the sync knows about
past donors with `scripts/sheet-sync/build-donor-index.mjs` (Node 22.18 or
later) from the dashboard's past-donations file, set a `load_key` row in the
settings, and send the output once:

```bash
curl -X POST "$FUNCTION_URL?load=donors" -H "x-load-key: $LOAD_KEY" \
  -H "Content-Type: application/json" --data-binary @donor-index.json
```

The key is deleted as soon as it has been used. The donor file and the index
describe real people and must never be committed.
