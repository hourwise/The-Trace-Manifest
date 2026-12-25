#!/usr/bin/env node
/**
 * Stage 1 Recall-First Engram Retriever & Handoff Briefing Packet Builder
 * Runs against WorkerB (:8082, Qwen 3.8 Flash Next via Strata) or deterministic
 * fallback, pulling directly AND partially relevant Engram rows with exact IDs,
 * dates, sources, and verbatim text into `stage1-queue/*.json`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeClaimKind, defaultClaimKindForSourceClass } from "./d1-query.ts";
import { STAGE1_SYSTEM_PROMPT } from "./prompts.ts";
import type { EngramBriefingRow, TraceBriefingPacket, VerbatimClaim } from "./types.ts";

const ACQ_DIR = resolve(fileURLToPath(new URL("../", import.meta.url)));

const STOP = new Set([
  "about", "after", "again", "against", "also", "been", "being", "between",
  "could", "first", "from", "have", "into", "just", "local", "model", "models",
  "more", "most", "news", "open", "over", "release", "released", "report",
  "reported", "says", "some", "that", "their", "them", "then", "there", "these",
  "they", "this", "through", "today", "using", "very", "what", "when", "where",
  "which", "while", "will", "with", "would", "your", "memory", "nvidia", "intel",
  "apple", "linux", "windows", "macos", "system", "hardware", "16gb", "32gb",
  "24gb", "64gb", "128gb", "vram", "running", "supports", "support", "inference",
  "weights", "quant", "quantized", "compressed", "benchmark", "benchmarks", "notes",
]);

function tokensOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z0-9.+_-]{2,}/g)) {
    const t = m[0].replace(/^[._-]+|[._-]+$/g, "");
    if (t.length >= 3 && !STOP.has(t)) out.add(t);
  }
  return out;
}

/** Only facts the record holds: a missing or zero value is left out, never written as "undefined". */
function recordText(name: unknown, id: unknown, facts: Array<[string, unknown, string?]>, notes?: unknown): string {
  const stated = facts.flatMap(([label, value, unit]) => {
    const shown = Array.isArray(value) ? value.join(", ") : value;
    return shown === undefined || shown === null || shown === "" || shown === 0 ? [] : [`${label}: ${shown}${unit ?? ""}`];
  });
  return `${name ?? id} (${id}): ${stated.join("; ") || "no figures recorded"}. ${notes ?? ""}`.trim();
}

function nameParts(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z0-9]+(?:\.[a-z0-9]+)*/g) ?? []));
}

const GENERIC_NAME_PARTS = new Set([
  "air", "base", "chat", "claim", "code", "coder", "core", "edge", "elite", "engine", "fast", "flash", "gpu", "instruct",
  "large", "laptop", "lite", "max", "mini", "mod", "next", "nano", "plus", "pro", "server", "small", "studio", "super", "turbo",
  "ultra", "vision", "workstation", "cpp", "language", "video", "image", "speech", "audio", "text", "web", "desktop", "open", "agent", "ai", "the", "and", "for", "of", "llm",
]);

/**
 * Recall-first local Engram retrieval: returns up to `limit` directly AND
 * borderline/partially relevant rows so Stage 1 never prematurely filters out
 * subtle contradictions.
 */
