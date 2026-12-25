#!/usr/bin/env node
/** Sends collected technical records to the site library. Usage: npx tsx knowledge-publish.ts --endpoint <import url> [--data-root <dir>] [--dry-run] */
import { randomUUID } from 'node:crypto';
import { dataPath, validateDataRoot } from './paths.ts';
import { Store } from './store.ts';
import { IMPORTER_ROLE, signV1 } from './submit.ts';

const BATCH = 15;

async function main() {
  const args = process.argv.slice(2);
  const value = (flag: string) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
  const endpoint = new URL(value('--endpoint') ?? '');
  if (endpoint.protocol !== 'https:') throw new Error('The library endpoint must be https');
  endpoint.searchParams.set('kind', 'technical');
  const secret = process.env.TRACE_IMPORTER_SECRET || process.env.TRACE_INTERNAL_SERVICE_SECRET || '';
  const dryRun = args.includes('--dry-run');
  if (!secret && !dryRun) throw new Error('The importer secret is not configured');
  const operator = process.env.TRACE_IMPORTER_OPERATOR ?? process.env.TRACE_OPERATOR ?? 'importer@workstation.local';
  const root = validateDataRoot(value('--data-root') ?? process.env.TRACE_LOCAL_DATA_ROOT ?? '/mnt/trace-data/local-acquisition');
  const store = new Store(dataPath(root, 'state', 'catalogue.sqlite'));
  const totals: Record<string, number> = {};
  try {
    const rows = store.all("SELECT * FROM knowledge_records WHERE state = 'ready' AND sent_batch IS NULL ORDER BY published_at LIMIT 300") as any[];
    for (let at = 0; at < rows.length; at += BATCH) {
      const batch = rows.slice(at, at + BATCH);
      const body = JSON.stringify({ records: batch.map((row) => ({
        sourceId: row.source_id, record: row.record, url: row.url, title: row.title, summary: row.summary, publishedAt: row.published_at, sourceText: row.source_text,
        facts: JSON.parse(row.facts_json).map((fact: { claim: string; quote: string }) => ({ claim: fact.claim, quote: fact.quote })),
      })) });
      if (dryRun) { totals.would_send = (totals.would_send ?? 0) + batch.length; continue; }
      const identity = { timestamp: String(Date.now()), nonce: randomUUID(), operator };
      const headers: Record<string, string> = {
        'Content-Type': 'application/json', 'X-Trace-Operator': operator, 'X-Trace-Role': IMPORTER_ROLE, 'X-Trace-Timestamp': identity.timestamp,
        'X-Trace-Nonce': identity.nonce, 'X-Trace-Signature': signV1(secret, 'POST', endpoint.pathname + endpoint.search, body, identity),
      };
      const id = process.env.CF_ACCESS_CLIENT_ID?.trim(); const key = process.env.CF_ACCESS_CLIENT_SECRET?.trim();
      if (id && key) { headers['CF-Access-Client-Id'] = id; headers['CF-Access-Client-Secret'] = key; }
      const response = await fetch(endpoint, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`Library import HTTP ${response.status}`);
      const receipt = await response.json() as { results: Array<{ url: string; result: string }> };
      // The site answers in the order sent; refused records are kept locally with the reason.
      batch.forEach((row, index) => {
        const result = receipt.results[index]?.result ?? 'no_answer';
        totals[result] = (totals[result] ?? 0) + 1;
        // A source the live site does not know yet is offered again after the next deploy.
        if (result !== 'no_answer' && result !== 'unknown_source') store.run('UPDATE knowledge_records SET sent_batch = ? WHERE url_hash = ?', `${identity.nonce}:${result}`, row.url_hash);
      });
    }
  } finally {
    store.close();
  }
  console.log(JSON.stringify(totals));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
