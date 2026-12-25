/**
 * Deterministic HTML source extraction for Knowledge Continuity KC-03B.
 *
 * This module only interprets an already-admitted, bounded HTML string. It
 * does not fetch, persist, enqueue, call an AI provider, or promote evidence.
 * Source offsets are retained so KC-04 can create resolvable chunk locators.
 */

export type HtmlExtractionContainer = "article" | "main" | "body" | "document";
export type HtmlExtractionBlockKind =
  | "heading"
  | "paragraph"
  | "list_item"
  | "blockquote"
  | "preformatted"
  | "table_cell"
  | "other";

export interface HtmlExtractionBlock {
  kind: HtmlExtractionBlockKind;
  text: string;
  sourceStart: number;
  sourceEnd: number;
  locator: string;
  headingLevel?: number;
}

export interface HtmlExtractionLink {
  href: string;
  text: string;
  sourceStart: number;
  sourceEnd: number;
  locator: string;
}

export interface HtmlExtractionDiagnostics {
  extractionMethod: "deterministic_html_v2" | "deterministic_plain_text_v1" | "deterministic_markdown_v1";
  inputBytes: number;
  outputCharacters: number;
  blockCount: number;
  headingCount: number;
  container: HtmlExtractionContainer;
  truncated: boolean;
  removedElements: Record<string, number>;
  warnings: string[];
}

export interface ExtractedSourceDocument {
  extractionState: "extracted" | "metadata_only";
  title: string | null;
  author: string | null;
  authorHandle: string | null;
  publishedAt: string | null;
  description: string | null;
  links: HtmlExtractionLink[];
  headings: Array<{
    level: number;
    text: string;
    sourceStart: number;
    sourceEnd: number;
    locator: string;
  }>;
  blocks: HtmlExtractionBlock[];
  text: string;
  diagnostics: HtmlExtractionDiagnostics;
}

/** Compatibility name retained for the existing HTML capture/identity APIs. */
export type ExtractedHtmlDocument = ExtractedSourceDocument;

export interface HtmlExtractionOptions {
  maxTextCharacters?: number;
  maxBlocks?: number;
}

const DEFAULT_MAX_TEXT_CHARACTERS = 120_000;
const DEFAULT_MAX_BLOCKS = 600;
const META_DATE_KEYS = new Set([
  "article:published_time",
  "date",
  "datepublished",
  "dc.date",
  "dc.date.issued",
  "pubdate",
  "publishdate",
  "published_time",
]);

type ContainerSelection = {
  kind: HtmlExtractionContainer;
  html: string;
  offset: number;
};

type Metadata = {
  title: string | null;
  author: string | null;
  authorHandle: string | null;
  publishedAt: string | null;
  description: string | null;
};

/** Extracts bounded, locator-ready document structure from admitted HTML. */
export function extractHtmlDocument(
  html: string,
  options: HtmlExtractionOptions = {},
): ExtractedHtmlDocument {
  const maxTextCharacters = boundedPositive(options.maxTextCharacters, DEFAULT_MAX_TEXT_CHARACTERS);
  const maxBlocks = boundedPositive(options.maxBlocks, DEFAULT_MAX_BLOCKS);
  const metadata = extractMetadata(html);
  const selected = selectContainer(html);
  const removal = removeUntrustedElements(selected.html);
  // Removal shortens the text; locators map back to positions in the input.
  const original = (index: number) => selected.offset + removal.originalIndex[index];
  const links = extractLinks(removal.html, original);
  const candidates = extractBlocks(removal.html, original);
  const warnings: string[] = [];

  if (selected.kind === "document") warnings.push("No article or main container was found; the document body was used.");
  if (candidates.length === 0) warnings.push("No block-level main content was found.");
  if (candidates.length > maxBlocks) warnings.push(`Block output was capped at ${maxBlocks}.`);

  const retained: HtmlExtractionBlock[] = [];
  let remaining = maxTextCharacters;
  let truncated = candidates.length > maxBlocks;
  for (const candidate of candidates.slice(0, maxBlocks)) {
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const separatorLength = retained.length > 0 ? 2 : 0;
    const available = remaining - separatorLength;
    if (available <= 0) {
      truncated = true;
      break;
    }
    if (candidate.text.length > available) {
      retained.push({ ...candidate, text: candidate.text.slice(0, available).trimEnd() });
      truncated = true;
      break;
    }
    retained.push(candidate);
    remaining -= separatorLength + candidate.text.length;
  }
  if (truncated) warnings.push("Main content was truncated to the configured extraction bounds.");

  const text = retained.map((block) => block.text).filter(Boolean).join("\n\n");
  const headings = retained
    .filter((block): block is HtmlExtractionBlock & { headingLevel: number } => block.kind === "heading" && block.headingLevel !== undefined)
    .map((block) => ({
      level: block.headingLevel,
      text: block.text,
      sourceStart: block.sourceStart,
      sourceEnd: block.sourceEnd,
      locator: block.locator,
    }));

  if (!text && !metadata.title && !metadata.description) warnings.push("The document contained no usable text or metadata.");

  return {
    extractionState: text ? "extracted" : "metadata_only",
    ...metadata,
    links,
    headings,
    blocks: retained,
    text,
    diagnostics: {
      extractionMethod: "deterministic_html_v2",
      inputBytes: new TextEncoder().encode(html).byteLength,
      outputCharacters: text.length,
      blockCount: retained.length,
      headingCount: headings.length,
      container: selected.kind,
      truncated,
      removedElements: removal.removedElements,
      warnings,
    },
  };
}

