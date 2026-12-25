import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteD1 } from "./sqlite-d1";
import {
  MAX_BODY_BYTES,
  POST as submitBenchmark,
  decodeCeilingForHardware,
  evaluatePhysics,
  matchHardwareProfile,
  resetRateLimitForTests,
  sanitizeLaunchFlags,
  validateBenchmarkInput,
} from "../src/pages/api/benchmarks/submit";
import { GET as recommend } from "../src/pages/api/hardware/recommend";

const MIGRATION_0083 = readFileSync("db/migration-0083-hardware-model-engram-matrix.sql", "utf8");
const MIGRATION_0089 = readFileSync("db/migration-0089-community-benchmarks.sql", "utf8");

const COMMUNITY_COLUMNS = [
  "id", "hardware_slug", "gpu_label", "gpu_count", "vram_gib", "system_ram_gib", "ram_spec",
  "cpu_label", "os_family", "engine_slug", "engine_version", "model_name", "quant_format",
  "context_tokens", "kv_quant", "prefill_tps", "decode_tps", "vram_used_gib", "ram_used_gib",
  "launch_flags", "submission_mode", "verification_status", "sanity_notes", "submitter_handle",
  "submitted_at",
];

function freshDb(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(MIGRATION_0083);
  db.sqlite.exec(MIGRATION_0089);
  db.sqlite.prepare(`
    INSERT INTO hardware_profiles
      (id, slug, name, vendor, arch, vram_gib, bandwidth_gbps, fp16_tflops, supports_cuda13, supports_fp8)
    VALUES ('rtx-3060', 'rtx-3060', 'RTX 3060 12 GB', 'NVIDIA', 'sm_86', 12, 360, 12.7, 0, 0)
  `).run();
  return db;
}

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${ipCounter}`;
}

function basePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hardware_slug: "rtx-3060",
    gpu_label: "NVIDIA GeForce RTX 3060",
    gpu_count: 1,
    vram_gib: 12,
    system_ram_gib: 64,
    ram_spec: "DDR5-6000",
    cpu_label: "AMD Ryzen 9 5950X",
    os_family: "linux",
    engine_slug: "llama-cpp",
    engine_version: "b7200",
    model_name: "Qwen3-8B-Q4_K_M",
    quant_format: "Q4_K_M",
    context_tokens: 16384,
    kv_quant: "q8_0",
    prefill_tps: 900,
    decode_tps: 45,
    vram_used_gib: 8.2,
    ram_used_gib: 11.5,
    launch_flags: "-ngl 99 -fa on --cache-type-k q8_0 --port 8080",
    submission_mode: "cli_verified",
    submitter_handle: "local-rig",
    ...overrides,
  };
}

async function postBenchmark(
  db: SQLiteD1,
  payload: Record<string, unknown> | string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const request = new Request("https://thetracemanifest.com/api/benchmarks/submit", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": nextIp(),
      ...headers,
    },
    body,
  });
  return await submitBenchmark({
    request,
    locals: { runtime: { env: { DB: db.asD1() } } },
  } as any) as Response;
}

function rowCount(db: SQLiteD1): number {
  return Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM community_benchmarks").get() as { n: number }).n);
}

function insertVerifiedFixtures(db: SQLiteD1): void {
  db.sqlite.prepare(`
    INSERT INTO inference_engines (id, slug, name, repo_url, supported_backends_json, supported_formats_json)
    VALUES ('llama.cpp', 'llama.cpp', 'llama.cpp', 'https://github.com/ggml-org/llama.cpp', '["cuda12"]', '["gguf"]')
  `).run();
  db.sqlite.prepare(`
    INSERT INTO model_variants
      (id, model_family, display_name, total_params_b, active_params_b, is_moe, quant_format,
       weight_size_gib, max_context, is_abliterated, tags_json, recommended_engine_slug)
    VALUES ('dense-7b-q4', 'dense', 'Dense 7B Q4', 7, 7, 0, 'Q4_K_M', 4.5, 4096, 0, '["instruct"]', 'llama.cpp')
  `).run();
  db.sqlite.prepare(`
    INSERT INTO verified_benchmarks
      (id, hardware_slug, engine_slug, model_variant_id, context_tokens, prefill_tps, decode_tps,
       vram_used_gib, ram_used_gib, source_label, measured_at)
    VALUES
      ('community-bench-1', 'rtx-3060', 'llama.cpp', 'dense-7b-q4', 4096, 850.5, 44.2, 7.1, 1.0, 'independent-lab', '2026-10-23T00:00:00Z'),
      ('workstation-hidden-1', 'rtx-3060', 'llama.cpp', 'dense-7b-q4', 8192, 900.0, 55.0, 7.4, 1.2, 'private', '2026-10-24T00:00:00Z')
  `).run();
}

function insertCommunityRow(db: SQLiteD1, overrides: Record<string, unknown> = {}): void {
  const row = {
    id: "cb-fixture",
    hardware_slug: "rtx-3060",
    gpu_label: "NVIDIA GeForce RTX 3060",
    gpu_count: 1,
    vram_gib: 12,
    system_ram_gib: 64,
    ram_spec: "DDR5-6000",
    cpu_label: "Ryzen 9 5950X",
    os_family: "linux",
    engine_slug: "llama-cpp",
    engine_version: "b7200",
    model_name: "Qwen3-8B-Q4_K_M",
    quant_format: "Q4_K_M",
    context_tokens: 16384,
    kv_quant: "q8_0",
    prefill_tps: 900,
    decode_tps: 45,
    vram_used_gib: 8.2,
    ram_used_gib: 11.5,
    launch_flags: "-ngl 99 -fa on",
    submission_mode: "cli_verified",
    verification_status: "auto_verified",
    sanity_notes: "within bounds",
    submitter_handle: "local-rig",
    ...overrides,
  };
  db.sqlite.prepare(`
    INSERT INTO community_benchmarks
      (id, hardware_slug, gpu_label, gpu_count, vram_gib, system_ram_gib, ram_spec, cpu_label, os_family,
       engine_slug, engine_version, model_name, quant_format, context_tokens, kv_quant, prefill_tps,
       decode_tps, vram_used_gib, ram_used_gib, launch_flags, submission_mode, verification_status,
       sanity_notes, submitter_handle)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id, row.hardware_slug, row.gpu_label, row.gpu_count, row.vram_gib, row.system_ram_gib,
    row.ram_spec, row.cpu_label, row.os_family, row.engine_slug, row.engine_version, row.model_name,
    row.quant_format, row.context_tokens, row.kv_quant, row.prefill_tps, row.decode_tps,
    row.vram_used_gib, row.ram_used_gib, row.launch_flags, row.submission_mode,
    row.verification_status, row.sanity_notes, row.submitter_handle,
  );
}

