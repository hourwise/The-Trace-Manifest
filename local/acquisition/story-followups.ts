/**
 * Pure follow-up matching for released model names, exact versions and
 * independent tests. No network or model calls: every decision is a
 * deterministic heuristic shared by the corroboration job and the admin
 * evidence review page.
 */
import { classifySource, hostOf, organisationMatchKey } from "../../src/lib/server/evidence-grade.ts";

export type FollowUpType = "same_event" | "own_material" | "independent_test" | "follow_up_news" | "related";

export interface ExtractedModelName {
  /** Normalised exact identity: lowercase name words, exact version, exact qualifiers. */
  key: string;
  label: string;
}

export interface IndependentTestSignals {
  hardware: string[];
  settings: string[];
  numbers: string[];
  isIndependentTest: boolean;
}

export interface FollowUpStoryLike {
  id: number;
  title: string;
  summary?: string | null;
  canonical_url?: string | null;
  published_at?: string | null;
  created_at?: string | null;
  slug?: string | null;
  source_class?: string | null;
  evidence_status?: string | null;
}

export interface FollowUpItemLike {
  id: number;
  url: string;
  title: string;
  summary?: string | null;
  published_at?: string | null;
  fetched_at?: string | null;
  source_id?: number | null;
}

export interface FollowUpCandidate {
  storyId: number;
  storySlug: string;
  storyTitle: string;
  storyUrl: string;
  itemId: number;
  itemTitle: string;
  itemUrl: string;
  matchedModels: string[];
  whyMatched: string;
  proposedType: FollowUpType;
  autoLinked: boolean;
  sameOrganisation: boolean;
  strictTitle: boolean;
  independentSignals: IndependentTestSignals;
}

const NAME_STOP = new Set([
  "a", "an", "the", "and", "or", "but", "for", "from", "with", "without", "into", "onto",
  "of", "to", "in", "at", "by", "as", "is", "are", "was", "were", "be", "been", "being",
  "has", "have", "had", "do", "does", "did", "will", "would", "can", "could", "may", "might",
  "must", "should", "not", "also", "only", "more", "most", "less", "than", "then", "when",
  "where", "which", "while", "who", "what", "how", "why", "it", "we", "you", "they", "them",
  "he", "she", "all", "any", "some", "each", "every", "other", "such", "via", "per",
  "over", "under", "between", "during", "after", "before", "about", "against", "through",
  "this", "that", "these", "those", "its", "their", "our", "your", "his", "her", "new",
  "model", "models", "release", "releases", "released", "launch", "launches", "launched",
  "announce", "announces", "announced", "introduce", "introduces", "introduced", "unveil",
  "unveils", "unveiled", "adds", "added", "now", "available", "update", "updates", "updated",
  "report", "reports", "reported", "paper", "guide", "research", "news", "says", "show",
  "shows", "introducing", "announcing", "releasing", "launching", "claims", "claim",
  "throughput", "token", "tokens", "seconds", "second", "compressed", "parameters",
  "parameter", "billion", "million", "faster", "slower", "speed", "latency", "benchmark",
  "part", "episode", "chapter", "phase", "stage", "step", "section", "issue", "volume",
  "ai", "llm", "llms", "gpu", "gpus", "cpu", "cpus", "tpu", "tpus", "wall", "street",
  "january", "february", "march", "april", "may", "june", "july", "august", "september",
  "october", "november", "december",
]);

const ORG_PREFIX = new Set([
  "google", "alphabet", "openai", "anthropic", "meta", "facebook", "microsoft", "nvidia",
  "mistral", "cohere", "stability", "amazon", "aws", "apple", "ibm", "deepseek", "alibaba",
  "qwen", "moonshot", "zhipu", "zai", "xai", "x", "together", "databricks", "groq", "kimi",
  "fermion", "hugging", "huggingface", "github", "azure", "huawei", "baidu", "bytedance",
  "minimax", "reka", "liquid", "ai21", "nous", "allen", "stanford", "mit",
]);

const CONNECTORS = new Set(["and", "or", "with", "plus"]);

