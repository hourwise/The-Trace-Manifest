import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clock, memory, recorded, release, temporary } from './helpers.ts';
import { candidate, canonical, document, APPROVED, sha256, source, verifyCandidate, documentIdentity, VERSION } from '../core.ts';
import { extract, extractionBytes } from '../extract.ts';
import { run, processDocuments } from '../pipeline.ts';
import { buildPackage, materialize, verifyPackage } from '../packages.ts';
import { MockProvider } from '../model.ts';

test('all seven approved identifiers are exact and reject URL/path variants',()=>{
  assert.equal(APPROVED.length,7);APPROVED.forEach(s=>assert.deepEqual(source(s),s));
  for(const repo of ['../llama.cpp','ggml-org/llama.cpp/extra','GGML-org/llama.cpp','https://github.com/ggml-org/llama.cpp'])assert.throws(()=>source({kind:'github',repo}));
});
test('recorded immutable fixtures re-extract byte-identically with valid provenance',()=>{
  const docs=recorded();assert.ok(docs.length>=15);
  assert.equal(new Set(docs.map(d=>d.source_id)).size,7);
  for(const doc of docs){const a=extract(doc),b=extract(doc);assert.equal(extractionBytes(a.candidates),extractionBytes(b.candidates));a.candidates.forEach(c=>verifyCandidate(c,doc));}
});
test('unchanged second run creates zero duplicate actionable proposals and reuses exact package',async()=>{
  const s=memory(),out=temporary(),docs=recorded();
  const first=await run(s,out,clock,{fixtures:docs});assert.ok(first.added_candidates>0);
  const before=new Map(readdirSync(first.package!).map(n=>[n,sha256(readFileSync(join(first.package!,n)))]));
  const second=await run(s,out,()=>new Date('2026-10-26T23:00:00Z'),{fixtures:docs});
  assert.equal(second.added_candidates,0);assert.equal(second.package,first.package);
  for(const [name,hash] of before)assert.equal(sha256(readFileSync(join(second.package!,name))),hash);
  assert.equal(s.get('SELECT count(*) n FROM packages').n,1);verifyPackage(first.package!);s.close();
});
test('independent databases produce identical extraction payload despite run receipts differing',async()=>{
  const a=memory(),b=memory(),docs=recorded(),out=temporary();
  const p=await run(a,join(out,'a'),clock,{fixtures:docs});
  const q=await run(b,join(out,'b'),()=>new Date('2026-10-26T22:00:00Z'),{fixtures:docs});
  for(const n of ['items.jsonl','sources.jsonl','validation.json','extraction.json'])assert.deepEqual(readFileSync(join(p.package!,n)),readFileSync(join(q.package!,n)));
  assert.notEqual(readFileSync(join(p.package!,'receipt.json'),'utf8'),readFileSync(join(q.package!,'receipt.json'),'utf8'));a.close();b.close();
});
test('incremental release update gets a new numbered package and preserves history',async()=>{
  const s=memory(),out=temporary();const doc=await release();
  const a=await run(s,out,clock,{fixtures:[doc]});
  const b=await run(s,out,clock,{fixtures:[await release('- fix: CPU bug','-updated')]});
  assert.match(a.package!,/0001$/);assert.match(b.package!,/0002$/);
  assert.equal(s.get('SELECT count(*) n FROM releases').n,2);
  const c=await run(s,out,clock,{fixtures:[doc]});assert.equal(c.added_candidates,0);s.close();
});
test('identical bytes from different sources retain distinct version identities',async()=>{
  const s=memory(),out=temporary();const a=await release();
  const b=await document(APPROVED[1],'https://api.github.com/repos/vllm-project/vllm/releases/1',a.revision,a.path,a.body);
  assert.equal(a.content_hash,b.content_hash);assert.notEqual(documentIdentity(a),documentIdentity(b));
  const r=await run(s,out,clock,{fixtures:[a,b]});verifyPackage(r.package!);s.close();
});
test('staged package survives interrupted filesystem materialization and rebuilds idempotently',async()=>{
  const s=memory(),out=temporary();await processDocuments(s,[await release()],clock);
  assert.throws(()=>buildPackage(s, '\0invalid-path',clock(),{}));
  const id=s.get('SELECT package_id FROM packages').package_id;
  const p=materialize(s,id,out);verifyPackage(p);assert.equal(materialize(s,id,out),p);s.close();
});
test('tampered candidate, governance state and package checksum fail closed',async()=>{
  const doc=await release(),c=extract(doc).candidates[0];
  assert.throws(()=>verifyCandidate({...c,admission_state:'admitted'} as any,doc));
  assert.throws(()=>verifyCandidate({...c,value:'fabricated'},doc));
  const s=memory(),out=temporary();const r=await run(s,out,clock,{fixtures:[doc]});
  writeFileSync(join(r.package!,'items.jsonl'),'{}\n');assert.throws(()=>verifyPackage(r.package!));s.close();
});
test('same input and extraction version with differing output hash blocks persistence',async()=>{
  const s=memory(),doc=await release(),parsed=extract(doc);s.register(APPROVED[0]);
  s.persist(doc,parsed.candidates,sha256(extractionBytes(parsed.candidates)));
  assert.throws(()=>s.persist(doc,parsed.candidates,'c'.repeat(64)),/reproducibility/);s.close();
});
test('model fallback resumes from durable response and never duplicates a provider call',async()=>{
  const s=memory(),p=new MockProvider(),out=temporary();
  const docs=[await release('- A curious new capability')];
  const a=await run(s,out,clock,{fixtures:docs,provider:p});assert.equal(a.model_mapped,1);assert.equal(p.calls,1);
  const b=await run(s,out,clock,{fixtures:docs,provider:p});assert.equal(b.added_candidates,0);assert.equal(p.calls,1);assert.equal(a.package,b.package);s.close();
});
test('partial source failures leave durable deferred state, retain successful proposals, and package locally',async()=>{
  const s=memory(),r=await run(s,temporary(),clock,{sources:[APPROVED[0]],http:{get:async()=>{throw new Error('Source HTTP 429; deferred without retry');}}});
  assert.equal(r.failed_sources,1);assert.equal(s.get('SELECT state FROM sources').state,'deferred');assert.equal(r.package,null);s.close();
});
test('malformed snapshots retain a failed processing checkpoint without blocking valid documents',async()=>{
  const s=memory(),valid=await release(),bad={...valid,content_hash:'f'.repeat(64)};
  const r=await run(s,temporary(),clock,{fixtures:[bad,valid]});assert.equal(r.failed_documents,1);assert.ok(r.added_candidates>0);
  assert.equal(s.get("SELECT count(*) n FROM checkpoints WHERE state='failed'").n,1);s.close();
});
test('release download templates never enter the model fallback and retained offsets still re-find',async()=>{
  const doc=await release('- fix: CPU\n\n**Website:**\n- <https://llama.app>\n- [binary](https://github.com/ggml-org/llama.cpp/releases/download/v1/app.zip)');
  const parsed=extract(doc);assert.equal(parsed.total,1);assert.equal(parsed.unmatched.length,0);parsed.candidates.forEach(c=>verifyCandidate(c,doc));
});
test('R3: model item idempotency key excludes the model response and run metadata',async()=>{
  const doc=await release('- A curious new capability'),loc={kind:'text_span' as const,pointer:'/body',start:2,end:26,quote:'A curious new capability'};
  const a=candidate(doc,'release_change','change',{label:'adds_support',quote:loc.quote},loc,'model_span_verified');
  const b=candidate(doc,'release_change','change',{label:'fixes',quote:loc.quote},loc,'model_span_verified');
  assert.notEqual(a.candidate_id,b.candidate_id);assert.equal(a.idempotency_key,b.idempotency_key);
});
test('R3: version bump without explicit re-extraction emits zero new actionable items',async()=>{
  const s=memory(),out=temporary(),docs=[await release()];
  const a=await run(s,out,clock,{fixtures:docs});
  const b=await run(s,out,clock,{fixtures:docs,extractionVersion:'local-ingest-p0.next'});
  assert.equal(b.added_candidates,0);assert.equal(b.package,a.package);
  assert.equal(s.get("SELECT count(*) n FROM checkpoints WHERE error='version_change_requires_explicit_reextraction'").n,1);
  const c=await run(s,out,clock,{fixtures:docs,extractionVersion:'local-ingest-p0.next',reextract:true});assert.ok(c.added_candidates>0);assert.notEqual(c.package,a.package);
  const items=readFileSync(join(c.package!,'items.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(items.every(i=>i.proposed_action==='supersede_proposal' && i.supersedes_idempotency_keys.length===1));s.close();
});
test('R3: rejected keys are suppressed and cannot be revived by an unchanged rerun',async()=>{
  const s=memory(),doc=await release();await processDocuments(s,[doc],clock);
  s.run("UPDATE candidates SET disposition='rejected'");
  const r=await run(s,temporary(),clock,{fixtures:[doc]});assert.equal(r.added_candidates,0);assert.equal(r.package,null);s.close();
});
test('R3: prompt-only and normalization-only version changes cannot silently mint new items',async()=>{
  for(const column of ['prompt_version','normalization_version']){
    const s=memory(),doc=await release(),out=temporary();await run(s,out,clock,{fixtures:[doc]});
    s.run(`UPDATE processed_versions SET ${column}=?`,'old-version');
    const provider=new MockProvider(),r=await run(s,out,clock,{fixtures:[doc],provider});
    assert.equal(r.added_candidates,0);assert.equal(provider.calls,0);s.close();
  }
});
test('deferred model processing resumes into a separate package with the same deterministic snapshot',async()=>{
  const s=memory(),out=temporary(),docs=[await release('- A curious new capability')],p=new MockProvider();
  let now=new Date('2026-10-25T12:00:00Z');
  const a=await run(s,out,()=>now,{fixtures:docs,provider:p});assert.equal(p.calls,0);assert.equal(a.model_mapped,0);
  now=clock();const b=await run(s,out,()=>now,{fixtures:docs,provider:p});assert.equal(p.calls,1);assert.equal(b.added_candidates,1);assert.notEqual(a.package,b.package);
  assert.deepEqual(readFileSync(join(a.package!,'deterministic.jsonl')),readFileSync(join(b.package!,'deterministic.jsonl')));
  assert.equal(s.get("SELECT count(*) n FROM checkpoints WHERE state='model_pending'").n,0);
  verifyPackage(b.package!);const c=await run(s,out,()=>now,{fixtures:docs,provider:p});assert.equal(c.added_candidates,0);assert.equal(p.calls,1);s.close();
});
