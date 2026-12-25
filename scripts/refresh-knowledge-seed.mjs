#!/usr/bin/env node
// TRACE knowledge seed refresh + bleeding-edge guide upsert (TRACE-W2C-GUIDES-REFRESH).
//
// Pure Node ESM: no network, no secrets, no side effects other than the
// requested --out file (or stdout).  Emits an idempotent D1 SQL script that:
//
//   1. Refreshes review_after/updated_at on existing APPROVED knowledge
//      documents whose review_after has already lapsed (review_after <= date('now')).
//   2. Upserts the four bleeding-edge guides under docs/guides/10..13 into
//      knowledge_documents as approved public guides.
//
// The generated SQL is byte-deterministic: every timestamp is a SQL
// expression (date('now', ...)/datetime('now')) evaluated by D1 at
// execution time, never a literal baked into the file.  Re-running the
// script or re-executing the output is safe (ON CONFLICT upsert, and the
// refresh UPDATE only matches rows that are already stale).
//
// Run: node scripts/refresh-knowledge-seed.mjs --out refresh-knowledge-seed.sql
// Apply: npx wrangler d1 execute trace-manifest-db --local --file=<file>  (then --remote)

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

const GUIDE_FILES = [
  "10-inference-engines-llamacpp-radiance-strata-basalt.md",
  "11-gguf-quantisation-and-abliterated-models.md",
  "12-new-software-on-old-hardware-gpu-guide.md",
  "13-setting-up-strata-and-radiance.md",
];

const INPUT_DIR = resolve("docs/guides");

// Mirrors db/migration-0015-editorial-desk.sql — section_slug must reference an
// existing editorial_sections(slug) row.  'ai-agents' is the AI section slug;
// a bare 'ai' slug does not exist in the schema and is deliberately rejected.
const EDITORIAL_SECTIONS = new Set([
  "ai-agents", "green-tech", "science", "technology", "business", "policy-regulation", "security",
]);

// Mirrors the knowledge_type CHECK list in db/migration-0016-knowledge-builder-foundation.sql.
const KNOWLEDGE_TYPES = new Set([
  "definition", "explainer", "comparison", "recommendation", "how_to", "current_status", "timeline",
  "product_profile", "model_profile", "policy_summary", "security_advisory", "frequently_asked_question",
]);

// Mirrors the evidence_status CHECK list in the same migration.
const EVIDENCE_STATUSES = new Set([
  "confirmed", "strongly_supported", "provisionally_supported", "vendor_reported", "community_reported",
  "disputed", "unverified", "insufficient", "stale",
]);

// Frontmatter keys in these guides that hold YAML sequences vs nested maps.
const FRONTMATTER_LIST_KEYS = new Set(["tested_os", "topics"]);

// ── Minimal frontmatter parser (same style as scripts/batch-ingest-guides.mjs) ──