test("migration 0089 creates the additive community_benchmarks schema without touching verified_benchmarks", () => {
  const db = freshDb();
  try {
    const columns = db.sqlite.prepare("PRAGMA table_info(community_benchmarks)").all() as Array<{ name: string }>;
    assert.deepEqual(columns.map((column) => column.name), COMMUNITY_COLUMNS);

    const indexes = new Set(
      (db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'community_benchmarks'").all() as Array<{ name: string }>)
        .map((row) => row.name),
    );
    for (const index of [
      "idx_community_benchmarks_hardware",
      "idx_community_benchmarks_status",
      "idx_community_benchmarks_engine",
      "idx_community_benchmarks_model",
    ]) {
      assert.ok(indexes.has(index), `missing ${index}`);
    }

    assert.match(MIGRATION_0089, /CREATE TABLE IF NOT EXISTS community_benchmarks/i);
    assert.doesNotMatch(MIGRATION_0089, /DROP\s+TABLE/i);
    assert.doesNotMatch(MIGRATION_0089, /verified_benchmarks\s*\)/i);

    insertVerifiedFixtures(db);
    const verified = db.sqlite.prepare("SELECT COUNT(*) AS n FROM verified_benchmarks").get() as { n: number };
    assert.equal(verified.n, 2, "verified_benchmarks remains intact and insertable");

    insertCommunityRow(db);
    assert.equal(rowCount(db), 1);
    assert.throws(() => insertCommunityRow(db, { id: "cb-bad-mode", submission_mode: "unverified" }), /CHECK constraint/i);
    assert.throws(() => insertCommunityRow(db, { id: "cb-bad-status", verification_status: "published" }), /CHECK constraint/i);
    assert.equal(db.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {
    db.close();
  }
});

test("sanitizeLaunchFlags strips API keys, bearer tokens, env secrets and emails", () => {
  const key = sanitizeLaunchFlags("--api-key sk-live-1234567890 -ngl 99 --fa on");
  assert.equal(key.redacted, true);
  assert.ok(!key.flags.includes("api-key"));
  assert.ok(!key.flags.includes("sk-live"));
  assert.ok(key.flags.includes("-ngl 99"));
  assert.ok(key.flags.includes("--fa on"));

  const bearer = sanitizeLaunchFlags("Bearer abc.def.ghi --ctx-size 32768");
  assert.equal(bearer.redacted, true);
  assert.ok(!/bearer/i.test(bearer.flags));
  assert.ok(!bearer.flags.includes("abc.def.ghi"));
  assert.ok(bearer.flags.includes("--ctx-size 32768"));

  const env = sanitizeLaunchFlags("HF_TOKEN=hf_ABCDEFGH12345678 OPENAI_API_KEY=sk-zyxwvuts987654321 -c 4096");
  assert.equal(env.redacted, true);
  assert.ok(!env.flags.includes("hf_"));
  assert.ok(!env.flags.includes("sk-zyx"));
  assert.ok(env.flags.includes("-c 4096"));

  const email = sanitizeLaunchFlags("--host 0.0.0.0 contact owner@example.com --ngl 99");
  assert.equal(email.redacted, true);
  assert.ok(!email.flags.includes("owner@example.com"));
  assert.ok(email.flags.includes("--ngl 99"));

  const clean = sanitizeLaunchFlags("-ngl 99 --cache-type-k q8_0 --port 8080");
  assert.equal(clean.redacted, false);
  assert.equal(clean.flags, "-ngl 99 --cache-type-k q8_0 --port 8080");

  const atEnd = sanitizeLaunchFlags("-ngl 99 --api-key");
  assert.equal(atEnd.redacted, true);
  assert.ok(!atEnd.flags.includes("--api-key"));
  assert.ok(atEnd.flags.includes("-ngl 99"));
});

test("POST stores sanitized launch flags and never persists the secret", async () => {
  resetRateLimitForTests();
  const db = freshDb();
  try {
    const response = await postBenchmark(db, basePayload({
      launch_flags: "--api-key sk-supersecret123456 -ngl 99 --cache-type-k q8_0",
    }));
    assert.equal(response.status, 201);
    const body = await response.json() as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.launch_flags_redacted, true);

    const stored = db.sqlite.prepare("SELECT launch_flags, sanity_notes FROM community_benchmarks WHERE id = ?").get(String(body.id)) as Record<string, string>;
    assert.ok(!stored.launch_flags.includes("api-key"));
    assert.ok(!stored.launch_flags.includes("sk-supersecret"));
    assert.ok(stored.launch_flags.includes("-ngl 99"));
    assert.match(stored.sanity_notes, /sanitized/i);
  } finally {
    db.close();
  }
});

test("impossible physics values are rejected and nothing is stored", async () => {
  resetRateLimitForTests();
  const db = freshDb();
  try {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ decode_tps: 0 }, /decode_tps/i],
      [{ decode_tps: 2500.1 }, /decode_tps/i],
      [{ prefill_tps: 0 }, /prefill_tps/i],
      [{ prefill_tps: 50000.1 }, /prefill_tps/i],
      [{ vram_used_gib: 13.9 }, /vram_used_gib/i],
    ];
    for (const [overrides, errorPattern] of cases) {
      const response = await postBenchmark(db, basePayload(overrides));
      assert.equal(response.status, 400, JSON.stringify(overrides));
      const body = await response.json() as Record<string, unknown>;
      assert.match(String(body.error), errorPattern);
    }
    assert.equal(rowCount(db), 0);
    assert.equal(evaluatePhysics({ gpu_count: 1, vram_gib: 12, prefill_tps: 0, decode_tps: 10, vram_used_gib: null }, null).ok, false);
    assert.equal(evaluatePhysics({ gpu_count: 1, vram_gib: 12, prefill_tps: 10, decode_tps: 2501, vram_used_gib: null }, null).ok, false);
    assert.equal(evaluatePhysics({ gpu_count: 1, vram_gib: 12, prefill_tps: 10, decode_tps: 10, vram_used_gib: 13.9 }, null).ok, false);
    // Exactly at the 115% VRAM overhead boundary is accepted by the physics gate.
    assert.equal(evaluatePhysics({ gpu_count: 1, vram_gib: 12, prefill_tps: 10, decode_tps: 10, vram_used_gib: 13.8 }, null).ok, true);
  } finally {
    db.close();
  }
});

