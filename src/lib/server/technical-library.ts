/**
 * Technical library: reference records for releases, advisories, documentation,
 * engineering posts, models and papers. A record is not a story and has no
 * evidence grade. Every fact must be a word-for-word quote from its source.
 */
import knowledgeFeeds from "../../../local/acquisition/knowledge-feeds.json";
import type { ImportActor } from "./knowledge-import";

export const RECORD_TYPES = ["release", "security", "docs", "engineering", "model", "paper"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export const RECORD_LABELS: Record<RecordType, string> = {
  release: "Release", security: "Security", docs: "Documentation", engineering: "Engineering", model: "Model", paper: "Paper",
};
export const MAX_TECHNICAL_BATCH = 25;
const MIN_FACTS = 2;

export interface TechnicalFact { claim: string; quote: string }
export interface TechnicalRecord {
  id: number; url: string; record: RecordType; sourceName: string; sourceClass: string; project: string | null; version: string | null;
  supersededBy: string | null; title: string; summary: string; facts: TechnicalFact[]; publishedAt: string; reviewed: boolean;
}

interface FeedSource { id: string; name: string; url: string; record: string; sourceClass: string }
const SOURCES = new Map((knowledgeFeeds.sources as FeedSource[]).map((source) => [source.id, source]));

const text = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const site = (host: string) => host.toLowerCase().split(".").slice(-2).join(".");

/** Only an address on the source's own site can go live without review. */
export function isOfficialAddress(source: FeedSource, url: string): boolean {
  if (source.sourceClass !== "official") return false;
  const address = new URL(url);
  const repo = /^https:\/\/(?:api\.github\.com\/repos|github\.com)\/([^/]+\/[^/]+)\//.exec(source.url)?.[1];
  if (repo) return address.hostname === "github.com" && address.pathname.toLowerCase().startsWith(`/${repo.toLowerCase()}/`);
  return site(address.hostname) === site(new URL(source.url).hostname);
}

export interface ReleaseVersion { version: string; series: string; numbers: number[]; pre: number[] | null }

/** Reads the version from a GitHub release address. Sub-packages in one repository are separate series. */
export function releaseVersion(url: string, project: string): ReleaseVersion | null {
  let tag: string;
  try { tag = decodeURIComponent(/\/releases\/tag\/(.+)$/.exec(new URL(url).pathname)?.[1] ?? ""); } catch { return null; }
  const match = /^(.*?)v?(\d+(?:\.\d+)+)(.*)$/.exec(tag);
  if (!match) return null;
  const pre = /(?:^|[^a-z])(?:rc|a|b|alpha|beta|dev|nightly|pre|preview)(?=[^a-z]|$)/i.test(match[3]) ? (match[3].match(/\d+/g) ?? []).map(Number) : null;
  return { version: `${match[2]}${match[3]}`, series: `${project}#${match[1]}`.toLowerCase(), numbers: match[2].split(".").map(Number), pre };
}

const compareNumbers = (a: number[], b: number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
};

/** The version that replaces `item`, or null. A pre-release never replaces a stable release. */
export function supersededBy(item: ReleaseVersion, series: ReleaseVersion[]): string | null {
  const newer = series.filter((other) => {
    const order = compareNumbers(other.numbers, item.numbers);
    if (!other.pre) return order > 0 || (order === 0 && item.pre !== null);
    return item.pre !== null && (order > 0 || (order === 0 && compareNumbers(other.pre, item.pre) > 0));
  });
  newer.sort((a, b) => Number(Boolean(a.pre)) - Number(Boolean(b.pre)) || compareNumbers(b.numbers, a.numbers) || compareNumbers(b.pre ?? [], a.pre ?? []));
  return newer[0]?.version ?? null;
}

interface Admitted {
  url: string; record: RecordType; source: FeedSource; project: string | null; version: ReleaseVersion | null; title: string; summary: string;
  facts: TechnicalFact[]; publishedAt: string; state: "live" | "review";
}

/** Returns the checked record, or the reason it was refused. */
export function checkTechnicalRecord(value: unknown, now = Date.now()): Admitted | string {
  const raw = (value ?? {}) as Record<string, unknown>;
  const source = SOURCES.get(text(raw.sourceId, 100));
  if (!source) return "unknown_source";
  if (raw.record !== source.record || !RECORD_TYPES.includes(source.record as RecordType)) return "wrong_type";
  let url: URL;
  try { url = new URL(String(raw.url)); } catch { return "invalid_url"; }
  if (url.protocol !== "https:" || url.username || url.password || url.href.length > 1_000) return "invalid_url";
  const title = text(raw.title, 300);
  const summary = text(raw.summary, 600);
  if (!title || !summary) return "missing_text";
  const published = Date.parse(String(raw.publishedAt));
  if (!Number.isFinite(published) || published > now + 86_400_000 || published < Date.UTC(2020, 0, 1)) return "invalid_date";
  const sourceText = typeof raw.sourceText === "string" ? raw.sourceText : "";
  const facts: TechnicalFact[] = [];
  for (const fact of Array.isArray(raw.facts) ? raw.facts.slice(0, 8) : []) {
    const claim = text(fact?.claim, 400);
    const quote = typeof fact?.quote === "string" ? fact.quote : "";
    if (!claim || quote.length < 8 || quote.length > 300 || !sourceText.includes(quote)) return "quote_not_in_source";
    facts.push({ claim, quote: text(quote, 300) });
  }
  if (facts.length < MIN_FACTS) return "too_few_facts";
  const repo = /^https:\/\/(?:api\.github\.com\/repos|github\.com)\/([^/]+\/[^/]+)\//.exec(source.url)?.[1] ?? null;
  // An advisory rarely names its software in the title.
  const name = repo?.split("/")[1] ?? "";
  const label = name && !title.toLowerCase().includes(name.toLowerCase()) ? `${name}: ${title}`.slice(0, 300) : title;
  return {
    url: url.href, record: source.record as RecordType, source, project: repo,
    version: source.record === "release" && repo ? releaseVersion(url.href, repo) : null,
    title: label, summary, facts, publishedAt: new Date(published).toISOString(), state: isOfficialAddress(source, url.href) ? "live" : "review",
  };
}

function auditStatement(db: D1Database, actor: ImportActor, action: string, target: string): D1PreparedStatement {
  return db.prepare(`INSERT INTO admin_audit_log
      (event_id, operator_email, operator_role, action, target_type, target_id, request_id, outcome, detail_code)
    VALUES (?, ?, 'publisher', ?, 'technical_records', ?, ?, 'succeeded', ?)`)
    .bind(crypto.randomUUID(), actor.operator, action, target.slice(0, 500), actor.requestId,
      actor.channel === "importer" ? "machine_signed_importer" : "publisher_session");
}

async function refreshSeries(db: D1Database, series: string): Promise<void> {
  const rows = (await db.prepare("SELECT id, url, project, superseded_by FROM technical_records WHERE series = ? AND state = 'live'")
    .bind(series).all<{ id: number; url: string; project: string; superseded_by: string | null }>()).results
    .map((row) => ({ ...row, parsed: releaseVersion(row.url, row.project) }))
    .filter((row): row is typeof row & { parsed: ReleaseVersion } => row.parsed !== null);
  const all = rows.map((row) => row.parsed);
  const changed = rows.map((row) => ({ row, next: supersededBy(row.parsed, all) })).filter(({ row, next }) => next !== row.superseded_by);
  if (changed.length) {
    await db.batch(changed.map(({ row, next }) => db.prepare("UPDATE technical_records SET superseded_by = ?, updated_at = datetime('now') WHERE id = ?").bind(next, row.id)));
  }
}

export async function importTechnicalRecords(db: D1Database, rawBody: string, actor: ImportActor): Promise<{ status: number; payload: Record<string, unknown> }> {
  let records: unknown;
  try { records = (JSON.parse(rawBody) as { records?: unknown }).records; } catch { return { status: 400, payload: { ok: false, error: "invalid_json" } }; }
  if (!Array.isArray(records) || records.length === 0 || records.length > MAX_TECHNICAL_BATCH) {
    return { status: 422, payload: { ok: false, error: "invalid_batch" } };
  }
  const results: Array<{ url: string; result: string }> = [];
  const statements: D1PreparedStatement[] = [];
  const series = new Set<string>();
  for (const value of records) {
    const checked = checkTechnicalRecord(value);
    if (typeof checked === "string") { results.push({ url: text((value as Record<string, unknown>)?.url, 1_000), result: checked }); continue; }
    const { source, version } = checked;
    const search = [checked.source.name, version?.version, checked.project?.split("/")[1], ...checked.facts.flatMap((fact) => [fact.claim, fact.quote])].filter(Boolean).join("\n");
    statements.push(db.prepare(`INSERT OR IGNORE INTO technical_records
      (url, record, source_id, source_name, source_class, project, version, series, title, summary, facts_json, search_text, published_at, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      checked.url, checked.record, source.id, source.name, source.sourceClass, checked.project, version?.version ?? null, version?.series ?? null,
      checked.title, checked.summary, JSON.stringify(checked.facts), search, checked.publishedAt, checked.state));
    if (version) series.add(version.series);
    results.push({ url: checked.url, result: checked.state });
  }
  const accepted = results.filter((item) => item.result === "live" || item.result === "review").length;
  statements.push(auditStatement(db, actor, "technical_records_import", `accepted ${accepted} of ${records.length}`));
  await db.batch(statements);
  for (const name of series) await refreshSeries(db, name);
  return { status: 200, payload: { ok: true, accepted, results } };
}

export async function reviewTechnicalRecords(
  db: D1Database, ids: number[], decision: "live" | "rejected" | "withdrawn", actor: ImportActor, note: string | null,
): Promise<number> {
  const unique = [...new Set(ids)].filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 90);
  if (!unique.length) throw new Error("Choose at least one record.");
  if (decision === "withdrawn" && !note?.trim()) throw new Error("Give a reason for withdrawing a record.");
  const from = decision === "withdrawn" ? "live" : "review";
  const marks = unique.map(() => "?").join(",");
  const rows = (await db.prepare(`SELECT id, series FROM technical_records WHERE state = '${from}' AND id IN (${marks})`)
    .bind(...unique).all<{ id: number; series: string | null }>()).results;
  if (!rows.length) throw new Error("Those records have already been dealt with.");
  await db.batch([
    ...rows.map((row) => db.prepare(`UPDATE technical_records SET state = ?, state_note = ?, reviewed_by = ?, reviewed_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ? AND state = '${from}'`).bind(decision, note?.trim().slice(0, 500) || null, actor.operator, row.id)),
    auditStatement(db, actor, `technical_records_${decision}`, `records ${rows.map((row) => row.id).join(",")}`),
  ]);
  for (const name of new Set(rows.map((row) => row.series).filter((value): value is string => Boolean(value)))) await refreshSeries(db, name);
  return rows.length;
}

/** Each word becomes a quoted prefix phrase, so punctuation can never be read as search syntax. */
export function searchExpression(query: string, join: "AND" | "OR" = "AND"): string | null {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.+_/-]*/gu) ?? [])].slice(0, 10);
  return words.length ? words.map((word) => `"${word}"*`).join(` ${join} `) : null;
}

export interface LibraryQuery {
  q?: string; type?: RecordType | null; project?: string | null; since?: string | null; state?: "live" | "review"; currentOnly?: boolean;
  limit?: number; offset?: number; match?: "AND" | "OR";
}

interface Row {
  id: number; url: string; record: RecordType; source_name: string; source_class: string; project: string | null; version: string | null;
  superseded_by: string | null; title: string; summary: string; facts_json: string; published_at: string; reviewed_at: string | null;
}
const COLUMNS = "t.id, t.url, t.record, t.source_name, t.source_class, t.project, t.version, t.superseded_by, t.title, t.summary, t.facts_json, t.published_at, t.reviewed_at";

function toRecord(row: Row): TechnicalRecord {
  let facts: TechnicalFact[] = [];
  try { facts = JSON.parse(row.facts_json) as TechnicalFact[]; } catch { /* keep the record without its facts */ }
  return {
    id: row.id, url: row.url, record: row.record, sourceName: row.source_name, sourceClass: row.source_class, project: row.project, version: row.version,
    supersededBy: row.superseded_by, title: row.title, summary: row.summary, facts, publishedAt: row.published_at, reviewed: row.reviewed_at !== null,
  };
}

export async function searchTechnicalLibrary(db: D1Database, query: LibraryQuery): Promise<{ records: TechnicalRecord[]; total: number }> {
  const where = ["t.state = ?"];
  const binds: unknown[] = [query.state ?? "live"];
  const expression = query.q?.trim() ? searchExpression(query.q, query.match) : null;
  if (query.q?.trim() && !expression) return { records: [], total: 0 };
  if (query.type) { where.push("t.record = ?"); binds.push(query.type); }
  if (query.project) { where.push("LOWER(t.project) = ?"); binds.push(query.project.toLowerCase()); }
  if (query.since) { where.push("t.published_at >= ?"); binds.push(query.since); }
  if (query.currentOnly) where.push("t.superseded_by IS NULL");
  if (expression) { where.push("technical_records_fts MATCH ?"); binds.push(expression); }
  const from = `FROM technical_records t ${expression ? "JOIN technical_records_fts ON technical_records_fts.rowid = t.id" : ""} WHERE ${where.join(" AND ")}`;
  const order = expression ? "bm25(technical_records_fts, 8.0, 6.0, 3.0, 1.0), t.published_at DESC" : "t.published_at DESC, t.id DESC";
  const [rows, count] = await Promise.all([
    db.prepare(`SELECT ${COLUMNS} ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .bind(...binds, Math.min(query.limit ?? 50, 100), Math.max(query.offset ?? 0, 0)).all<Row>(),
    db.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...binds).first<{ n: number }>(),
  ]);
  return { records: rows.results.map(toRecord), total: Number(count?.n ?? 0) };
}

export async function getTechnicalRecord(db: D1Database, id: number): Promise<TechnicalRecord | null> {
  const row = await db.prepare(`SELECT ${COLUMNS} FROM technical_records t WHERE t.id = ? AND t.state = 'live'`).bind(id).first<Row>();
  return row ? toRecord(row) : null;
}

export async function libraryProjects(db: D1Database): Promise<Array<{ project: string; n: number }>> {
  return (await db.prepare("SELECT project, COUNT(*) AS n FROM technical_records WHERE state = 'live' AND project IS NOT NULL GROUP BY project ORDER BY LOWER(project)")
    .all<{ project: string; n: number }>()).results;
}

const TECHNICAL_QUESTION = /\b(?:versions?|releases?|changelog|vulnerab\w*|advisor(?:y|ies)|cve(?:-\d+)*|ghsa|security|patch(?:es|ed)?|exploits?|breaking changes?|bug ?fix(?:es)?|day-0|what(?:'s| is| has|) (?:new|changed)|changes? in)\b/i;
const SECURITY_QUESTION = /\b(?:vulnerab\w*|advisor(?:y|ies)|cve(?:-\d+)*|ghsa|security|exploits?)\b/i;
const FILLER = /^(?:changed|changes|change|version|versions|update|updates|updated|security|advisory|advisories|affected|cve|patch|patched|vulnerable|vulnerability|vulnerabilities|changelog|known|any|running|run|use|using|there|tell|show|current|currently|safe|open|source|local)$/;

/** Questions about a visitor's own hardware belong to the compatibility catalogue. */
const HARDWARE_QUESTION = /\b(?:rtx|gtx|rx ?\d{3,4}|gpus?|vram|radeon|geforce|macbook|\d+ ?gi?b)\b/i;

export const isTechnicalQuestion = (question: string): boolean => TECHNICAL_QUESTION.test(question) && !HARDWARE_QUESTION.test(question);

/** The few current records that name what the question asks about. */
export async function technicalAnswerRecords(db: D1Database, question: string, terms: string[]): Promise<TechnicalRecord[]> {
  const named = terms.filter((term) => !FILLER.test(term));
  if (!named.length) return [];
  const type: RecordType | null = SECURITY_QUESTION.test(question) ? "security" : /\b(?:versions?|releases?|changelog|breaking changes?|what(?:'s| is| has|) (?:new|changed)|changes? in)\b/i.test(question) ? "release" : null;
  const search = (kind: RecordType | null, match: "AND" | "OR") =>
    searchTechnicalLibrary(db, { q: named.join(" "), type: kind, currentOnly: true, limit: 12, match })
      // One shared common word is not a match: the title or project must carry a named term.
      .then((found) => found.records.filter((record) => {
        const label = `${record.title} ${record.project ?? ""}`.toLowerCase();
        return named.some((term) => label.includes(term));
      }));
  let records = await search(type, "AND");
  if (!records.length && type) records = await search(null, "AND");
  if (!records.length) records = await search(type, "OR");
  if (type) records.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  return records.slice(0, 4);
}
