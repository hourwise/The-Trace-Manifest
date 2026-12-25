import type { APIRoute } from "astro";
import { loadModelsCatalogue } from "../../../lib/server/models-view";

export const prerender = false;

export const GET: APIRoute = async ({ locals }) => {
  const env = (locals.runtime?.env ?? {}) as { DB?: D1Database };
  if (!env.DB) return Response.json({ error: "Model data is unavailable." }, { status: 503 });

  try {
    const catalogue = await loadModelsCatalogue(env.DB);
    return Response.json(
      { models: catalogue.models, total: catalogue.models.length },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "Model data is temporarily unavailable." }, { status: 500 });
  }
};