export function retrieveRecallFirstEngramRows(queryText: string, limit = 16): EngramBriefingRow[] {
  const qTokens = tokensOf(queryText);
  if (qTokens.size === 0) return [];

  const seed = JSON.parse(readFileSync(join(ACQ_DIR, "engram-seed.json"), "utf8"));
  const rel = JSON.parse(readFileSync(join(ACQ_DIR, "engram-relations-seed.json"), "utf8"));
  const candidates: Array<{ row: EngramBriefingRow; score: number }> = [];

  // A record is relevant only if the story names it. Shared words in a record's
  // notes ("training", "precision") used to pull in unrelated graphics cards.
  const storyWords = nameParts(queryText);
  const isNamed = (...names: unknown[]): boolean => names.some((name) => {
    const parts = [...nameParts(String(name ?? ""))].filter((part) => !GENERIC_NAME_PARTS.has(part) && !/^\d+gb$/.test(part));
    const hits = parts.filter((part) => storyWords.has(part));
    return hits.length >= 2 || (hits.length === 1 && (parts.length === 1 || (/\d/.test(hits[0]) && /[a-z]/.test(hits[0]) && hits[0].length >= 3)));
  });

  const scoreAgainst = (text: string): number => {
    const t = tokensOf(text);
    let hits = 0;
    for (const tok of qTokens) {
      if (t.has(tok)) hits += tok.length >= 6 ? 2 : 1;
    }
    return hits;
  };

  for (const hw of seed.hardware_profiles ?? []) {
    if (!isNamed(hw.name, hw.slug)) continue;
    const txt = recordText(hw.name, hw.slug, [
      ["memory", hw.vram_gib ?? hw.memory_gb, " GB"], ["memory type", hw.memory_type], ["bandwidth", hw.bandwidth_gbps, " GB/s"],
      ["backend", hw.backend], ["arch", hw.arch],
    ], hw.notes);
    const s = scoreAgainst(txt);
    if (s >= 1) {
      candidates.push({
        score: s,
        row: {
          row_id: `ENGRAM-HW-${hw.slug}`,
          table: "hardware_profiles",
          date: String(hw.updated_at ?? "2026-12-23").slice(0, 10),
          source: "TRACE Engram Hardware Matrix",
          verbatim_text: txt.trim(),
          relevance_hint: s >= 3 ? "direct_hardware_match" : "borderline_hardware_match",
        },
      });
    }
  }

  for (const eng of seed.inference_engines ?? []) {
    if (!isNamed(eng.name, eng.slug)) continue;
    const txt = recordText(eng.name, eng.slug, [
      ["backends", eng.supported_backends ?? eng.architectures], ["formats", eng.supported_formats ?? eng.formats],
    ], eng.notes ?? eng.setup_notes);
    const s = scoreAgainst(txt);
    if (s >= 1) {
      candidates.push({
        score: s,
        row: {
          row_id: `ENGRAM-ENG-${eng.slug}`,
          table: "inference_engines",
          date: String(eng.updated_at ?? "2026-12-23").slice(0, 10),
          source: eng.repo_url ?? "TRACE Engram Engine Catalogue",
          verbatim_text: txt.trim(),
          relevance_hint: s >= 3 ? "direct_engine_match" : "borderline_engine_match",
        },
      });
    }
  }

  for (const mv of seed.model_variants ?? []) {
    const modelId = mv.id ?? mv.slug;
    if (!modelId || !isNamed(mv.model_family ?? mv.family, mv.display_name ?? mv.name)) continue;
    const txt = recordText(mv.display_name ?? mv.name, modelId, [
      ["family", mv.model_family ?? mv.family], ["parameters", mv.parameters ?? mv.total_params_b, mv.parameters ? "" : "B"],
      ["active parameters", mv.active_params_b, "B"], ["quant", mv.quant_format ?? mv.quantization],
      ["weight size", mv.weight_size_gib, " GiB"], ["context", mv.max_context], ["engine", mv.recommended_engine_slug],
    ], mv.notes);
    const s = scoreAgainst(txt);
    if (s >= 1) {
      candidates.push({
        score: s,
        row: {
          row_id: `ENGRAM-MOD-${modelId}`,
          table: "model_variants",
          date: String(mv.updated_at ?? "2026-12-23").slice(0, 10),
          source: mv.hf_repo ? `https://huggingface.co/${mv.hf_repo}` : "TRACE Engram Model Catalogue",
          verbatim_text: txt.trim(),
          relevance_hint: s >= 3 ? "direct_model_match" : "borderline_model_match",
        },
      });
    }
  }

  for (const route of rel.engine_hardware_compatibility ?? []) {
    if (!isNamed(route.engine_slug, String(route.engine_slug ?? "").replaceAll("-", "."), route.hardware_arch)) continue;
    const txt = `Compat ${route.id}: engine=${route.engine_slug}, arch=${route.hardware_arch}, os=${route.os_family}, backend=${route.backend}, min_version=${route.min_version ?? "latest"}, status=${route.status}. ${route.notes ?? ""}`;
    const s = scoreAgainst(txt);
    if (s >= 2) {
      candidates.push({
        score: s,
        row: {
          row_id: `ENGRAM-COMPAT-${route.id}`,
          table: "engine_hardware_compatibility",
          date: "2026-12-23",
          source: "TRACE Engram Compatibility Matrix",
          verbatim_text: txt.trim(),
          relevance_hint: "compatibility_route",
        },
      });
    }
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((c) => c.row);
}

export const DEFAULT_STAGE1_TIMEOUT_MS = 120_000;

const CURLY_QUOTES: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201a": "'",
  "\u201b": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u201e": '"',
  "\u201f": '"',
  "\u2032": "'",
  "\u2033": '"',
};

/** Normalize text for untrusted-quote containment checks. */
export function normalizeForQuoteMatch(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f\u2032\u2033]/g, (ch) => CURLY_QUOTES[ch] ?? ch)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.filter((entry): entry is string => typeof entry === "string");
  return out.length > 0 ? out : undefined;
}

