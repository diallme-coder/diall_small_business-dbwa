import "server-only";

// Transactional email through Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email).
// Needs RESEND_API_KEY and EMAIL_FROM (an address on a domain verified in Resend). Until both are
// set, nothing is sent and callers are told why, so the site works without an email service.

import { emailRequestBody, type EmailAttachment } from "./email-payload";

export type { EmailAttachment } from "./email-payload";

export type EmailOutcome = { sent: true } | { sent: false; reason: string };

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export async function sendEmail(message: { to: string; subject: string; text: string; html: string; replyTo?: string; attachments?: EmailAttachment[] }): Promise<EmailOutcome> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) return { sent: false, reason: "The email service is not set up yet." };

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(emailRequestBody({ from, ...message })),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return { sent: true };
    const detail = await response.text().catch(() => "");
    console.error(`Email: Resend answered ${response.status}`, detail.slice(0, 300));
    return { sent: false, reason: `The email service refused the message (${response.status}).` };
  } catch (error) {
    console.error("Email: could not reach Resend", error instanceof Error ? error.message : error);
    return { sent: false, reason: "The email service could not be reached." };
  }
}

export { escapeHtml } from "./escape-html";
