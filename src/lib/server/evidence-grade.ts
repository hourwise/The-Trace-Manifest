/**
 * Pure evidence-grade policy shared by knowledge imports and the local
 * cross-feed corroboration job.
 *
 * A source is described by its organisation (not its host), its role relative
 * to the claim, and its kind.  Evidence grades count distinct independent and
 * claimant organisations; relay sources repeat others and never raise a grade.
 */

export const EVIDENCE_POLICY_VERSION = "TRACE evidence policy v2";

export type EvidenceStatus =
  | "confirmed"
  | "strongly_supported"
  | "provisionally_supported"
  | "vendor_reported"
  | "community_reported"
  | "unverified"
  | "disputed"
  | "corrected"
  | "superseded"
  | "outdated";

export type EvidenceRole = "claimant" | "independent" | "relay";

export type SourceKind =
  | "company_blog"
  | "official_docs"
  | "repository"
  | "model_card"
  | "preprint"
  | "press"
  | "independent_research"
  | "benchmark"
  | "aggregator"
  | "directory"
  | "podcast"
  | "newsletter"
  | "forum"
  | "unknown";

export interface SourceClassification {
  url: string;
  host: string;
  organisation: string;
  role: EvidenceRole;
  kind: SourceKind;
}

export interface SourceContext {
  /** True for the story's own canonical source (or its own host). */
  isCanonical?: boolean;
  canonicalUrl?: string | null;
  canonicalHost?: string | null;
}

export interface GradeCounts {
  claimants: string[];
  independents: string[];
  relays: string[];
}

export interface GradeResult {
  status: EvidenceStatus;
  confidence: null;
  reason: string;
  counts: GradeCounts;
  preserved: boolean;
}

export interface IndependentTestEvidence {
  tester: string;
  supports: "supports" | "contradicts" | "mixed" | string;
  state: "pending" | "accepted" | "rejected" | string;
  url?: string | null;
}

export interface GradeEvidenceOptions {
  independentTests?: ReadonlyArray<IndependentTestEvidence>;
}

export interface EvidenceGradeChangeInput {
  storyId: number;
  previousStatus: string;
  updatedStatus: string;
  reason: string;
  slug?: string;
  title?: string;
  counts?: unknown;
}

