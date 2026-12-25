// TRACE V1 CONTENT-READY-03: manual social-post capture.
//
// A captured post is an attributed discovery signal, never proof (ADR 0009).
// The editor supplies the post text; TRACE stores it as supplied and never
// treats it as verified. Normalisation exists only to derive a stable
// platform/post identity, so one post is never stored twice and two different
// posts are never merged. The exact submitted URL is always retained as the
// original reference.
import { publicCaptureUrl, sha256 } from "./capture-receipt";

export const SOCIAL_PLATFORMS = [
  "reddit", "x", "bluesky", "mastodon", "linkedin", "youtube", "github-discussion", "forum", "other-approved",
] as const;
export type SocialPlatform = typeof SOCIAL_PLATFORMS[number];

export function isSocialPlatform(value: string): value is SocialPlatform {
  return (SOCIAL_PLATFORMS as readonly string[]).includes(value);
}

/** Platforms with no stable public post identifier: the exact URL is the identity. */
const GENERIC_PLATFORMS = new Set<SocialPlatform>(["forum", "other-approved"]);

export const MAX_SOCIAL_URL = 2048;
export const MAX_SOCIAL_POST_TEXT = 8000;
export const MAX_SOCIAL_NOTES = 4000;
export const MAX_SOCIAL_REASON = 1000;
export const MAX_SOCIAL_AUTHOR = 200;

export interface SocialPostIdentity {
  platform: SocialPlatform;
  /** The platform's own post/status identifier when the URL shape is recognised. */
  platformPostId: string | null;
  /** Unique across platforms; the de-duplication key written to social_signals. */
  identityKey: string;
  /** False when the URL did not match the platform's post shape (generic or fallback). */
  platformShapeMatched: boolean;
}

interface MatchedKey { postId: string | null; key: string }

/** Lower-case host without a mobile/legacy/www label, so old.reddit.com is reddit.com. */
function bareHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/^(www|old|new|np|i|m|mobile|music)\./, "");
}

function pathSegments(url: URL): string[] {
  return url.pathname.split("/").filter(Boolean);
}

function redditKey(url: URL): MatchedKey | null {
  const host = bareHost(url);
  const segments = pathSegments(url);
  const lower = segments.map((segment) => segment.toLowerCase());
  if (host === "redd.it") {
    const id = segments[0];
    return id ? { postId: id, key: id } : null;
  }
  if (host !== "reddit.com") return null;
  // /r/<sub>/comments/<post>/<slug>[/<comment>] — a comment permalink is its own post.
  if (lower[0] === "r" && lower[2] === "comments" && segments[3]) {
    const comment = segments.length >= 6 ? segments[5] : null;
    return comment ? { postId: segments[3], key: `${segments[3]}/${comment}` } : { postId: segments[3], key: segments[3] };
  }
  // /comments/<post>/<slug>[/<comment>] — the short-redirect shape.
  if (lower[0] === "comments" && segments[1]) {
    const comment = segments.length >= 4 ? segments[3] : null;
    return comment ? { postId: segments[1], key: `${segments[1]}/${comment}` } : { postId: segments[1], key: segments[1] };
  }
  // /r/<sub>/s/<token> — a share link that TRACE never follows or resolves.
  if (lower[0] === "r" && lower[2] === "s" && segments[3]) {
    return { postId: null, key: `share/${segments[3]}` };
  }
  return null;
}

function xKey(url: URL): MatchedKey | null {
  const host = bareHost(url);
  if (host !== "x.com" && host !== "twitter.com") return null;
  const segments = pathSegments(url);
  const lower = segments.map((segment) => segment.toLowerCase());
  if ((lower[1] === "status" || lower[1] === "statuses") && segments[2]) {
    return { postId: segments[2], key: segments[2] };
  }
  if (lower[0] === "i" && lower[1] === "web" && lower[2] === "status" && segments[3]) {
    return { postId: segments[3], key: segments[3] };
  }
  return null;
}

function blueskyKey(url: URL): MatchedKey | null {
  if (bareHost(url) !== "bsky.app") return null;
  const segments = pathSegments(url);
  const lower = segments.map((segment) => segment.toLowerCase());
  if (lower[0] === "profile" && lower[2] === "post" && segments[1] && segments[3]) {
    // A record key is unique per repository, not globally: the handle stays in the key.
    return { postId: segments[3], key: `${segments[1].toLowerCase()}/${segments[3]}` };
  }
  return null;
}