function boundedPositive(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && (value as number) > 0 ? Math.min(value as number, 500_000) : fallback;
}

/**
 * The page's primary heading marks its main content. When an `<article>` or
 * `<main>` holds the first `<h1>` of the eligible content (outside the
 * elements extraction removes: scripts, navigation, headers, comments, ...),
 * that container is used, so a related-post `<article>` card is never chosen
 * over a `<main>` article body. Otherwise the first non-empty article, main or
 * body is used, as before.
 */
function selectContainer(html: string): ContainerSelection {
  const eligible = removeUntrustedElements(html);
  const filteredHeading = eligible.html.search(/<h1\b/i);
  const heading = filteredHeading >= 0 ? eligible.originalIndex[filteredHeading] : -1;
  if (heading >= 0) {
    for (const kind of ["article", "main"] as const) {
      for (const match of html.matchAll(containerPattern(kind, "gi"))) {
        const start = match.index ?? 0;
        if (match[1].trim() && heading > start && heading < start + match[0].length) return containerSelection(kind, match);
      }
    }
  }
  for (const kind of ["article", "main", "body"] as const) {
    const match = html.match(containerPattern(kind, "i"));
    if (match && match[1].trim()) return containerSelection(kind, match);
  }
  return { kind: "document", html, offset: 0 };
}

function containerPattern(kind: "article" | "main" | "body", flags: string): RegExp {
  return new RegExp(`<${kind}\\b[^>]*>([\\s\\S]*?)<\\/${kind}\\s*>`, flags);
}

function containerSelection(kind: "article" | "main" | "body", match: RegExpMatchArray): ContainerSelection {
  const start = match.index ?? 0;
  return { kind, html: match[1], offset: start + match[0].indexOf(match[1]) };
}

function extractMetadata(html: string): Metadata {
  const metadata: Record<string, string> = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attributes = parseAttributes(tag);
    const key = (attributes.property ?? attributes.name ?? attributes.itemprop ?? "").trim().toLowerCase();
    const content = attributes.content ? cleanText(attributes.content) : "";
    if (key && content && !metadata[key]) metadata[key] = content;
  }

  const jsonLd = extractJsonLdMetadata(html);
  const title = firstValue(metadata["og:title"], metadata["twitter:title"], jsonLd.title, extractTitle(html));
  const author = firstValue(metadata.author, metadata["article:author"], metadata.byline, jsonLd.author);
  const authorHandle = firstValue(metadata["twitter:creator"], metadata["author:handle"]);
  const publishedAt = firstValue(
    ...[...META_DATE_KEYS].map((key) => metadata[key]),
    jsonLd.publishedAt,
    extractTimeDate(html),
  );
  const description = firstValue(metadata["og:description"], metadata["twitter:description"], metadata.description);

  return {
    title: title ? cleanText(title).slice(0, 500) || null : null,
    author: author ? cleanText(author).slice(0, 500) || null : null,
    authorHandle: authorHandle ? cleanText(authorHandle).slice(0, 200) || null : null,
    publishedAt: publishedAt ? cleanText(publishedAt).slice(0, 128) || null : null,
    description: description ? cleanText(description).slice(0, 2_000) || null : null,
  };
}

function firstValue(...values: Array<string | null | undefined>): string | null {
  return values.find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? null;
}