export function sqlQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function gradeLabel(status: string): string {
  const words = status.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Builds the guarded grade update and its public corrections ledger row. The
 * correction goes first and tests the old grade itself, so logging does not
 * depend on per-connection state such as changes(). Rerunning is a no-op.
 */
export function buildGradeStatements(change: EvidenceGradeChangeInput): string[] {
  const update = `UPDATE story_clusters SET evidence_status = ${sqlQuote(change.updatedStatus)}, confidence_score = NULL, updated_at = datetime('now') WHERE id = ${change.storyId} AND evidence_status = ${sqlQuote(change.previousStatus)};`;
  const previousStatement = `Evidence grade: ${gradeLabel(change.previousStatus)}.`;
  const updatedStatement = `Evidence grade: ${gradeLabel(change.updatedStatus)}.`;
  const insert = `INSERT INTO corrections (cluster_id, correction_type, previous_statement, updated_statement, previous_evidence_status, updated_evidence_status, reason, corrected_by, published) SELECT ${change.storyId}, 'rating_change', ${sqlQuote(previousStatement)}, ${sqlQuote(updatedStatement)}, ${sqlQuote(change.previousStatus)}, ${sqlQuote(change.updatedStatus)}, ${sqlQuote(change.reason)}, ${sqlQuote(EVIDENCE_POLICY_VERSION)}, 1 FROM story_clusters WHERE id = ${change.storyId} AND evidence_status = ${sqlQuote(change.previousStatus)};`;
  return [insert, update];
}

export function organisationMatchKey(value: string): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function classificationKeys(classification: SourceClassification): string[] {
  return [
    organisationMatchKey(classification.organisation),
    organisationMatchKey(displayOrganisationName(classification.organisation)),
  ].filter(Boolean);
}

/** The organisation label stored for an accepted test's tester. */
export function independentTesterOrganisation(tester: string): string {
  const cleaned = String(tester ?? "").trim().replace(/\s+/g, " ");
  return cleaned.length > 0 ? cleaned.slice(0, 120) : "";
}

export function independentTestSource(
  test: IndependentTestEvidence,
  existing: ReadonlyArray<SourceClassification> = [],
): SourceClassification | null {
  if (test.state !== "accepted" || test.supports !== "supports") return null;
  const organisation = independentTesterOrganisation(test.tester);
  const key = organisationMatchKey(organisation);
  if (!key) return null;
  // Only the claimant, or a source already counted as independent, blocks a tester.
  // The tester's own unlisted site is a relay on record and must not cancel the test.
  const claimed = new Set(existing
    .filter((source) => source.role === "claimant" || source.role === "independent")
    .flatMap((source) => classificationKeys(source)));
  if (claimed.has(key)) return null;
  const url = typeof test.url === "string" ? test.url : "";
  return {
    url,
    host: hostOf(url),
    organisation,
    role: "independent",
    kind: "benchmark",
  };
}

/** Distinct tester organisations from accepted supporting tests, excluding claimants and duplicates. */
export function acceptedIndependentTesters(
  tests: ReadonlyArray<IndependentTestEvidence>,
  claimants: ReadonlyArray<string> = [],
): string[] {
  const blocked = new Set(claimants.map((name) => organisationMatchKey(name)).filter(Boolean));
  const testers = new Map<string, string>();
  for (const test of tests) {
    if (test.state !== "accepted" || test.supports !== "supports") continue;
    const organisation = independentTesterOrganisation(test.tester);
    const key = organisationMatchKey(organisation);
    if (!key || blocked.has(key) || testers.has(key)) continue;
    testers.set(key, organisation);
  }
  return [...testers.values()];
}

export const PRESERVED_EVIDENCE_STATUSES: ReadonlySet<string> = new Set([
  "disputed",
  "corrected",
  "superseded",
  "outdated",
]);

export function hostOf(rawUrl: string | null | undefined): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    const value = String(rawUrl).trim().toLowerCase();
    if (!value) return "";
    return value.replace(/^www\./, "").replace(/\/.*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  }
}

function splitSourceInput(raw: string): { host: string; path: string; url: string } {
  const value = String(raw ?? "").trim();
  if (!value) return { host: "", path: "", url: "" };
  let url: URL | null = null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try { url = new URL(value); } catch { /* fall through to host parsing */ }
  } else if (value.includes("/")) {
    try { url = new URL(`https://${value}`); } catch { /* fall through to host parsing */ }
  }
  if (url) {
    return {
      host: url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, ""),
      path: url.pathname || "/",
      url: url.href,
    };
  }
  return {
    host: hostOf(value),
    path: "",
    url: value,
  };
}

const RELAY_HOSTS: ReadonlyArray<readonly [string, string, SourceKind]> = [
  ["mcp.liqiwa.com", "mcp-radar", "directory"],
  ["producthunt.com", "product-hunt", "directory"],
  ["bytebytego.com", "bytebytego", "newsletter"],
  ["news.ycombinator.com", "hacker-news", "forum"],
  ["reddit.com", "reddit", "forum"],
  ["medium.com", "medium", "forum"],
  ["substack.com", "substack", "newsletter"],
  ["dev.to", "dev-to", "forum"],
  ["x.com", "x", "forum"],
  ["twitter.com", "x", "forum"],
  ["lobste.rs", "lobsters", "forum"],
  ["lesswrong.com", "lesswrong", "forum"],
  ["youtube.com", "youtube", "aggregator"],
  ["pragmaticengineer.com", "the-pragmatic-engineer", "newsletter"],
  ["stratechery.com", "stratechery", "newsletter"],
  ["dwarkesh.com", "dwarkesh-podcast", "podcast"],
  ["finance.yahoo.com", "yahoo-finance", "aggregator"],
  ["news.yahoo.com", "yahoo-news", "aggregator"],
];

