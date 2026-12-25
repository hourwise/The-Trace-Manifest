#!/usr/bin/env node
/**
 * Resumable 8-Week (+2 Days) Two-Model Editorial Backfill Runner
 *
 * Runs all recent published stories (last 60 days) missing `full_assessment_md`
 * through:
 *   1. Stage 1 (WorkerB :8082) — recall-first Engram retrieval + packet builder
 *   2. Stage 2 (WorkerA :8000, Muse Glimmer 1.5 30B INT4, high reasoning) — full
 *      17-question Evidence Dossier + 3-paragraph published summary + Engram
 *      feedback proposals
 *   3. Production D1 update (preserves publication_status='published', updates
 *      editorial_analysis, why_it_matters, and full_assessment_md)
 *   4. Stage 1 WorkerB Verification Gate over any emitted Engram feedback proposals
 *
 * Resumable: skips any story that already has `full_assessment_md IS NOT NULL`.
 * Usage:
 *   node --experimental-strip-types local/acquisition/editorial-pipeline/backfill-editorial-8week.ts [--limit 260] [--db trace-manifest-db]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultClaimKindForSourceClass,
  normalizeStorySourceClass,
  normalizeStoryTopic,
  queryD1,
} from "./d1-query.ts";
import { retrieveRecallFirstEngramRows } from "./stage1-engram-brief.ts";
import { assessPacketWithGlimmer, stageAssessmentToMorningDesk } from "./stage2-glimmer-runner.ts";
import type { TraceBriefingPacket } from "./types.ts";

export { queryD1 } from "./d1-query.ts";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

interface PublishedStoryRow {
  id: number;
  title: string;
  canonical_url: string | null;
  topic: string | null;
  source_class: string | null;
  summary: string | null;
  published_at: string | null;
  created_at: string | null;
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag: string, fallback: string) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const limit = Number(getArg("--limit", "260"));
  const db = getArg("--db", "trace-manifest-db");
  const outDir = getArg("--out-dir", "/mnt/trace-data/local-acquisition/stage2-backfill-8week");
  const logFile = join(outDir, "progress.ndjson");
  mkdirSync(outDir, { recursive: true });

  const stories = queryD1<PublishedStoryRow>(
    db,
    `SELECT id, title, canonical_url, topic, source_class, summary, published_at, created_at
       FROM story_clusters
      WHERE publication_status = 'published'
        AND full_assessment_md IS NULL
        AND datetime(COALESCE(published_at, created_at)) >= datetime('now', '-60 days')
      ORDER BY COALESCE(published_at, created_at) DESC
      LIMIT ${Math.max(1, Math.min(limit, 500))}`,
  );

  console.log(`backfill-editorial-8week: ${stories.length} published stories queued for Stage 1 -> Stage 2 Muse Glimmer pass`);
  let ok = 0;
  let failed = 0;
  let proposalsTotal = 0;

  for (let idx = 0; idx < stories.length; idx++) {
    const s = stories[idx];
    const url = s.canonical_url ?? `https://thetracemanifest.com/stories/${s.id}`;
    const summaryText = (s.summary ?? s.title).replace(/\s+/g, " ").trim();
    const engramRows = retrieveRecallFirstEngramRows(`${s.title} ${summaryText}`, 12);

    const topic = normalizeStoryTopic(s.topic);
    const sourceClass = normalizeStorySourceClass(s.source_class);

    const packet: TraceBriefingPacket = {
      schema_version: "trace-briefing-packet-v1",
      packet_id: `bf60-${s.id}`,
      created_at: new Date().toISOString(),
      hop_count: 1,
      stage1_producer: {
        model: "qwen3.8-flash-next-iq3_s",
        endpoint: "http://127.0.0.1:8082/v1/chat/completions",
        retrieval_mode: "recall_first",
      },
      story: {
        story_id: `story-${s.id}`,
        headline: s.title,
        canonical_url: url,
        published_at: s.published_at ?? s.created_at,
        source_name: (() => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "Primary source"; } })(),
        source_class: sourceClass,
        topic,
      },
      verbatim_claims: [
        {
          claim_id: "S1",
          source_label: "Published story record",
          source_url: url,
          published_at: s.published_at ?? s.created_at,
          quote: summaryText.slice(0, 1200),
          claim_kind: defaultClaimKindForSourceClass(sourceClass),
        },
      ],
      engram_rows: engramRows,
      missing_evidence_flags: [],
    };

    try {
      const { telemetry, assessmentPath } = await assessPacketWithGlimmer(packet, outDir);
      if (telemetry.status === "ok" && existsSync(assessmentPath)) {
        const md = readFileSync(assessmentPath, "utf8");
        const staged = await stageAssessmentToMorningDesk(packet, md, db, {
          updatePublished: true,
          storyDbId: Number(s.id),
        });
        ok += 1;
        proposalsTotal += staged.proposalsEmitted;
        const entry = {
          index: `${idx + 1}/${stories.length}`,
          story_id: s.id,
          elapsed_s: telemetry.elapsed_s,
          decode_tps: telemetry.decode_tps,
          headings_valid: telemetry.headings_valid,
          engram_cited: telemetry.cited_engram_ids.length,
          proposals: staged.proposalsEmitted,
        };
        writeFileSync(logFile, JSON.stringify(entry) + "\n", { flag: "a" });
        console.log(`[${idx + 1}/${stories.length}] story #${s.id} OK (${telemetry.elapsed_s}s, ${telemetry.decode_tps ?? "?"} tok/s, proposals=${staged.proposalsEmitted})`);
      } else {
        failed += 1;
        console.error(`[${idx + 1}/${stories.length}] story #${s.id} FAILED: ${telemetry.error ?? "unknown"}`);
      }
    } catch (err) {
      failed += 1;
      console.error(`[${idx + 1}/${stories.length}] story #${s.id} ERROR: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log("backfill-editorial-8week: running Stage 1 WorkerB verification gate over emitted Engram proposals...");
  try {
    const gateOut = execFileSync(
      "node",
      [
        "--experimental-strip-types",
        "local/acquisition/editorial-pipeline/stage1-feedback-gate.ts",
        "--db",
        db,
      ],
      { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    console.log("STAGE1_GATE:", gateOut.trim());
  } catch (err) {
    console.error("STAGE1_GATE warning:", err instanceof Error ? err.message : String(err));
  }

  console.log(JSON.stringify({ ok: failed === 0, total: stories.length, succeeded: ok, failed, proposalsTotal }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