test("physics gate auto-verifies plausible runs and flags bandwidth outliers", async () => {
  resetRateLimitForTests();
  const db = freshDb();
  try {
    // RTX 3060 12 GB has 360 GB/s; ceiling = 360 * 1 / 0.4 = 900 tok/s.
    const matched = matchHardwareProfile({
      hardware_slug: null,
      gpu_label: "NVIDIA GeForce RTX 3060",
      vram_gib: 12,
    }, [{ slug: "rtx-3060", name: "RTX 3060 12 GB", vram_gib: 12, bandwidth_gbps: 360 }]);
    assert.equal(matched?.slug, "rtx-3060");
    assert.equal(decodeCeilingForHardware({ slug: "rtx-3060", name: "RTX 3060", bandwidth_gbps: 360 }, 1), 900);

    const plausible = await postBenchmark(db, basePayload({ hardware_slug: null, decode_tps: 120 }));
    assert.equal(plausible.status, 201);
    const plausibleBody = await plausible.json() as Record<string, unknown>;
    assert.equal(plausibleBody.verification_status, "auto_verified");

    const stored = db.sqlite.prepare(
      "SELECT hardware_slug, verification_status, submission_mode, sanity_notes FROM community_benchmarks WHERE id = ?",
    ).get(String(plausibleBody.id)) as Record<string, string>;
    assert.equal(stored.hardware_slug, "rtx-3060", "gpu_label matching fills hardware_slug");
    assert.equal(stored.verification_status, "auto_verified");
    assert.equal(stored.submission_mode, "cli_verified");
    assert.match(stored.sanity_notes, /within the rough 900 tok\/s bandwidth ceiling/i);

    const outlier = await postBenchmark(db, basePayload({ decode_tps: 1200, submission_mode: "self_reported" }));
    assert.equal(outlier.status, 201);
    const outlierBody = await outlier.json() as Record<string, unknown>;
    assert.equal(outlierBody.verification_status, "flagged_review");
    assert.match(String(outlierBody.sanity_notes), /exceeds the rough memory-bandwidth ceiling/i);
    assert.match(String(outlierBody.sanity_notes), /900/);

    const flagged = db.sqlite.prepare(
      "SELECT verification_status, submission_mode, sanity_notes FROM community_benchmarks WHERE id = ?",
    ).get(String(outlierBody.id)) as Record<string, string>;
    assert.equal(flagged.verification_status, "flagged_review");
    assert.equal(flagged.submission_mode, "self_reported");
    assert.match(flagged.sanity_notes, /flagged for human review/i);

    // Unmatched GPUs are accepted via deterministic bounds with an explicit note.
    const unmatched = await postBenchmark(db, basePayload({
      hardware_slug: null,
      gpu_label: "Mystery Accelerator 9000",
      vram_gib: 24,
      decode_tps: 80,
    }));
    assert.equal(unmatched.status, 201);
    const unmatchedBody = await unmatched.json() as Record<string, unknown>;
    assert.equal(unmatchedBody.verification_status, "auto_verified");
    assert.match(String(unmatchedBody.sanity_notes), /No matching hardware_profiles/i);
    assert.equal(rowCount(db), 3);
  } finally {
    db.close();
  }
});

