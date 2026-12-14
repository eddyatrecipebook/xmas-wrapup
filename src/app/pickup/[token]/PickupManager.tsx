"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { AddressField, newTree, type TreeDraft } from "@/app/register/AddressField";
import { EVENT } from "@/lib/config";
import type { Pickup } from "@/lib/pickups";
import {
  type ActionResult,
  cancelPickup,
  restorePickup,
  saveAddress,
  saveInstructions,
} from "../actions";

export type Panel = "address" | "instructions" | "cancel";

const NOTE_MAX = 300;

function addressLine(pickup: Pickup): string {
  const city = pickup.city.trim();
  if (city && !pickup.address.toLowerCase().includes(city.toLowerCase())) {
    return `${pickup.address}, ${city}`;
  }
  return pickup.address;
}

/**
 * The page behind a donor's pickup link: their address and instructions, and
 * the three things they can do about them. Nothing changes until a button on
 * this page is pressed, so opening a link from the email is always safe.
 */
export function PickupManager({
  token,
  pickup,
  open,
  startWith,
  placesEnabled,
}: {
  token: string;
  pickup: Pickup;
  /** False once the cut-off for changes has passed. */
  open: boolean;
  /** The form the email button asked for. */
  startWith: Panel | null;
  placesEnabled: boolean;
}) {
  const [panel, setPanel] = useState<Panel | null>(
    pickup.status === "scheduled" ? startWith : null,
  );
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [addressError, setAddressError] = useState("");
  const [draft, setDraft] = useState<TreeDraft>(() => ({ ...newTree(), unit: pickup.unit }));
  const [note, setNote] = useState(pickup.note);
  const [pending, startTransition] = useTransition();
  const panelRef = useRef<HTMLElement>(null);

  // Bring the form the donor asked for into view, and put them in its first box.
  useEffect(() => {
    if (!panel) return;
    const el = panelRef.current;
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    el?.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true });
  }, [panel]);

  function show(next: Panel | null) {
    setPanel(next);
    setError("");
    setAddressError("");
    setSaved("");
    if (next === "address") setDraft({ ...newTree(), unit: pickup.unit });
    if (next === "instructions") setNote(pickup.note);
  }

  function run(action: () => Promise<ActionResult>, done: string) {
    setError("");
    setSaved("");
    startTransition(async () => {
      let result: ActionResult;
      try {
        result = await action();
      } catch {
        result = {
          ok: false,
          error: "We couldn't reach the server. Please check your connection and try again.",
        };
      }
      if (result.ok) {
        setPanel(null);
        setSaved(done);
      } else {
        setError(result.error);
      }
    });
  }

  function submitAddress(e: React.FormEvent) {
    e.preventDefault();
    const verified = draft.lat !== undefined && draft.lng !== undefined;
    let problem = "";
    if (draft.area === "out") problem = "This address is outside our pickup area.";
    else if (verified) problem = "";
    else if (draft.query.trim().length < 5) problem = "Please enter the pickup address.";
    else if (placesEnabled && !draft.city) problem = "Please pick the address from the list.";
    else if (!draft.city) problem = "Please choose the community.";
    setAddressError(problem);
    if (problem) return;

    run(
      () =>
        saveAddress(token, {
          address: draft.query.trim(),
          unit: draft.unit.trim(),
          city: draft.city,
          postalCode: draft.postalCode.trim(),
          lat: draft.lat,
          lng: draft.lng,
          placeId: draft.placeId,
        }),
      "Your pickup address is updated.",
    );
  }

  function submitInstructions(e: React.FormEvent) {
    e.preventDefault();
    run(
      () => saveInstructions(token, note),
      note.trim() ? "Your pickup instructions are saved." : "Your pickup instructions are removed.",
    );
  }

  const hasNote = pickup.note.trim() !== "";
  const instructionsLabel = hasNote ? "Edit pickup instructions" : "Add pickup instructions";
  const status = (
    <div aria-live="polite">
      {saved && (
        <p className="pickup__saved" role="status">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
          <span>{saved}</span>
        </p>
      )}
      {error && (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      )}
    </div>
  );

  if (pickup.status === "cancelled") {
    return (
      <>
        <div className="flow__title">
          <h1>This pickup is cancelled</h1>
          <p>
            We won&apos;t come to {addressLine(pickup)} on {EVENT.pickupDateShort}. Thanks for
            letting us know. It saves our volunteers a trip.
          </p>
        </div>
        {status}
        {open ? (
          <section className="card">
            <h2>Changed your mind?</h2>
            <p className="card__sub">
              You can book this pickup again until {EVENT.changesCloseLabel}.
            </p>
            <button
              type="button"
              className="btn btn--small btn--block"
              disabled={pending}
              onClick={() => run(() => restorePickup(token), "Your pickup is booked again.")}
            >
              {pending ? "Booking…" : "Book this pickup again"}
            </button>
          </section>
        ) : (
          <p className="notice">
            Need it after all? Email <a href={`mailto:${EVENT.contactEmail}`}>{EVENT.contactEmail}</a>{" "}
            and we&apos;ll do our best.
          </p>
        )}
      </>
    );
  }

  if (pickup.status !== "scheduled") {
    return (
      <>
        <div className="flow__title">
          <h1>{pickup.status === "collected" ? "Your tree has been collected" : "We missed your tree"}</h1>
          <p>
            {pickup.status === "collected"
              ? `Thank you for supporting the ${EVENT.charityName}.`
              : `We're sorry. We'll be back for it at ${addressLine(pickup)}.`}
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="flow__title">
        <h1>{pickup.firstName ? `${pickup.firstName}, here's your tree pickup` : "Your tree pickup"}</h1>
        <p>{EVENT.pickupDateLong} · between 7 AM and midnight</p>
      </div>

      {status}

      <section className="card">
        <dl className="pickup__details">
          <div>
            <dt>Pickup address</dt>
            <dd>
              <strong>{addressLine(pickup)}</strong>
              {pickup.unit && <span>Unit {pickup.unit}</span>}
            </dd>
          </div>
          <div>
            <dt>Pickup instructions</dt>
            <dd>{hasNote ? pickup.note : <span className="pickup__none">None yet</span>}</dd>
          </div>
        </dl>

        {open ? (
          <div className="pickup__actions">
            <button
              type="button"
              className="btn btn--small btn--outline"
              aria-expanded={panel === "address"}
              onClick={() => show(panel === "address" ? null : "address")}
            >
              Edit pickup address
            </button>
            <button
              type="button"
              className="btn btn--small btn--outline"
              aria-expanded={panel === "instructions"}
              onClick={() => show(panel === "instructions" ? null : "instructions")}
            >
              {instructionsLabel}
            </button>
            <button
              type="button"
              className="btn btn--small btn--quiet"
              aria-expanded={panel === "cancel"}
              onClick={() => show(panel === "cancel" ? null : "cancel")}
            >
              Cancel pickup
            </button>
          </div>
        ) : (
          <p className="notice">
            Changes closed at {EVENT.changesCloseLabel}. If something is wrong, email{" "}
            <a href={`mailto:${EVENT.contactEmail}`}>{EVENT.contactEmail}</a> and we&apos;ll do our
            best.
          </p>
        )}
      </section>

      {panel === "address" && (
        <section className="card" ref={panelRef}>
          <form className="pickup__form" onSubmit={submitAddress} noValidate>
            <h2>New pickup address</h2>
            <AddressField
              tree={draft}
              index={0}
              placesEnabled={placesEnabled}
              error={addressError}
              onChange={(patch) => {
                setDraft((current) => ({ ...current, ...patch }));
                setAddressError("");
              }}
            />
            <label className="field">
              <span className="field__label">
                Unit <span className="field__optional">(optional)</span>
              </span>
              <input
                className="input"
                type="text"
                placeholder="e.g. 12"
                maxLength={40}
                value={draft.unit}
                onChange={(e) => setDraft((current) => ({ ...current, unit: e.target.value }))}
              />
            </label>
            <div className="pickup__form-buttons">
              <button type="submit" className="btn btn--small" disabled={pending}>
                {pending ? "Saving…" : "Save new address"}
              </button>
              <button type="button" className="text-button" onClick={() => show(null)}>
                Keep the address I have
              </button>
            </div>
          </form>
        </section>
      )}

      {panel === "instructions" && (
        <section className="card" ref={panelRef}>
          <form className="pickup__form" onSubmit={submitInstructions}>
            <h2>Pickup instructions</h2>
            <label className="field">
              <span className="field__label">Anything our drivers should know?</span>
              <textarea
                className="input pickup__textarea"
                rows={3}
                maxLength={NOTE_MAX}
                placeholder="e.g. corner lot, tree is on the side street"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <span className="field__hint">
                Where the tree will be, or how to find the house. {NOTE_MAX - note.length} characters
                left.
              </span>
            </label>
            <div className="pickup__form-buttons">
              <button type="submit" className="btn btn--small" disabled={pending}>
                {pending ? "Saving…" : "Save instructions"}
              </button>
              <button type="button" className="text-button" onClick={() => show(null)}>
                Never mind
              </button>
            </div>
          </form>
        </section>
      )}

      {panel === "cancel" && (
        <section className="card" ref={panelRef}>
          <div className="pickup__form">
            <h2>Cancel this pickup?</h2>
            <p>
              We won&apos;t come to <strong>{addressLine(pickup)}</strong> on{" "}
              {EVENT.pickupDateShort}. You can book it again until {EVENT.changesCloseLabel} if
              you change your mind.
            </p>
            <div className="pickup__form-buttons">
              <button
                type="button"
                className="btn btn--small btn--danger"
                disabled={pending}
                onClick={() => run(() => cancelPickup(token), "")}
              >
                {pending ? "Cancelling…" : "Yes, cancel my pickup"}
              </button>
              <button type="button" className="text-button" onClick={() => show(null)}>
                No, keep my pickup
              </button>
            </div>
          </div>
        </section>
      )}

      <p className="fine-print">
        Have your tree at the curb by 7 AM, with all decorations, lights and tinsel removed.
        Questions? <a href={`mailto:${EVENT.contactEmail}`}>{EVENT.contactEmail}</a>
      </p>
    </>
  );
}
