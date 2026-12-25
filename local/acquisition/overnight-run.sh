#!/usr/bin/env bash
# TRACE overnight acquisition runner.
#
# Runs the local triage and news-triage stages against the live sources,
# parses every emitted batch package path from the canonical JSON stdout lines
# and submits each package through the governed importer endpoint. LLM work
# stays local or mocked; nothing here touches Cloudflare directly beyond the
# signed submit call. The optional config file is sourced silently and is
# never echoed.
#
# Usage: overnight-run.sh [--dry-run] [--llm-mode off|local|mock] [--endpoint <url>]
set -euo pipefail

DEFAULT_ENDPOINT_PATH="/api/admin/knowledge/import"
DEFAULT_PREVIEW_ORIGIN="https://launch-05r-preview.the-trace-manifest.pages.dev"
CONFIG_FILE="${TRACE_IMPORTER_CONFIG:-${HOME}/.config/trace-importer.env}"

usage() {
  cat <<'USAGE'
Usage: overnight-run.sh [--dry-run] [--llm-mode off|local|mock] [--endpoint <url>]
  --dry-run            triage normally, then submit each package with submit --dry-run
  --llm-mode MODE      off | local | mock (default: local)
  --endpoint URL       import endpoint (default: TRACE_IMPORT_ENDPOINT or the Preview URL)
Environment: TRACE_LOCAL_DATA_ROOT (default /mnt/trace-data/local-acquisition),
TRACE_IMPORT_ENDPOINT, and the optional ~/.config/trace-importer.env (loaded silently).
USAGE
}

# Load the operator config if present: sourced silently, and a problem only
# reports the path, never the contents.
if [[ -f "$CONFIG_FILE" ]]; then
  config_perms="$(stat -c '%a' "$CONFIG_FILE" 2>/dev/null || stat -f '%Lp' "$CONFIG_FILE" 2>/dev/null || echo 600)"
  if [[ "$config_perms" != "600" ]]; then
    echo "overnight-run: warning: $CONFIG_FILE should be readable only by the operator (chmod 600)" >&2
  fi
  set -a
  # shellcheck disable=SC1090
  source "$CONFIG_FILE" || { echo "overnight-run: could not load $CONFIG_FILE" >&2; exit 2; }
  set +a
fi

