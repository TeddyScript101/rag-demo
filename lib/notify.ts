// Notifies the site owner by email when a provider's free-tier quota is hit,
// via Resend's REST API (no SDK dependency needed for a single POST call).
const RESEND_API_URL = "https://api.resend.com/emails";
const NOTIFY_TO = "teddyhiny@gmail.com";
const THROTTLE_MS = 60 * 60 * 1000; // at most 1 email per provider per hour

// Module-level, so it resets on cold start — acceptable for a low-traffic
// demo; the goal is just to avoid a burst of visitors flooding the inbox.
const lastSentAt: Partial<Record<"groq" | "gemini", number>> = {};

export function notifyQuotaExceeded(provider: "groq" | "gemini"): void {
  if (!process.env.RESEND_API_KEY) return;

  const now = Date.now();
  if (now - (lastSentAt[provider] ?? 0) < THROTTLE_MS) return;
  lastSentAt[provider] = now;

  fetch(RESEND_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "RAG Demo <onboarding@resend.dev>",
      to: NOTIFY_TO,
      subject: `RAG demo: ${provider} quota exceeded`,
      text: `The ${provider} API free-tier quota was hit on the RAG demo at ${new Date(
        now
      ).toISOString()}. Visitors will see a "quota exhausted" fallback until it resets.`,
    }),
  }).catch((err) => {
    console.error("Failed to send quota-exceeded notification:", err);
  });
}