function mastodonKey(url: URL): MatchedKey | null {
  const host = url.hostname.toLowerCase();
  const segments = pathSegments(url);
  const lower = segments.map((segment) => segment.toLowerCase());
  if (segments.length === 2 && segments[0].startsWith("@") && /^\d+$/.test(segments[1])) {
    // Status ids are unique per instance, so the host is part of the identity.
    return { postId: segments[1], key: `${host}/${segments[1]}` };
  }
  if (segments.length === 4 && lower[0] === "users" && lower[2] === "statuses" && /^\d+$/.test(segments[3])) {
    return { postId: segments[3], key: `${host}/${segments[3]}` };
  }
  return null;
}

function youtubeKey(url: URL): MatchedKey | null {
  const host = bareHost(url);
  const segments = pathSegments(url);
  const lower = segments.map((segment) => segment.toLowerCase());
  if (host === "youtu.be") {
    return segments[0] ? { postId: segments[0], key: segments[0] } : null;
  }
  if (host !== "youtube.com") return null;
  if (lower[0] === "watch") {
    const video = url.searchParams.get("v");
    return video && /^[A-Za-z0-9_-]+$/.test(video) ? { postId: video, key: video } : null;
  }
  if (["shorts", "live", "embed", "v"].includes(lower[0]) && segments[1]) {
    return { postId: segments[1], key: segments[1] };
  }
  return null;
}

function linkedinKey(url: URL): MatchedKey | null {
  if (bareHost(url) !== "linkedin.com") return null;
  const segments = pathSegments(url);
  const lower = segments.map((segment) => segment.toLowerCase());
  if (lower[0] === "posts" && segments[1]) return { postId: segments[1], key: `posts/${segments[1]}` };
  if (lower[0] === "feed" && lower[1] === "update" && segments[2]) {
    const urn = decodeURIComponent(segments.slice(2).join("/"));
    const activity = /urn:li:(?:activity|ugcpost|share):(\d+)/i.exec(urn);
    return activity ? { postId: activity[1], key: `activity/${activity[1]}` } : { postId: null, key: `feed/${urn.toLowerCase()}` };
  }
  if (lower[0] === "pulse" && segments[1]) return { postId: segments[1], key: `pulse/${segments[1]}` };
  return null;
}

function githubDiscussionKey(url: URL): MatchedKey | null {
  if (bareHost(url) !== "github.com") return null;
  const segments = pathSegments(url);
  const lower = segments.map((segment) => segment.toLowerCase());
  if (segments.length >= 4 && lower[2] === "discussions" && /^\d+$/.test(segments[3])) {
    // GitHub owners and repositories are case-insensitive.
    return { postId: segments[3], key: `${segments[0].toLowerCase()}/${segments[1].toLowerCase()}#${segments[3]}` };
  }
  return null;
}

const PLATFORM_KEYS: Record<Exclude<SocialPlatform, "forum" | "other-approved">, (url: URL) => MatchedKey | null> = {
  reddit: redditKey, x: xKey, bluesky: blueskyKey, mastodon: mastodonKey,
  linkedin: linkedinKey, youtube: youtubeKey, "github-discussion": githubDiscussionKey,
};

/**
 * Platform/post identity for de-duplication. Returns null only when the URL is
 * not a safe public HTTP(S) destination.
 */
export async function socialPostIdentity(platform: SocialPlatform, url: string): Promise<SocialPostIdentity | null> {
  if (!publicCaptureUrl(url)) return null;
  const key = GENERIC_PLATFORMS.has(platform)
    ? null
    : PLATFORM_KEYS[platform as Exclude<SocialPlatform, "forum" | "other-approved">](new URL(url));
  if (key) {
    return { platform, platformPostId: key.postId, identityKey: `${platform}:${key.key}`, platformShapeMatched: true };
  }
  // Unsupported shape: keep the editor's exact URL as the identity rather than
  // guessing. No scraping, redirect following or platform lookup happens here.
  return { platform, platformPostId: null, identityKey: `url:${await sha256(url)}`, platformShapeMatched: false };
}

export interface SocialCaptureDraft {
  platform: string;
  url: string;
  authorDisplayName?: string | null;
  authorHandle?: string | null;
  postText?: string | null;
  originalPublishedAt?: string | null;
  notes?: string | null;
  reason?: string | null;
}

export interface SocialCaptureRecord {
  platform: SocialPlatform;
  /** The exact URL the editor submitted; never rewritten. */
  canonicalUrl: string;
  canonicalUrlHash: string;
  platformPostId: string | null;
  postIdentityKey: string;
  authorDisplayName: string | null;
  authorHandle: string | null;
  postText: string | null;
  originalPublishedAt: string | null;
  notes: string;
  reason: string;
}

export type SocialCaptureValidation =
  | { ok: true; record: SocialCaptureRecord }
  | { ok: false; error: string };

const trimmed = (value: string | null | undefined): string => (value ?? "").trim();

