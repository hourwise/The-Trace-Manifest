/**
 * Preview-image helpers shared by the collection script, the admin publish
 * screen and the story components. Pure: no network, no DOM, safe on hostile
 * HTML. Candidate addresses are entity-decoded, resolved against the page,
 * upgraded to https and screened for credentials, data: addresses, private
 * or local hosts and excessive length.
 */

/** Hard cap on any stored or displayed image address. */
export const MAX_IMAGE_URL_LENGTH = 2048;

/** Stored in place of an address when an editor chose "No image": never shown, never refilled. */
export const NO_IMAGE = "none";

/** Hosts whose generated social cards are real per-page images, never site defaults. */
const ALWAYS_ALLOWED_IMAGE_HOSTS: ReadonlySet<string> = new Set(["opengraph.githubassets.com"]);

/** Path words that mark an address as a logo, icon or placeholder rather than article art. */
const GENERIC_PATH_WORDS: readonly string[] = [
  "logo",
  "favicon",
  "avatar",
  "profile",
  "default-social",
  "placeholder",
  "gist-og-image",
];

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  copy: "©",
  reg: "®",
  trade: "™",
  ldquo: "\u201c",
  rdquo: "\u201d",
  lsquo: "\u2018",
  rsquo: "\u2019",
  middot: "·",
  bull: "•",
};

/** Decode the entities that actually appear in meta content attributes. Unknown references stay as-is. */
export function decodeHtmlEntities(value: string): string {
  return String(value ?? "").replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{0,10}));/g,
    (match, dec, hex, name) => {
      if (dec !== undefined) {
        const code = Number(dec);
        return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      if (hex !== undefined) {
        const code = parseInt(hex, 16);
        return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      return NAMED_ENTITIES[String(name).toLowerCase()] ?? match;
    },
  );
}

/** True for hosts that can never serve a public preview image (loopback, RFC1918, mDNS, onion, metadata). */
export function isPrivateHost(hostname: string): boolean {
  const host = String(hostname ?? "").toLowerCase().replace(/\.+$/, "");
  if (!host) return true;
  if (
    host === "localhost"
    || host.endsWith(".localhost")
    || host.endsWith(".local")
    || host.endsWith(".internal")
    || host.endsWith(".onion")
    || host === "0.0.0.0"
  ) return true;

  const bracketed = /^\[(.*)\]$/.exec(host);
  if (bracketed) {
    const addr = bracketed[1].toLowerCase();
    if (!/^[0-9a-f:.]+$/.test(addr) || addr.includes("%")) return true;
    // IPv4-mapped forms arrive in either notation: ::ffff:127.0.0.1, and the
    // compressed ::ffff:7f00:1 that URL parsers normalise them into.
    const mappedDotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
    if (mappedDotted) return isPrivateHost(mappedDotted[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(addr);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      if (hi > 0xffff || lo > 0xffff) return true;
      return isPrivateHost(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    }
    if (addr === "::" || addr === "::1") return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(addr)) return true; // unique local
    if (/^fe[89ab][0-9a-f]:/i.test(addr)) return true; // link-local
    return false;
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split(".").map((part) => Number(part));
    if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  return false;
}

/**
 * Normalise one candidate image address: decode entities, resolve relative to
 * the page, upgrade http to https, then reject data:, credentials, non-https,
 * private or local hosts, and anything over the length cap. Returns the clean
 * https address or null.
 */
export function normalizeImageUrl(candidate: string, pageUrl?: string | null): string | null {
  const raw = decodeHtmlEntities(String(candidate ?? "")).trim();
  if (!raw || raw.length > MAX_IMAGE_URL_LENGTH || /\s/.test(raw)) return null;

  let base: URL | undefined;
  if (pageUrl) {
    try {
      base = new URL(String(pageUrl));
    } catch {
      base = undefined;
    }
  }
  const looksAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
  let url: URL;
  try {
    url = looksAbsolute || !base ? new URL(raw) : new URL(raw, base);
  } catch {
    return null;
  }
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname || isPrivateHost(url.hostname)) return null;
  url.hash = "";
  const href = url.href;
  if (!href || href.length > MAX_IMAGE_URL_LENGTH || /\s/.test(href)) return null;
  return href;
}

function tagAttribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>=]+))`, "i").exec(tag);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? "";
}

// In preference order: secure first, then plain Open Graph, then Twitter, then the legacy link tag.
const META_IMAGE_KEYS = ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"];
const IMAGE_SRC_LINK_RANK = META_IMAGE_KEYS.length;

/**
 * Read the preview image published by an article page. Returns the first valid
 * https address in preference order, or null when the page publishes none.
 * Generic site-default filtering (logos, favicons) is a separate step:
 * callers decide with isGenericImage().
 */
export function extractPreviewImage(html: string, pageUrl: string): string | null {
  const source = String(html ?? "");
  if (!source) return null;
  const candidates: { rank: number; order: number; value: string }[] = [];
  let order = 0;

  for (const tag of source.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = (tagAttribute(tag, "property") ?? tagAttribute(tag, "name") ?? "").trim().toLowerCase();
    const rank = META_IMAGE_KEYS.indexOf(key);
    if (rank < 0) continue;
    const value = (tagAttribute(tag, "content") ?? "").trim();
    if (value) candidates.push({ rank, order: order++, value });
  }
  for (const tag of source.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = (tagAttribute(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("image_src")) continue;
    const value = (tagAttribute(tag, "href") ?? "").trim();
    if (value) candidates.push({ rank: IMAGE_SRC_LINK_RANK, order: order++, value });
  }

  candidates.sort((a, b) => a.rank - b.rank || a.order - b.order);
  for (const candidate of candidates) {
    const image = normalizeImageUrl(candidate.value, pageUrl);
    if (image) return image;
  }
  return null;
}

/**
 * True when the address looks like a logo, favicon, avatar or social-card
 * default rather than article art. GitHub's generated per-repo card host is
 * always allowed. An unparseable address counts as generic so it never shows.
 */
export function isGenericImage(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(String(url ?? ""));
  } catch {
    return true;
  }
  if (ALWAYS_ALLOWED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) return false;
  const path = parsed.pathname.toLowerCase();
  if (/\.(?:svg|ico)$/.test(path)) return true;
  return GENERIC_PATH_WORDS.some((word) => new RegExp(`(?:^|[^a-z0-9])${word}(?:[^a-z0-9]|$)`).test(path));
}

/** Display host for an "Image: <host>" credit, or null for an unusable page address. */
export function imageCredit(pageUrl: string): string | null {
  try {
    const url = new URL(String(pageUrl ?? ""));
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.toLowerCase().replace(/\.+$/, "");
    if (!host || isPrivateHost(host)) return null;
    return host.replace(/^www\./, "");
  } catch {
    return null;
  }
}
