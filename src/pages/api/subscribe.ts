import type { APIRoute } from "astro";

export const prerender = false;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const POST: APIRoute = async ({ request, locals }) => {
  const env = (locals.runtime?.env ?? {}) as { DB?: D1Database };
  if (!env.DB) return Response.json({ error: "Database unavailable." }, { status: 503 });

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const rawEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!rawEmail || rawEmail.length > 254 || !EMAIL_RE.test(rawEmail)) {
    return Response.json({ error: "Please enter a valid email address." }, { status: 400 });
  }
  const frequency = body.frequency === "daily" ? "daily" : "weekly";
  const emailHash = await sha256Hex(rawEmail);
  const token = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  const id = `sub_${crypto.randomUUID()}`;

  try {
    const existing = await env.DB.prepare(
      "SELECT id, status FROM newsletter_subscribers WHERE email_hash = ?",
    ).bind(emailHash).first<{ id: string; status: string }>();

    if (existing) {
      await env.DB.prepare(
        "UPDATE newsletter_subscribers SET frequency = ?, status = 'active', unsubscribed_at = NULL, updated_at = datetime('now') WHERE id = ?",
      ).bind(frequency, existing.id).run();
      return Response.json({
        ok: true,
        status: existing.status === "active" ? "already_subscribed" : "resubscribed",
        frequency,
        message: existing.status === "active"
          ? `You're already subscribed (${frequency} digest updated).`
          : `Welcome back — your ${frequency} digest subscription is active.`,
      });
    }

    await env.DB.prepare(
      `INSERT INTO newsletter_subscribers (id, email, email_hash, frequency, status, unsubscribe_token)
       VALUES (?, ?, ?, ?, 'active', ?)`,
    ).bind(id, rawEmail, emailHash, frequency, token).run();

    return Response.json({
      ok: true,
      status: "subscribed",
      frequency,
      message: `Subscribed to the TRACE ${frequency} briefing.`,
    }, { status: 201 });
  } catch {
    return Response.json({ error: "Could not save subscription right now." }, { status: 500 });
  }
};