const VARIANT_WORDS = new Set([
  "flash", "lite", "pro", "mini", "nano", "max", "ultra", "turbo", "vision", "omni",
  "cyber", "next", "instruct", "chat", "reasoning", "thinking", "preview", "coder", "air",
  "sonnet", "opus", "haiku", "astra", "sol", "neon", "helium", "titanium", "fable", "mythos",
  "glimmer", "ember", "vibe", "discovery", "transcribe", "image", "audio", "video", "code",
  "large", "small", "medium", "base", "deep", "research", "distill", "instant", "fast",
  "reasoner", "moderation", "embed", "embedding", "rerank", "voice", "speech", "realtime",
  "hydrogen", "titanium", "helium", "decision", "preview", "experimental", "beta", "alpha",
]);

const QUALIFIER_STOP = new Set([
  ...NAME_STOP,
  "demonstrates", "demonstrated", "shows", "shown", "claims", "claimed", "removes", "removed",
  "charges", "charged", "cuts", "cut", "hits", "tops", "topped", "beats", "beat", "scores",
  "scored", "runs", "running", "works", "working", "supports", "supported", "available",
  "released", "releases", "introduces", "introduced", "announces", "announced", "launches",
  "launched", "expands", "extended", "extends", "changes", "changed", "pricing", "price",
  "benchmark", "benchmarks", "performance", "faster", "slower", "cheaper", "first", "new",
  "gets", "get", "gives", "give", "uses", "using", "used", "adds", "added", "offers",
  "provides", "brings", "takes", "makes", "builds", "writes", "finds", "found", "reports",
  "says", "tells", "asks", "lets", "allows", "enables", "requires", "needs", "wants",
  "vs", "versus", "than", "then", "when", "where", "which", "while", "who", "what", "how",
  "why", "is", "are", "was", "were", "be", "been", "being", "has", "have", "had", "do",
  "does", "did", "will", "would", "can", "could", "may", "might", "must", "should", "not",
  "no", "yes", "also", "only", "more", "most", "less", "least", "very", "just", "still",
  "even", "ever", "never", "always", "often", "here", "there", "today", "tomorrow",
  "yesterday", "week", "month", "year", "day", "days", "time", "times", "one", "two",
  "three", "four", "five", "six", "seven", "eight", "nine", "ten", "billion", "million",
]);

const MODEL_NAME_BLOCKLIST = new Set([
  "rtx", "gtx", "rx", "gpu", "cpu", "tpu", "ddr", "usb", "wifi", "bluetooth", "chrome",
  "ios", "android", "iphone", "macbook", "windows", "linux", "ubuntu", "python", "node",
  "react", "next", "vue", "angular", "java", "go", "rust", "typescript", "javascript",
]);

const HARDWARE_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:rtx|gtx|rx)\s?\d{3,4}(?:\s?(?:ti|super))?\b/gi,
  /\b(?:3060|3070|3080|3090|4060|4070|4080|4090|5060|5070|5080|5090)(?:\s?(?:ti|super))?\b/gi,
  /\b(?:a100|a6000|a40|h100|h200|h800|b100|b200|b300|gb200|gb300|l40s?|l4|mi300x?|mi325x?|mi250x?)\b/gi,
  /\b(?:m1|m2|m3|m4|m5)(?:\s?(?:pro|max|ultra))?\b/gi,
  /\b(?:apple silicon|macbook|mac mini|mac studio|imac|raspberry pi|dgx|workstation|laptop|desktop|server|ryzen|threadripper|epyc|xeon)\b/gi,
  /\b(?:intel|amd|nvidia|geforce|radeon|arc)\s+[a-z0-9-]+\b/gi,
  /\b\d+\s*x\s*(?:rtx|gpu|h100|h200|b200|gb300|a100)\b/gi,
];

