import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonical, sha256 } from './core.ts';
import { LocalLLMProvider } from './local-llm.ts';
import { writeKnowledgeBatch, type KnowledgeBatchItemInput } from './batch.ts';
import { Store } from './store.ts';
import { dataPath, validateDataRoot } from './paths.ts';

interface ProdStory {
  id: number;
  title: string;
  slug: string;
  canonical_url: string | null;
  topic: string | null;
  evidence_status: string | null;
  confidence_score: number | null;
  published_at: string | null;
  summary: string | null;
  editorial_analysis: string | null;
  why_it_matters: string | null;
}

interface ProdFeedItem {
  id: number;
  url: string | null;
  title: string | null;
  summary: string | null;
  content_excerpt: string | null;
  published_at: string | null;
}

interface ProdMember {
  cluster_id: number;
  feed_item_id: number;
  is_primary: number;
}

function loadWranglerRows<T>(path: string): T[] {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return (Array.isArray(raw) ? raw[0]?.results : raw?.results) ?? [];
}

function sanitizeCanonicalUrl(url: string): string {
  const parsed = new URL(url);
  parsed.hash = '';
  parsed.username = '';
  parsed.password = '';
  return parsed.toString();
}

function isPublicHttps(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

function buildStoryText(story: ProdStory, feeds: ProdFeedItem[]): string {
  const parts: string[] = [];
  if (story.title) parts.push(`Title: ${story.title.trim()}`);
  if (story.summary) parts.push(`Summary: ${story.summary.trim()}`);
  if (story.why_it_matters) parts.push(`Why it matters: ${story.why_it_matters.trim()}`);
  if (story.editorial_analysis) parts.push(`Analysis: ${story.editorial_analysis.trim()}`);
  for (const fi of feeds.slice(0, 3)) {
    const excerpt = (fi.content_excerpt || fi.summary || '').trim();
    if (excerpt) parts.push(`Source (${fi.title || fi.url || 'item'}): ${excerpt.slice(0, 1200)}`);
  }
  return parts.join('\n\n').slice(0, 12_000);
}

async function main() {
  const backupDir = resolve(process.argv[2] ?? '/mnt/trace-data/backups/prod-published-2026-12-22');
  const dataRoot = validateDataRoot(process.env.TRACE_LOCAL_DATA_ROOT ?? '/mnt/trace-data/local-acquisition');
  const concurrency = Math.max(1, Math.min(2, Number(process.env.ABSORB_CONCURRENCY ?? '2')));

  const limit = Number(process.env.ABSORB_LIMIT ?? '0');
  const stories = limit > 0 ? loadWranglerRows<ProdStory>(join(backupDir, 'published_stories.json')).slice(0, limit) : loadWranglerRows<ProdStory>(join(backupDir, 'published_stories.json'));
  const feedItems = loadWranglerRows<ProdFeedItem>(join(backupDir, 'published_feed_items.json'));
  const members = loadWranglerRows<ProdMember>(join(backupDir, 'published_members.json'));

  const feedById = new Map(feedItems.map((fi) => [fi.id, fi]));
  const feedsByCluster = new Map<number, ProdFeedItem[]>();
  for (const m of members) {
    const fi = feedById.get(m.feed_item_id);
    if (!fi) continue;
    const list = feedsByCluster.get(m.cluster_id) ?? [];
    if (m.is_primary) list.unshift(fi);
    else list.push(fi);
    feedsByCluster.set(m.cluster_id, list);
  }

  const provider = new LocalLLMProvider({
    url: process.env.TRACE_LOCAL_LLM_URL ?? 'http://127.0.0.1:8000/v1/chat/completions',
    model: process.env.TRACE_LOCAL_LLM_MODEL ?? 'nemochonk',
    timeoutMs: 90_000,
    maxTokens: 4_096,
  });

  const packageOnly = process.argv.includes('--package-only');
  const outJson = join(backupDir, 'absorbed-knowledge.json');
  let absorbed: Array<{
    storyId: number;
    slug: string;
    title: string;
    canonicalUrl: string;
    normalizedHash: string;
    claims: unknown[];
    entities: unknown[];
    error?: string;
  }> = [];

  let cursor = 0;
  let okCount = 0;
  let errCount = 0;
  let totalClaims = 0;
  let totalEntities = 0;

  if (packageOnly) {
    const saved = JSON.parse(readFileSync(outJson, 'utf8'));
    absorbed = saved.items ?? [];
    okCount = saved.succeeded ?? 0;
    errCount = saved.failed ?? 0;
    totalClaims = saved.totalClaims ?? 0;
    totalEntities = saved.totalEntities ?? 0;
  } else {
    async function worker() {
      while (true) {
        const idx = cursor++;
        if (idx >= stories.length) return;
        const story = stories[idx];
        const linked = feedsByCluster.get(story.id) ?? [];
        const text = buildStoryText(story, linked);
        const urlCandidate = sanitizeCanonicalUrl(
          [story.canonical_url, ...linked.map((f) => f.url)].find(isPublicHttps)
            ?? `https://thetracemanifest.com/stories/${story.slug}`,
        );
        const normalizedHash = sha256(text);
        try {
          const res = await provider.triage(text, { storyId: story.id, slug: story.slug, topic: story.topic });
          okCount++;
          totalClaims += res.claims.length;
          totalEntities += res.entities.length;
          absorbed.push({
            storyId: story.id,
            slug: story.slug,
            title: story.title,
            canonicalUrl: urlCandidate,
            normalizedHash,
            claims: res.claims,
            entities: res.entities,
          });
        } catch (err) {
          errCount++;
          absorbed.push({
            storyId: story.id,
            slug: story.slug,
            title: story.title,
            canonicalUrl: urlCandidate,
            normalizedHash,
            claims: [],
            entities: [],
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    absorbed.sort((a, b) => a.storyId - b.storyId);

    writeFileSync(outJson, JSON.stringify({
      absorbedAt: new Date().toISOString(),
      storiesProcessed: stories.length,
      succeeded: okCount,
      failed: errCount,
      totalClaims,
      totalEntities,
      items: absorbed,
    }, null, 2) + '\n', 'utf8');
  }

  // Package into 25-item trace-know-batch-v1 bundles ready for Cloudflare import
  const batchInputs: KnowledgeBatchItemInput[] = absorbed
    .filter((row) => row.claims.length > 0 || row.entities.length > 0)
    .map((row) => ({
      recordType: 'extraction_hint',
      proposedAction: 'create',
      canonicalUrl: sanitizeCanonicalUrl(row.canonicalUrl),
      normalizedHash: row.normalizedHash,
      payload: {
        kind: 'historical_story_absorption',
        storyId: row.storyId,
        slug: row.slug,
        title: row.title,
        claims: row.claims,
        entities: row.entities,
      },
    }));

  const dbPath = dataPath(dataRoot, 'state', 'catalogue.sqlite');
  mkdirSync(dataPath(dataRoot, 'state'), { recursive: true });
  const store = new Store(dbPath);
  const pkgRoot = dataPath(dataRoot, 'packages', 'prod-absorption');
  const packages: string[] = [];
  try {
    for (let i = 0; i < batchInputs.length; i += 25) {
      const chunk = batchInputs.slice(i, i + 25);
      const written = writeKnowledgeBatch(pkgRoot, chunk, { store, now: new Date(), localRunId: randomUUID() });
      packages.push(written.path);
    }
  } finally {
    store.close();
  }

  console.log(canonical({
    stories: stories.length,
    succeeded: okCount,
    failed: errCount,
    totalClaims,
    totalEntities,
    absorbedJson: outJson,
    packagesCount: packages.length,
    packages,
  }));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
