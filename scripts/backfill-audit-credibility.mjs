#!/usr/bin/env node
// Offline, idempotent repair planner for published story provenance and copy.
// Default: print a dry-run summary. With --input, print the exact SQL plan.
// Remote writes are possible only after an explicit --apply and --db <name>.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TOPICS = new Set(["models", "hardware", "engines", "security", "research", "agents", "policy", "general"]);
const SOURCE_CLASSES = new Set(["vendor_official", "primary_research", "primary_technical", "independent_press", "community_reported", "external_source", "trace_internal"]);
const PIPELINE_BOILERPLATE = /captured via a provisional source request|supplied source material consists only of|source material consists only of a title|source itself flags the evidence as outdated|captured provisionally by TRACE|captured with a score of|triaged via TRACE local acquisition|reported via TRACE automated monitoring/i;
const INDEX_SOURCE = String.raw`(?:google research blog|google research|google blog|nvidia technical blog|nvidia deep learning blog|nvidia blog)`;
const INDEX_TITLED = new RegExp(`^${INDEX_SOURCE}\\s+(?:post|article|story|coverage)\\s+titled\\s+(["'“‘])(.+?)["'”’]\\.?$`, "i");
const INDEX_COVERS = new RegExp(`^${INDEX_SOURCE}\\s+covers?\\s+(["'“‘])(.+?)["'”’]\\.?$`, "i");
const INDEX_TITLED_UNQUOTED = new RegExp(`^${INDEX_SOURCE}\\s+(?:post|article|story)\\s+titled\\s+(.+?)\\.?$`, "i");

export function editorialHeadline(raw) {
  const rawValue = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!rawValue) return "";
  const value = rawValue.split(/(?<=[.!?])\s+/)
    .filter((sentence) => sentence && !PIPELINE_BOILERPLATE.test(sentence))
    .join(" ")
    .trim();
  if (!value) return "";
  for (const pattern of [INDEX_TITLED, INDEX_COVERS, INDEX_TITLED_UNQUOTED]) {
    const match = value.match(pattern);
    if (match) return (match[2] ?? match[1] ?? "").trim().replace(/[.]$/, "") || value;
  }
  return value.replace(/^TRACE-KNOW-/i, "").trim();
}

export function cleanEditorialText(raw) {
  const value = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!value) return "";
  return value.split(/(?<=[.!?])\s+/)
    .filter((sentence) => sentence && !PIPELINE_BOILERPLATE.test(sentence))
    .map((sentence) => editorialHeadline(sentence))
    .filter(Boolean)
    .join(" ")
    .trim();
}

export function classifyTopic(input, summary = "", url = "") {
  const value = typeof input === "string" ? { title: input, summary, url } : input;
  const title = editorialHeadline(String(value?.title ?? ""));
  const text = `${title} ${String(value?.summary ?? "")} ${String(value?.contentText ?? value?.content_text ?? "")} ${String(value?.url ?? value?.canonical_url ?? "")}`.toLowerCase();
  let hostname = "";
  try { hostname = new URL(String(value?.url ?? value?.canonical_url ?? "")).hostname.toLowerCase().replace(/^www\./, ""); } catch { /* optional URL */ }
  if (hostname === "arxiv.org" || hostname.endsWith(".arxiv.org")) return "research";
  if (/\b(?:cve-\d+|vulnerability|vulnerabilities|exploit|jailbreak|prompt injection|cybersecurity|security flaw|data breach|malware|zero-day|zero day)\b/i.test(text)) return "security";
  if (/\b(?:regulation|regulatory|ai act|policy|policies|law|lawsuit|antitrust|copyright|government|ftc|congress|privacy policy|data protection)\b/i.test(text)) return "policy";
  if (/\b(?:arxiv|preprint|research paper|paper|study|benchmark|dataset|findings|peer.reviewed)\b/i.test(text)) return "research";
  if (/\b(?:llama.cpp|llamacpp|vllm|sglang|tensorrt-llm|tensorrt llm|ollama|inference engine|runtime|mlx|llm engine)\b/i.test(text)) return "engines";
  if (/\b(?:gpu|gpus|chip|chips|processor|tpu|npus?|blackwell|h100|h200|b200|gb200|xeon|data center|datacenter|graphics card)\b/i.test(text)) return "hardware";
  if (/\b(?:ai agents?|multi.agent|agent framework|computer.use|agentic)\b/i.test(text)) return "agents";
  if (/\b(?:llm|language models?|models?|gpt-[0-9]|gemini|claude|llama|mistral|qwen|deepseek|gemma|phi-[0-9]|openai|anthropic|google ai)\b/i.test(text)) return "models";
  return "general";
}