const SETTINGS_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:q[23458]_[k0-9a-z_]+|q[248]|iq[1-4]_[a-z0-9_]+|fp8|fp16|bf16|fp32|int4|int8|nf4|awq|gptq|exl2)\b/gi,
  /\b(?:\d+|two|three|four|five|six|eight)[- ]bit\b/gi,
  /\b(?:quant(?:i[sz]ed|i[sz]ation)?|gguf|ggml|unmodified|full precision|half precision)\b/gi,
  /\b(?:context|ctx|sequence length|seq len|batch size|batch|concurrency|temperature|top[-_ ]?p|top[-_ ]?k|max tokens|prompt|kv cache|offload|tensor parallel|pipeline parallel|flash[- ]?attention)\b/gi,
  /\b(?:tp|pp|ngl|gpu[-_ ]?layers|n[-_ ]?gpu[-_ ]?layers)\s*[=:]?\s*\d+\b/gi,
];

const MEASUREMENT_NUMBER_PATTERNS: ReadonlyArray<RegExp> = [
  /\b\d+(?:\.\d+)?\s*(?:%|x\b|×|tokens?\s*\/\s*s|tok\s*\/\s*s|t\s*\/\s*s|ms\b|seconds?\b|s\b|gb\b|gib\b|tb\b|mb\b|mib\b|points?\b|tflops?\b|watts?\b|w\b|fps\b|[bB]\b|m\b|k\b)/gi,
  /\b(?:score|scores|scored|benchmark|throughput|latency|speed|faster|slower|seconds|tokens per second|accuracy|decode|prefill)\b[^.\n]{0,24}\d+(?:\.\d+)?/gi,
  /\b\d+(?:\.\d+)?\s*(?:times|points?|percent)\b/gi,
];

function decodeEntities(text: string): string {
  return String(text ?? "")
    .replace(/<!\[CDATA\[|\]\]>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_m, code) => {
      const value = Number(code);
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, code) => {
      const value = parseInt(code, 16);
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : " ";
    })
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

interface ParsedToken {
  kind: "word" | "version" | "other";
  raw: string;
  lower: string;
  version?: string;
  labelVersion?: string;
}

function parsePiece(piece: string): ParsedToken[] {
  if (!piece) return [];
  const text = piece.trim();
  if (!text) return [];
  // Letter prefix immediately followed by a number (Qwen3.8, GPT6, MiniMax4).
  const inline = text.match(/^([A-Za-z]{2,}?)(\d.*)$/);
  if (inline) {
    return [
      { kind: "word", raw: inline[1], lower: inline[1].toLowerCase() },
      ...parsePiece(inline[2]),
    ];
  }
  const decimal = text.match(/^(v?)(\d+(?:\.\d+)*)([A-Za-z]*)$/i);
  if (decimal) {
    // A single uppercase letter directly before the number (K3.2, M4) is a
    // version label; a lowercase build prefix such as b9977 is not a model.
    if (decimal[3] && /^[A-Z]$/.test(decimal[3])) {
      return [{ kind: "other", raw: text, lower: text.toLowerCase() }];
    }
    // Large standalone integers are measurements, dates or hardware numbers,
    // not model versions. Dotted versions (4.1) and small integer generations
    // (GPT-6, GLM-5, Neutrino-2) remain version tokens.
    if (!decimal[2].includes(".") && Number(decimal[2]) >= 100) {
      return [{ kind: "other", raw: text, lower: text.toLowerCase() }];
    }
    const suffix = decimal[3].toLowerCase();
    return [{
      kind: "version",
      raw: text,
      lower: text.toLowerCase(),
      version: `${decimal[2]}${suffix}`,
      labelVersion: text,
    }];
  }
  const singleUpperPrefix = text.match(/^([A-Z])(\d+(?:\.\d+)*)$/);
  if (singleUpperPrefix) {
    return [{
      kind: "version",
      raw: text,
      lower: text.toLowerCase(),
      version: singleUpperPrefix[2],
      labelVersion: text,
    }];
  }
  if (/^[A-Za-z][A-Za-z0-9.]*$/.test(text)) {
    return [{ kind: "word", raw: text, lower: text.toLowerCase() }];
  }
  return [{ kind: "other", raw: text, lower: text.toLowerCase() }];
}

