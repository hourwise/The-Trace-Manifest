import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './helpers.ts';
import {
  buildReviewStoriesQuery,
  clampInt,
  enqueueReviewStories,
  findSourceTextInPackages,
} from '../editorial-pipeline/enqueue-review-stories.ts';
import { buildStage1PacketWithWorkerB } from '../editorial-pipeline/stage1-engram-brief.ts';
import {
  acquireGlimmerLock,
  buildStageAssessmentSql,
  checkWorkerAInterlocks,
  condenseAssessmentForPublication,
  GLIMMER_LOCK_NAME,
  releaseGlimmerLock,
  WORKERA_LOCK_NAMES,
  runStage2Glimmer,
  stageAssessmentToMorningDesk,
  probeGlimmerReuse,
} from '../editorial-pipeline/stage2-glimmer-runner.ts';
import type { TraceBriefingPacket } from '../editorial-pipeline/types.ts';
import { REQUIRED_TRACE_HEADINGS, STAGE2_SYSTEM_PROMPT } from '../editorial-pipeline/prompts.ts';
import { DRAFTING_RULES } from '../../../src/lib/server/draft-rules.ts';

const temp = (): string => mkdtempSync(join(tmpdir(), 'trace-editorial-queue-'));
const fixedClock = () => new Date('2026-12-24T12:00:00.000Z');

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

function chatResponse(content: string): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

function makePacket(overrides: Partial<TraceBriefingPacket> = {}): TraceBriefingPacket {
  return {
    schema_version: 'trace-briefing-packet-v1',
    packet_id: 'rv-1',
    created_at: fixedClock().toISOString(),
    hop_count: 1,
    story_db_id: 1,
    stage1_producer: {
      model: 'qwen3.8-flash-next-iq3_s',
      endpoint: 'http://127.0.0.1:8082/v1/chat/completions',
      retrieval_mode: 'recall_first',
    },
    story: {
      story_id: 'story-1',
      headline: 'Open model release notes',
      canonical_url: 'https://example.test/story-1',
      published_at: '2026-12-24T09:00:00Z',
      source_name: 'example.test',
      source_class: 'vendor_official',
      topic: 'models',
    },
    verbatim_claims: [
      {
        claim_id: 'S1',
        source_label: 'example.test',
        source_url: 'https://example.test/story-1',
        quote: 'The model ships today with a permissive licence.',
        claim_kind: 'vendor_claim',
      },
    ],
    engram_rows: [],
    missing_evidence_flags: [],
    ...overrides,
  };
}

function writePackage(packagesDir: string, name: string, items: string[]): void {
  const dir = join(packagesDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'items.jsonl'), items.join('\n') + '\n', 'utf8');
}

test('enqueue happy path uses newest package source text and writes deterministic packet', async () => {
  const root = temp();
  const queueDir = join(root, 'queue');
  const packagesDir = join(root, 'packages');
  writePackage(packagesDir, 'TRACE-KNOW-20261223-0001', [
    JSON.stringify({
      recordType: 'source_capture_request',
      canonicalUrl: 'https://example.test/story-101',
      payload: { content_text: 'older package article text that should not win' },
    }),
  ]);
  writePackage(packagesDir, 'TRACE-KNOW-20261224-0001', [
    '{not-valid-json',
    JSON.stringify({
      recordType: 'source_capture_request',
      canonicalUrl: 'https://example.test/story-101',
      payload: {
        content_text: 'Newest package long article text about the local model release and its permissive licence.',
        contentText: 'shorter text',
        summary: 'short',
      },
    }),
  ]);

  let sqlSeen = '';
  const requests: any[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    throw new Error('WorkerB unavailable in test');
  };
  const result = await enqueueReviewStories({
    queueDir,
    packagesDir,
    db: 'trace-manifest-db',
    now: fixedClock,
    queryD1: <T,>(_db: string, sql: string): T[] => {
      sqlSeen = sql;
      return [
        {
          id: 101,
          title: 'New local model release',
          canonical_url: 'https://example.test/story-101',
          topic: 'MODELS',
          source_class: 'vendor_official',
          summary: 'fallback summary',
          published_at: '2026-12-24T09:00:00Z',
          created_at: '2026-12-24T10:00:00Z',
        },
      ] as T[];
    },
    fetchImpl,
  });

  assert.deepEqual(result, { ok: true, found: 1, enqueued: 1, skipped: 0, failed: 0 });
  assert.match(sqlSeen, /publication_status = 'review'/);
  assert.match(sqlSeen, /full_assessment_md IS NULL/);
  assert.match(sqlSeen, /canonical_url IS NOT NULL/);
  assert.match(sqlSeen, /datetime\('now', '-3 days'\)/);
  assert.match(sqlSeen, /ORDER BY created_at DESC/);
  assert.match(sqlSeen, /LIMIT 30/);
  assert.equal(requests.length, 1);
  assert.match(requests[0].body.messages[1].content, /Newest package long article text/);
  assert.doesNotMatch(requests[0].body.messages[1].content, /older package article text/);

  const packetPath = join(queueDir, 'rv-101.json');
  assert.ok(existsSync(packetPath));
  assert.ok(!readdirSync(queueDir).some((f) => f.endsWith('.tmp') || f.endsWith('.json.tmp')));
  const packet = JSON.parse(readFileSync(packetPath, 'utf8')) as TraceBriefingPacket;
  assert.equal(packet.packet_id, 'rv-101');
  assert.equal(packet.hop_count, 1);
  assert.equal(packet.story_db_id, 101);
  assert.equal(packet.story.topic, 'models');
  assert.equal(packet.story.source_class, 'vendor_official');
  assert.equal(packet.story.canonical_url, 'https://example.test/story-101');
  assert.equal(packet.verbatim_claims[0].source_url, 'https://example.test/story-101');
  assert.equal(packet.verbatim_claims[0].claim_kind, 'vendor_claim');
  assert.match(packet.verbatim_claims[0].quote, /Newest package long article text/);
  assert.equal(findSourceTextInPackages('https://example.test/missing', packagesDir), null);
  assert.equal(clampInt(999, 1, 60, 30), 60);
  assert.match(buildReviewStoriesQuery(0, 99), /LIMIT 1/);
  assert.match(buildReviewStoriesQuery(0, 99), /-14 days/);
});

