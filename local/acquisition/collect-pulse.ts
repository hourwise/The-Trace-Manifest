import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataPath, validateDataRoot } from './paths.ts';

interface PulseRow {
  id: string;
  snapshot_date: string;
  source: 'huggingface_all' | 'huggingface_gguf' | 'github_engines';
  rank: number;
  item_id: string;
  display_name: string;
  category: string;
  metric_label: string;
  metric_value: number;
  delta_7d: number | null;
  url: string;
  notes: string;
}

const UA = 'TRACE-Download-Pulse/1.0 (+https://thetracemanifest.com)';

const GITHUB_ENGINES = [
  { repo: 'ggml-org/llama.cpp', name: 'llama.cpp', category: 'engine' },
  { repo: 'ollama/ollama', name: 'Ollama', category: 'engine' },
  { repo: 'vllm-project/vllm', name: 'vLLM', category: 'engine' },
  { repo: 'comfyanonymous/ComfyUI', name: 'ComfyUI', category: 'creative' },
  { repo: 'sgl-project/sglang', name: 'SGLang', category: 'engine' },
  { repo: 'ikawrakow/ik_llama.cpp', name: 'ik_llama.cpp', category: 'engine' },
  { repo: 'ml-explore/mlx-lm', name: 'Apple MLX-LM', category: 'engine' },
  { repo: 'Niko1221/Strata', name: 'Strata', category: 'experimental' },
  { repo: 'mw00/project-maya', name: 'Project Maya', category: 'experimental' },
];

function classifyHfModel(id: string, tags: string[] = []): string {
  const lower = `${id} ${tags.join(' ')}`.toLowerCase();
  if (lower.includes('gguf')) return 'llm_gguf';
  if (/embed|bge|minilm|rerank|marco|e5|nomic/.test(lower)) return 'embedding';
  if (/whisper|kokoro|tts|audio|speech|parakeet/.test(lower)) return 'audio';
  if (/flux|sdxl|stable-diffusion|wan|hunyuan|video|image/.test(lower)) return 'media';
  if (/qwen|llama|gemma|deepseek|mistral|kimi|phi|minimax|glm/.test(lower)) return 'llm_weights';
  return 'other';
}