function extractJsonLdMetadata(html: string): { title: string | null; author: string | null; publishedAt: string | null } {
  let title: string | null = null;
  let author: string | null = null;
  let publishedAt: string | null = null;
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try {
      const value: unknown = JSON.parse(match[1]);
      const records = flattenJsonLd(value);
      for (const record of records) {
        title ??= stringValue(record.headline) ?? stringValue(record.name);
        publishedAt ??= stringValue(record.datePublished) ?? stringValue(record.dateCreated);
        if (!author) {
          const authorValue = record.author;
          if (typeof authorValue === "string") author = authorValue;
          else if (authorValue && typeof authorValue === "object" && !Array.isArray(authorValue)) {
            author = stringValue((authorValue as Record<string, unknown>).name);
          }
        }
      }
    } catch {
      // Invalid JSON-LD is untrusted page content, not an extraction failure.
    }
  }
  return { title, author, publishedAt };
}

function flattenJsonLd(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) return value.flatMap(flattenJsonLd);
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const graph = Array.isArray(record["@graph"]) ? record["@graph"].flatMap(flattenJsonLd) : [];
  return [record, ...graph];
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function extractTitle(html: string): string | null {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  return match ? cleanText(match[1]) || null : null;
}

function extractTimeDate(html: string): string | null {
  const match = html.match(/<time\b[^>]*datetime=["']([^"']+)["'][^>]*>/i);
  return match ? cleanText(match[1]) || null : null;
}

/**
 * Replaces each removed element with one space, as before, and records for
 * every character of the result its position in the input (`originalIndex`,
 * with one extra entry for the end), so locators address the input HTML.
 */
function removeUntrustedElements(html: string): { html: string; removedElements: Record<string, number>; originalIndex: number[] } {
  const removedElements: Record<string, number> = {};
  let result = html;
  let originalIndex = Array.from({ length: html.length + 1 }, (_, index) => index);
  const remove = (pattern: RegExp): number => {
    let text = "";
    const index: number[] = [];
    let last = 0;
    let count = 0;
    for (const match of result.matchAll(pattern)) {
      const start = match.index ?? 0;
      text += result.slice(last, start) + " ";
      for (let position = last; position < start; position++) index.push(originalIndex[position]);
      index.push(originalIndex[start]);
      last = start + match[0].length;
      count++;
    }
    text += result.slice(last);
    for (let position = last; position <= result.length; position++) index.push(originalIndex[position]);
    result = text;
    originalIndex = index;
    return count;
  };
  remove(/<!--[\s\S]*?-->/g);
  for (const tag of ["script", "style", "noscript", "svg", "template", "canvas", "iframe", "object", "embed", "nav", "header", "footer", "aside", "form"]) {
    const count = remove(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi"));
    if (count > 0) removedElements[tag] = count;
  }
  return { html: result, removedElements, originalIndex };
}

/** The input range of a match in the filtered text; a match never ends on a removal space. */
function originalRange(original: (index: number) => number, start: number, length: number): { sourceStart: number; sourceEnd: number } {
  return { sourceStart: original(start), sourceEnd: original(start + length - 1) + 1 };
}

function extractBlocks(html: string, original: (index: number) => number): HtmlExtractionBlock[] {
  const blocks: HtmlExtractionBlock[] = [];
  const pattern = /<(h[1-6]|p|li|blockquote|pre|td|th)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
  for (const match of html.matchAll(pattern)) {
    const rawText = match[2]
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|article|section|h[1-6]|blockquote|pre|tr|td|th)\s*>/gi, "\n")
      .replace(/<[^>]+>/g, " ");
    const text = cleanText(rawText);
    if (!text) continue;
    const { sourceStart, sourceEnd } = originalRange(original, match.index ?? 0, match[0].length);
    const tag = match[1].toLowerCase();
    const headingLevel = tag.startsWith("h") ? Number(tag.slice(1)) : undefined;
    blocks.push({
      kind: headingLevel ? "heading" : blockKindFor(tag),
      text,
      sourceStart,
      sourceEnd,
      locator: `html:${sourceStart}-${sourceEnd}`,
      ...(headingLevel ? { headingLevel } : {}),
    });
  }
  if (blocks.length === 0) {
    const text = cleanText(html.replace(/<[^>]+>/g, " "));
    const sourceStart = original(0);
    const sourceEnd = original(html.length);
    if (text) blocks.push({ kind: "other", text, sourceStart, sourceEnd, locator: `html:${sourceStart}-${sourceEnd}` });
  }
  return blocks;
}