function tokenize(text: string): ParsedToken[] {
  const decoded = decodeEntities(text);
  const out: ParsedToken[] = [];
  for (const match of decoded.matchAll(/[A-Za-z0-9]+(?:[._+\-][A-Za-z0-9]+)*/g)) {
    const token = match[0];
    const pieces = token.split(/[-_/]+/).filter(Boolean);
    for (const piece of pieces) {
      out.push(...parsePiece(piece));
    }
  }
  return out;
}

function isVersionToken(token: ParsedToken): token is ParsedToken & { kind: "version"; version: string } {
  return token.kind === "version" && typeof token.version === "string";
}

function isWordToken(token: ParsedToken): boolean {
  return token.kind === "word";
}

function normaliseWord(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function collectQualifiers(tokens: ParsedToken[], start: number): { qualifiers: ParsedToken[]; next: number } {
  const qualifiers: ParsedToken[] = [];
  let index = start;
  while (index < tokens.length && qualifiers.length < 3) {
    const token = tokens[index];
    if (!isWordToken(token) || token.kind !== "word") break;
    const lower = token.lower;
    if (QUALIFIER_STOP.has(lower)) break;
    if (!VARIANT_WORDS.has(lower)) break;
    if (MODEL_NAME_BLOCKLIST.has(lower)) break;
    qualifiers.push(token);
    index += 1;
  }
  return { qualifiers, next: index };
}

/**
 * Extract exact product/model names with versions. Punctuation and case are
 * normalised; the version and every qualifier (e.g. Flash vs Flash Lite) must
 * match exactly. URLs contribute Hugging Face and GitHub repository names.
 */
export function extractModelNames(text: string | null | undefined, url?: string | null): ExtractedModelName[] {
  const found = new Map<string, ExtractedModelName>();
  const add = (key: string, label: string) => {
    const trimmed = key.trim();
    if (!trimmed || found.has(trimmed)) return;
    found.set(trimmed, { key: trimmed, label: label.trim() || trimmed });
  };

  const segments = decodeEntities(text ?? "").split(/\n+|(?<=[.!?])\s+/).filter((segment) => segment.trim().length > 0);
  for (const segment of segments) {
    const tokens = tokenize(segment);
    const consumed = new Set<number>();
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (!isVersionToken(token) || consumed.has(index)) continue;
      // A version directly after another version is a size/date fragment (27B,
      // 1214), not a new product identity.
      if (index > 0 && tokens[index - 1].kind === "version") continue;

      const nameTokens: ParsedToken[] = [];
      let cursor = index - 1;
      while (cursor >= 0 && nameTokens.length < 2) {
        const previous = tokens[cursor];
        if (previous.kind === "version" || previous.kind === "other" || consumed.has(cursor)) {
          cursor -= 1;
          continue;
        }
        if (previous.kind !== "word") break;
        const lower = previous.lower;
        if (CONNECTORS.has(lower)) {
          cursor -= 1;
          continue;
        }
        if (NAME_STOP.has(lower)) break;
        if (ORG_PREFIX.has(lower) && nameTokens.length > 0) break;
        nameTokens.unshift(previous);
        if (ORG_PREFIX.has(lower)) break;
        cursor -= 1;
      }
      if (nameTokens.length === 0) continue;
      const nameWords = nameTokens.map((name) => normaliseWord(name.raw)).filter(Boolean);
      if (nameWords.length === 0) continue;
      if (nameWords.some((word) => word.length < 2)) continue;
      if (nameWords.every((word) => MODEL_NAME_BLOCKLIST.has(word))) continue;
      if (nameWords.some((word) => word === "nvidia" || word === "amd" || word === "intel") && !/^[a-z]/i.test(token.labelVersion ?? "")) continue;

      const { qualifiers, next } = collectQualifiers(tokens, index + 1);
      const qualifierWords = qualifiers.map((qualifier) => normaliseWord(qualifier.raw)).filter(Boolean);
      const key = [...nameWords, token.version, ...qualifierWords].join(" ");
      const label = [
        ...nameTokens.map((name) => name.raw),
        token.labelVersion ?? token.raw,
        ...qualifiers.map((qualifier) => qualifier.raw),
      ].join(" ").replace(/\s+/g, " ").trim();
      add(key, label);

      consumed.add(index);
      for (let offset = index + 1; offset < next; offset += 1) consumed.add(offset);
      index = next - 1;
    }
  }

  // Hugging Face / GitHub repository names are released identities too.
  if (url) {
    for (const extracted of extractRepositoryModelNames(url)) add(extracted.key, extracted.label);
  }
  return [...found.values()];
}