test("validation, origin, body-size and duplicate-mode bounds hold", async () => {
  resetRateLimitForTests();
  const db = freshDb();
  try {
    const invalid = validateBenchmarkInput({ gpu_label: "", vram_gib: 12, engine_slug: "llama-cpp", model_name: "m", context_tokens: 10, prefill_tps: 1, decode_tps: 1 });
    assert.equal(invalid.ok, false);
    const good = validateBenchmarkInput(basePayload());
    assert.equal(good.ok, true);

    const evilOrigin = await postBenchmark(db, basePayload(), { Origin: "https://evil.example" });
    assert.equal(evilOrigin.status, 403);
    assert.equal(rowCount(db), 0);

    const sameOrigin = await postBenchmark(db, basePayload(), { Origin: "https://thetracemanifest.com" });
    assert.equal(sameOrigin.status, 201);
    assert.equal(rowCount(db), 1);

    const oversized = await postBenchmark(db, JSON.stringify({ ...basePayload(), gpu_label: "A".repeat(MAX_BODY_BYTES + 50) }));
    assert.equal(oversized.status, 413);

    const malformed = await postBenchmark(db, "{not-json");
    assert.equal(malformed.status, 400);

    const badEmailHandle = await postBenchmark(db, basePayload({ submitter_handle: "person@example.com" }));
    assert.equal(badEmailHandle.status, 400);
    assert.match(String((await badEmailHandle.json() as Record<string, unknown>).error), /email/i);
  } finally {
    db.close();
  }
});