function extractLinks(html: string, original: (index: number) => number): HtmlExtractionLink[] {
  const links: HtmlExtractionLink[] = [];
  const pattern = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const match of html.matchAll(pattern)) {
    const attributes = parseAttributes(`<a${match[1]}>`);
    const href = attributes.href?.trim();
    if (!href) continue;
    const text = cleanText(match[2].replace(/<[^>]+>/g, " "));
    const { sourceStart, sourceEnd } = originalRange(original, match.index ?? 0, match[0].length);
    links.push({ href, text, sourceStart, sourceEnd, locator: `html:${sourceStart}-${sourceEnd}` });
  }
  return links;
}

function blockKindFor(tag: string): HtmlExtractionBlockKind {
  if (tag === "p") return "paragraph";
  if (tag === "li") return "list_item";
  if (tag === "blockquote") return "blockquote";
  if (tag === "pre") return "preformatted";
  if (tag === "td" || tag === "th") return "table_cell";
  return "other";
}

function parseAttributes(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const expression = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(tag))) {
    const name = match[1].toLowerCase();
    if (name === "meta") continue;
    attributes[name] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

function cleanText(value: string): string {
  return decodeHtml(value).replace(/\s+/g, " ").trim();
}

function decodeHtml(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_match, entity: string) => {
      const codePoint = entity.toLowerCase().startsWith("x") ? Number.parseInt(entity.slice(1), 16) : Number.parseInt(entity, 10);
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : "";
    });
}

/** Deterministic plain-text extraction for publisher-supplied ordinary documents. */
export function extractPlainTextDocument(
  body: string,
  options: HtmlExtractionOptions = {},
): ExtractedSourceDocument {
  const value = body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  return buildTextDocument(value, options);
}

/**
 * Deterministic Markdown extraction. Markdown is treated as source material:
 * raw HTML, scripts, forms, and executable constructs are removed or rendered
 * as inert text; links are retained only as untrusted metadata.
 */
export function extractMarkdownDocument(
  body: string,
  options: HtmlExtractionOptions = {},
): ExtractedSourceDocument {
  const value = body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const maxTextCharacters = boundedPositive(options.maxTextCharacters, DEFAULT_MAX_TEXT_CHARACTERS);
  const maxBlocks = boundedPositive(options.maxBlocks, DEFAULT_MAX_BLOCKS);
  const blocks: HtmlExtractionBlock[] = [];
  const headings: ExtractedSourceDocument["headings"] = [];
  const links: HtmlExtractionLink[] = [];
  const warnings: string[] = [];
  const lines = value.split("\n");
  let paragraphStart = -1;
  let paragraphLines: string[] = [];
  let offset = 0;

  const flush = (end: number) => {
    if (paragraphStart < 0) return;
    const start = paragraphStart;
    const raw = paragraphLines.join("\n");
    const headingMatch = raw.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    const rendered = renderMarkdownText(raw);
    paragraphStart = -1;
    paragraphLines = [];
    if (!rendered) return;
    const headingLevel = headingMatch ? headingMatch[1].length : undefined;
    const kind: HtmlExtractionBlockKind = headingLevel ? "heading"
      : /^ {0,3}(?:[-+*]|\d+[.)])\s+/.test(raw) ? "list_item" : "paragraph";
    const sourceEnd = Math.max(start, end);
    const block: HtmlExtractionBlock = {
      kind,
      text: rendered,
      sourceStart: start,
      sourceEnd,
      locator: `markdown:${start}-${sourceEnd}`,
      ...(headingLevel ? { headingLevel } : {}),
    };
    blocks.push(block);
    if (headingLevel) headings.push({
      level: headingLevel,
      text: rendered,
      sourceStart: start,
      sourceEnd,
      locator: block.locator,
    });
    for (const match of raw.matchAll(/!?\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
      const label = match[1] ?? "";
      const href = match[2] ?? "";
      const relative = match.index ?? 0;
      links.push({
        href,
        text: renderMarkdownText(label),
        sourceStart: start + relative,
        sourceEnd: start + relative + match[0].length,
        locator: `markdown:${start + relative}-${start + relative + match[0].length}`,
      });
    }
  };

  for (const line of lines) {
    const lineEnd = offset + line.length;
    if (!line.trim()) flush(lineEnd);
    else {
      if (paragraphStart < 0) paragraphStart = offset;
      paragraphLines.push(line);
    }
    offset = lineEnd + 1;
  }
  flush(value.length);

  if (blocks.length > maxBlocks) {
    blocks.length = maxBlocks;
    warnings.push(`Block output was capped at ${maxBlocks}.`);
  }
  let remaining = maxTextCharacters;
  let truncated = false;
  const retained: HtmlExtractionBlock[] = [];
  for (const block of blocks) {
    if (remaining <= 0) { truncated = true; break; }
    const text = block.text.slice(0, remaining).trimEnd();
    if (text.length < block.text.length) truncated = true;
    if (text) retained.push({ ...block, text });
    remaining -= text.length + (retained.length > 1 ? 2 : 0);
  }
  if (truncated) warnings.push("Markdown output was truncated to the configured extraction bounds.");
  const text = retained.map((block) => block.text).join("\n\n");
  const title = headings[0]?.text ?? null;
  return {
    extractionState: text ? "extracted" : title ? "metadata_only" : "metadata_only",
    title,
    author: null,
    authorHandle: null,
    publishedAt: null,
    description: null,
    links,
    headings: headings.filter((heading) => retained.some((block) => block.locator === heading.locator)),
    blocks: retained,
    text,
    diagnostics: {
      extractionMethod: "deterministic_markdown_v1",
      inputBytes: new TextEncoder().encode(value).byteLength,
      outputCharacters: text.length,
      blockCount: retained.length,
      headingCount: retained.filter((block) => block.kind === "heading").length,
      container: "document",
      truncated,
      removedElements: { html: countRemovedMarkdownElements(value) },
      warnings,
    },
  };
}