function extractRepositoryModelNames(rawUrl: string): ExtractedModelName[] {
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { return []; }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const segments = parsed.pathname.split("/").filter(Boolean).map((segment) => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  });
  let repo = "";
  if (host === "huggingface.co" || host === "hf.co") {
    const first = (segments[0] ?? "").toLowerCase();
    if (first === "models" && segments.length >= 3) repo = segments[2];
    else if (segments.length >= 2 && !["blog", "datasets", "spaces", "papers", "docs", "learn", "pricing", "tasks", "chat", "organizations", "collections", "posts", "search"].includes(first)) {
      repo = segments[1];
    }
  } else if (host === "github.com" || host === "gist.github.com" || host === "codeberg.org") {
    if (["features", "about", "pricing", "login", "signup", "orgs", "marketplace", "topics", "collections"].includes((segments[0] ?? "").toLowerCase())) return [];
    if (segments.length >= 2) repo = segments[1];
  }
  if (!repo) return [];
  const repoText = repo
    .replace(/\.git$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b([A-Za-z]?\d+)\s+(\d+)\b/g, "$1.$2");
  return extractModelNames(repoText, null);
}

export function modelKeyOverlap(a: ExtractedModelName[], b: ExtractedModelName[]): { keys: string[]; labels: string[] } {
  const aKeys = new Map(a.map((entry) => [entry.key, entry.label]));
  const keys: string[] = [];
  const labels: string[] = [];
  for (const entry of b) {
    if (!aKeys.has(entry.key)) continue;
    keys.push(entry.key);
    labels.push(aKeys.get(entry.key) ?? entry.label);
  }
  return {
    keys: [...new Set(keys)],
    labels: [...new Set(labels)],
  };
}

export function parseFollowUpDate(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > Date.UTC(2020, 0, 1) ? ms : null;
}

export function independentTestSignals(text: string | null | undefined): IndependentTestSignals {
  const decoded = decodeEntities(text ?? "");
  const collect = (patterns: ReadonlyArray<RegExp>): string[] => {
    const values = new Set<string>();
    for (const pattern of patterns) {
      const regex = new RegExp(pattern.source, pattern.flags);
      for (const match of decoded.matchAll(regex)) {
        const value = String(match[0]).trim().replace(/\s+/g, " ");
        if (value) values.add(value);
      }
    }
    return [...values].slice(0, 8);
  };
  const hardware = collect(HARDWARE_PATTERNS);
  const settings = collect(SETTINGS_PATTERNS);
  const numbers = collect(MEASUREMENT_NUMBER_PATTERNS);
  return {
    hardware,
    settings,
    numbers,
    isIndependentTest: hardware.length > 0 && settings.length > 0 && numbers.length > 0,
  };
}

export function organisationForUrl(url: string | null | undefined, canonicalUrl?: string | null): string {
  if (!url) return "unknown";
  const canonicalHost = canonicalUrl ? hostOf(canonicalUrl) : "";
  return classifySource(url, {
    canonicalHost,
    canonicalUrl: canonicalUrl ?? null,
  }).organisation;
}

export function sameOrganisation(storyUrl: string | null | undefined, itemUrl: string | null | undefined): boolean {
  if (!storyUrl || !itemUrl) return false;
  if (hostOf(storyUrl) === hostOf(itemUrl)) return true;
  const story = classifySource(storyUrl, { isCanonical: true });
  const item = classifySource(itemUrl, {
    canonicalHost: hostOf(storyUrl),
    canonicalUrl: storyUrl,
  });
  if (!story.organisation || !item.organisation) return false;
  if (story.organisation === "unknown" || item.organisation === "unknown") return false;
  return organisationMatchKey(story.organisation) === organisationMatchKey(item.organisation);
}

