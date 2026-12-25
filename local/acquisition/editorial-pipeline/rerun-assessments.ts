#!/usr/bin/env node
/**
 * Re-assess published stories whose dossier was written from faulty records.
 *
 * Writes candidates to files only: it never changes the database. Each
 * candidate holds the live text and the new text, so they can be compared and
 * approved before anything published is replaced. Resumable.
 *
 * Usage: node --experimental-strip-types editorial-pipeline/rerun-assessments.ts
 *   [--ids 1,2,3] [--all] [--limit 5] [--out-dir <dir>] [--restore-preset]
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createArticleReader } from "../article-text.ts";
import { normalizeStorySourceClass, normalizeStoryTopic, queryD1 } from "./d1-query.ts";
import { buildStage1PacketWithWorkerB } from "./stage1-engram-brief.ts";
import {
  acquireGlimmerLock,
  assessPacketWithGlimmer,
  checkWorkerAInterlocks,
  condenseAssessmentForPublication,
  ensureGlimmerLoaded,
  releaseGlimmerLock,
  restoreWorkerAProductionPreset,
} from "./stage2-glimmer-runner.ts";
import { MEMORY_QUERY, recallTraceMemory, TECHNICAL_MEMORY_QUERY, validMemoryRows, type MemoryRow } from "./trace-memory.ts";
import type { TraceBriefingPacket } from "./types.ts";

const DB = "trace-manifest-db";

interface StoryRow {
  id: number;
  title: string;
  canonical_url: string;
  topic: string | null;
  source_class: string | null;
  summary: string | null;
  editorial_analysis: string | null;
  why_it_matters: string | null;
  full_assessment_md: string | null;
  published_at: string | null;
  created_at: string | null;
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag: string, fallback: string) => {
    const at = args.indexOf(flag);
    return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
  };
  const outDir = value("--out-dir", "/mnt/trace-data/local-acquisition/stage2-rerun");
  const limit = Math.max(1, Math.min(400, Number(value("--limit", "400")) || 400));
  const ids = value("--ids", "").split(",").map(Number).filter((id) => Number.isInteger(id) && id > 0);
  mkdirSync(outDir, { recursive: true });

  const memory = validMemoryRows(queryD1<MemoryRow>(DB, MEMORY_QUERY));
  try { memory.push(...validMemoryRows(queryD1<MemoryRow>(DB, TECHNICAL_MEMORY_QUERY))); } catch { /* the technical library is optional */ }
  const stories = queryD1<StoryRow>(
    DB,
    `SELECT id, title, canonical_url, topic, source_class, summary, editorial_analysis, why_it_matters, full_assessment_md, published_at, created_at
       FROM story_clusters
      WHERE publication_status = 'published' AND canonical_url LIKE 'http%'
        AND ${ids.length ? `id IN (${ids.join(",")})` : args.includes("--all") ? "full_assessment_md IS NOT NULL" : "full_assessment_md LIKE '%undefined%'"}
      ORDER BY COALESCE(published_at, created_at) DESC`,
  ).filter((story) => !existsSync(join(outDir, `${story.id}.json`))).slice(0, limit);
  console.log(`rerun: ${stories.length} stories to assess`);
  if (stories.length === 0) return;

  const free = checkWorkerAInterlocks();
  if (!free.ok) throw new Error(`WorkerA is busy: ${free.blockedBy.join(", ")}`);
  ensureGlimmerLoaded();
  const lock = acquireGlimmerLock({});
  if (!lock.acquired) throw new Error("another Glimmer run holds the card");

  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => { stopping = true; });
  const readArticle = createArticleReader({});
  let done = 0;
  let failed = 0;
  try {
    for (const story of stories) {
      if (stopping) break;
      try {
        const article = await readArticle(story.canonical_url).catch(() => "");
        const text = article.length > (story.summary ?? "").length ? article : story.summary ?? story.title;
        const built = await buildStage1PacketWithWorkerB({
          storyId: `story-${story.id}`,
          headline: story.title,
          canonicalUrl: story.canonical_url,
          publishedAt: story.published_at ?? story.created_at,
          sourceName: new URL(story.canonical_url).hostname.replace(/^www\./, ""),
          sourceClass: normalizeStorySourceClass(story.source_class),
          topic: normalizeStoryTopic(story.topic),
          rawArticleText: text,
          traceMemory: recallTraceMemory(memory, { headline: story.title, text, excludeId: String(story.id), excludeUrl: story.canonical_url }),
        });
        const packet: TraceBriefingPacket = { ...built, packet_id: `rr-${story.id}`, hop_count: 1, story_db_id: story.id };
        const { telemetry, assessmentPath } = await assessPacketWithGlimmer(packet, outDir);
        if (telemetry.status !== "ok") throw new Error(telemetry.error ?? "assessment failed");
        const dossier = readFileSync(assessmentPath, "utf8").trim();
        const condensed = await condenseAssessmentForPublication(packet, dossier, join(outDir, "engram-proposals"));
        const target = join(outDir, `${story.id}.json`);
        writeFileSync(`${target}.tmp`, JSON.stringify({
          id: story.id, title: story.title, url: story.canonical_url,
          article_chars: article.length, quotes: packet.verbatim_claims.length, elapsed_s: telemetry.elapsed_s,
          before: { summary: story.summary, editorial_analysis: story.editorial_analysis, why_it_matters: story.why_it_matters, full_assessment_md: story.full_assessment_md },
          after: { summary: condensed.summary, editorial_analysis: condensed.editorialAnalysis, why_it_matters: condensed.whyItMatters, full_assessment_md: dossier.slice(0, 16000) },
          source_text: text,
        }, null, 1));
        renameSync(`${target}.tmp`, target);
        done++;
        console.log(`rerun: ${done}/${stories.length} story ${story.id} ok (article ${article.length} chars, ${packet.verbatim_claims.length} quotes, ${telemetry.elapsed_s}s)`);
      } catch (error) {
        failed++;
        console.error(`rerun: story ${story.id} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    releaseGlimmerLock(lock.content);
    if (args.includes("--restore-preset")) await restoreWorkerAProductionPreset({ mayRetry: () => checkWorkerAInterlocks().ok });
  }
  console.log(JSON.stringify({ ok: failed === 0, done, failed, stopped: stopping }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