/**
 * Accepts the editor's UTC-naive form value (`YYYY-MM-DDTHH:MM`), which is
 * interpreted as UTC so the stored instant never depends on the server's
 * timezone, and any full ISO-8601 value with an explicit offset.
 */
function parsePublicationTime(value: string): Date | null {
  const form = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?$/.exec(value);
  if (form) {
    const [year, month, day, hour, minute, second] = form.slice(1, 7).map((part) => Number(part ?? 0));
    const millis = Number((form[7] ?? "").padEnd(3, "0") || 0);
    const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis));
    const roundTrips = parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
      && parsed.getUTCHours() === hour && parsed.getUTCMinutes() === minute;
    return roundTrips ? parsed : null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Validates one manual capture and returns exactly what will be stored. */
export async function validateSocialCapture(draft: SocialCaptureDraft, now = new Date()): Promise<SocialCaptureValidation> {
  const platform = trimmed(draft.platform).toLowerCase();
  if (!isSocialPlatform(platform)) {
    return { ok: false, error: `Platform must be one of: ${SOCIAL_PLATFORMS.join(", ")}.` };
  }

  const url = trimmed(draft.url);
  if (!url) return { ok: false, error: "A public post URL is required." };
  if (url.length > MAX_SOCIAL_URL) return { ok: false, error: `The URL is too long (max ${MAX_SOCIAL_URL} characters).` };
  const identity = await socialPostIdentity(platform, url);
  if (!identity) {
    return { ok: false, error: "Enter a public HTTP or HTTPS URL. Private, local and credential-bearing addresses are rejected." };
  }
  if (!identity.platformShapeMatched && !GENERIC_PLATFORMS.has(platform)) {
    return {
      ok: false,
      error: `That URL is not a ${platform} post. Choose the platform that matches the URL, or "Other (approved)" for an unsupported site.`,
    };
  }

  const authorDisplayName = trimmed(draft.authorDisplayName) || null;
  const authorHandle = trimmed(draft.authorHandle) || null;
  if (authorDisplayName && authorDisplayName.length > MAX_SOCIAL_AUTHOR) {
    return { ok: false, error: `The author name is too long (max ${MAX_SOCIAL_AUTHOR} characters).` };
  }
  if (authorHandle && authorHandle.length > MAX_SOCIAL_AUTHOR) {
    return { ok: false, error: `The author handle is too long (max ${MAX_SOCIAL_AUTHOR} characters).` };
  }
  if (!authorDisplayName && !authorHandle) {
    return { ok: false, error: "An author name or handle is required so the post keeps its attribution." };
  }

  const postText = trimmed(draft.postText);
  if (postText.length > MAX_SOCIAL_POST_TEXT) {
    return { ok: false, error: `The post text is too long (max ${MAX_SOCIAL_POST_TEXT} characters).` };
  }

  const notes = trimmed(draft.notes);
  if (notes.length > MAX_SOCIAL_NOTES) {
    return { ok: false, error: `Supporting context is too long (max ${MAX_SOCIAL_NOTES} characters).` };
  }

  const reason = trimmed(draft.reason);
  if (reason.length > MAX_SOCIAL_REASON) {
    return { ok: false, error: `Why this matters is too long (max ${MAX_SOCIAL_REASON} characters).` };
  }
  if (reason.length > 0 && reason.length < 10) {
    return { ok: false, error: "Why this matters must be at least 10 characters when provided." };
  }

  let originalPublishedAt: string | null = null;
  const published = trimmed(draft.originalPublishedAt);
  if (published) {
    const parsed = parsePublicationTime(published);
    if (!parsed) return { ok: false, error: "The publication time is not a valid date and time." };
    if (parsed.getTime() > now.getTime() + 5 * 60_000) {
      return { ok: false, error: "The publication time cannot be in the future." };
    }
    if (parsed.getUTCFullYear() < 1990) return { ok: false, error: "The publication time is implausibly old." };
    originalPublishedAt = parsed.toISOString();
  }

  return {
    ok: true,
    record: {
      platform,
      canonicalUrl: url,
      canonicalUrlHash: await sha256(url),
      platformPostId: identity.platformPostId,
      postIdentityKey: identity.identityKey,
      authorDisplayName,
      authorHandle,
      postText: postText || null,
      originalPublishedAt,
      notes,
      reason,
    },
  };
}

/** True when a stored row can carry the CONTENT-READY-03 capture fields. */
export async function hasSocialPostIdentity(db: D1Database): Promise<boolean> {
  const row = await db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='social_signals'")
    .first<{ sql: string }>();
  return !!row && /\bpost_identity_key\b/.test(row.sql);
}
