/**
 * Shared helpers for the editorial pipeline: read-only D1 queries and the
 * story topic/source_class validation rules used by both the published-story
 * backfill and the review-story enqueue step.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TraceBriefingPacket, VerbatimClaim } from "./types.ts";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

export type StoryTopic = TraceBriefingPacket["story"]["topic"];
export type StorySourceClass = TraceBriefingPacket["story"]["source_class"];
export type ClaimKind = NonNullable<VerbatimClaim["claim_kind"]>;

export const VALID_STORY_TOPICS: ReadonlySet<string> = new Set([
  "models",
  "hardware",
  "engines",
  "security",
  "research",
  "agents",
  "policy",
  "general",
]);

export const VALID_STORY_SOURCE_CLASSES: ReadonlySet<string> = new Set([
  "vendor_official",
  "primary_research",
  "primary_technical",
  "independent_press",
  "community_reported",
  "external_source",
]);

export const VALID_CLAIM_KINDS: ReadonlySet<string> = new Set([
  "vendor_claim",
  "primary_artifact",
  "independent_measurement",
  "community_report",
  "licence_or_config",
]);

export function normalizeStoryTopic(value: unknown): StoryTopic {
  const candidate = String(value ?? "").toLowerCase();
  return VALID_STORY_TOPICS.has(candidate) ? (candidate as StoryTopic) : "general";
}

export function normalizeStorySourceClass(value: unknown): StorySourceClass {
  const candidate = String(value ?? "");
  return VALID_STORY_SOURCE_CLASSES.has(candidate)
    ? (candidate as StorySourceClass)
    : "external_source";
}

export function defaultClaimKindForSourceClass(
  sourceClass: StorySourceClass | string | null | undefined,
): ClaimKind {
  return sourceClass === "vendor_official"
    ? "vendor_claim"
    : sourceClass === "primary_research"
      ? "primary_artifact"
      : "community_report";
}

export function normalizeClaimKind(
  value: unknown,
  sourceClass: StorySourceClass | string | null | undefined,
): ClaimKind {
  return typeof value === "string" && VALID_CLAIM_KINDS.has(value)
    ? (value as ClaimKind)
    : defaultClaimKindForSourceClass(sourceClass);
}

/** Read-only D1 query via the existing wrangler CLI pattern. */
export function queryD1<T>(db: string, sql: string): T[] {
  const out = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", db, "--remote", "--json", "--command", sql],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  const start = out.indexOf("[");
  const end = out.lastIndexOf("]");
  const parsed = JSON.parse(start >= 0 && end > start ? out.slice(start, end + 1) : out);
  return parsed?.[0]?.results ?? [];
}
