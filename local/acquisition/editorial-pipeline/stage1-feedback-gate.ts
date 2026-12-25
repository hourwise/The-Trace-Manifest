#!/usr/bin/env node
/**
 * Stage 1 Feedback Verification Gate — WorkerB (:8082, Qwen 3.8 Flash Next via Strata)
 *
 * Independently audits `engram-feedback-queue/*.json` proposals emitted by
 * WorkerA (Stage 2 Muse Glimmer). Prevents circular/hallucinated claims from
 * entering Engram:
 *   - Rejects unsupported, co-sourced, or contradictory proposals -> `rejected/`
 *   - Admits verified proposals -> updates `engram-seed.json` + Production D1,
 *     moves to `admitted/`, and (if hop_count < 2) enqueues a follow-up update
 *     briefing packet in `stage1-queue/` with `hop_count = 2` (hard loop breaker).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { enqueueBriefingPacket, retrieveRecallFirstEngramRows } from "./stage1-engram-brief.ts";
import type { EngramFeedbackProposal, TraceBriefingPacket } from "./types.ts";

const ACQ_DIR = resolve(fileURLToPath(new URL("../", import.meta.url)));
const REPO_ROOT = resolve(ACQ_DIR, "../../");

const VERIFIER_SYSTEM_PROMPT = `You are TRACE's independent Stage 1 Engram Verification Gate (running on a separate model from Stage 2).
Your job is to sceptically verify whether a proposed Engram update discovered by Stage 2 should be ADMITTED or REJECTED.

Reject the proposal if:
1. It is based purely on vague marketing hype or lacks concrete verifiable specs/URLs.
2. It duplicates an existing Engram row with no new or corrected factual information.
3. It contradicts verified primary repository/hardware specs without stronger primary evidence.
4. It is a circular/self-referential restatement with no primary source.

Admit the proposal ONLY if it adds genuinely new, concrete, source-backed model, engine, or hardware knowledge (or corrects a clearly outdated/wrong field with a valid primary URL).

Return ONLY strict JSON:
{"verdict":"admit"|"reject","reason":"one concise sentence","confidence":"high"|"medium"|"low"}`;

function sqlStr(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  return `'${String(v).replaceAll("'", "''")}'`;
}

function sqlNum(v: unknown, fallback = 0): string {
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : String(fallback);
}

async function verifyProposalWithWorkerB(
  proposal: EngramFeedbackProposal,
  workerbUrl: string,
  workerbModel: string,
): Promise<{ verdict: "admit" | "reject"; reason: string; confidence: string }> {
  const existingRows = retrieveRecallFirstEngramRows(
    `${proposal.proposed_id} ${proposal.origin_headline} ${JSON.stringify(proposal.proposed_fields)}`,
    8,
  );
  // Basic deterministic pre-checks before calling WorkerB
  if (!proposal.source_url || !/^https?:\/\//i.test(proposal.source_url)) {
    return { verdict: "reject", reason: "Missing valid http(s) primary source URL.", confidence: "high" };
  }
  if (!proposal.proposed_id || proposal.proposed_id.length < 3) {
    return { verdict: "reject", reason: "Invalid or empty proposed_id.", confidence: "high" };
  }

  try {
    const res = await fetch(workerbUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: workerbModel,
        temperature: 0.1,
        max_tokens: 400,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: "system", content: VERIFIER_SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              proposal,
              existing_engram_rows: existingRows,
            }),
          },
        ],
      }),
    });
    if (res.ok) {
      const data: any = await res.json();
      const raw = String(data?.choices?.[0]?.message?.content ?? "").trim();
      const s = raw.indexOf("{");
      const e = raw.lastIndexOf("}");
      if (s >= 0 && e > s) {
        const parsed = JSON.parse(raw.slice(s, e + 1));
        const verdict = parsed.verdict === "admit" ? "admit" : "reject";
        return {
          verdict,
          reason: String(parsed.reason ?? "Evaluated by Stage 1 gate."),
          confidence: String(parsed.confidence ?? "medium"),
        };
      }
    }
  } catch (err) {
    return {
      verdict: "reject",
      reason: `WorkerB verifier unavailable: ${err instanceof Error ? err.message : String(err)}`,
      confidence: "low",
    };
  }
  return { verdict: "reject", reason: "Verifier returned non-JSON response; failing closed.", confidence: "low" };
}

/** Only what the proposal states; an absent list stays empty rather than being guessed. */
function statedList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim().slice(0, 40)).slice(0, 12) : [];
}