test('enqueue falls back to row summary then title when no captured source text exists', async () => {
  const root = temp();
  const queueDir = join(root, 'queue');
  const packagesDir = join(root, 'packages');
  const capturedBodies: string[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    capturedBodies.push(String(body.messages[1].content));
    throw new Error('offline');
  };
  const result = await enqueueReviewStories({
    queueDir,
    packagesDir,
    now: fixedClock,
    queryD1: <T,>(_db: string, _sql: string): T[] =>
      [
        {
          id: 1,
          title: 'Title One',
          canonical_url: 'https://example.test/one',
          topic: null,
          source_class: null,
          summary: 'Row summary used as source text.',
          published_at: null,
          created_at: '2026-12-24T10:00:00Z',
        },
        {
          id: 2,
          title: 'Title Two is the fallback',
          canonical_url: 'https://example.test/two',
          topic: 'unknown',
          source_class: 'primary_research',
          summary: '   ',
          published_at: null,
          created_at: '2026-12-24T09:00:00Z',
        },
      ] as T[],
    fetchImpl,
  });
  assert.equal(result.enqueued, 2);
  assert.match(capturedBodies[0], /Row summary used as source text\./);
  assert.match(capturedBodies[1], /Title Two is the fallback/);
  const second = JSON.parse(readFileSync(join(queueDir, 'rv-2.json'), 'utf8')) as TraceBriefingPacket;
  assert.equal(second.story.topic, 'general');
  assert.equal(second.story.source_class, 'primary_research');
  assert.equal(second.verbatim_claims[0].claim_kind, 'primary_artifact');
});

test('enqueue is idempotent and done/failed copies do not block a review row', async () => {
  const root = temp();
  const queueDir = join(root, 'queue');
  const packagesDir = join(root, 'packages');
  mkdirSync(join(queueDir, 'done'), { recursive: true });
  mkdirSync(join(queueDir, 'failed'), { recursive: true });
  const existing = makePacket({ packet_id: 'rv-1', story_db_id: 1 });
  writeFileSync(join(queueDir, 'rv-1.json'), JSON.stringify(existing, null, 2) + '\n', 'utf8');
  writeFileSync(join(queueDir, 'done', 'rv-2.json'), '{"old":true}\n', 'utf8');
  writeFileSync(join(queueDir, 'failed', 'rv-3.json'), '{"old":true}\n', 'utf8');

  const rows = [1, 2, 3].map((id) => ({
    id,
    title: `Story ${id}`,
    canonical_url: `https://example.test/${id}`,
    topic: 'models',
    source_class: 'external_source',
    summary: `Summary ${id}`,
    published_at: null,
    created_at: '2026-12-24T10:00:00Z',
  }));
  const options = {
    queueDir,
    packagesDir,
    now: fixedClock,
    queryD1: <T,>(_db: string, _sql: string): T[] => rows as T[],
    fetchImpl: async () => {
      throw new Error('offline');
    },
  };
  const first = await enqueueReviewStories(options);
  assert.deepEqual(first, { ok: true, found: 3, enqueued: 2, skipped: 1, failed: 0 });
  assert.equal(JSON.parse(readFileSync(join(queueDir, 'rv-1.json'), 'utf8')).packet_id, 'rv-1');
  assert.ok(existsSync(join(queueDir, 'rv-2.json')));
  assert.ok(existsSync(join(queueDir, 'rv-3.json')));
  const second = await enqueueReviewStories(options);
  assert.deepEqual(second, { ok: true, found: 3, enqueued: 0, skipped: 3, failed: 0 });
});