export function isOwnMaterialSource(itemUrl: string | null | undefined): boolean {
  if (!itemUrl) return false;
  let parsed: URL;
  try { parsed = new URL(itemUrl); } catch { return false; }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "huggingface.co" || host === "hf.co") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    return segments.length >= 2 && !["blog", "datasets", "spaces", "papers", "docs", "learn", "pricing", "tasks", "organizations", "collections", "posts", "search"].includes((segments[0] ?? "").toLowerCase());
  }
  if (host === "github.com" || host === "gist.github.com" || host === "codeberg.org") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    return segments.length >= 2 && !["features", "about", "pricing", "login", "signup", "orgs", "marketplace", "topics", "collections"].includes((segments[0] ?? "").toLowerCase());
  }
  const kind = classifySource(itemUrl).kind;
  if (kind === "official_docs") return true;
  if (kind === "model_card" || kind === "repository") return true;
  return /(^|\.)docs\./i.test(host) || /\/docs?(?:\/|$|#|\?)/i.test(parsed.pathname) || /\b(?:model card|documentation|docs|api reference)\b/i.test(itemUrl);
}

const CONTENT_STOP = new Set([
  "about", "after", "again", "against", "also", "among", "another", "around", "because",
  "before", "being", "between", "build", "building", "builds", "could", "every", "first",
  "found", "from", "getting", "gives", "going", "great", "guide", "have", "having", "here",
  "into", "just", "know", "large", "latest", "launch", "launched", "launches", "local",
  "make", "makes", "making", "model", "models", "more", "most", "much", "need", "needs",
  "news", "next", "open", "other", "over", "paper", "people", "post", "really", "release",
  "released", "releases", "report", "reported", "reports", "research", "running", "says",
  "should", "show", "shows", "some", "source", "sources", "still", "story", "support",
  "supports", "system", "systems", "that", "their", "them", "then", "there", "these",
  "they", "thing", "think", "this", "those", "through", "time", "today", "tool", "tools",
  "update", "updated", "updates", "using", "version", "very", "want", "week", "well",
  "what", "when", "where", "which", "while", "will", "with", "work", "working", "works",
  "world", "would", "year", "your", "introduces", "introduced", "announces", "announced",
]);

function contentTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of decodeEntities(text).toLowerCase().matchAll(/[a-z][a-z0-9.+_-]{2,}/g)) {
    const token = match[0].replace(/^[._-]+|[._-]+$/g, "");
    if (token.length >= 3 && !CONTENT_STOP.has(token)) out.add(token);
  }
  return out;
}

export function looksLikeSameEvent(storyTitle: string, itemTitle: string): boolean {
  const a = contentTokens(storyTitle);
  const b = contentTokens(itemTitle);
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  const minLen = Math.min(a.size, b.size);
  const jaccard = shared / Math.max(1, a.size + b.size - shared);
  const containment = shared / Math.max(1, minLen);
  return shared >= 3 || (shared >= 2 && (jaccard >= 0.45 || containment >= 0.75));
}

function hasFollowUpMarker(text: string): boolean {
  return /\b(?:update[sd]?|follow[- ]?up|now available|available|adds?|added|launches?|launched|releases?|released|announces?|announced|introduces?|introduced|expands?|extends?|cuts?|changes?|changes|removes?|deprecat\w*|retir\w*|pricing|price|benchmark\w*|tops?|beats?|scores?|ships?|supports?|rolls? out|general availability|ga\b|preview)\b/i.test(text);
}

export interface ClassifyFollowUpInput {
  storyTitle: string;
  itemTitle: string;
  storyUrl?: string | null;
  itemUrl?: string | null;
  storyDate?: string | null;
  itemDate?: string | null;
  matchedModels: string[];
  strictTitle?: boolean;
  sameOrganisation?: boolean;
  ownMaterialKind?: boolean;
  independentSignals?: IndependentTestSignals;
}

export interface ClassifyFollowUpResult {
  type: FollowUpType;
  whyMatched: string;
  independentSignals: IndependentTestSignals;
  autoLinked: boolean;
}

