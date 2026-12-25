import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { canonical, documentIdentity, sha256, sourceVersionKey, validateDocument, verifyCandidate, VERSION } from './core.ts';
import type { Candidate, Document } from './core.ts';
import { extractionBytes } from './extract.ts';
import { usageReceipt } from './model.ts';
import { Store } from './store.ts';

// The importer envelope is separate from the legacy P0 extraction package.
export { createKnowledgeBatch, writeKnowledgeBatch, readBatchPackage, batchChecksum, idempotencyKeyFor } from './batch.ts';

export function buildPackage(store: Store, out: string, now: Date, receipt: unknown): string | null {
  const row = store.transaction(() => {
    const rows = store.all("SELECT * FROM candidates WHERE package_id IS NULL AND disposition<>'rejected' ORDER BY candidate_id");
    if (!rows.length) return store.get('SELECT * FROM packages ORDER BY day DESC,number DESC LIMIT 1') ?? null;
    if (rows.length > 20_000) throw new Error('Package candidate cap exceeded');
    const candidates = rows.map(r => JSON.parse(r.candidate_json) as Candidate);
    const identities = [...new Set(candidates.map(c => c.source_document_version_id))].sort();
    const docs = identities.map(id => JSON.parse(store.get('SELECT document_json FROM documents WHERE document_id=?',id).document_json) as Document);
    const byHash = new Map(docs.map(d => [documentIdentity(d),d]));
    candidates.forEach(c => verifyCandidate(c,byHash.get(c.source_document_version_id)!));
    const deterministic=docs.flatMap(doc=>{
      const version=candidates.find(c=>c.source_document_version_id===documentIdentity(doc))!.extraction.parser_version;
      const run=store.get('SELECT deterministic_output_json FROM extraction_runs WHERE source_version_key=? AND parser_version=? AND input_hash=?',sourceVersionKey(doc),version,doc.content_hash);
      if(!run)throw new Error('Missing deterministic extraction run');
      return run.deterministic_output_json.trim().split('\n').filter(Boolean).map((line:string)=>JSON.parse(line) as Candidate);
    }).sort((a,b)=>a.candidate_id<b.candidate_id?-1:a.candidate_id>b.candidate_id?1:0);
    const modelIDs=[...new Set(candidates.flatMap(c=>c.extraction.model?[c.extraction.model.request_id]:[]))].sort();
    const replays=modelIDs.map(id=>{
      const row=store.get('SELECT request_id,prompt_version,response_json,response_hash,result_json FROM ai_requests WHERE request_id=?',id);
      if(!row || sha256(row.response_json)!==row.response_hash)throw new Error('Model response unavailable or corrupt');
      return {request_id:id,prompt_version:row.prompt_version,response:JSON.parse(row.response_json),response_hash:row.response_hash,validated_output:JSON.parse(row.result_json)};
    });
    const files: Record<string,string> = {
      'items.jsonl':extractionBytes(candidates),
      'deterministic.jsonl':extractionBytes(deterministic),
      'model-replay.jsonl':replays.map(canonical).join('\n')+(replays.length?'\n':''),
      'sources.jsonl':docs.map(canonical).join('\n')+'\n',
      'validation.json':canonical({validator_version:VERSION, deterministic_candidates:deterministic.length, failures:0,
        checks:['provenance_hash','candidate_identity','source_locator','not_admitted','freshness_unknown','reviewer_required']})+'\n',
    };
    const extractionHashes = Object.fromEntries(['deterministic.jsonl','sources.jsonl','validation.json'].map(k=>[k,sha256(files[k])]));
    const payload = canonical({schema_version:'trace-know-extraction-v1', extraction_version:VERSION, files:extractionHashes});
    const payloadHash = sha256(payload);
    const batchHash=sha256(canonical({deterministic_payload_sha256:payloadHash,items_sha256:sha256(files['items.jsonl']),model_replay_sha256:sha256(files['model-replay.jsonl'])}));
    const prior = store.get('SELECT * FROM packages WHERE payload_hash=?',batchHash);
    if (prior) return prior;
    const day = now.toISOString().slice(0,10).replaceAll('-','');
    const number = store.get('SELECT coalesce(max(number),0)+1 AS n FROM packages WHERE day=?',day).n;
    if (number > 9999) throw new Error('Daily package sequence exhausted');
    const id = `TRACE-KNOW-${day}-${String(number).padStart(4,'0')}`;
    files['extraction.json'] = payload+'\n';
    files['usage.json'] = canonical(usageReceipt(store))+'\n';
    files['receipt.json'] = canonical({created_at:now.toISOString(), ...{run:receipt}, local_only:true})+'\n';
    files['manifest.json'] = canonical({schema_version:'trace-know-batch-v1',package_id:id,
      extraction_version:VERSION, payload_sha256:payloadHash, batch_content_sha256:batchHash,candidate_count:candidates.length,
      authority:'untrusted_local_proposals', import_performed:false,
      files:Object.fromEntries(Object.entries(files).map(([k,v])=>[k,sha256(v)]))})+'\n';
    files['checksums.sha256'] = Object.keys(files).sort().map(k=>`${sha256(files[k])}  ${k}\n`).join('');
    store.run('INSERT INTO packages VALUES(?,?,?,?,?,?)',id,day,number,batchHash,'staged',canonical(files));
    for (const c of candidates) store.run('UPDATE candidates SET package_id=? WHERE candidate_id=?',id,c.candidate_id);
    return store.get('SELECT * FROM packages WHERE package_id=?',id);
  });
  if (!row) return null;
  return materialize(store,row.package_id,out);
}
export function materialize(store: Store, id: string, out: string): string {
  if (!/^TRACE-KNOW-\d{8}-\d{4}$/.test(id)) throw new Error('Invalid package identity');
  const row = store.get('SELECT * FROM packages WHERE package_id=?',id);
  if (!row) throw new Error('Unknown package identity');
  const files: Record<string,string> = JSON.parse(row.files_json);
  const dir = join(resolve(out),id), stage = dir+'.partial';
  mkdirSync(resolve(out),{recursive:true});
  if (!existsSync(dir)) {
    mkdirSync(stage,{recursive:true});
    for (const [name,body] of Object.entries(files)) {
      if (!/^[a-z]+(?:[.-][a-z0-9]+)*$/.test(name)) throw new Error('Unsafe stored package filename');
      writeFileSync(join(stage,name),body,'utf8');
    }
    verifyPackage(stage);
    renameSync(stage,dir);
  }
  verifyPackage(dir);
  for (const [name,body] of Object.entries(files)) if (readFileSync(join(dir,name),'utf8') !== body) throw new Error('Existing package differs from durable staged bytes');
  store.transaction(() => {
    store.run("UPDATE packages SET state='written' WHERE package_id=?",id);
    store.run("UPDATE checkpoints SET state='packaged' WHERE input_hash IN (SELECT content_hash FROM candidates WHERE package_id=?) AND state='verified'",id);
  });
  return dir;
}
export function verifyPackage(dir: string): {package_id: string; candidates: number; payload_sha256: string} {
  const manifest = JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
  if (manifest.schema_version !== 'trace-know-batch-v1' || !/^TRACE-KNOW-\d{8}-\d{4}$/.test(manifest.package_id) || manifest.import_performed !== false || manifest.authority !== 'untrusted_local_proposals') throw new Error('Invalid package schema');
  const sums = readFileSync(join(dir,'checksums.sha256'),'utf8').trim().split('\n');
  const expected = ['deterministic.jsonl','model-replay.jsonl','extraction.json','items.jsonl','manifest.json','receipt.json','sources.jsonl','usage.json','validation.json'].sort();
  const listed: string[] = [];
  for (const line of sums) {
    const m = /^([a-f0-9]{64})  ([a-z-]+\.[a-z0-9]+)$/.exec(line); if(!m) throw new Error('Invalid checksum entry');
    if (sha256(readFileSync(join(dir,m[2]))) !== m[1]) throw new Error('Package checksum mismatch'); listed.push(m[2]);
  }
  if (canonical(listed.sort()) !== canonical(expected) || canonical(readdirSync(dir).sort()) !== canonical([...expected,'checksums.sha256'].sort())) throw new Error('Incomplete/unexpected package files');
  if (canonical(Object.keys(manifest.files).sort()) !== canonical(expected.filter(f=>f!=='manifest.json'))) throw new Error('Manifest file list mismatch');
  for (const [name,hash] of Object.entries(manifest.files)) if(sha256(readFileSync(join(dir,name))) !== hash) throw new Error('Manifest file hash mismatch');
  const payload = readFileSync(join(dir,'extraction.json'),'utf8').trim();
  if (sha256(payload) !== manifest.payload_sha256) throw new Error('Extraction payload mismatch');
  const extraction = JSON.parse(payload);
  if (extraction.schema_version !== 'trace-know-extraction-v1') throw new Error('Invalid extraction schema');
  for (const name of ['deterministic.jsonl','sources.jsonl','validation.json']) if(sha256(readFileSync(join(dir,name))) !== extraction.files[name]) throw new Error('Reproducible content mismatch');
  if(sha256(canonical({deterministic_payload_sha256:manifest.payload_sha256,items_sha256:sha256(readFileSync(join(dir,'items.jsonl'))),model_replay_sha256:sha256(readFileSync(join(dir,'model-replay.jsonl')))}))!==manifest.batch_content_sha256)throw new Error('Batch content hash mismatch');
  const docs: Document[] = readFileSync(join(dir,'sources.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  docs.forEach(validateDocument);
  const map = new Map(docs.map(d=>[documentIdentity(d),d]));
  const candidates: Candidate[] = readFileSync(join(dir,'items.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  if(candidates.length !== manifest.candidate_count || new Set(candidates.map(c=>c.candidate_id)).size !== candidates.length) throw new Error('Candidate count/uniqueness mismatch');
  candidates.forEach(c=>{const doc=map.get(c.source_document_version_id);if(!doc)throw new Error('Missing provenance');verifyCandidate(c,doc);});
  const deterministic:Candidate[]=readFileSync(join(dir,'deterministic.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  deterministic.forEach(c=>{if(c.extraction.method!=='deterministic')throw new Error('Layer 1 contains a model result');verifyCandidate(c,map.get(c.source_document_version_id)!);});
  const replays=readFileSync(join(dir,'model-replay.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  for(const replay of replays){
    if(sha256(canonical(replay.response))!==replay.response_hash)throw new Error('Stored model response hash mismatch');
    if(canonical(JSON.parse(replay.response.choices[0].message.content))!==canonical(replay.validated_output))throw new Error('Stored response replay differs');
    for(const c of candidates.filter(c=>c.extraction.model?.request_id===replay.request_id)){
      if(c.extraction.model?.response_hash!==replay.response_hash || canonical(c.value)!==canonical({label:replay.validated_output.label,quote:replay.validated_output.span.quote,entities:replay.validated_output.entities}))throw new Error('Model item differs from replay');
    }
  }
  if(candidates.some(c=>c.extraction.model&&!replays.some(r=>r.request_id===c.extraction.model!.request_id)))throw new Error('Missing stored model response');
  return {package_id:manifest.package_id,candidates:candidates.length,payload_sha256:manifest.payload_sha256};
}