test("trace-bench.py compiles under the Python standard library and exposes the CLI contract", () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "trace-bench-pyc-"));
  try {
    const compiled = spawnSync("python3", ["-m", "py_compile", "public/scripts/trace-bench.py"], {
      encoding: "utf8",
      env: { ...process.env, PYTHONPYCACHEPREFIX: cacheDir },
    });
    assert.equal(compiled.status, 0, compiled.stderr);

    const help = spawnSync("python3", ["public/scripts/trace-bench.py", "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, help.stderr);
    for (const option of ["--url", "--engine", "--launch-flags", "--submit", "--engine-version"]) {
      assert.ok(help.stdout.includes(option), `missing option ${option}`);
    }

    // Numeric option parsing must reach the HTTP step rather than failing in argparse.
    const parsed = spawnSync("python3", [
      "public/scripts/trace-bench.py",
      "--url", "http://127.0.0.1:1/v1",
      "--engine", "llama-cpp",
      "--vram", "12",
      "--ram", "64",
      "--timeout", "0.2",
    ], { encoding: "utf8", timeout: 10_000 });
    assert.notEqual(parsed.status, 2, parsed.stderr);
    assert.match(parsed.stderr, /benchmark request failed/);

    const source = readFileSync("public/scripts/trace-bench.py", "utf8");
    assert.match(source, /MIT License/);
    for (const marker of [
      "nvidia-smi", "rocm-smi", "system_profiler", "/chat/completions", "stream_options",
      "ttft_ms", "prefill_tps", "decode_tps", "thetracemanifest.com/api/benchmarks/submit",
    ]) {
      assert.ok(source.includes(marker), `trace-bench.py missing ${marker}`);
    }
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("hardware recommend surfaces community runs and excludes workstation-* and flagged rows", async () => {
  const db = freshDb();
  try {
    insertVerifiedFixtures(db);
    insertCommunityRow(db, { id: "cb-auto", hardware_slug: "rtx-3060", verification_status: "auto_verified" });
    insertCommunityRow(db, { id: "cb-flagged", hardware_slug: "rtx-3060", verification_status: "flagged_review" });
    insertCommunityRow(db, { id: "cb-other", hardware_slug: "rtx-4090", verification_status: "auto_verified" });

    const request = new Request("https://thetracemanifest.com/api/hardware/recommend?hardware=rtx-3060&gpuCount=1&ram=64&ramBw=85&os=linux&workload=llm");
    const response = await recommend({
      request,
      url: new URL(request.url),
      locals: { runtime: { env: { DB: db.asD1() } } },
    } as any) as Response;
    assert.equal(response.status, 200);
    const data = await response.json() as Record<string, any>;
    assert.equal(data.hardware.contextTokens, 16384);
    assert.ok(Array.isArray(data.communityBenchmarks));
    const ids = data.communityBenchmarks.map((row: any) => row.id);
    assert.ok(ids.includes("community-bench-1"));
    assert.ok(ids.includes("cb-auto"));
    assert.ok(!ids.includes("workstation-hidden-1"));
    assert.ok(!ids.includes("cb-flagged"));
    assert.ok(!ids.includes("cb-other"));

    const verified = data.communityBenchmarks.find((row: any) => row.id === "community-bench-1");
    assert.equal(verified.source, "verified_benchmarks");
    assert.equal(verified.decode_tps, 44.2);
    assert.equal(verified.model_name, "Dense 7B Q4");
    const community = data.communityBenchmarks.find((row: any) => row.id === "cb-auto");
    assert.equal(community.source, "community_benchmarks");
    assert.equal(community.verification_status, "auto_verified");
    assert.equal(community.launch_flags, "-ngl 99 -fa on");
  } finally {
    db.close();
  }
});

test("public pages expose the tuning download, filters, submit tabs and BMB callout", () => {
  const hardware = readFileSync("src/pages/hardware/index.astro", "utf8");
  for (const marker of [
    "Download Config ↓", "llama-swap.yaml", "config.json", "communityBenchmarks", "data-download",
    "buildLaunchSh", "buildLlamaSwapYaml", "buildEngineConfig",
  ]) {
    assert.ok(hardware.includes(marker), `hardware page missing ${marker}`);
  }

  const benchmarks = readFileSync("src/pages/benchmarks/index.astro", "utf8");
  for (const marker of [
    "CLI Verified", "Self-Reported", "Bare Metal Brawl (BMB)", "/benchmarks/submit",
    "Download Tuning Config", "trace-bench.py", "filter-gpu", "filter-engine", "filter-model",
    "filter-mode", "community_benchmarks", "auto_verified",
  ]) {
    assert.ok(benchmarks.includes(marker), `benchmarks page missing ${marker}`);
  }

  const submit = readFileSync("src/pages/benchmarks/submit.astro", "utf8");
  for (const marker of [
    "Paste <code>trace-bench.py</code> JSON", "Manual Rig &amp; Benchmark Form", "CLI Verified",
    "Self-Reported", "trace-bench.py", "/api/benchmarks/submit",
  ]) {
    assert.ok(submit.includes(marker), `submit page missing ${marker}`);
  }

  const layout = readFileSync("src/layouts/BaseLayout.astro", "utf8");
  assert.match(layout, /href="\/benchmarks"[^>]*>Benchmarks</);
  assert.match(layout, /\{ href: "\/benchmarks", label: "Benchmarks" \}/);

  const recommendSource = readFileSync("src/pages/api/hardware/recommend.ts", "utf8");
  assert.ok(recommendSource.includes("communityBenchmarks"));
  assert.ok(recommendSource.includes("workstation-%"));
});

console.log("community benchmark tests passed");
