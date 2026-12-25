#!/usr/bin/env node
/**
 * Technical knowledge intake: releases, advisories, documentation changes,
 * engineering posts, model cards and papers that are worth recalling but are
 * not news. Records stay in the local catalogue until the site can accept them.
 *
 * Usage: npx tsx knowledge-intake.ts [--data-root <dir>] [--days 14] [--limit 60] [--only id,id]
 * Back-fill: add --history <max per source> to read further back than the feeds reach.
 */
import { readFileSync } from 'node:fs';
import { createArticleReader, SHORT_TEXT_CHARS } from './article-text.ts';
import { PAGE_UA } from './collect-preview-images.ts';
import { canonical, sha256 } from './core.ts';
import { pastModels, pastPapers, pastReleases, spread } from './knowledge-history.ts';
import { LocalLLMProvider } from './local-llm.ts';
import { fetchFeedXml, parseFeedXml } from './news-triage.ts';
import { dataPath, validateDataRoot } from './paths.ts';
import { Store } from './store.ts';
import { scoreForReaders } from './story-selection.ts';

export interface KnowledgeSource {
  id: string; name: string; url: string; kind: 'feed' | 'github-advisories' | 'hf-papers' | 'hf-models' | 'news-papers';
  record: 'release' | 'docs' | 'engineering' | 'security' | 'paper' | 'model';
  sourceClass: 'official' | 'independent' | 'community'; maxPerRun: number; minScore?: number;
}
export interface RawRecord { url: string; title: string; text: string; publishedAt: string }

const SCHEMA = `CREATE TABLE IF NOT EXISTS knowledge_records (
  url_hash TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, record TEXT NOT NULL, source_id TEXT NOT NULL, source_name TEXT NOT NULL,
  source_class TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, facts_json TEXT NOT NULL, entities_json TEXT NOT NULL,
  source_text TEXT NOT NULL, content_hash TEXT NOT NULL, published_at TEXT NOT NULL, collected_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('ready','no_facts')), sent_batch TEXT
)`;

/** Security comes first; the rest take turns so no type or busy source uses up the nightly limit. */
const TURN = ['security', 'release', 'docs', 'model', 'paper', 'engineering'] as const;
const NEEDS_SCORE = new Set<string>(['engineering', 'paper']);
/** Nightly builds are never recorded. Numbered automatic builds (llama.cpp b1234) must earn a place. */
const NIGHTLY = /nightly/i;
const AUTOMATIC_BUILD = /\/tag\/b\d+$/;
const mustScore = (record: string, url: string) => NEEDS_SCORE.has(record) || AUTOMATIC_BUILD.test(url);
const MIN_SCORE = 5;
const SCORE_POOL = 300;

export function orderQueue<T extends { source: { record: KnowledgeSource['record'] }; raw: { url: string; publishedAt: string } }>(queue: T[]): T[] {
  const unique = [...new Map(queue.map((entry) => [entry.raw.url, entry])).values()].sort((a, b) => b.raw.publishedAt.localeCompare(a.raw.publishedAt));
  const ordered = unique.filter((entry) => entry.source.record === 'security');
  const lanes = TURN.slice(1).map((record) => unique.filter((entry) => entry.source.record === record));
  while (lanes.some((lane) => lane.length)) for (const lane of lanes) { const next = lane.shift(); if (next) ordered.push(next); }
  return ordered;
}