test('enqueue dry run writes nothing', async () => {
  const root = temp();
  const queueDir = join(root, 'queue');
  const result = await enqueueReviewStories({
    queueDir,
    packagesDir: join(root, 'packages'),
    dryRun: true,
    now: fixedClock,
    queryD1: <T,>(_db: string, _sql: string): T[] =>
      [
        {
          id: 9,
          title: 'Dry run story',
          canonical_url: 'https://example.test/dry',
          topic: 'models',
          source_class: 'vendor_official',
          summary: 'Dry run summary',
          published_at: null,
          created_at: '2026-12-24T10:00:00Z',
        },
      ] as T[],
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assert.deepEqual(result, { ok: true, found: 1, enqueued: 0, skipped: 1, failed: 0 });
  assert.equal(existsSync(join(queueDir, 'rv-9.json')), false);
  assert.equal(existsSync(queueDir), false);
});

test('enqueue one bad story does not stop the rest', async () => {
  const root = temp();
  const queueDir = join(root, 'queue');
  const result = await enqueueReviewStories({
    queueDir,
    packagesDir: join(root, 'packages'),
    now: fixedClock,
    queryD1: <T,>(_db: string, _sql: string): T[] =>
      [
        {
          id: 11,
          title: 'Good one',
          canonical_url: 'https://example.test/good-1',
          topic: 'models',
          source_class: 'vendor_official',
          summary: 'Good summary one.',
          published_at: null,
          created_at: '2026-12-24T10:00:00Z',
        },
        {
          id: 12,
          title: 'Bad row',
          canonical_url: null,
          topic: 'models',
          source_class: 'vendor_official',
          summary: 'Should fail.',
          published_at: null,
          created_at: '2026-12-24T10:00:00Z',
        },
        {
          id: 13,
          title: 'Good two',
          canonical_url: 'https://example.test/good-2',
          topic: 'hardware',
          source_class: 'primary_technical',
          summary: 'Good summary two.',
          published_at: null,
          created_at: '2026-12-24T09:00:00Z',
        },
      ] as T[],
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assert.deepEqual(result, { ok: false, found: 3, enqueued: 2, skipped: 0, failed: 1 });
  assert.ok(existsSync(join(queueDir, 'rv-11.json')));
  assert.equal(existsSync(join(queueDir, 'rv-12.json')), false);
  assert.ok(existsSync(join(queueDir, 'rv-13.json')));
});

test('Stage 1 drops hallucinated quotes, normalises quotes, forces URL and falls back deterministically', async () => {
  const article = 'Acme said \u201cit ships today\u201d   safely, with 32GB VRAM and a permissive licence.';
  const modelOutput = JSON.stringify({
    verbatim_claims: [
      {
        claim_id: 'X1',
        source_label: 'Model Label',
        source_url: 'https://evil.example/hallucinated',
        quote: 'ACME SAID "IT SHIPS TODAY" SAFELY, WITH 32GB VRAM',
        claim_kind: 'not-a-kind',
      },
      {
        claim_id: 'X2',
        source_label: 'Hallucinated',
        source_url: 'https://evil.example/other',
        quote: 'This sentence never appears anywhere in the article.',
        claim_kind: 'vendor_claim',
      },
    ],
  });
  const packet = await buildStage1PacketWithWorkerB({
    storyId: 'story-500',
    headline: 'Acme local launch',
    canonicalUrl: 'https://example.test/acme',
    publishedAt: '2026-12-24T00:00:00Z',
    sourceName: 'example.test',
    sourceClass: 'vendor_official',
    topic: 'models',
    rawArticleText: article,
    now: fixedClock,
    fetchImpl: async () => chatResponse(modelOutput),
  });
  assert.equal(packet.verbatim_claims.length, 1);
  assert.equal(packet.verbatim_claims[0].claim_id, 'S1');
  assert.equal(packet.verbatim_claims[0].source_url, 'https://example.test/acme');
  assert.equal(packet.verbatim_claims[0].claim_kind, 'vendor_claim');
  assert.match(packet.verbatim_claims[0].quote, /ships today/i);
  assert.ok(!packet.verbatim_claims.some((c) => /never appears/.test(c.quote)));

  const allDropped = await buildStage1PacketWithWorkerB({
    storyId: 'story-501',
    headline: 'Research paper launch',
    canonicalUrl: 'https://example.test/paper',
    sourceName: 'example.test',
    sourceClass: 'primary_research',
    topic: 'research',
    rawArticleText: 'The paper reports a 12% improvement on a held-out benchmark.',
    now: fixedClock,
    timeoutMs: 1234,
    fetchImpl: async (_url, init) => {
      assert.ok(init?.signal instanceof AbortSignal);
      return chatResponse(
        JSON.stringify({
          verbatim_claims: [
            { claim_id: 'X1', source_url: 'https://evil.example', quote: 'A fabricated quote that is absent.' },
            { quote: '   ' },
            'not-an-object',
          ],
        }),
      );
    },
  });
  assert.equal(allDropped.verbatim_claims.length, 1);
  assert.equal(allDropped.verbatim_claims[0].claim_id, 'S1');
  assert.equal(allDropped.verbatim_claims[0].source_url, 'https://example.test/paper');
  assert.equal(allDropped.verbatim_claims[0].claim_kind, 'primary_artifact');
  assert.match(allDropped.verbatim_claims[0].quote, /12% improvement/);
});

test('interlocks honour every lock name, EPERM means alive and stale pids do not block', () => {
  const lockDir = temp();
  for (const name of WORKERA_LOCK_NAMES) {
    writeFileSync(join(lockDir, name), `worker ${Math.floor(Date.now() / 1000)} ${process.pid}`, 'utf8');
    const result = checkWorkerAInterlocks({ lockDir });
    assert.equal(result.ok, false, name);
    assert.ok(result.blockedBy.some((entry) => entry.startsWith(`${name}(pid=${process.pid})`)), name);
  }

  const epermLockDir = temp();
  writeFileSync(join(epermLockDir, 'worker-active'), 'worker 1 424242', 'utf8');
  const eperm = checkWorkerAInterlocks({
    lockDir: epermLockDir,
    killImpl: (_pid, signal) => {
      if (signal === 0) {
        const err = new Error('operation not permitted') as NodeJS.ErrnoException;
        err.code = 'EPERM';
        throw err;
      }
    },
  });
  assert.equal(eperm.ok, false);
  assert.match(eperm.blockedBy[0], /worker-active\(pid=424242\)/);

  const staleLockDir = temp();
  writeFileSync(join(staleLockDir, 'worker-active'), 'worker 1 99999999', 'utf8');
  writeFileSync(join(staleLockDir, 'worker-active-glimmer'), 'trace-stage2 1 99999999', 'utf8');
  const stale = checkWorkerAInterlocks({
    lockDir: staleLockDir,
    killImpl: () => {
      const err = new Error('no such process') as NodeJS.ErrnoException;
      err.code = 'ESRCH';
      throw err;
    },
  });
  assert.deepEqual(stale, { ok: true, blockedBy: [] });

  const replacement = acquireGlimmerLock({
    lockDir: staleLockDir,
    now: fixedClock,
    pid: process.pid,
    killImpl: () => {
      const err = new Error('no such process') as NodeJS.ErrnoException;
      err.code = 'ESRCH';
      throw err;
    },
  });
  assert.equal(replacement.acquired, true);
  assert.equal(replacement.content, `trace-stage2 ${Math.floor(fixedClock().getTime() / 1000)} ${process.pid}`);

  const live = acquireGlimmerLock({ lockDir: staleLockDir, now: fixedClock, pid: 8888 });
  assert.equal(live.acquired, false);
  assert.equal(live.existingPid, process.pid);
  assert.equal(releaseGlimmerLock('someone-else', { lockDir: staleLockDir }), false);
  assert.ok(existsSync(join(staleLockDir, GLIMMER_LOCK_NAME)));
  assert.equal(releaseGlimmerLock(replacement.content, { lockDir: staleLockDir }), true);
  assert.equal(existsSync(join(staleLockDir, GLIMMER_LOCK_NAME)), false);
});

function installGlimmerFetch(options: {
  context?: number | null;
  slotsProcessing?: boolean;
  onRestore?: () => void;
  onModels?: () => void;
} = {}): typeof fetch {
  return async (url, init) => {
    const href = String(url);
    if (href.endsWith('/models')) {
      options.onModels?.();
      const entry: any = { id: 'muse-glimmer-1.5-30b-int4' };
      if (options.context !== null && options.context !== undefined) {
        entry.context_length = options.context;
      }
      return jsonResponse({ data: [entry] });
    }
    if (href.endsWith('/props')) {
      if (options.context !== null && options.context !== undefined) {
        return jsonResponse({ default_generation_settings: { n_ctx: options.context } });
      }
      return jsonResponse({ default_generation_settings: {} });
    }
    if (href.endsWith('/slots')) {
      return jsonResponse([{ id: 0, is_processing: options.slotsProcessing === true }]);
    }
    if (href.endsWith('/api/production/restore')) {
      options.onRestore?.();
      return Response.json({ ok: true, already_loaded: true });
    }
    if (href.endsWith('/chat/completions')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const isCondense = Array.isArray(body.messages) && String(body.messages[0]?.content ?? '').includes('senior editor');
      if (isCondense) {
        return chatResponse(
          JSON.stringify({
            summary: 'Condensed summary for publication with enough detail.',
            editorial_analysis: 'Paragraph one. '.repeat(10),
            why_it_matters: 'This matters because local models are evolving.',
          }),
        );
      }
      return chatResponse('## Evidence and credibility\nClaim.\n## Technical significance\nTech.\n## Wider implications\nWide.\n## Editorial judgment\nWhy should a TRACE reader care? It matters.');
    }
    throw new Error(`Unexpected fetch in test: ${href}`);
  };
}

function queueWithPacket(): { queueDir: string; outDir: string; lockDir: string } {
  const root = temp();
  const queueDir = join(root, 'queue');
  const outDir = join(root, 'out');
  const lockDir = join(root, 'locks');
  mkdirSync(queueDir, { recursive: true });
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(queueDir, 'rv-1.json'), JSON.stringify(makePacket(), null, 2) + '\n', 'utf8');
  return { queueDir, outDir, lockDir };
}

test('busy GPU slot defers with every packet still queued and launcher not called', async () => {
  const { queueDir, outDir, lockDir } = queueWithPacket();
  let launchCalls = 0;
  const result = await runStage2Glimmer({
    queueDir,
    outDir,
    lockDir,
    ensureLaunch: true,
    restorePreset: true,
    waitMinutes: 0,
    fetchImpl: installGlimmerFetch({ context: 131072, slotsProcessing: true }),
    launchImpl: () => {
      launchCalls++;
    },
    registerSignals: false,
    log: () => {},
  });
  assert.equal(result.deferred, true);
  assert.equal(result.ok, true);
  assert.equal(result.processed, 0);
  assert.deepEqual((result as any).blockedBy, ['slots(is_processing)']);
  assert.equal(launchCalls, 0);
  assert.ok(existsSync(join(queueDir, 'rv-1.json')));
  assert.equal(existsSync(join(queueDir, 'done', 'rv-1.json')), false);
  assert.equal(existsSync(join(queueDir, 'failed', 'rv-1.json')), false);
  assert.equal(existsSync(join(lockDir, GLIMMER_LOCK_NAME)), false);
});

test('already-served Glimmer with >=64K context is reused without the launcher or restore', async () => {
  const { queueDir, outDir, lockDir } = queueWithPacket();
  let launchCalls = 0;
  let restoreCalls = 0;
  const result = await runStage2Glimmer({
    queueDir,
    outDir,
    lockDir,
    ensureLaunch: true,
    restorePreset: true,
    stageDesk: false,
    fetchImpl: installGlimmerFetch({
      context: 131072,
      slotsProcessing: false,
      onRestore: () => {
        restoreCalls++;
      },
    }),
    launchImpl: () => {
      launchCalls++;
    },
    registerSignals: false,
    log: () => {},
  });
  assert.equal(result.deferred, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.processed, 1);
  assert.equal(result.succeeded, 1);
  assert.equal(launchCalls, 0);
  assert.equal(restoreCalls, 0);
  assert.ok(existsSync(join(queueDir, 'done', 'rv-1.json')));
  assert.equal(existsSync(join(lockDir, GLIMMER_LOCK_NAME)), false);
});

test('restore preset runs only after this run launched the model and releases lock first', async () => {
  const { queueDir, outDir, lockDir } = queueWithPacket();
  let launchCalls = 0;
  let restoreCalls = 0;
  let lockPresentAtRestore: boolean | null = null;
  const fetchImpl = installGlimmerFetch({
    context: null,
    slotsProcessing: false,
    onRestore: () => {
      restoreCalls++;
      lockPresentAtRestore = existsSync(join(lockDir, GLIMMER_LOCK_NAME));
    },
  });
  const result = await runStage2Glimmer({
    queueDir,
    outDir,
    lockDir,
    ensureLaunch: true,
    restorePreset: true,
    stageDesk: false,
    fetchImpl,
    launchImpl: () => {
      launchCalls++;
    },
    registerSignals: false,
    log: () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.processed, 1);
  assert.equal(launchCalls, 1);
  assert.equal(restoreCalls, 1);
  assert.equal(lockPresentAtRestore, false);
  assert.equal(existsSync(join(lockDir, GLIMMER_LOCK_NAME)), false);

  // No launcher requested => no restore even when --restore-preset is passed.
  const second = queueWithPacket();
  let secondRestore = 0;
  const secondResult = await runStage2Glimmer({
    queueDir: second.queueDir,
    outDir: second.outDir,
    lockDir: second.lockDir,
    restorePreset: true,
    stageDesk: false,
    fetchImpl: installGlimmerFetch({
      context: 131072,
      slotsProcessing: false,
      onRestore: () => {
        secondRestore++;
      },
    }),
    registerSignals: false,
    log: () => {},
  });
  assert.equal(secondResult.ok, true);
  assert.equal(secondRestore, 0);
});

test('lock is released on error; bad JSON and staging failures move packets to failed and continue', async () => {
  const root = temp();
  const queueDir = join(root, 'queue');
  const outDir = join(root, 'out');
  const lockDir = join(root, 'locks');
  mkdirSync(queueDir, { recursive: true });
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(queueDir, 'a-bad.json'), '{not json', 'utf8');
  writeFileSync(join(queueDir, 'b-stage-throws.json'), JSON.stringify(makePacket({ packet_id: 'rv-2', story_db_id: 2 }), null, 2) + '\n', 'utf8');
  writeFileSync(join(queueDir, 'c-good.json'), JSON.stringify(makePacket({ packet_id: 'rv-3', story_db_id: 3 }), null, 2) + '\n', 'utf8');

  let stageCalls = 0;
  const result = await runStage2Glimmer({
    queueDir,
    outDir,
    lockDir,
    stageDesk: true,
    fetchImpl: installGlimmerFetch({ context: 131072, slotsProcessing: false }),
    stageAssessmentImpl: (async (packet: TraceBriefingPacket) => {
      stageCalls++;
      if (packet.packet_id === 'rv-2') throw new Error('D1 staging exploded');
      return {
        staged: true,
        db: 'trace-manifest-db',
        summaryLen: 1,
        analysisLen: 1,
        fullLen: 1,
        proposalsEmitted: 0,
        held: false,
      };
    }) as any,
    registerSignals: false,
    log: () => {},
  });
  assert.equal(result.ok, false);
  assert.equal(result.processed, 3);
  assert.equal(result.succeeded, 1);
  assert.equal(result.failed, 2);
  assert.equal(stageCalls, 2);
  assert.ok(existsSync(join(queueDir, 'failed', 'a-bad.json')));
  assert.ok(existsSync(join(queueDir, 'failed', 'b-stage-throws.json')));
  assert.ok(existsSync(join(queueDir, 'done', 'c-good.json')));
  assert.equal(existsSync(join(lockDir, GLIMMER_LOCK_NAME)), false);
});

test('stage SQL leaves published and withdrawn rows byte-identical in SQLite', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE story_clusters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      canonical_url TEXT,
      topic TEXT,
      source_class TEXT,
      evidence_status TEXT,
      publication_status TEXT,
      needs_human_review INTEGER,
      is_published INTEGER,
      summary TEXT,
      editorial_analysis TEXT,
      why_it_matters TEXT,
      full_assessment_md TEXT,
      published_at TEXT,
      created_at TEXT,
      updated_at TEXT
    );
  `);
  const insert = db.prepare(`INSERT INTO story_clusters
    (id, title, canonical_url, topic, source_class, evidence_status, publication_status, needs_human_review, is_published, summary, editorial_analysis, why_it_matters, full_assessment_md, published_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const seed = (id: number, status: string, url: string) =>
    insert.run(
      id,
      `Title ${id}`,
      url,
      'models',
      'vendor_official',
      'vendor_reported',
      status,
      1,
      0,
      `Seed summary ${id}`,
      `Seed analysis ${id}`,
      `Seed why ${id}`,
      `Seed dossier ${id}`,
      '2026-12-20T00:00:00Z',
      '2026-12-20T00:00:00Z',
      '2026-12-20T00:00:00Z',
    );
  seed(1, 'review', 'https://example.test/review-1');
  seed(2, 'published', 'https://example.test/published-2');
  seed(3, 'withdrawn', 'https://example.test/withdrawn-3');
  seed(4, 'review', 'https://example.test/update-review-4');
  seed(5, 'published', 'https://example.test/update-published-5');
  seed(6, 'review', 'https://example.test/legacy-review-6');
  seed(7, 'withdrawn', 'https://example.test/legacy-withdrawn-7');

  const snapshot = (id: number) =>
    JSON.stringify(db.prepare('SELECT * FROM story_clusters WHERE id = ?').get(id));
  const publishedBefore = snapshot(2);
  const withdrawnBefore = snapshot(3);
  const updatePublishedBefore = snapshot(5);
  const legacyWithdrawnBefore = snapshot(7);

  const condensed = {
    summary: 'New summary text',
    editorialAnalysis: 'New editorial analysis paragraph.',
    whyItMatters: 'New why it matters sentence.',
  };
  const fullDossier = 'Full dossier body';

  // Normal story_db_id branch: single UPDATE, no topic/source_class overwrite, review only.
  const reviewSql = buildStageAssessmentSql({
    packet: makePacket({ story_db_id: 1 }),
    condensed,
    fullDossier,
    today: '2026-12-24',
  });
  assert.match(reviewSql.sql, /^UPDATE story_clusters SET summary =/);
  assert.doesNotMatch(reviewSql.sql, /INSERT INTO/);
  assert.doesNotMatch(reviewSql.sql, /topic =/);
  assert.doesNotMatch(reviewSql.sql, /source_class =/);
  assert.match(reviewSql.sql, /WHERE id = 1 AND publication_status = 'review';/);
  db.exec(reviewSql.sql);
  const updatedReview = db.prepare('SELECT * FROM story_clusters WHERE id = 1').get() as any;
  assert.equal(updatedReview.summary, 'New summary text');
  assert.equal(updatedReview.topic, 'models');
  assert.equal(updatedReview.source_class, 'vendor_official');

  for (const statusId of [2, 3]) {
    db.exec(
      buildStageAssessmentSql({
        packet: makePacket({ story_db_id: statusId, story: { ...makePacket().story, canonical_url: `https://example.test/id-${statusId}` } }),
        condensed,
        fullDossier,
        today: '2026-12-24',
      }).sql,
    );
  }
  assert.equal(snapshot(2), publishedBefore);
  assert.equal(snapshot(3), withdrawnBefore);

  // Legacy INSERT/UPDATE branch: UPDATE also restricted to review rows.
  const legacySql = buildStageAssessmentSql({
    packet: makePacket({
      story_db_id: undefined,
      story: { ...makePacket().story, canonical_url: 'https://example.test/legacy-review-6' },
    }),
    condensed,
    fullDossier,
    today: '2026-12-24',
  });
  assert.match(legacySql.sql, /INSERT INTO story_clusters/);
  assert.match(legacySql.sql, /publication_status = 'review';/);
  assert.doesNotMatch(legacySql.sql, /publication_status <> 'published'/);
  db.exec(legacySql.sql);
  const legacyReview = db.prepare('SELECT * FROM story_clusters WHERE id = 6').get() as any;
  assert.equal(legacyReview.summary, 'New summary text');

  // Legacy update against a published URL must not create a duplicate or touch it.
  const publishedUrlBeforeCount = (db.prepare('SELECT count(*) AS n FROM story_clusters').get() as any).n;
  const legacyPublishedSql = buildStageAssessmentSql({
    packet: makePacket({
      story_db_id: undefined,
      story: { ...makePacket().story, canonical_url: 'https://example.test/published-2' },
    }),
    condensed,
    fullDossier,
    today: '2026-12-24',
  }).sql;
  db.exec(legacyPublishedSql);
  assert.equal((db.prepare('SELECT count(*) AS n FROM story_clusters').get() as any).n, publishedUrlBeforeCount);
  assert.equal(snapshot(2), publishedBefore);
  assert.equal(snapshot(7), legacyWithdrawnBefore);

  // update_of_story_id branch: UPDATE restricted to review and always produces SQL addendum.
  const updateSql = buildStageAssessmentSql({
    packet: makePacket({ story_db_id: undefined, update_of_story_id: 4 }),
    condensed,
    fullDossier,
    today: '2026-12-24',
  });
  assert.equal(updateSql.held, true);
  assert.match(updateSql.sql, /AND publication_status = 'review';/);
  assert.match(updateSql.sql, /Update \(2026-12-24/);
  db.exec(updateSql.sql);
  assert.match((db.prepare('SELECT editorial_analysis FROM story_clusters WHERE id = 4').get() as any).editorial_analysis, /Update \(2026-12-24/);
  db.exec(
    buildStageAssessmentSql({
      packet: makePacket({ story_db_id: undefined, update_of_story_id: 5 }),
      condensed,
      fullDossier,
      today: '2026-12-24',
    }).sql,
  );
  assert.equal(snapshot(5), updatePublishedBefore);

  // Explicit updatePublished backfill path remains unrestricted.
  const backfillSql = buildStageAssessmentSql({
    packet: makePacket({ story_db_id: undefined }),
    condensed,
    fullDossier,
    today: '2026-12-24',
    options: { updatePublished: true, storyDbId: 2 },
  });
  assert.doesNotMatch(backfillSql.sql, /publication_status/);
  assert.match(backfillSql.sql, /WHERE id = 2;/);
  db.close();
});

test('update_of story writes a held addendum file and returns held true; condense records story_db_id origin', async () => {
  const root = temp();
  const heldDir = join(root, 'held-updates');
  let executedSql = '';
  const updatePacket = makePacket({ story_db_id: undefined, update_of_story_id: 77 });
  const staged = await stageAssessmentToMorningDesk(updatePacket, '## Evidence and credibility\nFull dossier.', 'trace-manifest-db', {
    heldDir,
    now: fixedClock,
    execImpl: (sql) => {
      executedSql = sql;
    },
    condenseImpl: async () => ({
      summary: 'Short summary',
      editorialAnalysis: 'Verified Engram addition paragraph.',
      whyItMatters: 'Why it matters.',
      proposalsEmitted: 0,
    }),
  });
  assert.equal(staged.held, true);
  assert.match(executedSql, /WHERE id = 77 AND publication_status = 'review';/);
  const files = readdirSync(heldDir).filter((f) => f.startsWith('upd-77-') && f.endsWith('.json'));
  assert.equal(files.length, 1);
  const held = JSON.parse(readFileSync(join(heldDir, files[0]), 'utf8'));
  assert.equal(held.story_id, 77);
  assert.equal(held.headline, updatePacket.story.headline);
  assert.equal(held.url, updatePacket.story.canonical_url);
  assert.match(held.addendum, /Verified Engram addition paragraph/);
  assert.match(held.dossier_addendum, /Full dossier/);
  assert.equal(held.created_at, fixedClock().toISOString());

  const feedbackDir = join(root, 'feedback');
  const proposalPacket = makePacket({
    packet_id: 'rv-55',
    story_db_id: 55,
    update_of_story_id: undefined,
  });
  const condensed = await condenseAssessmentForPublication(
    proposalPacket,
    '## Evidence and credibility\nDossier text',
    feedbackDir,
    {
      now: fixedClock,
      fetchImpl: async () =>
        chatResponse(
          JSON.stringify({
            summary: 'Condensed summary long enough to be accepted.',
            editorial_analysis: 'Editorial analysis paragraph that is definitely long enough to pass validation checks in condense.',
            why_it_matters: 'Why it matters sentence long enough.',
            engram_proposals: [
              {
                target_table: 'model_variants',
                proposed_id: 'demo-model-1',
                proposed_fields: { display_name: 'Demo Model' },
                evidence_quote: 'Evidence quote',
                source_url: 'https://example.test/source',
              },
            ],
          }),
        ),
    },
  );
  assert.equal(condensed.proposalsEmitted, 1);
  const proposalFile = join(feedbackDir, 'prop-model_variants-demo-model-1.json');
  const proposal = JSON.parse(readFileSync(proposalFile, 'utf8'));
  assert.equal(proposal.origin_story_db_id, 55);
});

test('reuse ignores the trained context and uses the loaded one', async () => {
  const probe = (loaded: number) => probeGlimmerReuse({
    fetchImpl: (async (url: string | URL | Request) => String(url).endsWith('/props')
      ? new Response(JSON.stringify({ default_generation_settings: { n_ctx: loaded } }))
      : new Response(JSON.stringify({ data: [{
        id: 'muse-glimmer-1.5-30b-int4',
        meta: { n_ctx: loaded, n_ctx_train: 1048576 },
      }] }))) as typeof fetch,
  });
  assert.equal((await probe(8192)).reuse, false);
  const ok = await probe(131072);
  assert.equal(ok.reuse, true);
  assert.equal(ok.context, 131072);
});

test('failed launch restores production only when nothing is left serving', async () => {
  for (const stillServing of [false, true]) {
    const { queueDir, outDir, lockDir } = queueWithPacket();
    let launched = false;
    let restores = 0;
    await assert.rejects(runStage2Glimmer({
      queueDir, outDir, lockDir, ensureLaunch: true, restorePreset: true, stageDesk: false,
      fetchImpl: (async () => {
        if (launched && !stillServing) throw new Error('connection refused');
        return new Response(JSON.stringify({ data: [{ id: 'other-model' }] }));
      }) as typeof fetch,
      launchImpl: () => { launched = true; throw new Error('load failed'); },
      restoreImpl: async () => { restores++; },
      registerSignals: false, log: () => {},
    }), /load failed/);
    assert.equal(restores, stillServing ? 0 : 1);
    assert.ok(existsSync(join(queueDir, 'rv-1.json')), 'packet stays queued');
  }
});

test('an empty or incomplete assessment is failed, never staged', async () => {
  for (const content of ['', 'Only a stray sentence.']) {
    const { queueDir, outDir, lockDir } = queueWithPacket();
    let staged = 0;
    const result = await runStage2Glimmer({
      queueDir, outDir, lockDir, stageDesk: true,
      fetchImpl: (async (url: string | URL | Request) => String(url).endsWith('/chat/completions')
        ? new Response(JSON.stringify({ choices: [{ message: { content } }] }))
        : new Response('{}')) as typeof fetch,
      stageAssessmentImpl: (async () => { staged++; throw new Error('must not stage'); }) as any,
      registerSignals: false, log: () => {},
    });
    assert.equal(result.ok, false);
    assert.equal(staged, 0);
    assert.ok(existsSync(join(queueDir, 'failed', 'rv-1.json')));
  }
});

test('stage 2 prompt uses the shared drafting rules and keeps the four headings', () => {
  assert.ok(STAGE2_SYSTEM_PROMPT.includes(DRAFTING_RULES));
  for (const heading of REQUIRED_TRACE_HEADINGS) {
    assert.ok(STAGE2_SYSTEM_PROMPT.includes(heading), `missing ${heading}`);
  }
  assert.match(STAGE2_SYSTEM_PROMPT, /110 characters/);
  assert.match(STAGE2_SYSTEM_PROMPT, /60-120 words/);
});
