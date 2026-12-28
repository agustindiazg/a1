// Outgoing email: password reset links, for now. Two transports, picked from the environment:
//   RESEND_API_KEY + MAIL_FROM  sends through Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email).
//   MAIL_OUTBOX=<path>          appends each mail as one JSON line to a file, for local development and tests.
// With neither, mailConfigured() is false and features that need email say so instead of failing silently.
import { appendFile } from "node:fs/promises";

export type Mail = { to: string; subject: string; text: string; html: string };

const RESEND_URL = "https://api.resend.com/emails";

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function mailConfigured(): boolean {
  return (env("RESEND_API_KEY") !== "" && env("MAIL_FROM") !== "") || env("MAIL_OUTBOX") !== "";
}

/** Sends one mail. Throws if the transport refuses it; the caller decides what the user sees. */
export async function sendMail(mail: Mail): Promise<void> {
  const key = env("RESEND_API_KEY");
  const from = env("MAIL_FROM");
  if (key && from) {
    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Mail provider answered ${res.status}`);
    return;
  }
  const outbox = env("MAIL_OUTBOX");
  if (outbox) {
    await appendFile(outbox, JSON.stringify({ ...mail, sentAt: Date.now() }) + "\n");
    return;
  }
  throw new Error("Email is not configured");
}