function sanitizeModelClaims(
  rawClaims: unknown,
  input: {
    storyUrl: string;
    sourceName: string;
    sourceClass: TraceBriefingPacket["story"]["source_class"];
    publishedAt?: string | null;
    rawArticleText: string;
    headline: string;
  },
): VerbatimClaim[] {
  if (!Array.isArray(rawClaims)) return [];
  const haystack = normalizeForQuoteMatch(`${input.rawArticleText}\n${input.headline}`);
  const kept: VerbatimClaim[] = [];
  for (const raw of rawClaims) {
    if (kept.length >= 12) break;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const candidate = raw as Record<string, unknown>;
    const rawQuote = candidate.quote ?? candidate.text;
    const quote = typeof rawQuote === "string" ? rawQuote.trim() : "";
    if (!quote) continue;
    const normalizedQuote = normalizeForQuoteMatch(quote);
    if (!normalizedQuote || !haystack.includes(normalizedQuote)) continue;
    const claim: VerbatimClaim = {
      claim_id: `S${kept.length + 1}`,
      source_label:
        typeof candidate.source_label === "string" && candidate.source_label.trim()
          ? candidate.source_label.trim()
          : input.sourceName,
      source_url: input.storyUrl,
      published_at:
        typeof candidate.published_at === "string" || candidate.published_at === null
          ? (candidate.published_at as string | null)
          : (input.publishedAt ?? null),
      quote,
      claim_kind: normalizeClaimKind(candidate.claim_kind, input.sourceClass),
    };
    const numbers = stringArray(candidate.numbers);
    const dates = stringArray(candidate.dates);
    const qualifiers = stringArray(candidate.qualifiers);
    if (numbers) claim.numbers = numbers;
    if (dates) claim.dates = dates;
    if (qualifiers) claim.qualifiers = qualifiers;
    kept.push(claim);
  }
  return kept;
}

export async function buildStage1PacketWithWorkerB(input: {
  storyId: string;
  headline: string;
  canonicalUrl: string;
  publishedAt?: string | null;
  sourceName: string;
  sourceClass: TraceBriefingPacket["story"]["source_class"];
  topic: TraceBriefingPacket["story"]["topic"];
  rawArticleText: string;
  /** Earlier TRACE stories and guides related to this one. */
  traceMemory?: EngramBriefingRow[];
  workerbUrl?: string;
  workerbModel?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}): Promise<TraceBriefingPacket> {
  const engramRows = [
    ...(input.traceMemory ?? []),
    ...retrieveRecallFirstEngramRows(`${input.headline} ${input.rawArticleText}`, 12),
  ];
  const workerbUrl = input.workerbUrl ?? process.env.TRACE_WORKERB_URL ?? "http://127.0.0.1:8082/v1/chat/completions";
  const workerbModel = input.workerbModel ?? process.env.TRACE_WORKERB_MODEL ?? "qwen3.8-flash-next-iq3_s";
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = input.timeoutMs ?? DEFAULT_STAGE1_TIMEOUT_MS;
  const now = input.now ?? (() => new Date());

  let claims: VerbatimClaim[] = [
    {
      claim_id: "S1",
      source_label: input.sourceName,
      source_url: input.canonicalUrl,
      published_at: input.publishedAt ?? null,
      quote: input.rawArticleText.replace(/\s+/g, " ").trim().slice(0, 600),
      claim_kind: defaultClaimKindForSourceClass(input.sourceClass),
    },
  ];
  let missingFlags: string[] = [];

  try {
    const res = await fetchImpl(workerbUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: workerbModel,
        temperature: 0.1,
        max_tokens: 4096,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: "system", content: STAGE1_SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              story: {
                story_id: input.storyId,
                headline: input.headline,
                canonical_url: input.canonicalUrl,
                published_at: input.publishedAt ?? null,
                source_name: input.sourceName,
                source_class: input.sourceClass,
                topic: input.topic,
              },
              article_text: input.rawArticleText.slice(0, 12000),
            }),
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      const data: any = await res.json();
      const raw = String(data?.choices?.[0]?.message?.content ?? "").trim();
      const jsonStart = raw.indexOf("{");
      const jsonEnd = raw.lastIndexOf("}");
      if (jsonStart >= 0 && jsonEnd > jsonStart) {
        const parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1));
        const verified = sanitizeModelClaims(parsed.verbatim_claims, {
          storyUrl: input.canonicalUrl,
          sourceName: input.sourceName,
          sourceClass: input.sourceClass,
          publishedAt: input.publishedAt ?? null,
          rawArticleText: input.rawArticleText,
          headline: input.headline,
        });
        if (verified.length > 0) claims = verified;
        if (Array.isArray(parsed.missing_evidence_flags)) {
          missingFlags = parsed.missing_evidence_flags.map(String);
        }
      }
    }
  } catch {
    // Deterministic fallback preserves raw verbatim excerpt if WorkerB is busy
  }

  const created = now();
  return {
    schema_version: "trace-briefing-packet-v1",
    packet_id: `pkt-${input.storyId}-${created.getTime()}`,
    created_at: created.toISOString(),
    stage1_producer: {
      model: workerbModel,
      endpoint: workerbUrl,
      retrieval_mode: "recall_first",
    },
    story: {
      story_id: input.storyId,
      headline: input.headline,
      canonical_url: input.canonicalUrl,
      published_at: input.publishedAt ?? null,
      source_name: input.sourceName,
      source_class: input.sourceClass,
      topic: input.topic,
    },
    verbatim_claims: claims,
    engram_rows: engramRows,
    missing_evidence_flags: missingFlags,
  };
}

export function enqueueBriefingPacket(queueDir: string, packet: TraceBriefingPacket): string {
  mkdirSync(queueDir, { recursive: true });
  const file = join(queueDir, `${packet.packet_id.replace(/[^A-Za-z0-9._-]+/g, "_")}.json`);
  writeFileSync(file, JSON.stringify(packet, null, 2) + "\n", "utf8");
  return file;
}
