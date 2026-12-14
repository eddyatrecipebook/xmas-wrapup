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
| `src/emails/` | The donation confirmation and day-before reminder emails. Preview them at `/admin/emails`. The reminder is sent from `/admin/reminders`; the confirmation is designed but not sent yet. |
| `src/app/pickup/` | The page behind each donor's private pickup link: change the address, add pickup instructions, or cancel. No sign-in. |
| `src/app/admin/import/` | Loads a cleaned-up pickup list from a CSV file, for a year when registration happens somewhere else. |
| `src/app/admin/changes/` | Everything donors changed through their links, to copy into Dispatch and tick off. |
| `supabase/migrations/` | Database tables and the spot-counting rules. |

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

## The pickup reminder and pickup links

The day before pickup, each donor gets an email showing their pickup address
and instructions, with three buttons: edit the address, add or edit
instructions, cancel. The buttons open that donor's own page. Nobody signs in:
the link contains a long random code that only that donor's email has.

Opening a link never changes anything by itself (email scanners open every
link in a message). A change only happens when a button on the page is
pressed, and cancelling asks first.

Running it for a year where registration happened elsewhere (Square in 2026):

1. Run the newest file in `supabase/migrations/` on the database.
2. Create a [Resend](https://resend.com) account, verify `xmaswrapup.ca` there
   by adding the DNS records it lists, and put the API key in
   `RESEND_API_KEY`. A few hundred emails in one day needs a paid month.
3. Point a subdomain (say `pickup.xmaswrapup.ca`) at this Vercel project and
   set `SITE_URL` to it. Set `PICKUP_LINKS_ONLY=1` so the unlaunched home page
   and registration form send visitors to the real site.
4. Once registration closes and the addresses are cleaned up, upload the list
   at `/admin/import`. Uploading a corrected file later is safe.
5. At `/admin/reminders`, send yourself a test, then send to everyone.
6. Download the CSV at `/admin` and import it into Dispatch.
7. Each change a donor makes after that is emailed to the contact address and
   listed at `/admin/changes`. Make it in Dispatch, then mark it done.

Donors can make changes until `changesCloseAt` in `src/lib/config.ts`
(7 AM on pickup day). After that their page is read-only.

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