DATA_ROOT="${TRACE_LOCAL_DATA_ROOT:-/mnt/trace-data/local-acquisition}"
LLM_MODE="local"
DRY_RUN=0
ENDPOINT="${TRACE_IMPORT_ENDPOINT:-${DEFAULT_PREVIEW_ORIGIN}${DEFAULT_ENDPOINT_PATH}}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --llm-mode)
      [[ $# -ge 2 ]] || { echo "overnight-run: --llm-mode needs a value" >&2; usage >&2; exit 2; }
      LLM_MODE="$2"; shift ;;
    --endpoint)
      [[ $# -ge 2 ]] || { echo "overnight-run: --endpoint needs a value" >&2; usage >&2; exit 2; }
      ENDPOINT="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "overnight-run: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

case "$LLM_MODE" in
  off|local|mock) ;;
  *) echo "overnight-run: --llm-mode must be off, local or mock" >&2; exit 2 ;;
esac

cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"

# Auto-select LLM backend when running in local mode:
#   1. WorkerB (:8082) if loaded & idle (<25% GPU util)
#   2. WorkerA (:8000) if loaded & idle
#   3. DeepSeek API fallback (if DEEPSEEK_API_KEY is configured in trace-importer.env)
#   4. Deterministic-only (--llm-mode off) so morning queue never fails
select_llm_backend() {
  if [[ "$LLM_MODE" != "local" ]]; then
    return 0
  fi
  if [[ -n "${TRACE_LOCAL_LLM_URL:-}" ]]; then
    echo "overnight-run: using preconfigured LLM endpoint"
    return 0
  fi
  local workerb_util=""
  workerb_util="$(nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits 2>/dev/null | head -n 1 | tr -d ' ' || true)"
  if [[ -n "$workerb_util" && "$workerb_util" =~ ^[0-9]+$ && "$workerb_util" -lt 25 ]] \
     && curl -sf --max-time 3 http://127.0.0.1:8082/v1/models >/dev/null 2>&1; then
    export TRACE_LOCAL_LLM_URL="http://127.0.0.1:8082/v1/chat/completions"
    export TRACE_LOCAL_LLM_MODEL="${TRACE_WORKERB_MODEL:-qwen3.8-flash-next-iq3_s}"
    echo "overnight-run: selected idle local GPU WorkerB (:8082)"
    return 0
  fi
  local workera_busy=""
  workera_busy="$(curl -sf --max-time 3 http://127.0.0.1:8780/api/state 2>/dev/null | node -e 'try{const s=JSON.parse(require("fs").readFileSync(0,"utf8"));const r=(s.gpus||[]).find(g=>g.id==="workera"||g.name==="workera");console.log(r&&Number(r.gpu_util||0)<25?"idle":"busy")}catch{console.log("busy")}' 2>/dev/null || echo busy)"
  if [[ "$workera_busy" == "idle" ]] && curl -sf --max-time 3 http://127.0.0.1:8000/v1/models >/dev/null 2>&1; then
    export TRACE_LOCAL_LLM_URL="http://127.0.0.1:8000/v1/chat/completions"
    export TRACE_LOCAL_LLM_MODEL="${TRACE_WORKERA_MODEL:-nemochonk}"
    echo "overnight-run: selected idle local GPU WorkerA (:8000)"
    return 0
  fi
  if [[ -n "${DEEPSEEK_API_KEY:-}" ]]; then
    export TRACE_ALLOW_DEEPSEEK_FALLBACK="1"
    export TRACE_LOCAL_LLM_URL="https://api.deepseek.com/v1/chat/completions"
    export TRACE_LOCAL_LLM_MODEL="deepseek-chat"
    echo "overnight-run: both local GPUs busy; falling back to DeepSeek API"
    return 0
  fi
  echo "overnight-run: both local GPUs busy and no DEEPSEEK_API_KEY set; degrading to --llm-mode off"
  LLM_MODE="off"
}

select_llm_backend

# Print one package path per canonical JSON stdout line that carries a
# non-empty "package" field; banner and non-JSON lines are ignored.
extract_packages() {
  node --input-type=module -e '
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const lines = Buffer.concat(chunks).toString("utf8").split("\n");
    let found = 0;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{") || !trimmed.includes("\"package\"")) continue;
      let parsed;
      try { parsed = JSON.parse(trimmed); } catch { continue; }
      if (parsed && typeof parsed.package === "string" && parsed.package) {
        process.stdout.write(`${parsed.package}\n`);
        found++;
      }
    }
    process.exit(found > 0 ? 0 : 1);
  '
}

triaged=0
submitted=0
failures=0

run_stage() {
  local stage="$1"; shift
  local stage_rc=0 output=""
  echo "overnight-run: ${stage} (llm-mode=${LLM_MODE} dry-run=${DRY_RUN})"
  output="$(npm run "$stage" -- "$@")" || stage_rc=$?
  local packages=""
  packages="$(printf '%s\n' "$output" | extract_packages)" || packages=""
  if [[ -z "$packages" ]]; then
    echo "overnight-run: ${stage} produced no batch package (exit ${stage_rc})" >&2
    failures=$((failures + 1))
    return 1
  fi
  local stage_packages=0 stage_failures=0 package
  while IFS= read -r package; do
    [[ -n "$package" ]] || continue
    triaged=$((triaged + 1))
    stage_packages=$((stage_packages + 1))
    echo "overnight-run: ${stage} package ${package}"
    local submit_args=(--package "$package" --endpoint "$ENDPOINT" --data-root "$DATA_ROOT")
    if [[ "$DRY_RUN" -eq 1 ]]; then
      submit_args+=(--dry-run)
    fi
    if npm run submit -- "${submit_args[@]}" >/dev/null; then
      submitted=$((submitted + 1))
    else
      echo "overnight-run: ${stage} submit failed for ${package}" >&2
      stage_failures=$((stage_failures + 1))
      failures=$((failures + 1))
    fi
  done <<< "$packages"
  if [[ "$stage_rc" -ne 0 ]]; then
    echo "overnight-run: ${stage} reported source warnings (exit ${stage_rc})" >&2
    if [[ "$stage_packages" -eq 0 || "$stage_failures" -gt 0 ]]; then
      failures=$((failures + 1))
    fi
  fi
  echo "overnight-run: ${stage} done: ${stage_packages} package(s), ${stage_failures} submit failure(s)"
  return 0
}