const PRESS_HOSTS: ReadonlyArray<readonly [string, string]> = [
  ["reuters.com", "reuters"],
  ["apnews.com", "associated-press"],
  ["theverge.com", "the-verge"],
  ["techcrunch.com", "techcrunch"],
  ["arstechnica.com", "ars-technica"],
  ["wired.com", "wired"],
  ["bloomberg.com", "bloomberg"],
  ["nytimes.com", "new-york-times"],
  ["ft.com", "financial-times"],
  ["theregister.com", "the-register"],
  ["tomshardware.com", "tomshardware"],
  ["servethehome.com", "servethehome"],
  ["phoronix.com", "phoronix"],
  ["simonwillison.net", "simon-willison"],
  ["semianalysis.com", "semianalysis"],
  ["theinformation.com", "the-information"],
  ["zdnet.com", "zdnet"],
  ["fastcompany.com", "fast-company"],
  ["wsj.com", "wall-street-journal"],
  ["theguardian.com", "the-guardian"],
  ["bbc.com", "bbc"],
  ["bbc.co.uk", "bbc"],
  ["cnbc.com", "cnbc"],
  ["businessinsider.com", "business-insider"],
  ["cbsnews.com", "cbs-news"],
  ["mashable.com", "mashable"],
  ["macrumors.com", "macrumors"],
  ["9to5mac.com", "9to5mac"],
  ["ibtimes.co.uk", "ibtimes"],
  ["techpowerup.com", "techpowerup"],
  ["notebookcheck.net", "notebookcheck"],
  ["techspot.com", "techspot"],
  ["pcguide.com", "pc-guide"],
  ["variety.com", "variety"],
  ["newrepublic.com", "new-republic"],
  ["nextplatform.com", "the-next-platform"],
  ["spectrum.ieee.org", "ieee-spectrum"],
  ["kidscreen.com", "kidscreen"],
  ["noemamag.com", "noema"],
  ["techpolicy.press", "tech-policy-press"],
  ["fox40.com", "fox40"],
  ["thecityreporter.nyc", "the-city-reporter"],
];

const INDEPENDENT_RESEARCH_HOSTS: ReadonlyArray<readonly [string, string]> = [
  ["mlcommons.org", "mlcommons"],
  ["epochai.org", "epoch-ai"],
  ["lmsys.org", "lmsys"],
  ["chat.lmsys.org", "lmsys"],
  ["artificialanalysis.ai", "artificial-analysis"],
  ["aisi.gov.uk", "aisi"],
  ["nist.gov", "nist"],
  ["nccoe.nist.gov", "nist"],
];

const COMPANY_DOMAINS: ReadonlyArray<readonly [string, string]> = [
  ["google.com", "google"],
  ["googleblog.com", "google"],
  [".google", "google"],
  ["nvidia.com", "nvidia"],
  ["openai.com", "openai"],
  ["anthropic.com", "anthropic"],
  ["claude.dev", "anthropic"],
  ["claude.com", "anthropic"],
  ["meta.com", "meta"],
  ["meta.ai", "meta"],
  ["microsoft.com", "microsoft"],
  ["aws.amazon.com", "amazon"],
  ["amazon.com", "amazon"],
  ["apple.com", "apple"],
  ["ibm.com", "ibm"],
  ["together.ai", "together"],
  ["mistral.ai", "mistral"],
  ["cohere.com", "cohere"],
  ["stability.ai", "stability"],
  ["x.ai", "xai"],
  ["groq.com", "groq"],
  ["ai21.com", "ai21"],
  ["databricks.com", "databricks"],
  ["deepseek.com", "deepseek"],
  ["platform.kimi.ai", "kimi"],
  ["z.ai", "zai"],
  ["signal.org", "signal"],
  ["go.dev", "go"],
  ["fermionresearch.com", "fermion-research"],
  ["hetzner.com", "hetzner"],
  ["openrouter.ai", "openrouter"],
  ["requesty.ai", "requesty"],
  ["vulncheck.com", "vulncheck"],
  ["apiiro.com", "apiiro"],
  ["construct22.com", "construct22"],
  ["pandex.io", "pandex"],
  ["doubleai.com", "doubleai"],
  ["weightspacelabs.ai", "weightspace-labs"],
  ["openface.co", "openface"],
  ["compute.cheap", "compute.cheap"],
];