function hostnameForUrl(raw) {
  try { return new URL(raw).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, ""); } catch { return ""; }
}

function hostMatches(left, right) {
  return Boolean(left && right && (left === right || left.endsWith(`.${right}`) || right.endsWith(`.${left}`)));
}

function knownHost(hostname, hosts) {
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

const VENDOR_HOSTS = ["openai.com", "anthropic.com", "together.ai", "mistral.ai", "cohere.com", "ai.meta.com", "meta.com", "microsoft.com", "news.microsoft.com", "azure.microsoft.com", "aws.amazon.com", "nvidia.com", "blogs.nvidia.com", "developer.nvidia.com", "blog.google", "cloud.google.com", "google.com", "deepmind.google", "x.ai", "stability.ai", "groq.com", "ai21.com"];
const RESEARCH_HOSTS = ["arxiv.org", "research.google", "deepmind.google", "machinelearning.apple.com", "research.ibm.com", "ai.meta.com"];
const TECHNICAL_HOSTS = ["github.com", "github.blog", "huggingface.co", "developers.googleblog.com", "ai.google.dev"];
const COMMUNITY_HOSTS = ["reddit.com", "community.reddit.com", "news.ycombinator.com", "producthunt.com"];
const PRESS_HOSTS = ["reuters.com", "apnews.com", "theverge.com", "techcrunch.com", "arstechnica.com", "wired.com", "bloomberg.com", "nytimes.com", "fastcompany.com", "zdnet.com", "theinformation.com"];
const SOURCE_NAMES = {
  "openai.com": "OpenAI News", "platform.openai.com": "OpenAI API", "anthropic.com": "Anthropic Newsroom",
  "blog.google": "Google Blog", "research.google": "Google Research", "deepmind.google": "Google DeepMind",
  "cloud.google.com": "Google Cloud", "developers.googleblog.com": "Google Developers", "ai.google.dev": "Google AI",
  "blogs.nvidia.com": "NVIDIA Technical Blog", "developer.nvidia.com": "NVIDIA Technical Blog", "nvidia.com": "NVIDIA",
  "huggingface.co": "Hugging Face", "github.com": "GitHub", "github.blog": "GitHub Blog",
  "together.ai": "Together AI", "mistral.ai": "Mistral AI", "arxiv.org": "arXiv", "reddit.com": "Reddit",
  "news.ycombinator.com": "Hacker News", "producthunt.com": "Product Hunt", "reuters.com": "Reuters",
  "apnews.com": "Associated Press", "theverge.com": "The Verge", "techcrunch.com": "TechCrunch",
  "arstechnica.com": "Ars Technica", "wired.com": "Wired", "bloomberg.com": "Bloomberg", "nytimes.com": "The New York Times",
  "fastcompany.com": "Fast Company", "zdnet.com": "ZDNET", "theinformation.com": "The Information",
  "thetracemanifest.com": "The Trace Manifest",
};

export function sourceProfileForUrl(rawUrl) {
  let hostname = hostnameForUrl(rawUrl);
  if (!hostname) return { hostname: "unknown", name: "unknown", sourceClass: "external_source", origin: "" };
  if (hostname === "thetracemanifest.com" || hostname.endsWith(".thetracemanifest.com")) {
    return { hostname, name: SOURCE_NAMES["thetracemanifest.com"], sourceClass: "trace_internal", origin: `https://${hostname}/` };
  }
  let sourceClass = "external_source";
  if (hostname === "ai.meta.com") sourceClass = /\/research(?:\/|$)/i.test(rawUrl) ? "primary_research" : "vendor_official";
  else if (knownHost(hostname, COMMUNITY_HOSTS)) sourceClass = "community_reported";
  else if (knownHost(hostname, RESEARCH_HOSTS)) sourceClass = "primary_research";
  else if (knownHost(hostname, TECHNICAL_HOSTS)) sourceClass = "primary_technical";
  else if (knownHost(hostname, PRESS_HOSTS)) sourceClass = "independent_press";
  else if (knownHost(hostname, VENDOR_HOSTS)) sourceClass = "vendor_official";
  return { hostname, name: SOURCE_NAMES[hostname] ?? hostname, sourceClass, origin: `https://${hostname}/` };
}

function pathOf(raw) {
  try {
    const path = new URL(raw).pathname.replace(/\/+$/, "");
    return path === "" ? "/" : path;
  } catch { return "/"; }
}

function pathCompatible(sourceUrl, targetUrl) {
  const sourcePath = pathOf(sourceUrl);
  if (sourcePath === "/") return true;
  const targetPath = pathOf(targetUrl);
  return targetPath === sourcePath || targetPath.startsWith(`${sourcePath}/`);
}

function normalizedName(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function sourceMatchScore(row, profile, targetUrl, suppliedName = "") {
  const rowHost = hostnameForUrl(row.url) || hostnameForUrl(row.feed_url);
  if (!hostMatches(rowHost, profile.hostname)) return -1;
  const rowName = normalizedName(row.name);
  const expectedName = normalizedName(profile.name);
  const specificName = ["GitHub", "Hugging Face", "arXiv"].includes(profile.name) ? normalizedName(suppliedName) : expectedName;
  const nameMatch = specificName && (rowName.includes(specificName) || specificName.includes(rowName));
  return 10 + (pathCompatible(row.url, targetUrl) ? 5 : 0) + (nameMatch ? 5 : 0);
}

function findSource(sources, url, profile, suppliedName = "") {
  const sameHost = sources.filter((row) => hostMatches(hostnameForUrl(row.url) || hostnameForUrl(row.feed_url), profile.hostname));
  const pathSensitive = ["github.com", "huggingface.co", "arxiv.org"].includes(profile.hostname);
  let best = null;
  for (const row of sameHost) {
    const score = sourceMatchScore(row, profile, url, suppliedName);
    if (score >= 0 && (!best || score > best.score)) best = { row, score };
  }
  if (best && (!pathSensitive || best.score >= 15)) return best.row;
  return null;
}

function sqlValue(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  return `'${String(value).replaceAll("'", "''")}'`;
}

function numericId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error(`Invalid ${label} id: ${value}`);
  return id;
}

function sourceSection(profile) {
  if (profile.sourceClass === "community_reported") return "F";
  if (profile.sourceClass === "primary_research") return "C";
  if (profile.sourceClass === "primary_technical") return "D";
  return "A";
}

function sourceInsert(profile, name) {
  const section = sourceSection(profile);
  const tier = section === "F" ? "C" : section === "C" ? "B" : "A";
  const treatment = profile.sourceClass === "primary_research" ? "primary-research"
    : profile.sourceClass === "primary_technical" ? "primary-technical"
      : profile.sourceClass === "community_reported" ? "discovery"
        : profile.sourceClass === "independent_press" ? "independent-press" : "vendor-reported";
  const ingestionType = profile.hostname === "arxiv.org" ? "arxiv_api"
    : profile.sourceClass === "primary_technical" && profile.hostname === "github.com" ? "github_api"
      : profile.sourceClass === "primary_technical" && profile.hostname === "huggingface.co" ? "huggingface_api" : "page_diff";
  return `INSERT OR IGNORE INTO sources (name, url, feed_url, section, tier, treatment, cadence_minutes, ingestion_type, active, health_status, requires_review) VALUES (${sqlValue(name)}, ${sqlValue(profile.origin)}, NULL, ${sqlValue(section)}, ${sqlValue(tier)}, ${sqlValue(treatment)}, 360, ${sqlValue(ingestionType)}, 1, 'unknown', 1);`;
}

function normalizeSnapshot(input) {
  if (Array.isArray(input)) return { sources: [], feedItems: [], stories: input, members: [] };
  const value = input && typeof input === "object" ? input : {};
  return {
    sources: value.sources ?? [],
    feedItems: value.feedItems ?? value.feed_items ?? [],
    stories: value.stories ?? value.story_clusters ?? value.results ?? [],
    members: value.members ?? value.story_cluster_members ?? [],
  };
}

/**
 * Build a deterministic SQL plan from a JSON snapshot. Snapshot keys accept
 * both camelCase and D1 snake_case forms. No database or network is touched.
 */
export function planRepairs(input) {
  const snapshot = normalizeSnapshot(input);
  const sources = [...snapshot.sources];
  const sourceById = new Map(sources.map((row) => [Number(row.id), row]));
  const feedById = new Map(snapshot.feedItems.map((row) => [Number(row.id), row]));
  const membersByCluster = new Map();
  for (const member of snapshot.members) {
    const clusterId = Number(member.cluster_id);
    if (!membersByCluster.has(clusterId)) membersByCluster.set(clusterId, []);
    membersByCluster.get(clusterId).push(member);
  }
  const published = snapshot.stories.filter((story) => story.publication_status === "published" || Number(story.is_published) === 1);
  const publishedIds = new Set(published.map((story) => Number(story.id)));
  const sourceInserts = [];
  const feedUpdates = [];
  const storyUpdates = [];
  const plannedNames = new Set();
  const plannedSourceByName = new Map();

  function ensureSource(url, suppliedName = "") {
    const profile = sourceProfileForUrl(url);
    if (profile.hostname === "unknown") return null;
    const match = findSource(sources, url, profile, suppliedName);
    if (match) return { id: Number(match.id), name: String(match.name), profile };
    const existingName = sources.find((row) => normalizedName(row.name) === normalizedName(profile.name));
    const name = existingName && !hostMatches(hostnameForUrl(existingName.url) || hostnameForUrl(existingName.feed_url), profile.hostname)
      ? `${profile.name} (${profile.hostname})` : profile.name;
    if (!plannedSourceByName.has(name)) {
      plannedSourceByName.set(name, { profile, name });
      if (!sources.some((row) => normalizedName(row.name) === normalizedName(name)) && !plannedNames.has(name)) {
        plannedNames.add(name);
        sourceInserts.push(sourceInsert(profile, name));
      }
    }
    return { name, profile };
  }

  // Story metadata and source-class repairs are planned first so their source
  // upserts are shared with any linked feed items.
  for (const story of published) {
    const id = numericId(story.id, "story_cluster");
    const members = membersByCluster.get(id) ?? [];
    const primary = members.find((member) => Number(member.is_primary) === 1) ?? members[0];
    const primaryFeed = primary ? feedById.get(Number(primary.feed_item_id)) : null;
    const url = String(story.canonical_url || primaryFeed?.url || "");
    const profile = sourceProfileForUrl(url);
    const existingClass = String(story.source_class ?? "").trim();
    const sourceClass = profile.sourceClass !== "external_source"
      ? profile.sourceClass
      : (SOURCE_CLASSES.has(existingClass) && existingClass.toLowerCase() !== "unknown source" ? existingClass : "external_source");
    if (url) ensureSource(url, String(story.source_name ?? ""));
    const requestedTopic = String(story.topic ?? "").trim().toLowerCase();
    const topic = requestedTopic && requestedTopic !== "general" && TOPICS.has(requestedTopic) ? requestedTopic : classifyTopic({ ...story, url });
    const originalSummary = String(story.summary ?? "");
    const cleanedSummary = cleanEditorialText(originalSummary);
    const summary = cleanedSummary || (originalSummary.trim() ? editorialHeadline(String(story.title ?? "")) : "");
    const title = editorialHeadline(String(story.title ?? ""));
    const changes = [];
    if (title && title !== String(story.title ?? "")) changes.push(`title = ${sqlValue(title)}`);
    if (topic !== requestedTopic || !requestedTopic) changes.push(`topic = ${sqlValue(topic)}`);
    if (sourceClass !== existingClass) changes.push(`source_class = ${sqlValue(sourceClass)}`);
    if (summary !== originalSummary) changes.push(`summary = ${sqlValue(summary)}`);
    if (changes.length > 0) {
      changes.push("updated_at = datetime('now')");
      storyUpdates.push(`UPDATE story_clusters SET ${changes.join(", ")} WHERE id = ${id} AND (publication_status = 'published' OR is_published = 1);`);
    }
  }

  const linkedFeedIds = new Set();
  for (const member of snapshot.members) {
    if (publishedIds.has(Number(member.cluster_id))) linkedFeedIds.add(Number(member.feed_item_id));
  }
  // Some offline snapshots omit members. Canonical URL equality is enough to
  // identify the feed row belonging to a published story in that case.
  const publishedCanonicalUrls = new Set(published.map((story) => String(story.canonical_url ?? "")).filter(Boolean));
  for (const item of snapshot.feedItems) {
    if (publishedCanonicalUrls.has(String(item.url ?? ""))) linkedFeedIds.add(Number(item.id));
  }
  for (const item of snapshot.feedItems) {
    if (item.ingestion_status === "published") linkedFeedIds.add(Number(item.id));
    if (!linkedFeedIds.has(Number(item.id))) continue;
    const id = numericId(item.id, "feed_item");
    const url = String(item.url ?? "");
    if (!url) continue;
    const profile = sourceProfileForUrl(url);
    if (profile.hostname === "unknown") continue;
    const current = sourceById.get(Number(item.source_id));
    const currentHost = current ? hostnameForUrl(current.url) || hostnameForUrl(current.feed_url) : "";
    const currentMatches = current && hostMatches(currentHost, profile.hostname);
    if (currentMatches) continue;
    const desired = ensureSource(url, String(item.source_name ?? ""));
    if (!desired) continue;
    const target = desired.id !== undefined
      ? sqlValue(desired.id)
      : `(SELECT id FROM sources WHERE name = ${sqlValue(desired.name)} LIMIT 1)`;
    const exists = desired.id !== undefined ? "1=1" : `EXISTS (SELECT 1 FROM sources WHERE name = ${sqlValue(desired.name)})`;
    feedUpdates.push(`UPDATE feed_items SET source_id = ${target} WHERE id = ${id} AND source_id <> ${target} AND ${exists};`);
  }

  const statements = [...sourceInserts, ...feedUpdates, ...storyUpdates];
  return {
    statements,
    summary: {
      publishedStories: published.length,
      storyUpdates: storyUpdates.length,
      feedItemUpdates: feedUpdates.length,
      sourceInserts: sourceInserts.length,
      statements: statements.length,
    },
  };
}

function parseArgs(argv) {
  const options = { apply: false, dryRun: true, db: "trace-manifest-db", input: null, output: null, help: false };
  let dryRunSeen = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") { options.help = true; continue; }
    if (arg === "--apply") {
      if (dryRunSeen) throw new Error("Choose --apply or --dry-run, not both.");
      options.apply = true; options.dryRun = false; continue;
    }
    if (arg === "--dry-run") { dryRunSeen = true; if (options.apply) throw new Error("Choose --apply or --dry-run, not both."); options.dryRun = true; continue; }
    const value = argv[++index];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
    if (arg === "--db") options.db = value;
    else if (arg === "--input") options.input = value;
    else if (arg ==="--output") options.output = value;
    else throw new Error(`Unknown option: ${arg}`);
    if (arg === "--db" && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(options.db)) throw new Error("Invalid D1 database name.");
  }
  if (options.apply && options.input) throw new Error("--apply reads the remote database; use --input only for an offline dry run.");
  return options;
}

