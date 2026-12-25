import type { APIRoute } from "astro";

export const prerender = false;

export const GET: APIRoute = async ({ url, locals }) => {
  const env = (locals.runtime?.env ?? {}) as { DB?: D1Database };
  const token = url.searchParams.get("token")?.trim() ?? "";
  if (!env.DB || !token || token.length < 24 || token.length > 128) {
    return new Response("Invalid unsubscribe link.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const result = await env.DB.prepare(
    "UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed_at = datetime('now'), updated_at = datetime('now') WHERE unsubscribe_token = ?",
  ).bind(token).run();
  const changed = (result.meta?.changes ?? 0) > 0;
  return new Response(
    changed
      ? "You have been unsubscribed from The Trace Manifest briefings."
      : "This unsubscribe link was already used or not found.",
    { status: changed ? 200 : 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } },
  );
};