const REPOSITORY_HOSTS = new Set(["github.com", "gist.github.com", "codeberg.org"]);
const HUGGING_FACE_HOSTS = new Set(["huggingface.co", "hf.co"]);
const PREPRINT_HOSTS = new Set(["arxiv.org", "openreview.net", "dl.acm.org"]);

const OWNER_COMPANY_ALIASES: Readonly<Record<string, string>> = {
  google: "google",
  "google-deepmind": "google",
  googledeepmind: "google",
  "google-research": "google",
  googleai: "google",
  "google-ai": "google",
  nvidia: "nvidia",
  nvidiagpu: "nvidia",
  openai: "openai",
  anthropics: "anthropic",
  anthropic: "anthropic",
  facebook: "meta",
  facebookresearch: "meta",
  meta: "meta",
  "meta-llama": "meta",
  metallama: "meta",
  microsoft: "microsoft",
  huggingface: "huggingface",
  "togethercomputer": "together",
  "together-ai": "together",
  mistralai: "mistral",
  "mistral-ai": "mistral",
  cohere: "cohere",
  "cohere-ai": "cohere",
  stabilityai: "stability",
  "stability-ai": "stability",
  xai: "xai",
  "x-ai": "xai",
  groq: "groq",
  "ai21labs": "ai21",
  "ai21-labs": "ai21",
  databricks: "databricks",
  "deepseek-ai": "deepseek",
  deepseekai: "deepseek",
  qwenlm: "qwen",
  qwen: "qwen",
  alibaba: "qwen",
  "zai-org": "zai",
  zhipu: "zai",
  zhipuai: "zai",
  moonshotai: "kimi",
  moonshot: "kimi",
  "minimax-ai": "minimax",
  minimax: "minimax",
  apple: "apple",
  ibm: "ibm",
  signalfoundation: "signal",
};

const INDEPENDENT_REPOSITORY_OWNERS = new Set([
  "stanford-crfm",
  "princeton-nlp",
  "eleutherai",
  "livebench",
  "lmsys",
  "mlcommons",
  "epochai",
]);

function suffixMatches(host: string, suffix: string): boolean {
  if (suffix.startsWith(".")) return host === suffix.slice(1) || host.endsWith(suffix);
  return host === suffix || host.endsWith(`.${suffix}`);
}

function findOrg(host: string, table: ReadonlyArray<readonly [string, string]>): string {
  for (const [suffix, org] of table) {
    if (suffixMatches(host, suffix)) return org;
  }
  return "";
}

function findRelay(host: string): readonly [string, string, SourceKind] | null {
  for (const entry of RELAY_HOSTS) {
    if (suffixMatches(host, entry[0])) return entry;
  }
  return null;
}

function knownCompany(host: string): string {
  return findOrg(host, COMPANY_DOMAINS);
}

function ownerCompany(owner: string): string {
  return OWNER_COMPANY_ALIASES[owner.toLowerCase()] ?? "";
}

function ownerOrganisation(prefix: "gh" | "hf", owner: string): string {
  const normalised = owner.toLowerCase().replace(/[^a-z0-9_.-]/g, "");
  return ownerCompany(normalised) || `${prefix}:${normalised}`;
}

function firstPathSegment(path: string): string {
  const segment = path.split("/").filter(Boolean)[0] ?? "";
  try { return decodeURIComponent(segment); } catch { return segment; }
}

function sourcePathSegments(path: string): string[] {
  return path.split("/").filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  });
}

const HUGGING_FACE_NON_OWNER_PATHS = new Set([
  "blog", "models", "datasets", "spaces", "papers", "docs", "learn", "pricing",
  "tasks", "chat", "join", "login", "settings", "organizations", "search",
  "collections", "posts", "audio", "video",
]);

/**
 * Classify a source by URL (or host) into its organisation, role relative to
 * the claim, and kind. Unlisted hosts are always relays: they are never treated
 * as independent, and never labelled as a vendor.
 */
