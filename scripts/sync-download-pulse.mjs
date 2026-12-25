#!/usr/bin/env node
/**
 * TRACE Download Pulse sync (zero-cost public telemetry).
 *
 * Fetches:
 *   - Hugging Face top downloaded models (30-day downloads)
 *   - Hugging Face top downloaded GGUF models
 *   - Hugging Face top trending GGUF models (to flag untracked model_variants)
 *   - GitHub stars for tracked local-AI engines / runtimes
 *
 * Updates `download_pulse_snapshots` only when --apply --db <name> is passed;
 * otherwise runs in dry-run mode and reports what would be written.
 *
 * Usage:
 *   node scripts/sync-download-pulse.mjs [--apply --db trace-manifest-db]
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
export const PULSE_USER_AGENT = "TRACE-Download-Pulse/1.0 (+https://thetracemanifest.com)";

export const GITHUB_ENGINES = Object.freeze([
  { repo: "ggml-org/llama.cpp", name: "llama.cpp", category: "engine" },
  { repo: "ollama/ollama", name: "Ollama", category: "engine" },
  { repo: "vllm-project/vllm", name: "vLLM", category: "engine" },
  { repo: "comfyanonymous/ComfyUI", name: "ComfyUI", category: "creative" },
  { repo: "sgl-project/sglang", name: "SGLang", category: "engine" },
  { repo: "ikawrakow/ik_llama.cpp", name: "ik_llama.cpp", category: "engine" },
  { repo: "ml-explore/mlx-lm", name: "Apple MLX-LM", category: "engine" },
  { repo: "Niko1221/Strata", name: "Strata", category: "experimental" },
  { repo: "mw00/project-maya", name: "Project Maya", category: "experimental" },
]);

export function classifyHfModel(id, tags = []) {
  const lower = `${id} ${Array.isArray(tags) ? tags.join(" ") : ""}`.toLowerCase();
  if (lower.includes("gguf")) return "llm_gguf";
  if (/embed|bge|minilm|rerank|marco|e5|nomic/.test(lower)) return "embedding";
  if (/whisper|kokoro|tts|audio|speech|parakeet/.test(lower)) return "audio";
  if (/flux|sdxl|stable-diffusion|wan|hunyuan|video|image/.test(lower)) return "media";
  if (/qwen|llama|gemma|deepseek|mistral|kimi|phi|minimax|glm/.test(lower)) return "llm_weights";
  return "other";
}

function sqlVal(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  return `'${String(v).replaceAll("'", "''")}'`;
}

export function buildPulseRows({ hfAll = [], hfGguf = [], github = [], snapshotDate }) {
  const rows = [];
  const date = snapshotDate ?? new Date().toISOString().slice(0, 10);
  const pushHf = (list, source, defaultCategory, label) => {
    if (!Array.isArray(list)) return;
    list.slice(0, 10).forEach((model, index) => {
      const itemId = String(model?.id ?? model?.modelId ?? "").trim();
      if (!itemId) return;
      const displayName = itemId.includes("/") ? itemId.split("/").slice(1).join("/") : itemId;
      const downloads = Number(model?.downloads ?? 0);
      rows.push({
        id: `pulse:${date}:${source}:${index + 1}`,
        snapshot_date: date,
        source,
        rank: index + 1,
        item_id: itemId,
        display_name: displayName,
        category: defaultCategory ?? classifyHfModel(itemId, model?.tags),
        metric_label: "downloads_30d",
        metric_value: Number.isFinite(downloads) ? downloads : 0,
        delta_7d: null,
        url: `https://huggingface.co/${itemId}`,
        notes: `Hugging Face public ${label} (${itemId})`,
      });
    });
  };
  pushHf(hfAll, "huggingface_all", null, "30-day downloads");
  pushHf(hfGguf, "huggingface_gguf", "llm_gguf", "GGUF 30-day downloads");

  const sortedGithub = (Array.isArray(github) ? github : [])
    .filter((entry) => entry && entry.repo && Number.isFinite(Number(entry.stars)))
    .slice()
    .sort((a, b) => Number(b.stars) - Number(a.stars));
  sortedGithub.forEach((entry, index) => {
    const stars = Number(entry.stars);
    rows.push({
      id: `pulse:${date}:github_engines:${index + 1}`,
      snapshot_date: date,
      source: "github_engines",
      rank: index + 1,
      item_id: entry.repo,
      display_name: entry.name ?? entry.repo.split("/").pop(),
      category: entry.category ?? "engine",
      metric_label: "stars",
      metric_value: stars,
      delta_7d: null,
      url: `https://github.com/${entry.repo}`,
      notes: `${stars.toLocaleString("en-GB")} GitHub stars${entry.latestTag ? ` · latest ${entry.latestTag}` : ""}`,
    });
  });
  return rows;
}

export function buildPulseSql(rows) {
  const cols = ["id", "snapshot_date", "source", "rank", "item_id", "display_name", "category", "metric_label", "metric_value", "delta_7d", "url", "notes"];
  return (rows ?? []).map((row) => {
    const vals = cols.map((col) => sqlVal(row[col]));
    const updates = cols.filter((col) => col !== "id").map((col) => `${col} = excluded.${col}`);
    return `INSERT INTO download_pulse_snapshots (${cols.join(", ")}) VALUES (${vals.join(", ")}) ON CONFLICT(id) DO UPDATE SET ${updates.join(", ")};`;
  });
}

function normalizeKey(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function flagUntrackedGguf(ggufModels = [], trackedVariants = []) {
  const trackedKeys = [];
  for (const variant of trackedVariants ?? []) {
    for (const value of [variant.hf_repo, variant.display_name, variant.model_family, variant.id]) {
      const key = normalizeKey(value);
      if (key.length >= 4) trackedKeys.push(key);
    }
  }
  const untracked = [];
  for (const item of (ggufModels ?? []).slice(0, 10)) {
    const itemId = String(item?.id ?? item?.modelId ?? item?.item_id ?? "").trim();
    if (!itemId) continue;
    const itemKey = normalizeKey(itemId);
    const shortKey = normalizeKey(itemId.split("/").pop() ?? itemId);
    const tracked = trackedKeys.some((key) => key && (itemKey.includes(key) || key.includes(itemKey) || shortKey.includes(key) || key.includes(shortKey)));
    if (!tracked) {
      untracked.push({
        item_id: itemId,
        display_name: itemId.includes("/") ? itemId.split("/").slice(1).join("/") : itemId,
        downloads: Number(item?.downloads ?? 0),
        url: `https://huggingface.co/${itemId}`,
        reason: "Top-10 trending GGUF not yet in model_variants",
      });
    }
  }
  return untracked;
}

async function fetchJson(url, { timeoutMs = 6000, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": PULSE_USER_AGENT, ...headers },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseWranglerJson(stdout) {
  const text = String(stdout ?? "");
  const start = text.indexOf("[");
  if (start < 0) return [];
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return [];
  }
}

function loadTrackedVariantsFromD1(dbName) {
  const out = execFileSync(
    "npx",
    [
      "wrangler", "d1", "execute", dbName, "--remote", "--json", "--command",
      "SELECT id, model_family, display_name, hf_repo FROM model_variants WHERE quant_format != 'candidate'",
    ],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  const parsed = parseWranglerJson(out);
  if (Array.isArray(parsed) && parsed.length > 0) {
    return parsed[0]?.results ?? parsed.flatMap((chunk) => chunk?.results ?? []);
  }
  return [];
}

export function parseArgs(argv = process.argv.slice(2)) {
  const args = { apply: false, dryRun: true, db: "trace-manifest-db", help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") {
      args.apply = true;
      args.dryRun = false;
    } else if (arg === "--dry-run") {
      args.apply = false;
      args.dryRun = true;
    } else if (arg === "--db") {
      args.db = String(argv[++i] ?? "");
      if (!args.db) throw new Error("--db requires a database name");
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return args;
}

function usage() {
  return [
    "Usage: node scripts/sync-download-pulse.mjs [--apply --db <name>]",
    "  --apply --db NAME  Execute generated SQL against remote D1 (otherwise dry-run)",
    "  --dry-run          Preview counts without writing SQL or touching D1",
  ].join("\n");
}

async function main() {
  let args;
  try {
    args = parseArgs();
  } catch (err) {
    console.error(`sync-download-pulse: ${err instanceof Error ? err.message : String(err)}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log(usage());
    return;
  }

  const today = new Date().toISOString().slice(0, 10);
  const warnings = [];
  const fetchList = async (url, label) => {
    try {
      const data = await fetchJson(url);
      if (Array.isArray(data)) return data;
      warnings.push(`${label}: unexpected response shape`);
      return [];
    } catch (err) {
      warnings.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  };

  const [hfAll, hfGguf, trendingGguf, github] = await Promise.all([
    fetchList("https://huggingface.co/api/models?sort=downloads&direction=-1&limit=10", "huggingface_all"),
    fetchList("https://huggingface.co/api/models?filter=gguf&sort=downloads&direction=-1&limit=10", "huggingface_gguf"),
    fetchList("https://huggingface.co/api/models?filter=gguf&sort=trendingScore&direction=-1&limit=10", "huggingface_gguf_trending"),
    (async () => {
      const ghHeaders = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
      const results = await Promise.all(GITHUB_ENGINES.map(async (target) => {
        try {
          const repoInfo = await fetchJson(`https://api.github.com/repos/${target.repo}`, { headers: ghHeaders });
          const stars = Number(repoInfo?.stargazers_count ?? 0);
          return { ...target, stars, latestTag: null };
        } catch (err) {
          warnings.push(`github:${target.repo}: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }
      }));
      return results.filter(Boolean);
    })(),
  ]);

  const rows = buildPulseRows({ hfAll, hfGguf, github, snapshotDate: today });
  const statements = buildPulseSql(rows);

  let trackedVariants = [];
  let trackedVariantsLoaded = false;
  if (args.apply) {
    try {
      trackedVariants = loadTrackedVariantsFromD1(args.db);
      trackedVariantsLoaded = true;
    } catch (err) {
      warnings.push(`model_variants read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const trendingSource = trendingGguf.length > 0 ? trendingGguf : hfGguf;
  const untrackedGguf = trackedVariantsLoaded ? flagUntrackedGguf(trendingSource, trackedVariants) : [];

  if (args.apply && statements.length > 0) {
    const dir = mkdtempSync(join(tmpdir(), "trace-download-pulse-"));
    try {
      const file = join(dir, "download-pulse.sql");
      writeFileSync(file, `${statements.join("\n")}\n`, "utf8");
      execFileSync(
        "npx",
        ["wrangler", "d1", "execute", args.db, "--remote", `--file=${file}`],
        { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  if (untrackedGguf.length > 0) {
    for (const item of untrackedGguf) {
      console.warn(`sync-download-pulse: untracked trending GGUF: ${item.item_id}`);
    }
  }

  console.log(JSON.stringify({
    ok: true,
    snapshotDate: today,
    writeMode: args.apply ? "apply" : "dry-run",
    db: args.db,
    rowsBuilt: rows.length,
    statements: statements.length,
    sqlExecuted: args.apply && statements.length > 0,
    sources: {
      huggingfaceAll: hfAll.length,
      huggingfaceGguf: hfGguf.length,
      trendingGguf: trendingGguf.length,
      githubEngines: github.length,
    },
    untrackedGguf,
    flaggedUntrackedGguf: untrackedGguf,
    warnings,
  }));
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isDirectRun) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