function parseWranglerJson(output) {
  try { return JSON.parse(output); } catch { /* try the JSON array in wrapped output */ }
  const start = output.indexOf("[");
  const end = output.lastIndexOf("]");
  if (start >= 0 && end > start) return JSON.parse(output.slice(start, end + 1));
  throw new Error("Could not parse wrangler JSON output.");
}

function fetchRemote(db) {
  const queries = {
    sources: "SELECT id, name, url, feed_url FROM sources",
    feedItems: "SELECT id, source_id, url, title, summary, ingestion_status FROM feed_items WHERE ingestion_status = 'published' OR id IN (SELECT feed_item_id FROM story_cluster_members)",
    stories: "SELECT id, title, canonical_url, topic, source_class, summary, publication_status, is_published FROM story_clusters WHERE publication_status = 'published' OR is_published = 1",
    members: "SELECT cluster_id, feed_item_id, is_primary FROM story_cluster_members",
  };
  const snapshot = {};
  for (const [key, query] of Object.entries(queries)) {
    const output = execFileSync("npx", ["wrangler", "d1", "execute", db, "--remote", "--json", "--command", query], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
    const parsed = parseWranglerJson(output);
    snapshot[key] = parsed?.[0]?.results ?? parsed?.results ?? parsed?.[0] ?? [];
  }
  return snapshot;
}

function usage() {
  return `Usage:
  node scripts/backfill-audit-credibility.mjs [--dry-run] [--input snapshot.json] [--output plan.sql]
  node scripts/backfill-audit-credibility.mjs --apply --db <database>

Snapshot keys: sources, feedItems (or feed_items), stories (or story_clusters), members (or story_cluster_members).
Dry runs never invoke wrangler or access D1. --apply is the only mode that reads or writes remote D1.`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { console.log(usage()); return; }
  let snapshot;
  if (options.apply) snapshot = fetchRemote(options.db);
  else if (options.input) snapshot = JSON.parse(readFileSync(resolve(options.input), "utf8"));
  else {
    console.log("Dry run: no snapshot supplied; no D1 commands were run.");
    console.log(usage());
    console.log(JSON.stringify({ mode: "dry-run", publishedStories: 0, storyUpdates: 0, feedItemUpdates: 0, sourceInserts: 0 }, null, 2));
    return;
  }
  const plan = planRepairs(snapshot);
  const sql = `-- Audit credibility backfill ${options.apply ? "apply" : "dry-run"} plan\n-- Generated deterministically; rerunning produces no changes after repair.\n\n${plan.statements.join("\n")}\n`;
  if (options.output) writeFileSync(resolve(options.output), sql, "utf8");
  if (!options.apply) {
    console.log(sql);
    console.log(JSON.stringify({ mode: "dry-run", ...plan.summary }, null, 2));
    return;
  }
  if (plan.statements.length === 0) { console.log("No repairs required."); return; }
  const directory = mkdtempSync(join(tmpdir(), "trace-credibility-"));
  try {
    const sqlPath = join(directory, "backfill.sql");
    writeFileSync(sqlPath, sql, "utf8");
    const output = execFileSync("npx", ["wrangler", "d1", "execute", options.db, "--remote", `--file=${sqlPath}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
    console.log(output);
    console.log(JSON.stringify({ mode: "apply", ...plan.summary }, null, 2));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) {
    console.error(`Audit credibility backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