export function classifySource(
  source: string | { url?: string | null; host?: string | null; path?: string | null },
  context: SourceContext = {},
): SourceClassification {
  let host = "";
  let path = "";
  let url = "";
  if (typeof source === "string") {
    const parsed = splitSourceInput(source);
    host = parsed.host;
    path = parsed.path;
    url = parsed.url;
  } else if (source && typeof source === "object") {
    if (source.url) {
      const parsed = splitSourceInput(String(source.url));
      host = parsed.host;
      path = parsed.path;
      url = parsed.url;
    } else {
      host = hostOf(source.host ?? "");
      path = String(source.path ?? "");
      url = String(source.host ?? "");
    }
  }
  if (!host) {
    return { url, host: "", organisation: "unknown", role: "relay", kind: "unknown" };
  }

  const canonicalHost = context.canonicalHost
    ? hostOf(context.canonicalHost)
    : hostOf(context.canonicalUrl ?? "");
  const isCanonical = Boolean(context.isCanonical || (canonicalHost && canonicalHost === host));

  const githubHost = host === "github.com" || host === "gist.github.com";
  if (githubHost) {
    const segments = sourcePathSegments(path);
    const owner = segments.length > 0 && !["features", "about", "pricing", "login", "signup", "orgs", "marketplace", "topics", "collections"].includes(segments[0].toLowerCase())
      ? segments[0] : "";
    if (owner) {
      const org = ownerOrganisation("gh", owner);
      const independent = INDEPENDENT_REPOSITORY_OWNERS.has(owner.toLowerCase()) || org === "mlcommons" || org === "epoch-ai";
      return {
        url,
        host,
        organisation: org,
        role: independent ? "independent" : "claimant",
        kind: independent ? "benchmark" : "repository",
      };
    }
    return { url, host, organisation: "github", role: "claimant", kind: "repository" };
  }
  if (host === "codeberg.org") {
    const owner = firstPathSegment(path);
    return {
      url,
      host,
      organisation: owner ? ownerOrganisation("gh", owner) : "codeberg",
      role: "claimant",
      kind: "repository",
    };
  }
  if (HUGGING_FACE_HOSTS.has(host)) {
    const segments = sourcePathSegments(path);
    const first = (segments[0] ?? "").toLowerCase();
    if (first === "blog") {
      return { url, host, organisation: "huggingface", role: "claimant", kind: "company_blog" };
    }
    if (segments.length >= 2 && !HUGGING_FACE_NON_OWNER_PATHS.has(first)) {
      const owner = segments[0];
      const org = ownerOrganisation("hf", owner);
      const independent = INDEPENDENT_REPOSITORY_OWNERS.has(owner.toLowerCase()) || org === "mlcommons" || org === "epoch-ai";
      return {
        url,
        host,
        organisation: org,
        role: independent ? "independent" : "claimant",
        kind: independent ? "benchmark" : "model_card",
      };
    }
    return { url, host, organisation: "huggingface", role: "relay", kind: "directory" };
  }
  if (host === "github.blog") {
    return { url, host, organisation: "github", role: "claimant", kind: "company_blog" };
  }
  if (PREPRINT_HOSTS.has(host)) {
    return {
      url,
      host,
      organisation: host === "arxiv.org" ? "arxiv" : host === "dl.acm.org" ? "acm" : "openreview",
      role: "claimant",
      kind: "preprint",
    };
  }

  const relay = findRelay(host);
  if (relay) {
    return { url, host, organisation: relay[1], role: "relay", kind: relay[2] };
  }

  const independentResearch = findOrg(host, INDEPENDENT_RESEARCH_HOSTS);
  if (independentResearch) {
    return {
      url,
      host,
      organisation: independentResearch,
      role: "independent",
      kind: independentResearch === "mlcommons" || independentResearch === "artificial-analysis" ? "benchmark" : "independent_research",
    };
  }

  const press = findOrg(host, PRESS_HOSTS);
  if (press) {
    return { url, host, organisation: press, role: "independent", kind: "press" };
  }

  const company = knownCompany(host);
  if (company) {
    const kind: SourceKind = /(?:^|\.)docs\./.test(host) || /\/docs?\b|api-docs|learn\./i.test(`${path} ${host}`)
      ? "official_docs" : "company_blog";
    return { url, host, organisation: company, role: "claimant", kind };
  }

  // An unlisted site (often a personal blog) is neither assumed to be independent
  // nor called a vendor, even when it is the story's own source.
  return {
    url,
    host,
    organisation: host.replace(/^www\./, ""),
    role: "relay",
    kind: "unknown",
  };
}

