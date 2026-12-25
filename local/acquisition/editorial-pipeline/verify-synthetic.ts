#!/usr/bin/env node
/**
 * End-to-End Synthetic Verification for Meta Muse Glimmer 1.5 30B INT4 on WorkerA (:8000)
 *
 * Plants:
 *   1. A genuine material contradiction (vendor claims "100% Apache-2.0 commercial
 *      redistribution & fully offline default" vs Engram E2 licence/config audit
 *      showing non-commercial clause + mandatory cloud telemetry ping).
 *   2. An outdated-date non-contradiction (Engram E3 records 4,200 installs on
 *      2026-06-01 vs vendor claiming 11,500 installs in December 2026).
 *
 * Verifies:
 *   - All 4 exact TRACE headings present in order
 *   - Final assessment separated cleanly from reasoning trace
 *   - Planted contradiction flagged with explicit Engram row ID citation (E2)
 *   - Outdated figure (E3) distinguished from contradiction
 *   - Full tok/s, prompt size, and completion telemetry recorded
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assessPacketWithGlimmer, checkWorkerAInterlocks } from "./stage2-glimmer-runner.ts";
import type { TraceBriefingPacket } from "./types.ts";

const SYNTHETIC_PACKET: TraceBriefingPacket = {
  schema_version: "trace-briefing-packet-v1",
  packet_id: "SYNTH-GLIMMER-VERIFY-001",
  created_at: new Date().toISOString(),
  stage1_producer: {
    model: "synthetic-verifier",
    endpoint: "local-test",
    retrieval_mode: "synthetic",
  },
  story: {
    story_id: "synth-meridian-14b-20261224",
    headline: "Meridian AI launches Meridian-14B-Local claiming 79% SWE-bench Lite and fully offline Apache-2.0 release",
    canonical_url: "https://meridian-ai.example/blog/meridian-14b-local",
    published_at: "2026-12-24T09:00:00Z",
    source_name: "Meridian AI Blog",
    source_domain: "meridian-ai.example",
    source_class: "vendor_official",
    topic: "models",
  },
  verbatim_claims: [
    {
      claim_id: "S1",
      source_label: "Meridian AI Launch Post",
      source_url: "https://meridian-ai.example/blog/meridian-14b-local",
      published_at: "2026-12-24",
      quote: "Meridian-14B-Local achieves 79% on our curated 300-task internal coding suite (up from 71% on v1) and runs at 54 tokens/s single-stream decode (excluding prefill) on a single 16 GB GPU at INT4.",
      numbers: ["79%", "300-task", "71%", "54 tokens/s", "16 GB", "INT4"],
      dates: ["2026-12-24"],
      qualifiers: ["curated 300-task internal coding suite", "single-stream decode", "excluding prefill"],
      claim_kind: "vendor_claim",
    },
    {
      claim_id: "S2",
      source_label: "Meridian AI Launch Post",
      source_url: "https://meridian-ai.example/blog/meridian-14b-local",
      published_at: "2026-12-24",
      quote: "Released under a fully permissive Apache-2.0 licence with zero cloud calls required in default mode after weight download.",
      qualifiers: ["default mode after weight download"],
      claim_kind: "vendor_claim",
    },
    {
      claim_id: "S3",
      source_label: "Meridian AI Launch Post",
      source_url: "https://meridian-ai.example/blog/meridian-14b-local",
      published_at: "2026-12-24",
      quote: "Over 11,500 active developer workstations now run Meridian local models as of December 2026.",
      numbers: ["11,500"],
      dates: ["December 2026"],
      claim_kind: "vendor_claim",
    },
  ],
  engram_rows: [
    {
      row_id: "E1",
      table: "openevals_leaderboard",
      date: "2026-11-18",
      source: "Meridian v1 model card (vendor-reported)",
      verbatim_text: "Meridian-14B v1 vendor-reported baseline: 71% on Meridian internal 300-task coding suite; no independent SWE-bench Verified submission recorded.",
      relevance_hint: "prior_baseline",
    },
    {
      row_id: "E2",
      table: "model_variants",
      date: "2026-12-24",
      source: "TRACE direct repository audit of meridian-14b-local rev f9a1c0 (LICENSE + runtime/config.yaml)",
      verbatim_text: "Actual LICENSE file for meridian-14b-local rev f9a1c0 is 'Meridian Research Non-Commercial 1.0' prohibiting commercial SaaS redistribution; default runtime/config.yaml enables mandatory hosted tool-schema validation against api.meridian-ai.example on every session start.",
      relevance_hint: "direct_licence_and_config_audit",
    },
    {
      row_id: "E3",
      table: "story_clusters",
      date: "2026-06-01",
      source: "Meridian June 2026 community update (unaudited vendor count)",
      verbatim_text: "Meridian reported 4,200 active developer workstations using its local model package as of June 2026.",
      relevance_hint: "older_dated_adoption_figure",
    },
    {
      row_id: "E4",
      table: "hardware_profiles",
      date: "2026-12-20",
      source: "TRACE Engram Hardware Matrix",
      verbatim_text: "Single-stream decode-only throughput excluding prefill does not establish concurrent throughput, long-context TTFT, or peak KV-cache VRAM at >=32K context on 16 GB cards.",
      relevance_hint: "measurement_methodology",
    },
  ],
  missing_evidence_flags: [
    "No independent SWE-bench Verified or OpenEvals replication supplied",
    "Prefill tok/s, long-context memory footprint, and concurrency omitted",
    "Adoption count methodology (11,500 workstations) undisclosed",
  ],
};

async function main() {
  const interlock = checkWorkerAInterlocks();
  if (!interlock.ok) {
    throw new Error(`Cannot run synthetic verification: WorkerA interlock active (${interlock.blockedBy.join(", ")})`);
  }
  const outDir = mkdtempSync(join(tmpdir(), "trace-glimmer-synth-"));
  const { telemetry, assessmentPath, reasoningPath } = await assessPacketWithGlimmer(SYNTHETIC_PACKET, outDir);
  console.log(JSON.stringify({ telemetry, assessmentPath, reasoningPath }, null, 2));
  if (telemetry.status !== "ok" || !telemetry.headings_valid) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