/** Drops what scored too low, then keeps each source to its limit, best first. */
export function keepBest<T extends { source: KnowledgeSource; raw: { url: string; publishedAt: string } }>(queue: T[], scores: Map<string, number>, history = 0): T[] {
  const score = (entry: T) => scores.get(entry.raw.url) ?? 0;
  const used = new Map<string, number>();
  const passed = queue.filter((entry) => mustScore(entry.source.record, entry.raw.url) && score(entry) >= (entry.source.minScore ?? MIN_SCORE))
    .sort((a, b) => score(b) - score(a) || b.raw.publishedAt.localeCompare(a.raw.publishedAt))
    .filter((entry) => {
      const n = (used.get(entry.source.id) ?? 0) + 1;
      used.set(entry.source.id, n);
      return n <= (history || entry.source.maxPerRun);
    });
  return [...queue.filter((entry) => !mustScore(entry.source.record, entry.raw.url)), ...passed];
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { 'User-Agent': PAGE_UA, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const str = (value: unknown) => (typeof value === 'string' ? value : '');

export function fromAdvisories(list: unknown): RawRecord[] {
  return (Array.isArray(list) ? list : []).map((a) => ({
    url: str(a?.html_url), title: `${str(a?.cve_id) || str(a?.ghsa_id)}: ${str(a?.summary)}`, publishedAt: str(a?.published_at),
    text: [`Severity: ${str(a?.severity) || 'not stated'}.`,
      ...(Array.isArray(a?.vulnerabilities) ? a.vulnerabilities : []).map((v: any) =>
        `Affected: ${str(v?.package?.name) || 'package'} ${str(v?.vulnerable_version_range) || 'versions not stated'}. Patched versions: ${str(v?.patched_versions) || 'none stated'}.`),
      str(a?.description)].join('\n'),
  }));
}
export function fromPapers(list: unknown): RawRecord[] {
  return (Array.isArray(list) ? list : []).map((p) => ({
    url: `https://arxiv.org/abs/${str(p?.paper?.id)}`, title: str(p?.title), text: str(p?.paper?.summary), publishedAt: str(p?.publishedAt),
  })).filter((p) => /abs\/\d/.test(p.url));
}
export function fromModels(list: unknown): RawRecord[] {
  return (Array.isArray(list) ? list : []).filter((m) => str(m?.id) && m?.private !== true).map((m) => ({
    url: `https://huggingface.co/${m.id}`, title: `${m.id} on Hugging Face`, text: '', publishedAt: str(m.lastModified) || str(m.createdAt),
  }));
}

/** arXiv papers the news run has already read. Versions of one paper share an address. */
export function fromNewsPapers(items: Array<{ canonical_url: string; title: string; content_text: string; summary: string; published_at: string | null }>): RawRecord[] {
  return items.map((item) => ({
    url: item.canonical_url.replace(/^https?:\/\/(?:export\.)?arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d+)(?:v\d+)?.*$/, 'https://arxiv.org/abs/$1'),
    title: item.title, text: item.content_text || item.summary, publishedAt: item.published_at ?? '',
  })).filter((item) => /^https:\/\/arxiv\.org\/abs\/[\d.]+$/.test(item.url));
}

async function collect(source: KnowledgeSource, store: Store, since: string, history: number): Promise<RawRecord[]> {
  if (source.kind === 'news-papers') {
    return fromNewsPapers(store.all("SELECT canonical_url,title,content_text,summary,published_at FROM news_items WHERE canonical_url LIKE '%arxiv.org/%' AND published_at >= ?", since) as any[]);
  }
  if (history && source.kind === 'feed' && source.record === 'release') return pastReleases(source, since, getJson);
  if (history && source.kind === 'hf-papers') return fromPapers(await pastPapers(since, getJson));
  if (source.kind === 'github-advisories') return fromAdvisories(await getJson(history ? source.url.replace('per_page=10&', 'per_page=100&') : source.url));
  if (source.kind === 'hf-papers') return fromPapers(await getJson(source.url));
  if (source.kind === 'hf-models') {
    const records = fromModels(history ? await pastModels(since, getJson) : await getJson(source.url)).slice(0, history || source.maxPerRun);
    for (const record of records) {
      const card = await fetch(`${record.url}/raw/main/README.md`, { headers: { 'User-Agent': PAGE_UA }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
      if (card?.ok) record.text = (await card.text()).replace(/^---\n[\s\S]*?\n---\n/, '').replace(/<[^>]+>/g, ' ').slice(0, 16_000);
    }
    return records;
  }
  return parseFeedXml(await fetchFeedXml(source.url)).items.map((item) => ({
    url: item.url, title: source.record === 'release' ? `${source.name} ${item.title}` : item.title,
    text: item.contentText || item.summary, publishedAt: item.publishedAt ?? '',
  }));
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag: string, fallback: string) => { const at = args.indexOf(flag); return at >= 0 && args[at + 1] ? args[at + 1] : fallback; };
  const root = validateDataRoot(value('--data-root', process.env.TRACE_LOCAL_DATA_ROOT ?? '/mnt/trace-data/local-acquisition'));
  const since = new Date(Date.now() - Number(value('--days', '14')) * 86_400_000).toISOString();
  const limit = Number(value('--limit', '60'));
  const history = Number(value('--history', '0'));
  const only = value('--only', '').split(',').filter(Boolean);
  const sources = (JSON.parse(readFileSync(new URL('./knowledge-feeds.json', import.meta.url), 'utf8')) as { sources: KnowledgeSource[] }).sources
    .filter((source) => !only.length || only.includes(source.id));
  const provider = new LocalLLMProvider({ url: process.env.TRACE_LOCAL_LLM_URL ?? 'http://127.0.0.1:8082/v1/chat/completions', model: process.env.TRACE_LOCAL_LLM_MODEL ?? 'qwen3.8-flash-next-iq3_s' });
  const read = createArticleReader({});
  const store = new Store(dataPath(root, 'state', 'catalogue.sqlite'));
  const totals = { sources: sources.length, found: 0, added: 0, no_facts: 0, thin: 0, off_topic: 0, waiting: 0, errors: [] as string[] };
  try {
    store.db.exec(SCHEMA);
    const queue: Array<{ source: KnowledgeSource; raw: RawRecord }> = [];
    for (const source of sources) {
      try {
        const fresh = (await collect(source, store, since, history))
          .filter((raw) => !NIGHTLY.test(raw.url) && raw.title && /^https:\/\//.test(raw.url) && raw.publishedAt >= since)
          .filter((raw) => store.all('SELECT 1 FROM knowledge_records WHERE url_hash = ?', sha256(raw.url)).length === 0)
          .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
        // What must earn its place by score is limited after scoring, so the best are kept rather than the newest.
        const scoredLater = fresh.some((raw) => mustScore(source.record, raw.url));
        const max = history || source.maxPerRun;
        for (const raw of scoredLater ? fresh.slice(0, Math.max(max, SCORE_POOL)) : spread(fresh, history ? max : fresh.length).slice(0, max)) queue.push({ source, raw });
      } catch (error) {
        totals.errors.push(`${source.id}: ${error instanceof Error ? error.message : 'failed'}`);
      }
    }
    totals.found = queue.length;
    const scored = queue.filter(({ source, raw }) => mustScore(source.record, raw.url));
    const { scores } = await scoreForReaders(
      scored.map(({ source, raw }) => ({ key: raw.url, title: raw.title, summary: raw.text.slice(0, 220), source: source.name })),
      { url: provider.url, model: provider.model },
    );
    const chosen = orderQueue(keepBest(queue, scores, history));
    totals.off_topic = queue.length - chosen.length;
    totals.waiting = Math.max(0, chosen.length - limit);
    for (const { source, raw } of chosen.slice(0, limit)) {
      let text = raw.text.trim();
      if (text.length < SHORT_TEXT_CHARS && source.kind === 'feed' && source.record !== 'release') {
        const page = await read(raw.url).catch(() => '');
        if (page.length > text.length) text = page;
      }
      // A bare version bump has nothing to recall.
      if (text.length < 200) { totals.thin++; continue; }
      text = text.slice(0, 8_000);
      try {
        const result = await provider.triage(text, { url: raw.url, source: source.name, title: raw.title, topic: source.record, sourceClass: source.sourceClass });
        const state = result.claims.length >= 2 && result.summary ? 'ready' : 'no_facts';
        store.run(`INSERT OR IGNORE INTO knowledge_records(url_hash,url,record,source_id,source_name,source_class,title,summary,facts_json,entities_json,source_text,content_hash,published_at,collected_at,state)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          sha256(raw.url), raw.url, source.record, source.id, source.name, source.sourceClass, raw.title.slice(0, 300), result.summary ?? '',
          canonical(result.claims), canonical(result.entities), text, sha256(text), raw.publishedAt, new Date().toISOString(), state);
        if (state === 'ready') totals.added++; else totals.no_facts++;
      } catch (error) {
        totals.errors.push(`${raw.url}: ${error instanceof Error ? error.message : 'failed'}`);
      }
    }
  } finally {
    store.close();
  }
  console.log(JSON.stringify(totals));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
