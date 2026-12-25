import type { APIRoute } from "astro";
import { authenticateAccessRequest, type AccessEnvironment } from "../../../../security/access-auth";
import { sameOriginRequest, type OriginPolicyEnvironment } from "../../../../security/origin-policy";
import { storyClaimLinkResponse } from "../../../../lib/server/story-claim-link";

export const prerender = false;

/** KC-PILOT-01B: a publisher links one selected captured claim to a story. */
export const POST: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;
  const identity = await authenticateAccessRequest(request, env as unknown as AccessEnvironment);
  if (!identity || identity.role !== "publisher") return Response.json({ error: "Forbidden" }, { status: 403 });
  if (!sameOriginRequest(request, env as unknown as OriginPolicyEnvironment)) {
    return Response.json({ error: "Origin rejected" }, { status: 403 });
  }
  if (!env.DB) return Response.json({ error: "Database unavailable." }, { status: 503 });
  return storyClaimLinkResponse(env.DB as D1Database, identity, await request.text(), crypto.randomUUID());
};