export function organisationForSource(
  source: string | { url?: string | null; host?: string | null },
  context: SourceContext = {},
): string {
  return classifySource(source, context).organisation;
}

/** US-spelling alias for callers that use "organization". */
export const organizationForSource = organisationForSource;

const ORGANISATION_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  google: "Google",
  nvidia: "NVIDIA",
  openai: "OpenAI",
  anthropic: "Anthropic",
  meta: "Meta",
  microsoft: "Microsoft",
  amazon: "Amazon",
  apple: "Apple",
  ibm: "IBM",
  together: "Together AI",
  mistral: "Mistral AI",
  cohere: "Cohere",
  stability: "Stability AI",
  xai: "xAI",
  groq: "Groq",
  ai21: "AI21 Labs",
  databricks: "Databricks",
  deepseek: "DeepSeek",
  kimi: "Kimi",
  zai: "Z.ai",
  signal: "Signal",
  go: "Go",
  github: "GitHub",
  huggingface: "Hugging Face",
  arxiv: "arXiv",
  acm: "ACM Digital Library",
  openreview: "OpenReview",
  "fermion-research": "Fermion Research",
  qwen: "Qwen",
  "mcp-radar": "MCP Radar",
  "product-hunt": "Product Hunt",
  bytebytego: "ByteByteGo",
  "hacker-news": "Hacker News",
  reddit: "Reddit",
  medium: "Medium",
  substack: "Substack",
  "dev-to": "DEV Community",
  x: "X",
  lobsters: "Lobsters",
  lesswrong: "LessWrong",
  youtube: "YouTube",
  "the-pragmatic-engineer": "The Pragmatic Engineer",
  stratechery: "Stratechery",
  "dwarkesh-podcast": "Dwarkesh Podcast",
  "yahoo-finance": "Yahoo Finance",
  "yahoo-news": "Yahoo News",
  reuters: "Reuters",
  "associated-press": "Associated Press",
  "the-verge": "The Verge",
  techcrunch: "TechCrunch",
  "ars-technica": "Ars Technica",
  wired: "Wired",
  bloomberg: "Bloomberg",
  "new-york-times": "The New York Times",
  "financial-times": "Financial Times",
  "the-register": "The Register",
  tomshardware: "Tom's Hardware",
  servethehome: "ServeTheHome",
  phoronix: "Phoronix",
  "simon-willison": "Simon Willison",
  semianalysis: "SemiAnalysis",
  "the-information": "The Information",
  zdnet: "ZDNET",
  "fast-company": "Fast Company",
  "wall-street-journal": "The Wall Street Journal",
  "the-guardian": "The Guardian",
  bbc: "BBC",
  cnbc: "CNBC",
  "business-insider": "Business Insider",
  "cbs-news": "CBS News",
  mashable: "Mashable",
  "macrumors": "MacRumors",
  "9to5mac": "9to5Mac",
  "ibtimes": "International Business Times UK",
  "techpowerup": "TechPowerUp",
  "notebookcheck": "Notebookcheck",
  "techspot": "TechSpot",
  "pc-guide": "PC Guide",
  "variety": "Variety",
  "new-republic": "The New Republic",
  "the-next-platform": "The Next Platform",
  "ieee-spectrum": "IEEE Spectrum",
  "kidscreen": "Kidscreen",
  "noema": "Noema",
  "tech-policy-press": "Tech Policy Press",
  "fox40": "FOX40",
  "the-city-reporter": "The City Reporter",
  hetzner: "Hetzner",
  openrouter: "OpenRouter",
  requesty: "Requesty",
  vulncheck: "VulnCheck",
  apiiro: "Apiiro",
  construct22: "Construct22",
  pandex: "Pandex",
  doubleai: "Double AI",
  "weightspace-labs": "Weightspace Labs",
  openface: "OpenFace",
  mlcommons: "MLCommons",
  "epoch-ai": "Epoch AI",
  lmsys: "LMSYS",
  "artificial-analysis": "Artificial Analysis",
  aisi: "AI Safety Institute",
  nist: "NIST",
  "mcp.liqiwa.com": "MCP Radar",
  "producthunt.com": "Product Hunt",
  "blog.bytebytego.com": "ByteByteGo",
  "news.ycombinator.com": "Hacker News",
};