function applyProposalToEngram(proposal: EngramFeedbackProposal, db: string): boolean {
  const f = proposal.proposed_fields ?? {};
  const today = new Date().toISOString().slice(0, 10);
  const seedPath = join(ACQ_DIR, "engram-seed.json");
  const seed = JSON.parse(readFileSync(seedPath, "utf8"));
  let sql = "";

  if (proposal.target_table === "inference_engines") {
    const slug = String(f.slug ?? proposal.proposed_id).toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 64);
    const name = String(f.name ?? slug).slice(0, 100);
    const notes = String(f.notes ?? proposal.evidence_quote).slice(0, 400);
    const repoUrl = String(f.repo_url ?? proposal.source_url).slice(0, 240);
    const backends = statedList(f.supported_backends);
    const formats = statedList(f.supported_formats);
    // Add only: an existing curated record is never overwritten from a news story.
    sql = `INSERT OR IGNORE INTO inference_engines (id, slug, name, repo_url, supported_backends_json, supported_formats_json, notes, updated_at) VALUES (${sqlStr(slug)}, ${sqlStr(slug)}, ${sqlStr(name)}, ${sqlStr(repoUrl)}, ${sqlStr(JSON.stringify(backends))}, ${sqlStr(JSON.stringify(formats))}, ${sqlStr(notes)}, datetime('now'));`;
    if (!seed.inference_engines.some((e: any) => e.slug === slug)) {
      seed.inference_engines.push({ slug, name, repo_url: repoUrl, supported_backends: backends, supported_formats: formats, notes, updated_at: today });
    }
  } else if (proposal.target_table === "model_variants") {
    const id = String(f.id ?? proposal.proposed_id).toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 80);
    const display = String(f.display_name ?? f.name ?? id).slice(0, 120);
    const family = String(f.model_family ?? display.split(" ")[0] ?? "Open").slice(0, 60);
    const totalP = Number(f.total_params_b ?? 0);
    const activeP = Number(f.active_params_b ?? totalP);
    const weight = Number(f.weight_size_gib ?? 0);
    if (weight <= 0 || totalP <= 0) return false;
    const quant = String(f.quant_format ?? "").trim().slice(0, 24);
    if (!quant) return false; // a file size means nothing without its quantisation
    const ctx = Number(f.max_context ?? 0);
    const isMoe = activeP > 0 && activeP < totalP ? 1 : 0;
    const hfRepo = String(f.hf_repo ?? "").slice(0, 120);
    sql = `INSERT OR IGNORE INTO model_variants (id, model_family, display_name, total_params_b, active_params_b, is_moe, quant_format, weight_size_gib, max_context, is_abliterated, tags_json, recommended_engine_slug, hf_repo, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(family)}, ${sqlStr(display)}, ${sqlNum(totalP)}, ${sqlNum(activeP)}, ${isMoe}, ${sqlStr(quant)}, ${sqlNum(weight)}, ${sqlNum(ctx, 0)}, 0, '["discovered-verified"]', 'llama-cpp', ${sqlStr(hfRepo || null)}, datetime('now'));`;
    if (!seed.model_variants.some((m: any) => (m.id ?? m.slug) === id)) {
      seed.model_variants.push({ id, model_family: family, display_name: display, name: display, total_params_b: totalP, active_params_b: activeP, is_moe: isMoe, quant_format: quant, weight_size_gib: weight, max_context: ctx, recommended_engine_slug: "llama-cpp", hf_repo: hfRepo, updated_at: today });
    }
  } else {
    return false;
  }

  writeFileSync(seedPath, JSON.stringify(seed, null, 2) + "\n", "utf8");
  const dir = mkdtempSync(join(tmpdir(), "trace-engram-admit-"));
  try {
    const file = join(dir, "admit.sql");
    writeFileSync(file, sql + "\n", "utf8");
    execFileSync(
      "npx",
      ["wrangler", "d1", "execute", db, "--remote", "--yes", `--file=${file}`],
      { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
    );
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag: string, fallback: string) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const feedbackDir = getArg("--feedback-dir", "/mnt/trace-data/local-acquisition/engram-feedback-queue");
  const stage1QueueDir = getArg("--stage1-queue-dir", "/mnt/trace-data/local-acquisition/stage1-queue");
  const db = getArg("--db", "trace-manifest-db");
  const workerbUrl = process.env.TRACE_WORKERB_URL ?? "http://127.0.0.1:8082/v1/chat/completions";
  const workerbModel = process.env.TRACE_WORKERB_MODEL ?? "qwen3.8-flash-next-iq3_s";

  const admittedDir = join(feedbackDir, "admitted");
  const rejectedDir = join(feedbackDir, "rejected");
  mkdirSync(feedbackDir, { recursive: true });
  mkdirSync(admittedDir, { recursive: true });
  mkdirSync(rejectedDir, { recursive: true });

  const files = readdirSync(feedbackDir).filter((f) => f.endsWith(".json")).sort();
  if (files.length === 0) {
    console.log(JSON.stringify({ ok: true, checked: 0, admitted: 0, rejected: 0 }));
    return;
  }

  let admitted = 0;
  let rejected = 0;
  let updatesQueued = 0;

  for (const file of files) {
    const fullPath = join(feedbackDir, file);
    const proposal = JSON.parse(readFileSync(fullPath, "utf8")) as EngramFeedbackProposal;
    // Hard loop breaker: never re-process hop >= 2
    if ((proposal.hop_count ?? 1) >= 2) {
      renameSync(fullPath, join(rejectedDir, file));
      rejected += 1;
      continue;
    }

    const decision = await verifyProposalWithWorkerB(proposal, workerbUrl, workerbModel);
    if (decision.verdict === "admit" && applyProposalToEngram(proposal, db)) {
      admitted += 1;
      writeFileSync(
        join(admittedDir, file),
        JSON.stringify({ ...proposal, gate_decision: decision, admitted_at: new Date().toISOString() }, null, 2) + "\n",
        "utf8",
      );
      rmSync(fullPath, { force: true });

      // Queue follow-up update packet (hop_count = 2 -> hard cap, cannot loop again)
      if (proposal.origin_story_db_id) {
        const updatePacket: TraceBriefingPacket = {
          schema_version: "trace-briefing-packet-v1",
          packet_id: `upd-${proposal.origin_story_db_id}-${Date.now()}`,
          created_at: new Date().toISOString(),
          hop_count: 2,
          update_of_story_id: proposal.origin_story_db_id,
          stage1_producer: { model: workerbModel, endpoint: workerbUrl, retrieval_mode: "recall_first" },
          story: {
            story_id: `update-${proposal.origin_story_db_id}`,
            headline: proposal.origin_headline,
            canonical_url: proposal.origin_url,
            published_at: new Date().toISOString(),
            source_name: "TRACE Verified Engram Update",
            source_class: "primary_technical",
            topic: "models",
          },
          verbatim_claims: [
            {
              claim_id: "S1",
              source_label: "Newly verified Engram discovery",
              source_url: proposal.source_url,
              quote: proposal.evidence_quote,
              claim_kind: "primary_artifact",
            },
          ],
          engram_rows: retrieveRecallFirstEngramRows(`${proposal.proposed_id} ${proposal.origin_headline}`, 10),
          missing_evidence_flags: [],
        };
        enqueueBriefingPacket(stage1QueueDir, updatePacket);
        updatesQueued += 1;
      }
    } else {
      rejected += 1;
      writeFileSync(
        join(rejectedDir, file),
        JSON.stringify({ ...proposal, gate_decision: decision, rejected_at: new Date().toISOString() }, null, 2) + "\n",
        "utf8",
      );
      rmSync(fullPath, { force: true });
    }
  }

  console.log(JSON.stringify({ ok: true, checked: files.length, admitted, rejected, updatesQueued }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
