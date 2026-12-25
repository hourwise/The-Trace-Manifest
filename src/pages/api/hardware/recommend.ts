import type { APIRoute } from "astro";
import { RecommendationRequestError, recommendForRig } from "../../../lib/server/hardware-recommend-core.ts";

export const prerender = false;

export const GET: APIRoute = async ({ url, locals }) => {
  const env = (locals.runtime?.env ?? {}) as { DB?: D1Database };
  if (!env.DB) return Response.json({ error: "Database unavailable." }, { status: 503 });

  try {
    // recommendForRig builds the full payload (including communityBenchmarks and all
    // legacy single-GPU fields). Its verified_benchmarks query excludes workstation-%
    // private operator fixtures so they never reach public output.
    const result = await recommendForRig(env.DB, url.searchParams);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof RecommendationRequestError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    return Response.json({ error: "Unable to evaluate hardware rig right now." }, { status: 500 });
  }
};