export function displayOrganisationName(organisation: string): string {
  const mapped = ORGANISATION_DISPLAY_NAMES[organisation];
  if (mapped) return mapped;
  if (organisation.startsWith("gh:")) return `${organisation.slice(3)} (GitHub)`;
  if (organisation.startsWith("hf:")) return `${organisation.slice(3)} (Hugging Face)`;
  return organisation;
}

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function listNames(organisations: string[]): string {
  return organisations.map(displayOrganisationName).join(", ");
}

function reasonForGrade(
  status: EvidenceStatus,
  counts: GradeCounts,
): string {
  const claimants = counts.claimants;
  const independents = counts.independents;
  const relays = counts.relays;
  const relayNote = relays.length > 0
    ? ` ${plural(relays.length, "community or secondary source")} (${listNames(relays)}) did not raise the grade.`
    : "";
  if (status === "confirmed") {
    return `Counted ${plural(independents.length, "independent organisation")} (${listNames(independents)}) plus the claimant's primary source (${listNames(claimants)}).`;
  }
  if (status === "strongly_supported") {
    const claimantNote = claimants.length > 0
      ? ` alongside ${plural(claimants.length, "organisation behind the claim", "organisations behind the claim")} (${listNames(claimants)})`
      : " with no primary source on record";
    return `Counted ${plural(independents.length, "independent organisation")} (${listNames(independents)})${claimantNote}.`;
  }
  if (status === "provisionally_supported") {
    const claimantNote = claimants.length > 0
      ? ` alongside ${plural(claimants.length, "organisation behind the claim", "organisations behind the claim")} (${listNames(claimants)})`
      : " with no primary source on record";
    return `Counted ${plural(independents.length, "independent organisation")} (${listNames(independents)})${claimantNote}.`;
  }
  if (status === "vendor_reported") {
    return `Counted ${plural(claimants.length, "organisation")} describing ${claimants.length === 1 ? "its" : "their"} own work (${listNames(claimants)}) and no independent organisation reporting or testing the claim.${relayNote}`;
  }
  if (status === "community_reported") {
    if (relays.length > 0) {
      return `Reported by ${plural(relays.length, "community or secondary source")} (${listNames(relays)}); no primary source or independent organisation on record.`;
    }
    return "No claimant, independent or relay sources were recorded.";
  }
  return `Evidence grade recorded as ${status}.`;
}

