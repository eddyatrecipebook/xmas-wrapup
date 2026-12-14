import { EVENT } from "./config";

/**
 * Sends email through Resend (resend.com). Set RESEND_API_KEY, and verify the
 * sending domain there first. EMAIL_FROM overrides who the email comes from.
 */

/** Only ever changed in tests, to point at a stand-in for Resend. */
const RESEND_URL = process.env.RESEND_API_URL || "https://api.resend.com";

export type OutgoingEmail = {
  to: string;
  subject: string;
  html?: string;
  text: string;
  /**
   * The same key always means the same email, so a retry after a dropped
   * connection can't send it twice. Resend remembers keys for 24 hours.
   */
  idempotencyKey?: string;
};

export type SendResult =
  | { ok: true; id: string }
  | { ok: false; status: number; error: string };

export function mailerReady(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

export function emailFrom(): string {
  return process.env.EMAIL_FROM || `${EVENT.name} <${EVENT.contactEmail}>`;
}

export async function sendEmail(email: OutgoingEmail): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    return { ok: false, status: 0, error: "Email sending is not set up yet." };
  }

  let res: Response;
  try {
    res = await fetch(`${RESEND_URL}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        // Resend turns away requests that don't say who is calling.
        "User-Agent": "xmas-wrapup/1.0",
        ...(email.idempotencyKey ? { "Idempotency-Key": email.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: emailFrom(),
        to: [email.to],
        reply_to: EVENT.contactEmail,
        subject: email.subject,
        html: email.html,
        text: email.text,
      }),
    });
  } catch (err) {
    return { ok: false, status: 0, error: `Couldn't reach Resend: ${(err as Error).message}` };
  }

  const body = (await res.json().catch(() => null)) as
    | { id?: string; message?: string; name?: string }
    | null;
  if (!res.ok || !body?.id) {
    return {
      ok: false,
      status: res.status,
      error: body?.message || body?.name || `Resend answered ${res.status}.`,
    };
  }
  return { ok: true, id: body.id };
}