function buildTextDocument(
  value: string,
  options: HtmlExtractionOptions,
): ExtractedSourceDocument {
  const maxTextCharacters = boundedPositive(options.maxTextCharacters, DEFAULT_MAX_TEXT_CHARACTERS);
  const maxBlocks = boundedPositive(options.maxBlocks, DEFAULT_MAX_BLOCKS);
  const blocks: HtmlExtractionBlock[] = [];
  const paragraphs = /\S[\s\S]*?(?=\n\s*\n|$)/g;
  for (const match of value.matchAll(paragraphs)) {
    const text = match[0].trim();
    if (!text) continue;
    const sourceStart = match.index ?? 0;
    const sourceEnd = sourceStart + match[0].length;
    blocks.push({
      kind: "paragraph",
      text,
      sourceStart,
      sourceEnd,
      locator: `text:${sourceStart}-${sourceEnd}`,
    });
  }
  const warnings: string[] = [];
  if (blocks.length > maxBlocks) {
    blocks.length = maxBlocks;
    warnings.push(`Block output was capped at ${maxBlocks}.`);
  }
  let remaining = maxTextCharacters;
  let truncated = false;
  const retained: HtmlExtractionBlock[] = [];
  for (const block of blocks) {
    if (remaining <= 0) { truncated = true; break; }
    const text = block.text.slice(0, remaining).trimEnd();
    if (text.length < block.text.length) truncated = true;
    if (text) retained.push({ ...block, text });
    remaining -= text.length + (retained.length > 1 ? 2 : 0);
  }
  if (truncated) warnings.push("Plain-text output was truncated to the configured extraction bounds.");
  const text = retained.map((block) => block.text).join("\n\n");
  return {
    extractionState: text ? "extracted" : "metadata_only",
    title: null,
    author: null,
    authorHandle: null,
    publishedAt: null,
    description: null,
    links: [],
    headings: [],
    blocks: retained,
    text,
    diagnostics: {
      extractionMethod: "deterministic_plain_text_v1",
      inputBytes: new TextEncoder().encode(value).byteLength,
      outputCharacters: text.length,
      blockCount: retained.length,
      headingCount: 0,
      container: "document",
      truncated,
      removedElements: {},
      warnings,
    },
  };
}

function renderMarkdownText(value: string): string {
  return neutraliseMarkdownHtml(value)
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/^ {0,3}#{1,6}\s+/, "")
    .replace(/^\s*(?:[-+*]|\d+[.)])\s+/, "")
    .replace(/`{1,3}/g, "")
    .replace(/\*{1,3}|_{1,3}|~{2}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function neutraliseMarkdownHtml(value: string): string {
  let result = value.replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  for (const tag of ["script", "style", "noscript", "iframe", "object", "embed", "form", "svg", "template"]) {
    result = result.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?(?:<\\/${tag}\\s*>|$)`, "gi"), " ");
  }
  return result.replace(/<[^>]*>/g, " ");
}

function countRemovedMarkdownElements(value: string): number {
  return (value.match(/<!--[\s\S]*?(?:-->|$)|<\/?[a-z][^>]*>/gi) ?? []).length;
}