function sqlVal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  return `'${String(v).replaceAll("'", "''")}'`;
}

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function main() {
  const root = validateDataRoot(process.env.TRACE_LOCAL_DATA_ROOT ?? '/mnt/trace-data/local-acquisition');
  const today = new Date().toISOString().slice(0, 10);
  const rows: PulseRow[] = [];
  const warnings: string[] = [];

  // 1. Hugging Face Top 10 All Models (last 30 days)
  try {
    const hfAll = await fetchJson('https://huggingface.co/api/models?sort=downloads&direction=-1&limit=10');
    if (Array.isArray(hfAll)) {
      hfAll.forEach((m: any, idx: number) => {
        const itemId = String(m.id ?? m.modelId ?? '');
        const shortName = itemId.includes('/') ? itemId.split('/').slice(1).join('/') : itemId;
        rows.push({
          id: `pulse:${today}:huggingface_all:${idx + 1}`,
          snapshot_date: today,
          source: 'huggingface_all',
          rank: idx + 1,
          item_id: itemId,
          display_name: shortName,
          category: classifyHfModel(itemId, m.tags),
          metric_label: 'downloads_30d',
          metric_value: Number(m.downloads ?? 0),
          delta_7d: null,
          url: `https://huggingface.co/${itemId}`,
          notes: `Hugging Face public 30-day downloads (${itemId})`,
        });
      });
    }
  } catch (err) {
    warnings.push(`huggingface_all: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. Hugging Face Top 10 Local GGUF Quantized Models (last 30 days)
  try {
    const hfGguf = await fetchJson('https://huggingface.co/api/models?filter=gguf&sort=downloads&direction=-1&limit=10');
    if (Array.isArray(hfGguf)) {
      hfGguf.forEach((m: any, idx: number) => {
        const itemId = String(m.id ?? m.modelId ?? '');
        const shortName = itemId.includes('/') ? itemId.split('/').slice(1).join('/') : itemId;
        rows.push({
          id: `pulse:${today}:huggingface_gguf:${idx + 1}`,
          snapshot_date: today,
          source: 'huggingface_gguf',
          rank: idx + 1,
          item_id: itemId,
          display_name: shortName,
          category: 'llm_gguf',
          metric_label: 'downloads_30d',
          metric_value: Number(m.downloads ?? 0),
          delta_7d: null,
          url: `https://huggingface.co/${itemId}`,
          notes: `Hugging Face public 30-day GGUF downloads (${itemId})`,
        });
      });
    }
  } catch (err) {
    warnings.push(`huggingface_gguf: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 3. GitHub Local AI Engines & Runtimes (Stars + Recent Release Asset Downloads)
  const ghEntries: Array<{ repo: string; name: string; category: string; stars: number; releaseDownloads: number; latestTag: string | null }> = [];
  for (const target of GITHUB_ENGINES) {
    try {
      const repoInfo = await fetchJson(`https://api.github.com/repos/${target.repo}`);
      let releaseDownloads = 0;
      let latestTag: string | null = null;
      try {
        const releases = await fetchJson(`https://api.github.com/repos/${target.repo}/releases?per_page=5`);
        if (Array.isArray(releases) && releases.length > 0) {
          latestTag = releases[0]?.tag_name ?? null;
          for (const rel of releases) {
            for (const asset of rel.assets ?? []) {
              releaseDownloads += Number(asset.download_count ?? 0);
            }
          }
        }
      } catch { /* releases optional */ }
      ghEntries.push({
        repo: target.repo,
        name: target.name,
        category: target.category,
        stars: Number(repoInfo.stargazers_count ?? 0),
        releaseDownloads,
        latestTag,
      });
    } catch (err) {
      warnings.push(`github:${target.repo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  ghEntries.sort((a, b) => b.stars - a.stars);
  ghEntries.forEach((g, idx) => {
    rows.push({
      id: `pulse:${today}:github_engines:${idx + 1}`,
      snapshot_date: today,
      source: 'github_engines',
      rank: idx + 1,
      item_id: g.repo,
      display_name: g.name,
      category: g.category,
      metric_label: g.releaseDownloads > 0 ? 'stars_and_releases' : 'stars',
      metric_value: g.stars,
      delta_7d: g.releaseDownloads > 0 ? g.releaseDownloads : null,
      url: `https://github.com/${g.repo}`,
      notes: `${g.stars.toLocaleString('en-GB')} stars${g.latestTag ? ` · latest ${g.latestTag}` : ''}${g.releaseDownloads > 0 ? ` · ${g.releaseDownloads.toLocaleString('en-GB')} downloads across last 5 releases` : ''}`,
    });
  });

  const outDir = dataPath(root, 'pulse');
  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, `${today}.json`);
  const sqlPath = join(outDir, `${today}.sql`);
  writeFileSync(jsonPath, JSON.stringify({ snapshotDate: today, count: rows.length, warnings, rows }, null, 2) + '\n');

  const cols = ['id', 'snapshot_date', 'source', 'rank', 'item_id', 'display_name', 'category', 'metric_label', 'metric_value', 'delta_7d', 'url', 'notes'];
  const sql = rows.map((r) => {
    const vals = cols.map((c) => sqlVal((r as any)[c]));
    const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`);
    return `INSERT INTO download_pulse_snapshots (${cols.join(', ')}) VALUES (${vals.join(', ')}) ON CONFLICT(id) DO UPDATE SET ${updates.join(', ')};`;
  }).join('\n') + '\n';
  writeFileSync(sqlPath, sql, 'utf8');

  // 4. Hugging Face OpenEvals/leaderboard-data (MIT License)
  const openEvalsRows: any[] = [];
  try {
    let offset = 0;
    while (offset < 500) {
      const page = await fetchJson(`https://datasets-server.huggingface.co/rows?dataset=OpenEvals%2Fleaderboard-data&config=default&split=train&offset=${offset}&length=100`);
      const batch = Array.isArray(page?.rows) ? page.rows.map((r: any) => r.row).filter(Boolean) : [];
      if (batch.length === 0) break;
      openEvalsRows.push(...batch);
      offset += batch.length;
      if (batch.length < 100 || offset >= Number(page?.num_rows_total ?? 0)) break;
    }
  } catch (err) {
    warnings.push(`openevals: ${err instanceof Error ? err.message : String(err)}`);
  }

  let openEvalsSqlPath: string | null = null;
  if (openEvalsRows.length > 0) {
    const oeCols = [
      'model_id', 'model_name', 'provider', 'model_type', 'parameters_billions', 'license',
      'context_window', 'modality', 'architecture', 'aime2026_score', 'gpqa_score', 'gsm8k_score',
      'hle_score', 'mmlu_pro_score', 'swe_pro_score', 'swe_verified_score', 'terminal_bench_score',
      'aggregate_score', 'coverage_count', 'coverage_percent', 'source_license', 'source_url', 'snapshot_date',
    ];
    const oeSql = openEvalsRows.map((r) => {
      const mapped: Record<string, unknown> = {
        model_id: r.model_id,
        model_name: r.model_name ?? r.model_id,
        provider: r.provider ?? null,
        model_type: r.model_type ?? null,
        parameters_billions: typeof r.parameters_billions === 'number' ? r.parameters_billions : null,
        license: r.license ?? null,
        context_window: typeof r.context_window === 'number' ? r.context_window : null,
        modality: r.modality ?? null,
        architecture: r.architecture ?? null,
        aime2026_score: typeof r.aime2026_score === 'number' ? r.aime2026_score : null,
        gpqa_score: typeof r.gpqa_score === 'number' ? r.gpqa_score : null,
        gsm8k_score: typeof r.gsm8k_score === 'number' ? r.gsm8k_score : null,
        hle_score: typeof r.hle_score === 'number' ? r.hle_score : null,
        mmlu_pro_score: typeof r.mmluPro_score === 'number' ? r.mmluPro_score : null,
        swe_pro_score: typeof r.swePro_score === 'number' ? r.swePro_score : null,
        swe_verified_score: typeof r.sweVerified_score === 'number' ? r.sweVerified_score : null,
        terminal_bench_score: typeof r.terminalBench_score === 'number' ? r.terminalBench_score : null,
        aggregate_score: typeof r.aggregate_score === 'number' ? r.aggregate_score : null,
        coverage_count: typeof r.coverage_count === 'number' ? r.coverage_count : 0,
        coverage_percent: typeof r.coverage_percent === 'number' ? r.coverage_percent : 0,
        source_license: 'MIT',
        source_url: 'https://huggingface.co/spaces/OpenEvals/local-llm-leaderboard',
        snapshot_date: today,
      };
      const vals = oeCols.map((c) => sqlVal(mapped[c]));
      const updates = oeCols.filter((c) => c !== 'model_id').map((c) => `${c} = excluded.${c}`);
      return `INSERT INTO openevals_leaderboard (${oeCols.join(', ')}) VALUES (${vals.join(', ')}) ON CONFLICT(model_id) DO UPDATE SET ${updates.join(', ')};`;
    }).join('\n') + '\n';
    openEvalsSqlPath = join(outDir, `openevals-${today}.sql`);
    writeFileSync(openEvalsSqlPath, oeSql, 'utf8');
    writeFileSync(join(outDir, `openevals-${today}.json`), JSON.stringify({ snapshotDate: today, license: 'MIT', count: openEvalsRows.length, rows: openEvalsRows }, null, 2) + '\n');
  }

  console.log(JSON.stringify({ ok: true, snapshotDate: today, pulseCount: rows.length, openEvalsCount: openEvalsRows.length, warnings, jsonPath, sqlPath, openEvalsSqlPath }));
}

main().catch((err) => { console.error(err); process.exit(1); });
