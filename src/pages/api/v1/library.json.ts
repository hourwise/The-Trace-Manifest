import type { APIContext } from "astro";
import { RECORD_TYPES, searchTechnicalLibrary, type RecordType } from "../../../lib/server/technical-library";
import { SITE_ORIGIN } from "../../../lib/server/rss-feed";

export const prerender = false;

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=300",
  "Access-Control-Allow-Origin": "*",
};
const reply = (body: unknown, status: number) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: status === 200 ? HEADERS : { ...HEADERS, "Cache-Control": "no-store" } });
const fail = (error: string, status = 400) => reply({ error, docs: `${SITE_ORIGIN}/llms.txt` }, status);

export async function GET(context: APIContext): Promise<Response> {
  const params = context.url.searchParams;
  const q = (params.get("q") ?? "").trim().slice(0, 200);
  const type = params.get("type") || null;
  const project = params.get("project") || null;
  const since = params.get("since") || null;
  const limit = Number(params.get("limit") || 50);
  const offset = Number(params.get("offset") || 0);
  if (type && !RECORD_TYPES.includes(type as RecordType)) return fail(`Unknown type. Allowed: ${RECORD_TYPES.join(", ")}.`);
  if (project && !/^[\w.-]+\/[\w.-]+$/.test(project)) return fail("project must look like owner/repo.");
  if (since && (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(since)))) return fail("since must be a date, YYYY-MM-DD.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail("limit must be between 1 and 100.");
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) return fail("offset must be zero or more.");
  try {
    const { records, total } = await searchTechnicalLibrary(context.locals.runtime.env.DB, {
      q, type: type as RecordType | null, project, since, limit, offset, currentOnly: params.get("current") === "1",
    });
    return reply({
      version: "1.0", site: SITE_ORIGIN, note: "Reference records, not reviewed news stories. Quotes are word for word from the source.",
      query: { q: q || null, type, project, since, limit, offset }, total,
      next_offset: offset + records.length < total ? offset + records.length : null,
      records: records.map((record) => ({
        id: record.id, url: `${SITE_ORIGIN}/library/${record.id}`, source_url: record.url, source_name: record.sourceName, source_class: record.sourceClass,
        type: record.record, project: record.project, version: record.version, superseded_by: record.supersededBy, title: record.title, summary: record.summary,
        facts: record.facts, published_at: record.publishedAt, review: record.reviewed ? "approved_by_editor" : "automatic_from_official_source",
      })),
    }, 200);
  } catch {
    console.error(JSON.stringify({ message: "technical library API failed" }));
    return fail("The library is temporarily unavailable.", 503);
  }
}
