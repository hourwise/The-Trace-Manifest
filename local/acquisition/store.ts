import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, documentIdentity, NORMALIZATION_VERSION, PROMPT_VERSION, sourceId, sourceVersionKey, verifyCandidate, VERSION } from './core.ts';
import type { Candidate, Document, Source } from './core.ts';
import { extractionBytes } from './extract.ts';

export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), {recursive: true});
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    this.db.exec(readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8'));
    const version=this.setting('catalogue_schema');
    const cacheColumns=this.all('PRAGMA table_info(http_cache)').map(r=>r.name);
    const candidateColumns=this.all('PRAGMA table_info(candidates)').map(r=>r.name);
    if((version && version!=='3') || !cacheColumns.includes('headers_json') || !candidateColumns.includes('idempotency_key')){this.db.close();throw new Error('Incompatible local catalogue schema; use a new state directory. No migration attempted.');}
    this.set('catalogue_schema','3');
  }
  close(): void { this.db.close(); }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  get(sql: string, ...args: any[]): any { return this.db.prepare(sql).get(...args); }
  all(sql: string, ...args: any[]): any[] { return this.db.prepare(sql).all(...args); }
  run(sql: string, ...args: any[]): number { return Number(this.db.prepare(sql).run(...args).changes); }
  register(s: Source): void {
    this.run('INSERT OR IGNORE INTO sources(source_id,kind,repo) VALUES(?,?,?)', sourceId(s), s.kind, s.repo);
  }
  setting(key: string): string | undefined { return this.get('SELECT value FROM settings WHERE key=?', key)?.value; }
  set(key: string, value: string): void { this.run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value); }
  persist(doc: Document, records: Candidate[], outputHash: string,version=VERSION,reextract=false): number {
    records.forEach(c => verifyCandidate(c, doc));
    return this.transaction(() => {
      const versionKey=sourceVersionKey(doc),processed=this.processedVersion(doc);
      if(processed && (processed.extraction_version!==version || processed.prompt_version!==PROMPT_VERSION || processed.normalization_version!==NORMALIZATION_VERSION) && !reextract)return 0;
      const identity = `${doc.source_id}:${doc.path}:${doc.revision}:${doc.content_hash}:${version}`;
      const prior = this.get('SELECT output_hash FROM checkpoints WHERE identity=?',identity);
      if (prior?.output_hash && prior.output_hash !== outputHash) throw new Error('Extraction reproducibility mismatch; package blocked');
      this.run('INSERT OR IGNORE INTO documents VALUES(?,?,?)', documentIdentity(doc), doc.content_hash, canonical(doc));
      let added = 0;
      for (const c of records) added += this.run('INSERT OR IGNORE INTO candidates(candidate_id,document_id,content_hash,candidate_json,idempotency_key) VALUES(?,?,?,?,?)', c.candidate_id, documentIdentity(doc),doc.content_hash, canonical(c),c.idempotency_key);
      this.run(`INSERT INTO checkpoints VALUES(?,?,?,?,?,?,NULL) ON CONFLICT(identity) DO UPDATE SET state='verified',output_hash=excluded.output_hash,error=NULL`,
        identity, doc.source_id, doc.content_hash, version, 'verified', outputHash);
      this.run(`INSERT INTO extraction_runs VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(run_key) DO NOTHING`,identity,versionKey,version,version,version,NORMALIZATION_VERSION,doc.content_hash,outputHash,extractionBytes(records.filter(c=>c.extraction.method==='deterministic')));
      this.run(`INSERT INTO processed_versions VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(version_key) DO UPDATE SET extraction_version=excluded.extraction_version,actionable_keys_json=excluded.actionable_keys_json,prompt_version=excluded.prompt_version,normalization_version=excluded.normalization_version`,versionKey,doc.source_id,doc.normalized_content_hash,version,canonical(records.map(c=>c.idempotency_key).sort()),PROMPT_VERSION,NORMALIZATION_VERSION,documentIdentity(doc));
      return added;
    });
  }
  processedVersion(doc:Document):any {
    return this.get('SELECT * FROM processed_versions WHERE version_key=? OR document_id=? ORDER BY CASE WHEN version_key=? THEN 0 ELSE 1 END LIMIT 1',sourceVersionKey(doc),documentIdentity(doc),sourceVersionKey(doc));
  }
  recoverAI(): number {
    // A crash after durable reservation may have reached the provider. Charge
    // the entire reservation, retain the request id forever, and stop the task.
    return this.transaction(() => {
      const n = this.run(`UPDATE ai_requests SET state='uncertain',billing_uncertain=1,error='interrupted_request' WHERE state='model_in_progress'`);
      if (n) this.set('ai_circuit', 'interrupted_request');
      return n;
    });
  }
}