function unquote(value) {
  return value.replace(/^["']|["']$/g, "");
}

function parseFrontmatter(raw) {
  if (!raw.trimStart().startsWith("---")) {
    return { error: "Document must start with YAML frontmatter delimited by ---" };
  }
  const trimmed = raw.trimStart();
  const endOfFirstDelim = trimmed.indexOf("\n", 3);
  if (endOfFirstDelim === -1) return { error: "Missing closing ---" };
  const rest = trimmed.slice(endOfFirstDelim + 1);
  const closingIdx = rest.indexOf("\n---");
  if (closingIdx === -1) return { error: "Missing closing ---" };
  const yamlBlock = rest.slice(0, closingIdx);
  const body = rest.slice(closingIdx + 4).trim();

  const frontmatter = {};
  let blockKey = null; // current key whose value is a sequence, mapping, or sources list

  for (const line of yamlBlock.split("\n")) {
    const indent = line.length - line.trimStart().length;
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith("#")) continue;

    if (blockKey === "sources" && trimmedLine.startsWith("- name:")) {
      frontmatter.sources.push({ name: unquote(trimmedLine.slice(7).trim()) });
      continue;
    }
    if (blockKey === "sources" && indent > 0 && frontmatter.sources.length > 0) {
      const colonIdx = trimmedLine.indexOf(":");
      if (colonIdx === -1) continue;
      frontmatter.sources[frontmatter.sources.length - 1][trimmedLine.slice(0, colonIdx).trim()] =
        unquote(trimmedLine.slice(colonIdx + 1).trim());
      continue;
    }

    if (indent > 0 && trimmedLine.startsWith("- ") && blockKey && FRONTMATTER_LIST_KEYS.has(blockKey)) {
      frontmatter[blockKey].push(unquote(trimmedLine.slice(2).trim()));
      continue;
    }
    if (indent > 0 && blockKey && !FRONTMATTER_LIST_KEYS.has(blockKey)) {
      // nested mapping value (tested_versions style)
      const colonIdx = trimmedLine.indexOf(":");
      if (colonIdx === -1) continue;
      frontmatter[blockKey][trimmedLine.slice(0, colonIdx).trim()] = unquote(trimmedLine.slice(colonIdx + 1).trim());
      continue;
    }
    if (indent === 0 && blockKey && FRONTMATTER_LIST_KEYS.has(blockKey) && trimmedLine.startsWith("- ")) {
      frontmatter[blockKey].push(unquote(trimmedLine.slice(2).trim()));
      continue;
    }

    const colonIdx = trimmedLine.indexOf(":");
    if (colonIdx === -1) continue;
    const key = trimmedLine.slice(0, colonIdx).trim();
    const value = unquote(trimmedLine.slice(colonIdx + 1).trim());
    if (value === "") {
      blockKey = key;
      frontmatter[key] = key === "sources" || FRONTMATTER_LIST_KEYS.has(key) ? [] : {};
      continue;
    }
    blockKey = null;
    frontmatter[key] = value;
  }

  return { frontmatter, body };
}

// Same "## Heading" section splitter as scripts/batch-ingest-knowledge.mjs.
function parseBodySections(body) {
  const sections = {};
  const matches = [...body.matchAll(/^## (.+)$/gm)];
  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    const start = current.index + current[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : body.length;
    const slug = current[1].trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    sections[slug] = body.slice(start, end).trim();
  }
  return sections;
}

// ── SQL helpers (identical conventions to scripts/batch-ingest-knowledge.mjs) ──

function escapeSql(str) {
  if (str === null || str === undefined) return "NULL";
  return "'" + String(str).replace(/'/g, "''").replace(/\n/g, "\\n").replace(/\r/g, "") + "'";
}

function canonicalHash(question) {
  return createHash("sha256").update(question.toLowerCase().trim()).digest("hex");
}

function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

// ── Build one knowledge document per guide ──────────────────────────────────

function buildDocument(fileName) {
  const filePath = resolve(INPUT_DIR, fileName);
  const raw = readFileSync(filePath, "utf8");
  const parsed = parseFrontmatter(raw);
  if (parsed.error) throw new Error(`${fileName}: ${parsed.error}`);
  const { frontmatter, body } = parsed;

  const question = (frontmatter.canonical_question ?? "").trim();
  if (question.length < 5) throw new Error(`${fileName}: canonical_question frontmatter missing or too short`);
  const section = (frontmatter.section ?? "").trim();
  if (!EDITORIAL_SECTIONS.has(section)) {
    throw new Error(`${fileName}: section "${section}" is not an editorial_sections(slug) row (see db/migration-0015-editorial-desk.sql)`);
  }
  const knowledgeType = (frontmatter.knowledge_type ?? "how_to").trim();
  if (!KNOWLEDGE_TYPES.has(knowledgeType)) throw new Error(`${fileName}: knowledge_type "${knowledgeType}" is not a valid CHECK value`);
  const evidenceStatus = (frontmatter.evidence_status ?? "strongly_supported").trim();
  if (!EVIDENCE_STATUSES.has(evidenceStatus)) throw new Error(`${fileName}: evidence_status "${evidenceStatus}" is not a valid CHECK value`);

  const sections = parseBodySections(body);
  const directAnswer = sections["what_you_will_achieve"] ?? null;
  if (directAnswer === null) throw new Error(`${fileName}: body must contain a "## What you will achieve" section`);
  if (!frontmatter.title || frontmatter.title.trim().length < 5) throw new Error(`${fileName}: title missing or too short`);

  const hash = canonicalHash(question);
  const docId = `knowledge-${slugify(question)}-${hash.slice(0, 8)}`;
  const documentJson = JSON.stringify({
    source: "trace-guides-refresh-v1",
    guide_file: `docs/guides/${fileName}`,
    frontmatter,
    body,
    sections,
  });

  // topic_slug stays NULL: knowledge_documents.topic_slug references
  // editorial_topics(slug), and these guides do not pin an editorial topic.
  return { fileName, docId, question, hash, section, knowledgeType, evidenceStatus, directAnswer, detailedExplanation: body, documentJson };
}

// ── SQL generation ───────────────────────────────────────────────────────────

function generateSql(documents) {
  const refresh = [
    "-- 1. Freshness refresh: approved knowledge documents whose review date has lapsed.",
    "UPDATE knowledge_documents",
    "   SET review_after = date('now', '+90 days'),",
    "       updated_at   = datetime('now')",
    " WHERE status = 'approved'",
    "   AND review_after IS NOT NULL",
    "   AND review_after <= date('now');",
  ].join("\n");

  const upserts = documents.map((doc) => {
    const values = [
      escapeSql(doc.docId),
      escapeSql(doc.question),
      escapeSql(doc.hash),
      escapeSql(doc.section),
      "NULL", // topic_slug
      escapeSql(doc.knowledgeType),
      "'approved'",
      "'public_guide'",
      escapeSql(doc.evidenceStatus),
      escapeSql(doc.directAnswer),
      escapeSql(doc.detailedExplanation),
      escapeSql(doc.documentJson),
      "NULL", // source_set_hash
      "'trace-knowledge-v1'",
      "date('now')", // valid_from
      "date('now', '+90 days')", // review_after
      "date('now', '+1 year')", // hard_expiry
      "'knowledge-seed-refresh'", // approved_by (required for public_guide visibility)
      "datetime('now')", // approved_at (required for public_guide visibility)
      "'knowledge-seed-refresh'", // created_by
      "datetime('now')", // updated_at
    ].join(",\n      ");
    return [
      `-- 2.${documents.indexOf(doc) + 1} ${doc.fileName} → ${doc.docId}`,
      `INSERT INTO knowledge_documents`,
      `    (id, canonical_question, canonical_hash, section_slug, topic_slug,`,
      `     knowledge_type, status, visibility, evidence_status,`,
      `     direct_answer, detailed_explanation, document_json,`,
      `     source_set_hash, policy_version,`,
      `     valid_from, review_after, hard_expiry,`,
      `     approved_by, approved_at, created_by, updated_at)`,
      `    VALUES (`,
      `      ${values}`,
      `    )`,
      `ON CONFLICT(id) DO UPDATE SET`,
      `  canonical_question    = excluded.canonical_question,`,
      `  canonical_hash        = excluded.canonical_hash,`,
      `  section_slug          = excluded.section_slug,`,
      `  knowledge_type        = excluded.knowledge_type,`,
      `  status                = 'approved',`,
      `  visibility            = 'public_guide',`,
      `  evidence_status       = excluded.evidence_status,`,
      `  direct_answer         = excluded.direct_answer,`,
      `  detailed_explanation  = excluded.detailed_explanation,`,
      `  document_json         = excluded.document_json,`,
      `  valid_from            = date('now'),`,
      `  review_after          = date('now', '+90 days'),`,
      `  hard_expiry           = date('now', '+1 year'),`,
      `  approved_at           = datetime('now'),`,
      `  updated_at            = datetime('now');`,
    ].join("\n");
  });

  const header = [
    "-- TRACE knowledge seed refresh + bleeding-edge guide upsert.",
    "-- Generated by scripts/refresh-knowledge-seed.mjs from docs/guides/10..13 guides.",
    "-- Deterministic and idempotent: timestamps are SQL expressions evaluated at execution time.",
    "-- Apply: npx wrangler d1 execute trace-manifest-db --local --file=<this file>  (then --remote)",
  ].join("\n");

  return `${header}\n\n${refresh}\n\n${upserts.join("\n\n")}\n`;
}

// ── Main ─────────────────────────────────────────────────────────────────────

function main(argv) {
  const outIndex = argv.indexOf("--out");
  if (outIndex !== -1 && !argv[outIndex + 1]) {
    process.stderr.write("usage: node scripts/refresh-knowledge-seed.mjs [--out <file.sql>]\n");
    return 2;
  }

  const documents = GUIDE_FILES.map(buildDocument);
  const sql = generateSql(documents);

  if (outIndex !== -1) {
    writeFileSync(resolve(argv[outIndex + 1]), sql, "utf8");
  } else {
    process.stdout.write(sql);
  }
  process.stderr.write(JSON.stringify({
    guides: documents.map((doc) => ({ file: doc.fileName, id: doc.docId, section: doc.section })),
    sectionSlug: "ai-agents",
    pass: true,
  }) + "\n");
  return 0;
}

process.exitCode = main(process.argv.slice(2));
