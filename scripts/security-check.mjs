import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { HISTORY_SECRET_PATTERNS, scanGitHistory } from "./history-scan.mjs";
import { cronScheduleFailures } from "./cron-config-guard.mjs";

const root = process.cwd();
const failures = [];
const textExtensions = new Set([".ts", ".astro", ".js", ".mjs", ".json", ".toml", ".md", ".sql", ".yml", ".yaml"]);

function filesUnder(directory) {
  if (!existsSync(directory)) return [];
  const output = [];
  for (const entry of readdirSync(directory)) {
    if (["node_modules", "dist", ".git"].includes(entry)) continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) output.push(...filesUnder(path));
    else if (textExtensions.has(extname(path))) output.push(path);
  }
  return output;
}

const files = ["src", "workers", "scripts"].flatMap((directory) => filesUnder(join(root, directory)));
const sources = new Map(files.map((file) => [relative(root, file).replaceAll("\\", "/"), readFileSync(file, "utf8")]));
const isRuntimeSource = (path) => path.startsWith("src/") || path.startsWith("workers/");

function forbid(pattern, message, predicate = () => true) {
  for (const [path, source] of sources) {
    if (predicate(path) && pattern.test(source)) failures.push(`${message}: ${path}`);
    pattern.lastIndex = 0;
  }
}

forbid(/api\.deepseek\.com/i, "direct provider URL outside the server adapter", (path) => isRuntimeSource(path) && path !== "src/ai/providers/deepseek.ts");
forbid(/DeepSeekProvider/, "provider adapter imported outside the model gateway", (path) => isRuntimeSource(path) && !["src/ai/providers/deepseek.ts", "src/ai/trace-model-gateway.ts"].includes(path));
forbid(/ADMIN_API_TOKEN|MASTER_ADMIN_TOKEN|X-Session-Id/i, "retired authentication or quota-bypass contract", isRuntimeSource);
forbid(/sessionStorage|localStorage/i, "browser persistence is forbidden in admin or AI paths", (path) => path.startsWith("src/pages/admin") || path.startsWith("src/pages/api"));
// Any site may read these: published data only, no sign-in, no write methods.
const PUBLIC_READ_ONLY_FEEDS = ["src/pages/api/v1/feed.json.ts", "src/pages/api/v1/library.json.ts"];
for (const path of PUBLIC_READ_ONLY_FEEDS) {
  if (/export const (?:POST|PUT|PATCH|DELETE|ALL)\b/.test(sources.get(path) ?? "")) failures.push(`public feed must stay read-only: ${path}`);
}
forbid(/Access-Control-Allow-Origin["']?\s*[:=]\s*["']\*/i, "wildcard CORS policy", (path) => !PUBLIC_READ_ONLY_FEEDS.includes(path));
// A provider key may be delimited by punctuation or whitespace, but must not be
// inferred from an ordinary word or filename such as "desk-03-...".
const providerSecretPattern = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/;
forbid(providerSecretPattern, "provider-shaped plaintext secret in the working tree");

for (const retired of ["src/ai/budget-policy.ts", "src/ai/circuit-breaker.ts", "src/ai/usage-ledger.ts"]) {
  if (existsSync(join(root, retired))) failures.push(`retired in-memory enforcement file still exists: ${retired}`);
}

const config = readFileSync(join(root, "src/ai/config.ts"), "utf8");
if (!config.includes('env("TRACE_AI_PUBLIC_ENABLED") === "true"')) failures.push("public AI does not default fail-closed");
if (!config.includes('env("TRACE_AI_EDITORIAL_ENABLED") === "true"')) failures.push("editorial AI does not default fail-closed");
if (!config.includes("maxRetries: 0") || !config.includes("maxModelCallsPerRequest: 1")) failures.push("single-attempt gateway policy is missing");

const migration = readFileSync(join(root, "db/migration-stabilisation-security.sql"), "utf8");
for (const table of ["ai_requests", "ai_budget_reservations", "ai_usage_ledger", "ai_quota_usage", "ai_concurrency_leases", "ai_circuit_breakers", "admin_request_nonces", "admin_audit_log"]) {
  if (!migration.includes(`CREATE TABLE IF NOT EXISTS ${table}`)) failures.push(`durable control table is missing: ${table}`);
}

// STOP-BURN guard: every Worker trigger section must declare an empty Cron list.
failures.push(...cronScheduleFailures(readFileSync(join(root, "wrangler.worker.toml"), "utf8")));

const history = await scanGitHistory({ cwd: root });
if (!history.ok) failures.push(`Git history scan incomplete: ${history.failure}`);
for (const index of history.findings) {
  failures.push(`secret-shaped value found in Git history: ${HISTORY_SECRET_PATTERNS[index]}`);
}
console.log(
  `Git history scan (${history.ok ? "complete" : "incomplete"}): ${history.bytesReceived} stdout bytes received, `
  + `${history.bytesExamined} examined across ${history.linesExamined} output lines, `
  + `${history.commitsExamined} commit headers, ${history.binaryPlaceholders} binary placeholders, `
  + `${history.reachableBlobsExamined} complete reachable blobs read.`,
);
if (history.ok) console.log(`Selected history included ${history.mergeCommitsTraversed} merge commits.`);
console.log("Scope: local path-selected Git patch output and metadata. Merge diffs, binary contents, and package-lock.json patches are excluded.");

if (failures.length) {
  console.error(failures.map((failure) => `- ${failure}`).join("\n"));
  process.exit(1);
}
console.log(`Security boundary checks passed across ${sources.size} source files and Git history.`);
