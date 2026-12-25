#!/usr/bin/env node
/**
 * Enqueue recent `story_clusters` rows awaiting review into the Stage 1 queue
 * so the nightly Glimmer analysis can pick them up.
 *
 * Usage:
 *   node --experimental-strip-types editorial-pipeline/enqueue-review-stories.ts \
 *     [--limit 30] [--days 3] [--db trace-manifest-db] \
 *     [--queue-dir /mnt/trace-data/local-acquisition/stage1-queue] \
 *     [--packages-dir /mnt/trace-data/local-acquisition/packages/news-triage] \
 *     [--dry-run]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  normalizeStorySourceClass,
  normalizeStoryTopic,
  queryD1 as defaultQueryD1,
} from "./d1-query.ts";
import { buildStage1PacketWithWorkerB } from "./stage1-engram-brief.ts";
import { MEMORY_QUERY, recallTraceMemory, TECHNICAL_MEMORY_QUERY, validMemoryRows, type MemoryRow } from "./trace-memory.ts";
import type { TraceBriefingPacket } from "./types.ts";

export const DEFAULT_QUEUE_DIR = "/mnt/trace-data/local-acquisition/stage1-queue";
export const DEFAULT_PACKAGES_DIR = "/mnt/trace-data/local-acquisition/packages/news-triage";

export interface ReviewStoryRow {
  id: number;
  title: string;
  canonical_url: string | null;
  topic: string | null;
  source_class: string | null;
  summary: string | null;
  published_at: string | null;
  created_at: string | null;
}

export interface EnqueueSummary {
  ok: boolean;
  found: number;
  enqueued: number;
  skipped: number;
  failed: number;
}

export interface EnqueueOptions {
  db?: string;
  queueDir?: string;
  packagesDir?: string;
  limit?: number;
  days?: number;
  dryRun?: boolean;
  workerbUrl?: string;
  workerbModel?: string;
  timeoutMs?: number;
  queryD1?: <T>(db: string, sql: string) => T[];
  d1Query?: <T>(db: string, sql: string) => T[];
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

export function buildReviewStoriesQuery(limit: number, days: number): string {
  const safeLimit = clampInt(limit, 1, 60, 30);
  const safeDays = clampInt(days, 1, 14, 3);
  return `SELECT id, title, canonical_url, topic, source_class, summary, published_at, created_at
       FROM story_clusters
      WHERE publication_status = 'review'
        AND full_assessment_md IS NULL
        AND canonical_url IS NOT NULL
        AND created_at >= datetime('now', '-${safeDays} days')
      ORDER BY created_at DESC
      LIMIT ${safeLimit}`;
}

function newestPackageDirs(packagesDir: string): string[] {
  let entries: Array<{ name: string; mtimeMs: number }> = [];
  try {
    for (const dirent of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const itemsPath = join(packagesDir, dirent.name, "items.jsonl");
      if (!existsSync(itemsPath)) continue;
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(join(packagesDir, dirent.name)).mtimeMs;
      } catch {
        // Keep zero mtime; name order still applies.
      }
      entries.push({ name: dirent.name, mtimeMs });
    }
  } catch {
    return [];
  }
  entries = entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  return entries.map((entry) => join(packagesDir, entry.name, "items.jsonl"));
}

function longestSourceText(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  let best: string | null = null;
  for (const key of ["content_text", "contentText", "source_text", "excerpt", "summary"]) {
    const value = record[key];
    if (typeof value !== "string" || value.trim().length === 0) continue;
    if (best === null || value.length > best.length) best = value;
  }
  return best;
}

export function findSourceTextInPackages(canonicalUrl: string, packagesDir: string): string | null {
  for (const itemsPath of newestPackageDirs(packagesDir)) {
    let raw: string;
    try {
      raw = readFileSync(itemsPath, "utf8");
    } catch {
      continue;
    }
    let best: string | null = null;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue; // Skip malformed lines.
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      if (record.recordType !== "source_capture_request") continue;
      if (record.canonicalUrl !== canonicalUrl) continue;
      const candidate = longestSourceText(record.payload);
      if (candidate && (best === null || candidate.length > best.length)) best = candidate;
    }
    if (best !== null) return best;
  }
  return null;
}

export function writePacketAtomically(queueDir: string, packet: TraceBriefingPacket, fileName?: string): string {
  mkdirSync(queueDir, { recursive: true });
  const name = fileName ?? `${packet.packet_id.replace(/[^A-Za-z0-9._-]+/g, "_")}.json`;
  const target = join(queueDir, name);
  // The temp name must never end in .json so a concurrent runner cannot pick it up.
  const temp = join(
    queueDir,
    `.${name}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  try {
    writeFileSync(temp, JSON.stringify(packet, null, 2) + "\n", "utf8");
    renameSync(temp, target);
  } catch (err) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Ignore cleanup failures and surface the original error.
    }
    throw err;
  }
  return target;
}

export async function enqueueReviewStories(options: EnqueueOptions = {}): Promise<EnqueueSummary> {
  const db = options.db ?? "trace-manifest-db";
  const queueDir = options.queueDir ?? DEFAULT_QUEUE_DIR;
  const packagesDir = options.packagesDir ?? DEFAULT_PACKAGES_DIR;
  const limit = clampInt(options.limit, 1, 60, 30);
  const days = clampInt(options.days, 1, 14, 3);
  const dryRun = options.dryRun === true;
  const query = options.queryD1 ?? options.d1Query ?? defaultQueryD1;
  const now = options.now ?? (() => new Date());
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  let memory: MemoryRow[] = [];
  try {
    memory = validMemoryRows(query<MemoryRow>(db, MEMORY_QUERY));
    try { memory.push(...validMemoryRows(query<MemoryRow>(db, TECHNICAL_MEMORY_QUERY))); } catch { /* the technical library is optional */ }
  } catch (err) {
    console.error(`enqueue-review-stories: earlier coverage unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
  const rows = query<ReviewStoryRow>(db, buildReviewStoriesQuery(limit, days));
  const summary: EnqueueSummary = {
    ok: true,
    found: Array.isArray(rows) ? rows.length : 0,
    enqueued: 0,
    skipped: 0,
    failed: 0,
  };

  for (const row of Array.isArray(rows) ? rows : []) {
    try {
      if (!row || typeof row !== "object") throw new Error("Malformed story row");
      const id = Number(row.id);
      if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid story id");
      const url = typeof row.canonical_url === "string" ? row.canonical_url.trim() : "";
      if (!/^https?:\/\//i.test(url)) throw new Error("Missing or invalid canonical_url");
      const title =
        typeof row.title === "string" && row.title.trim().length > 0
          ? row.title.trim()
          : `Story ${id}`;
      const packetId = `rv-${id}`;
      const fileName = `${packetId}.json`;
      const queuePath = join(queueDir, fileName);

      if (existsSync(queuePath)) {
        summary.skipped += 1;
        continue;
      }

      const sourceName = (() => {
        try {
          return new URL(url).hostname.replace(/^www\./, "");
        } catch {
          return "Primary source";
        }
      })();
      const topic = normalizeStoryTopic(row.topic);
      const sourceClass = normalizeStorySourceClass(row.source_class);
      const captured = findSourceTextInPackages(url, packagesDir);
      const summaryText =
        typeof row.summary === "string" && row.summary.trim().length > 0 ? row.summary : null;
      const rawArticleText = captured ?? summaryText ?? row.title ?? "";

      const built = await buildStage1PacketWithWorkerB({
        storyId: `story-${id}`,
        headline: title,
        canonicalUrl: url,
        publishedAt: row.published_at ?? row.created_at ?? null,
        sourceName,
        sourceClass,
        topic,
        rawArticleText,
        traceMemory: recallTraceMemory(memory, { headline: title, text: rawArticleText, excludeId: String(id), excludeUrl: url }),
        workerbUrl: options.workerbUrl,
        workerbModel: options.workerbModel,
        fetchImpl,
        timeoutMs: options.timeoutMs,
        now,
      });

      const packet: TraceBriefingPacket = {
        ...built,
        packet_id: packetId,
        hop_count: 1,
        story_db_id: id,
      };

      if (dryRun) {
        summary.skipped += 1;
        continue;
      }
      writePacketAtomically(queueDir, packet, fileName);
      summary.enqueued += 1;
    } catch (err) {
      summary.failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`enqueue-review-stories: story #${row?.id ?? "?"} failed: ${message}`);
    }
  }

  summary.ok = summary.failed === 0;
  return summary;
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag: string, fallback: string) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const limit = clampInt(getArg("--limit", "30"), 1, 60, 30);
  const days = clampInt(getArg("--days", "3"), 1, 14, 3);
  const summary = await enqueueReviewStories({
    db: getArg("--db", "trace-manifest-db"),
    queueDir: getArg("--queue-dir", DEFAULT_QUEUE_DIR),
    packagesDir: getArg("--packages-dir", DEFAULT_PACKAGES_DIR),
    limit,
    days,
    dryRun: args.includes("--dry-run"),
  });
  console.log(JSON.stringify(summary));
  if (!summary.ok) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