run_stage triage --live --llm-mode "$LLM_MODE" --data-root "$DATA_ROOT" || true
run_stage news-triage --live --llm-mode "$LLM_MODE" --data-root "$DATA_ROOT" || true

# Post-triage corroboration & benchmark leaderboard refresh (non-fatal)
if [[ "$DRY_RUN" -eq 0 ]]; then
  echo "overnight-run: running cross-feed evidence corroboration + leaderboard sync..."
  corroborate_args=(--apply --db trace-manifest-db)
  if [[ "${TRACE_ENABLE_AUTO_GRADES:-0}" == "1" ]]; then
    corroborate_args+=(--apply-grades)
  fi
  node --experimental-strip-types corroborate.ts "${corroborate_args[@]}" || echo "overnight-run: corroborate warning (non-fatal)" >&2
  node ../../scripts/sync-openevals-leaderboard.mjs --apply --db trace-manifest-db || echo "overnight-run: openevals sync warning (non-fatal)" >&2
  node ../../scripts/sync-model-benchmarks.mjs --mode daily --apply --db trace-manifest-db || echo "overnight-run: model benchmarks daily sync warning (non-fatal)" >&2
  if [[ "$(date -u +%u)" == "7" ]]; then
    echo "overnight-run: Sunday weekly full model benchmark refresh..."
    node ../../scripts/sync-model-benchmarks.mjs --mode weekly --apply --db trace-manifest-db || echo "overnight-run: model benchmarks weekly sync warning (non-fatal)" >&2
  fi
  node ../../scripts/sync-download-pulse.mjs --apply --db trace-manifest-db || echo "overnight-run: download pulse sync warning (non-fatal)" >&2
  echo "overnight-run: collecting article preview images for recent stories..."
  node --experimental-strip-types collect-preview-images.ts --db trace-manifest-db --since-days 3 --limit 60 \
    --sql-out "${DATA_ROOT}/preview-images.sql" --apply || echo "overnight-run: preview image warning (non-fatal)" >&2
  if [[ "${TRACE_ENABLE_STAGE2_GLIMMER:-0}" == "1" ]]; then
    echo "overnight-run: enqueueing new review stories for Stage 1..."
    node --experimental-strip-types editorial-pipeline/enqueue-review-stories.ts \
      --db trace-manifest-db \
      --queue-dir "${DATA_ROOT}/stage1-queue" \
      --packages-dir "${DATA_ROOT}/packages/news-triage" \
      || echo "overnight-run: enqueue review stories warning (non-fatal)" >&2
    echo "overnight-run: running Stage 1 WorkerB Engram feedback verification gate..."
    node --experimental-strip-types editorial-pipeline/stage1-feedback-gate.ts \
      --feedback-dir "${DATA_ROOT}/engram-feedback-queue" \
      --stage1-queue-dir "${DATA_ROOT}/stage1-queue" \
      --db trace-manifest-db || echo "overnight-run: stage1 feedback gate warning (non-fatal)" >&2
    echo "overnight-run: running Stage 2 Muse Glimmer 1.5 editorial analyst on WorkerA..."
    node --experimental-strip-types editorial-pipeline/stage2-glimmer-runner.ts \
      --queue-dir "${DATA_ROOT}/stage1-queue" \
      --out-dir "${DATA_ROOT}/stage2-reports" \
      --held-dir "${DATA_ROOT}/held-updates" \
      --wait-minutes 120 \
      --ensure-launch --stage-desk --restore-preset || echo "overnight-run: stage2 glimmer warning (non-fatal)" >&2
  fi
  # Technical records are collected last so they never delay the morning stories.
  echo "overnight-run: collecting technical knowledge records (local catalogue only)..."
  npx tsx knowledge-intake.ts --data-root "$DATA_ROOT" --days 7 --limit 60 \
    || echo "overnight-run: knowledge intake warning (non-fatal)" >&2
  echo "overnight-run: sending technical records to the library..."
  npx tsx knowledge-publish.ts --data-root "$DATA_ROOT" --endpoint "$ENDPOINT" \
    || echo "overnight-run: technical library warning (non-fatal)" >&2
fi

echo "overnight-run: summary: packages=${triaged} submitted=${submitted} failures=${failures}"
if [[ "$failures" -gt 0 ]]; then
  echo "overnight-run: completed with ${failures} failure(s)" >&2
  exit 1
fi
echo "overnight-run: completed cleanly"
