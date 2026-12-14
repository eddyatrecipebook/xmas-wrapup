import type { Metadata } from "next";
import { Suspense } from "react";
import { FlowShell } from "@/components/FlowShell";
import { EVENT, changesAreOpen } from "@/lib/config";
import { getPickupByToken } from "@/lib/pickups";
import { PickupManager, type Panel } from "./PickupManager";

export const metadata: Metadata = {
  title: "Your tree pickup",
  robots: { index: false, follow: false },
  // Keeps the secret in the address out of any site the donor goes to next.
  referrer: "no-referrer",
};

type Params = Promise<{ token: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PANELS: Panel[] = ["address", "instructions", "cancel"];

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card done">
      <h1>{title}</h1>
      <p className="done__lede">{children}</p>
    </section>
  );
}

function ContactLink() {
  return <a href={`mailto:${EVENT.contactEmail}`}>{EVENT.contactEmail}</a>;
}

async function Pickup({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { token } = await params;
  const query = await searchParams;
  const pickup = await getPickupByToken(token);

  if (pickup === undefined) {
    return (
      <Message title="We can't load your pickup right now">
        Please try again in a few minutes. If it keeps happening, email <ContactLink /> and
        we&apos;ll sort it out.
      </Message>
    );
  }
  if (pickup === null) {
    return (
      <Message title="This link doesn't match a pickup">
        Please open it again from your reminder email. If that doesn&apos;t work, email{" "}
        <ContactLink /> and we&apos;ll help.
      </Message>
    );
  }

  const wanted = Array.isArray(query.do) ? query.do[0] : query.do;
  const open = changesAreOpen();
  return (
    <PickupManager
      token={token}
      pickup={pickup}
      open={open}
      startWith={open ? (PANELS.find((p) => p === wanted) ?? null) : null}
      placesEnabled={Boolean(process.env.GOOGLE_MAPS_API_KEY)}
    />
  );
}

export default function PickupPage(props: { params: Params; searchParams: SearchParams }) {
  return (
    <FlowShell
      homeHref={EVENT.siteUrl}
      chip={<span className="chip chip--dark">{EVENT.pickupDateCompact}</span>}
    >
      <Suspense
        fallback={
          <div className="flow__title">
            <h1>Your tree pickup</h1>
            <p>{EVENT.pickupDateLong} · between 7 AM and midnight</p>
          </div>
        }
      >
        <Pickup {...props} />
      </Suspense>
    </FlowShell>
  );
}