export function classifyFollowUp(input: ClassifyFollowUpInput): ClassifyFollowUpResult {
  const signals = input.independentSignals ?? independentTestSignals(`${input.itemTitle} ${input.storyTitle}`);
  const matched = input.matchedModels.filter(Boolean);
  const reasons: string[] = [];
  if (matched.length > 0) {
    reasons.push(`Exact model match: ${matched.slice(0, 3).join(", ")}.`);
  }
  if (input.strictTitle) reasons.push("Existing strict title rule also matches.");
  const sameOrg = Boolean(input.sameOrganisation);
  const ownKind = Boolean(input.ownMaterialKind);
  if (sameOrg) reasons.push("Same organisation.");
  if (ownKind) reasons.push("Model card, repository or documentation page.");
  if (signals.isIndependentTest) {
    reasons.push(`Reports measurements with hardware (${signals.hardware.slice(0, 2).join(", ")}), settings (${signals.settings.slice(0, 2).join(", ")}) and numbers (${signals.numbers.slice(0, 2).join(", ")}).`);
  }
  const itemMs = parseFollowUpDate(input.itemDate);
  const storyMs = parseFollowUpDate(input.storyDate);
  const notOlder = storyMs === null || itemMs === null || itemMs >= storyMs;

  let type: FollowUpType;
  if (sameOrg) {
    type = "own_material";
  } else if (signals.isIndependentTest) {
    type = "independent_test";
  } else if (input.strictTitle) {
    type = "same_event";
  } else if (looksLikeSameEvent(input.storyTitle, input.itemTitle)) {
    type = "same_event";
  } else if (notOlder && hasFollowUpMarker(`${input.itemTitle} ${input.storyTitle}`)) {
    type = "follow_up_news";
  } else {
    type = "related";
  }

  const autoLinked = Boolean(
    (input.strictTitle || (sameOrg && ownKind)) && (input.strictTitle || matched.length > 0),
  );
  return {
    type,
    whyMatched: reasons.join(" ") || "Shared exact model name and version.",
    independentSignals: signals,
    autoLinked,
  };
}

export function buildFollowUpCandidate(
  story: FollowUpStoryLike,
  item: FollowUpItemLike,
  matched: ExtractedModelName[],
  options: { strictTitle?: boolean } = {},
): FollowUpCandidate | null {
  const storyModels = extractModelNames(
    `${story.title ?? ""}\n${story.summary ?? ""}`,
    story.canonical_url ?? null,
  );
  const itemModels = extractModelNames(
    item.title ?? "",
    item.url ?? null,
  );
  const overlap = modelKeyOverlap(storyModels, itemModels);
  if (overlap.keys.length === 0) return null;
  const sameOrg = sameOrganisation(story.canonical_url, item.url);
  const ownKind = isOwnMaterialSource(item.url);
  const signals = independentTestSignals(`${item.title ?? ""} ${item.summary ?? ""}`);
  const classification = classifyFollowUp({
    storyTitle: story.title,
    itemTitle: item.title,
    storyUrl: story.canonical_url,
    itemUrl: item.url,
    storyDate: story.published_at ?? story.created_at,
    itemDate: item.published_at ?? null,
    matchedModels: overlap.labels.length > 0 ? overlap.labels : matched.map((entry) => entry.label),
    strictTitle: options.strictTitle ?? false,
    sameOrganisation: sameOrg,
    ownMaterialKind: ownKind,
    independentSignals: signals,
  });
  return {
    storyId: Number(story.id),
    storySlug: String(story.slug ?? ""),
    storyTitle: story.title ?? "",
    storyUrl: story.canonical_url ?? "",
    itemId: Number(item.id),
    itemTitle: item.title ?? "",
    itemUrl: item.url ?? "",
    matchedModels: overlap.labels.length > 0 ? overlap.labels : overlap.keys,
    whyMatched: classification.whyMatched,
    proposedType: classification.type,
    autoLinked: classification.autoLinked,
    sameOrganisation: sameOrg,
    strictTitle: Boolean(options.strictTitle),
    independentSignals: classification.independentSignals,
  };
}