function normaliseSourceEntry(entry: unknown): SourceClassification | null {
  if (typeof entry === "string") return classifySource(entry);
  if (!entry || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const roleAlias = typeof record.role === "string"
    ? ({ primary: "claimant", vendor: "claimant", press: "independent", community: "relay" } as Record<string, EvidenceRole>)[record.role] ?? record.role
    : "";
  if (typeof roleAlias === "string" && ["claimant", "independent", "relay"].includes(roleAlias)) {
    const host = String(record.host ?? hostOf(String(record.url ?? "")));
    return {
      url: String(record.url ?? ""),
      host,
      organisation: String(record.organisation ?? record.organization ?? host ?? "unknown"),
      role: roleAlias as EvidenceRole,
      kind: (typeof record.kind === "string" ? record.kind : "unknown") as SourceKind,
    };
  }
  if (typeof record.url === "string" || typeof record.host === "string") {
    return classifySource(
      { url: typeof record.url === "string" ? record.url : null, host: typeof record.host === "string" ? record.host : null },
      {
        isCanonical: Boolean(record.isCanonical),
        canonicalUrl: typeof record.canonicalUrl === "string" ? record.canonicalUrl : null,
        canonicalHost: typeof record.canonicalHost === "string" ? record.canonicalHost : null,
      },
    );
  }
  return null;
}

function uniqueOrganisations(
  sources: SourceClassification[],
  role: EvidenceRole,
): string[] {
  const set = new Set<string>();
  for (const source of sources) {
    if (source.role === role && source.organisation) set.add(source.organisation);
  }
  return [...set].sort((left, right) => displayOrganisationName(left).localeCompare(displayOrganisationName(right)));
}

/**
 * Grade a set of classified sources under the published evidence definitions.
 * Relays never raise a grade; organisations, not hosts, are counted.
 */
export function gradeEvidence(
  sources: ReadonlyArray<SourceClassification | string | Record<string, unknown>>,
  currentStatus = "unverified",
  options: GradeEvidenceOptions = {},
): GradeResult {
  const classifications = sources
    .map((entry) => normaliseSourceEntry(entry))
    .filter((entry): entry is SourceClassification => Boolean(entry));
  for (const test of options.independentTests ?? []) {
    const addition = independentTestSource(test, classifications);
    if (addition) classifications.push(addition);
  }
  const counts: GradeCounts = {
    claimants: uniqueOrganisations(classifications, "claimant"),
    independents: uniqueOrganisations(classifications, "independent"),
    relays: uniqueOrganisations(classifications, "relay"),
  };
  if (PRESERVED_EVIDENCE_STATUSES.has(currentStatus)) {
    return {
      status: currentStatus as EvidenceStatus,
      confidence: null,
      reason: `Preserved as ${currentStatus}; evidence grades are not recalculated for ${currentStatus} stories.`,
      counts,
      preserved: true,
    };
  }
  let status: EvidenceStatus;
  if (counts.independents.length >= 3 && counts.claimants.length >= 1) {
    status = "confirmed";
  } else if (counts.independents.length >= 2) {
    status = "strongly_supported";
  } else if (counts.independents.length >= 1) {
    status = "provisionally_supported";
  } else if (counts.claimants.length >= 1) {
    status = "vendor_reported";
  } else {
    status = "community_reported";
  }
  return {
    status,
    confidence: null,
    reason: reasonForGrade(status, counts),
    counts,
    preserved: false,
  };
}

/**
 * Compatibility wrapper used by corroboration tests/callers. Accepts either a
 * list of source strings/classifications or the legacy (tiers, distinctHosts,
 * currentStatus) shape.
 */
export function gradeFromEvidence(
  input: ReadonlyArray<unknown> | ReadonlySet<string>,
  second?: number | string,
  third?: string,
): GradeResult {
  if (input instanceof Set) {
    const classifications: SourceClassification[] = [];
    const hasClaimant = input.has("primary") || input.has("vendor");
    const hasRelay = input.has("community");
    const hasIndependent = input.has("press");
    const distinctHosts = typeof second === "number" ? second : input.size;
    if (hasIndependent) {
      const otherRoles = (hasClaimant ? 1 : 0) + (hasRelay ? 1 : 0);
      const independentCount = Math.max(1, distinctHosts - otherRoles);
      for (let index = 1; index <= independentCount; index += 1) {
        classifications.push({
          url: "",
          host: `legacy-press-${index}`,
          organisation: `legacy-press-${index}`,
          role: "independent",
          kind: "press",
        });
      }
    }
    if (hasClaimant) {
      classifications.push({ url: "", host: "legacy-claimant", organisation: "legacy-claimant", role: "claimant", kind: "unknown" });
    }
    if (hasRelay) {
      classifications.push({ url: "", host: "legacy-community", organisation: "legacy-community", role: "relay", kind: "unknown" });
    }
    const currentStatus = typeof third === "string" ? third : typeof second === "string" ? second : "unverified";
    return gradeEvidence(classifications, currentStatus);
  }
  const currentStatus = typeof second === "string" ? second : third ?? "unverified";
  return gradeEvidence(input as ReadonlyArray<SourceClassification | string | Record<string, unknown>>, currentStatus);
}

export function evidenceStatusForSourceClass(sourceClass: string): string {
  if (sourceClass === "vendor_official" || sourceClass === "primary_research" || sourceClass === "primary_technical") {
    return "vendor_reported";
  }
  if (sourceClass === "independent_press") return "provisionally_supported";
  if (sourceClass === "community_reported") return "community_reported";
  return "unverified";
}
