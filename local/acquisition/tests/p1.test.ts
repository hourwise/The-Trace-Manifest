import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {clock,input,memory,recorded,release,temporary} from './helpers.ts';
import {APPROVED,canonical,document,documentIdentity,sha256} from '../core.ts';
import type {Document} from '../core.ts';
import type {Transport,HttpResult} from '../http.ts';
import {Store} from '../store.ts';
import {Storage,validateDataRoot} from '../p1/storage.ts';
import {loadRegistry,validateRegistry,approvedSource} from '../p1/registry.ts';
import {classifyPurpose,TAXONOMY} from '../p1/taxonomy.ts';
import {initialize,ingestDocuments,project,qualityAudit,quantisation,search,verifyRecord} from '../p1/catalogue.ts';
import {acquireLock,daily,recover,stats} from '../p1/runner.ts';
import {buildOperationalPackage,materializeOperational,verifyOperationalPackage} from '../p1/packages.ts';
import {startBackfill,backfillBatch,coverageGaps} from '../p1/backfill.ts';
import {LocalModel,localURL} from '../p1/local-model.ts';
import {activateCampaign,createCampaign,enqueue,replayCampaign,runCampaign,validateCampaign} from '../p1/campaign.ts';
import type {CampaignConfig,HistoricalProvider} from '../p1/campaign.ts';
import {MockProvider,requestBody} from '../model.ts';
import {OperationalHttp} from '../p1/transport.ts';
import {incrementalGithub} from '../p1/incremental.ts';
import {processDocuments} from '../pipeline.ts';
import {HistoricalDeepSeek} from '../p1/historical-provider.ts';

const storage=():Storage=>new Storage(temporary());
const legacyDOnly=process.platform==='win32'?{}:{skip:'legacy P1 storage requires D:'};
const fixtureModel=async(n:number,pipeline:string,tags:string[]=[],extra:Record<string,any>={}):Promise<Document>=>document(APPROVED[6],
 `https://huggingface.co/api/models/Qwen/Qwen3.5-9B/revision/${n.toString(16).padStart(40,'a')}`,n.toString(16).padStart(40,'a'),'model',
 canonical({id:'Qwen/Qwen3.5-9B',sha:n.toString(16).padStart(40,'a'),pipeline_tag:pipeline,cardData:{tags},fixture_only:true,...extra}));
const rows=(s:Store):any[]=>s.all('SELECT record_json FROM p1_observations').map(r=>JSON.parse(r.record_json));
const httpResult=(v:unknown):HttpResult=>({status:200,headers:new Headers(),bytes:Buffer.from(canonical(v)),unchanged:false});
const pilot=():CampaignConfig=>JSON.parse(readFileSync(new URL('../p1/campaign-pilot.json',import.meta.url),'utf8'));
function mockHistorical():HistoricalProvider&{calls:number;preflights:number} {
 const obj={kind:'mock' as const,calls:0,preflights:0,preflight:async()=>{obj.preflights++;},postflight:async()=>{},complete:async(body:Parameters<HistoricalProvider['complete']>[0])=>{obj.calls++;return new MockProvider().complete(body,new AbortController().signal);}};return obj;
}

test('P1 storage rejects C:, relative, UNC, volume root and escapes; all TRACE caches remain on D:',legacyDOnly,()=>{
 for(const path of ['C:\\TRACE','relative','D:relative','\\\\server\\share','D:\\'])assert.throws(()=>validateDataRoot(path));
 const d=storage();for(const value of Object.values(d.environment()))assert.match(value!,/^D:[\\/]/i);
 assert.throws(()=>d.path('../escape'));assert.ok(d.check(1024).free_bytes>1024);
});
test('storage ceiling and free-space headroom stop cleanly without deleting evidence',legacyDOnly,()=>{
 const d=storage(),evidence=d.path('snapshots/original.json');writeFileSync(evidence,'evidence');
 const tiny=new Storage(d.root,4,1);assert.throws(()=>tiny.check(1));assert.equal(readFileSync(evidence,'utf8'),'evidence');
 const huge=new Storage(temporary(),Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER);assert.throws(()=>huge.check(1024));
});
test('versioned registry preserves all seven P0 permissions and refuses silent source expansion',()=>{
 const r=loadRegistry();assert.equal(r.sources.filter(s=>s.enabled).length,7);
 assert.throws(()=>approvedSource(r,'github:sgl-project/sglang'));
 const bad=structuredClone(r);bad.sources.find(s=>s.repo==='sgl-project/sglang')!.enabled=true;assert.throws(()=>validateRegistry(bad));
 const missing=structuredClone(r);missing.sources.shift();assert.throws(()=>validateRegistry(missing));
 const duplicate=structuredClone(r);duplicate.sources.push(duplicate.sources[0]);assert.throws(()=>validateRegistry(duplicate));
});
test('candidate quality audit preserves source facts while grouping routine metadata and review work',()=>{
 const dir=new URL('../examples/TRACE-KNOW-20261025-0001/',import.meta.url),items=readFileSync(new URL('items.jsonl',dir),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 const audit=qualityAudit(items,recorded()) as any;
 assert.equal(audit.p0_candidates,1470);assert.equal(audit.classification.A,1276);assert.equal(audit.grouped_catalogue_records,249);
 assert.equal(audit.evidence_review_bundles,10);assert.equal(audit.unresolved_bundles,15);assert.equal(audit.repeated_field_value_pairs,85);
});
test('daily fixture mode packages metadata separately from claims and repeats without re-extraction',legacyDOnly,async()=>{
 const s=memory(),d=storage();const a=await daily(s,d,{fixtures:recorded(),now:clock});assert.equal(a.new_versions,21);assert.equal(a.observations,274);
 assert.equal(a.individual_editorial_items_for_routine_metadata,0);assert.equal(a.pending_evidence_claims,10);
 const bytes=readFileSync(join(a.package.path,'extraction.json'));
 const b=await daily(s,d,{fixtures:recorded(),now:clock});assert.equal(b.new_versions,0);assert.equal(b.unchanged_versions,21);assert.equal(b.observations,0);
 assert.equal(a.package.path,b.package.path);assert.deepEqual(bytes,readFileSync(join(b.package.path,'extraction.json')));s.close();
});
test('daily dry-run neither fetches nor leaves a running job',legacyDOnly,async()=>{
 const s=memory(),d=storage();const r=await daily(s,d);assert.equal(r.dry_run,true);assert.equal(s.get('SELECT count(*) n FROM p1_runs').n,0);s.close();
});
test('P1 deterministic package payload is byte-identical in independent roots and envelopes',legacyDOnly,async()=>{
 const a=memory(),b=memory(),x=storage(),y=storage(),docs=[await release()];
 const one=await daily(a,x,{fixtures:docs,now:clock}),two=await daily(b,y,{fixtures:docs,now:()=>new Date('2026-10-26T22:00:00Z')});
 assert.equal(one.package.payload_sha256,two.package.payload_sha256);
 for(const file of ['catalogue.jsonl','claims.jsonl','sources.jsonl','items.jsonl','validation.json','extraction.json'])assert.deepEqual(readFileSync(join(one.package.path,file)),readFileSync(join(two.package.path,file)));
 a.close();b.close();
});
test('changed release notes produce source-version history and explicit supersession, never silent suppression',async()=>{
 const s=memory();initialize(s);const first=await release('- Support qwen35 on Vulkan'),second=await release('- Fix qwen35 on Vulkan');
 ingestDocuments(s,[first]);const n=s.get('SELECT count(*) n FROM p1_observations').n;
 ingestDocuments(s,[second]);assert.ok(s.get('SELECT count(*) n FROM p1_observations').n>n);
 assert.ok(rows(s).some(r=>r.supersedes_version_ids.length===1));assert.ok(rows(s).every(r=>r.admission_state==='not_admitted'&&r.reviewer_state==='not_accepted'&&r.freshness_state==='unknown'));s.close();
});
test('parser contract changes hold unchanged sources until explicit re-extraction',async()=>{
 const s=memory(),doc=await release();ingestDocuments(s,[doc]);
 assert.equal(ingestDocuments(s,[doc],{contract:'next-version'}).held,1);
 assert.ok(ingestDocuments(s,[doc],{contract:'next-version',reextract:true}).observations>0);assert.ok(rows(s).some(r=>r.supersedes_version_ids.length));s.close();
});
test('P0 processed/rejected identities require explicit P1 re-extraction and stay suppressed',async()=>{
 const s=memory(),doc=await release('');await processDocuments(s,[doc],clock);s.run("UPDATE candidates SET disposition='rejected'");
 assert.equal(ingestDocuments(s,[doc]).held,1);
 assert.ok(ingestDocuments(s,[doc],{reextract:true}).observations>0);
 assert.ok(rows(s).every(r=>r.supersedes_legacy_keys?.length));assert.equal(s.get("SELECT count(*) n FROM p1_observations WHERE disposition='rejected'").n,1);
 assert.equal((search(s,{}) as any).records.length,0);s.close();
});
test('invalid source snapshots are observable without preventing valid local records',async()=>{
 const s=memory(),doc=await release(),bad={...doc,content_hash:'f'.repeat(64)};
 const r=ingestDocuments(s,[bad,doc]);assert.equal(r.failed_extractions,1);assert.equal(r.new_versions,1);assert.equal(s.get('SELECT count(*) n FROM p1_failures').n,1);s.close();
});
test('source proof or governance tampering fails operational package verification',legacyDOnly,async()=>{
 const s=memory(),d=storage(),doc=await release(),run=await daily(s,d,{fixtures:[doc],now:clock});
 const record=project(doc)[0];assert.throws(()=>verifyRecord({...record,reviewer_state:'accepted'} as any,new Map([[documentIdentity(doc),doc]])));
 writeFileSync(join(run.package.path,'catalogue.jsonl'),'{}\n');assert.throws(()=>verifyOperationalPackage(run.package.path));s.close();
});
test('recorded 2023 historical fixtures reproduce exact release identities and source spans offline',()=>{
 const fixture=JSON.parse(readFileSync(new URL('../fixtures/p1-historical.json',import.meta.url),'utf8'));
 assert.equal(fixture.documents.length,2);assert.equal(fixture.complete,false);
 for(const doc of fixture.documents){const records=project(doc),map=new Map([[documentIdentity(doc),doc]]);records.forEach(r=>verifyRecord(r,map));assert.ok(records.some(r=>r.record_type==='runtime_release'&&r.data.published_at.startsWith('2023-')));}
});
test('catalogue values must reproduce from source data even if all record hashes are recomputed',async()=>{
 const doc=await release(),record=project(doc)[0],{version_id:_id,...body}=record;
 const altered={...body,data:{...body.data,unsupported_claim:'best model'}};const forged={...altered,version_id:sha256(canonical(altered))};
 assert.throws(()=>verifyRecord(forged,new Map([[documentIdentity(doc),doc]])),/reproduce/);
});
test('staged operational package resumes after filesystem interruption without new numbering',legacyDOnly,async()=>{
 const s=memory(),d=storage();initialize(s);ingestDocuments(s,[await release()]);
 const realPath=d.path.bind(d);let fail=true;d.path=((p:string)=>{if(fail&&p.startsWith('packages/')){fail=false;throw new Error('simulated interruption');}return realPath(p);}) as any;
 assert.throws(()=>buildOperationalPackage(s,d,clock(),{}));
 const id=s.get('SELECT package_id FROM packages').package_id;const path=materializeOperational(s,d,id);assert.equal(verifyOperationalPackage(path).package_id,id);assert.equal(s.get('SELECT count(*) n FROM packages').n,1);s.close();
});
test('model taxonomy is extensible and keeps purpose, modalities and demonstrated suitability distinct',()=>{
 assert.ok(TAXONOMY.capability.includes('music_generation'));assert.ok(TAXONOMY.capability.includes('robotics_control'));
 const labels=classifyPurpose({pipeline_tag:'image-text-to-text',cardData:{tags:['coding','tool-calling']}});
 assert.ok(labels.some(l=>l.label==='image_understanding'));assert.ok(labels.some(l=>l.label==='coding'&&l.dimension==='intended_purpose'));
 assert.ok(labels.every(l=>l.dimension!=='demonstrated_suitability'&&l.verification==='publisher_stated_unverified'));
});
const scenarios:[string,string,string[],string][]=[
 ['coding','text-generation',['coding'],'coding'],['creative writing','text-generation',['creative-writing'],'creative'],
 ['TTS','text-to-speech',[],'tts'],['speech-to-text','automatic-speech-recognition',[],'stt'],
 ['local images','text-to-image',[],'text_to_image'],['image-to-video','image-to-video',[],'image_to_video'],
 ['music generation','text-to-audio',['music'],'music'],['vision-language','image-text-to-text',[],'vision'],
 ['embeddings/reranking','text-ranking',[],'embeddings'],['tool-calling agents','text-generation',['tool-calling'],'agents'],
];
for(const[name,pipeline,tags,query]of scenarios)test(`Ask readiness: ${name} retrieves declared purpose without a recommendation`,async()=>{
 const s=memory();ingestDocuments(s,[await fixtureModel(1,pipeline,tags)]);const answer=search(s,{task:query}) as any;
 assert.ok(answer.records.length>0);assert.equal(answer.recommendation,null);assert.equal(answer.demonstrated_suitability,'unverified');s.close();
});
test('Ask readiness: historical release, declared successor and lineage remain separate',async()=>{
 const s=memory();ingestDocuments(s,[await fixtureModel(1,'text-generation',[],{release_date:'2023-04-01',superseded_by:'fixture-successor',family:'fixture-family'})]);
 const r=search(s,{year:'2023',history:true}) as any;assert.ok(r.records.length>0);assert.equal(r.records[0].data.declared_successor,'fixture-successor');assert.equal(r.records[0].data.base_checkpoint_revision,null);s.close();
});
test('Ask readiness: quantisation variants preserve exact artefact identity and unknown execution compatibility',async()=>{
 const rev='a'.repeat(40),files=['Model-Q4_K_M.gguf','Model-IQ2_XXS.gguf','Model-Q8_0.gguf','Model-AWQ.safetensors','Model-NVFP4.safetensors','Model-EXL2.safetensors'];
 const doc=await document(APPROVED[5],`https://huggingface.co/api/models/${APPROVED[5].repo}/tree/${rev}?recursive=true&expand=true`,rev,'tree',canonical(files.map((path,i)=>({path,type:'file',size:1000+i,oid:rev,lfs:{oid:String(i).repeat(64),size:1000+i}}))));
 const s=memory();ingestDocuments(s,[doc]);const r=search(s,{quantisation:'Q4_K_M'}) as any;assert.equal(r.records.length,1);assert.equal(r.records[0].data.compatibility.execution,'unverified');
 for(const name of files)assert.notEqual(quantisation(name).format,'other');s.close();
});
test('Ask readiness: runtime compatibility is versioned evidence, not timeless execution support',async()=>{
 const s=memory();ingestDocuments(s,[await release('- Add support for qwen35 via Vulkan')]);const r=search(s,{q:'qwen35',runtime:'ggml-org/llama.cpp'}) as any;
 assert.ok(r.records.some((r:any)=>r.data.runtime_version==='v1'));assert.ok(r.records.every((r:any)=>r.verification_status==='unverified'));s.close();
});
test('Ask readiness: 16GB VRAM, CPU fit, advertised suitability and unsupported questions stay uncertain',async()=>{
 const s=memory();ingestDocuments(s,[await fixtureModel(1,'text-generation',['coding'])]);
 for(const hardware of [{vramGb:16},{cpu:true}]){const r=search(s,{task:'coding',...hardware}) as any;assert.equal(r.hardware_fit,'insufficient_evidence');assert.equal(r.recommendation,null);}
 const advertised=search(s,{task:'coding'}) as any;assert.ok(advertised.records.every((r:any)=>r.verification_status==='unverified'));
 const unsupported=search(s,{task:'nonexistent-task'}) as any;assert.equal(unsupported.conclusion,'insufficient_evidence');assert.equal(unsupported.records.length,0);s.close();
});
test('FTS5 returns provenance and safely binds punctuation instead of interpreting SQL',async()=>{
 const s=memory();ingestDocuments(s,[await release('- Add support for qwen35 via Vulkan')]);const r=search(s,{q:'Vulkan'}) as any;assert.ok(r.records.length);assert.ok(r.records[0].provenance[0].content_hash);
 assert.doesNotThrow(()=>search(s,{q:"' OR 1=1 --"}));s.close();
});
test('bounded historical pagination persists page/offset checkpoints and resumes with deduplication',async()=>{
 const s=memory();initialize(s);const source=APPROVED[4],id=startBackfill(s,source,'2024-01-01','2024-12-31',2);
 const entries=[1,2,3].map(n=>({id:n,tag_name:`v${n}`,name:`v${n}`,published_at:`2024-02-0${n}T12:00:00Z`,prerelease:false,draft:false,body:'- Support CPU',assets:[]}));let pages=0;
 const http:Transport={get:async url=>{if(url.includes('/releases?')){pages++;return httpResult(entries);}return httpResult({object:{type:'commit',sha:'a'.repeat(40)}});}};
 const a=await backfillBatch(s,id,source,http,clock,1,1);assert.equal(a.captured,1);assert.equal(s.get('SELECT item_offset FROM p1_backfills').item_offset,1);
 const b=await backfillBatch(s,id,source,http,clock,1,1);assert.equal(b.captured,1);assert.equal(pages,1);assert.equal(s.get('SELECT item_offset FROM p1_backfills').item_offset,2);
 const coverage=coverageGaps(s) as any;assert.equal(coverage.complete,false);assert.ok(coverage.intervals.length>=2);s.close();
});
test('unavailable historical source defers observably and HF current metadata is never claimed as history',async()=>{
 const s=memory();initialize(s);const id=startBackfill(s,APPROVED[4],'2022-01-01','2022-12-31');
 const r=await backfillBatch(s,id,APPROVED[4],{get:async()=>{throw new Error('Source HTTP 429');}},clock);assert.equal(r.state,'deferred');assert.match(s.get('SELECT error FROM p1_backfills').error,/429/);
 const hf=startBackfill(s,APPROVED[6],'2022-01-01','2022-12-31');assert.equal((await backfillBatch(s,hf,APPROVED[6],{get:async()=>{throw new Error('must not fetch');}},clock)).state,'unavailable');s.close();
});
test('historical date windows skip out-of-window releases without silently claiming interval completeness',async()=>{
 const s=memory();initialize(s);const id=startBackfill(s,APPROVED[0],'2022-01-01','2022-12-31');
 const r=await backfillBatch(s,id,APPROVED[0],{get:async()=>httpResult([{id:1,published_at:'2026-01-01T00:00:00Z'}])},clock,1,1);
 assert.equal(r.captured,0);assert.equal(r.state,'partial');assert.equal(s.get('SELECT page FROM p1_backfills').page,2);s.close();
});
test('archive workload exhaustion does not consume the separate daily allocation',legacyDOnly,async()=>{
 const s=memory();initialize(s);const d=storage(),now=()=>clock().getTime();for(let n=0;n<8;n++)s.run('INSERT INTO p1_workload_usage(workload,started_ms) VALUES(?,?)','backfill',now());
 const archive=new OperationalHttp(s,'backfill',d,10,1024,async()=>new Response('[]'),now);await assert.rejects(()=>archive.get('https://api.github.com/repos/ollama/ollama/releases?per_page=3'),/quota/);
 const live=new OperationalHttp(s,'daily',d,20,1024,async()=>new Response('[]'),now);assert.equal((await live.get('https://api.github.com/repos/ollama/ollama/releases?per_page=3')).status,200);s.close();
});
test('incremental pages seek a persisted cursor and preserve release corrections without replaying the archive',async()=>{
 const s=memory();initialize(s);s.run("INSERT INTO p1_cursors VALUES(?,'daily',?)",'github:ollama/ollama',canonical({checked_at:'2026-10-24T22:00:00Z',versions:[{path:'release/1'}]}));
 let pages=0;const entry=(n:number)=>({id:n,tag_name:`v${n}`,name:`v${n}`,published_at:'2026-10-25T12:00:00Z',prerelease:false,draft:false,body:'- Fix CPU',assets:[]});
 const http:Transport={get:async url=>{if(url.includes('/releases?')){pages++;return httpResult(url.includes('page=2')?[entry(1)]:[entry(4),entry(3),entry(2)]);}return httpResult({object:{type:'commit',sha:'a'.repeat(40)}});}};
 const r=await incrementalGithub(s,APPROVED[2],http,clock());assert.equal(pages,2);assert.equal(r.documents.length,4);assert.equal(r.errors.length,0);s.close();
});
test('incremental overflow records a coverage gap instead of launching unrestricted historical catch-up',async()=>{
 const s=memory();initialize(s);s.run("INSERT INTO p1_cursors VALUES(?,'daily',?)",'github:ollama/ollama',canonical({checked_at:'2026-10-24T22:00:00Z',versions:[{path:'release/1'}]}));
 const item={id:2,tag_name:'v2',name:'v2',published_at:'2026-10-25T12:00:00Z',prerelease:false,body:'',assets:[]};let pages=0;
 const r=await incrementalGithub(s,APPROVED[2],{get:async url=>url.includes('/releases?')?(pages++,httpResult([item])):httpResult({object:{type:'commit',sha:'a'.repeat(40)}})},clock());
 assert.equal(pages,2);assert.equal(r.errors.length,1);assert.equal(s.get("SELECT count(*) n FROM p1_coverage WHERE status='incremental_gap'").n,1);s.close();
});
test('local model rejects remote endpoints and remains optional when Qwen3.5-9B is unavailable',async()=>{
 for(const url of ['https://api.deepseek.com/v1','http://localhost:8080/v1','http://127.0.0.1:9999/v1','http://user:secret@127.0.0.1:8080/v1'])assert.throws(()=>localURL(url));
 const s=memory();initialize(s);const model=new LocalModel(s,undefined,undefined,async()=>{throw new Error('offline');});assert.equal((await model.status()).available,false);assert.equal(await model.classify('public text'),null);assert.equal(s.get('SELECT count(*) n FROM p1_model_responses').n,0);s.close();
});
test('local schema/span-constrained suggestions replay without another inference and never prove suitability',async()=>{
 const s=memory();initialize(s);let calls=0;const text='text-to-speech';
 const model=new LocalModel(s,'http://127.0.0.1:8080/v1','Qwen3.5-9B',async(url,opts)=>{
 if(String(url).endsWith('/models'))return Response.json({data:[{id:'Qwen3.5-9B'}]});calls++;const request=JSON.parse(opts!.body as string);assert.equal(request.max_tokens,512);assert.ok(!request.tools);
 return Response.json({choices:[{finish_reason:'stop',message:{content:canonical({suggestions:[{dimension:'capability',label:'tts',start:0,end:text.length,quote:text}]})}}],usage:{prompt_tokens:20,completion_tokens:20}});});
 assert.equal((await model.classify(text))?.[0].label,'tts');assert.deepEqual(await model.classify(text),await model.classify(text));assert.equal(calls,1);s.close();
});
test('campaign proposed mode never retrieves credentials or calls a provider',async()=>{
 const s=memory();createCampaign(s,pilot(),clock());enqueue(s,pilot().campaign_id,input());const provider=mockHistorical();
 assert.equal((await runCampaign(s,pilot().campaign_id,provider,clock)).state,'proposed');assert.equal(provider.preflights,0);assert.equal(provider.calls,0);s.close();
});
test('campaign activation rejects expired tariffs, invalid exchange conversion and missing explicit approval',()=>{
 const s=memory(),c=pilot();assert.throws(()=>validateCampaign(c,new Date('2026-12-01')));assert.throws(()=>validateCampaign({...c,ceiling_microusd:9000000},clock()));createCampaign(s,c,clock());
 assert.throws(()=>activateCampaign(s,c.campaign_id,{operator_confirmed:false,reference:'',approved_microusd:c.ceiling_microusd},clock()));s.close();
});
test('approved mock campaign reserves before dispatch, validates spans, replays and does not resend',async()=>{
 const s=memory(),c=pilot();createCampaign(s,c,clock());enqueue(s,c.campaign_id,input());activateCampaign(s,c.campaign_id,{operator_confirmed:true,reference:'mock-test-only',approved_microusd:c.ceiling_microusd},clock());
 const provider=mockHistorical(),complete=provider.complete;provider.complete=async(body,signal)=>{assert.equal(s.get('SELECT charged_microusd FROM p1_campaign_requests').charged_microusd,6000);return complete(body,signal);};
 const r=await runCampaign(s,c.campaign_id,provider,clock);assert.equal(r.valid,1);assert.equal(provider.calls,1);const row=s.get('SELECT * FROM p1_campaign_requests');assert.ok(replayCampaign(s,row.request_id));
 await runCampaign(s,c.campaign_id,provider,clock);assert.equal(provider.calls,1);assert.equal(row.attempt_count,1);s.close();
});
test('uncertain campaign billing keeps full reservation, pauses and survives recovery',async()=>{
 const s=memory(),c=pilot();createCampaign(s,c,clock());enqueue(s,c.campaign_id,input());activateCampaign(s,c.campaign_id,{operator_confirmed:true,reference:'mock-test-only',approved_microusd:c.ceiling_microusd},clock());
 const provider=mockHistorical();provider.complete=async()=>{throw new Error('lost response');};await runCampaign(s,c.campaign_id,provider,clock);
 const row=s.get('SELECT * FROM p1_campaign_requests');assert.equal(row.charged_microusd,6000);assert.equal(row.uncertain,1);assert.equal(s.get('SELECT state FROM p1_campaigns').state,'paused');recover(s);assert.equal(s.get('SELECT charged_microusd FROM p1_campaign_requests').charged_microusd,6000);s.close();
});
test('missing campaign credentials fail before dispatch and pause safely',async()=>{
 const s=memory(),c=pilot();createCampaign(s,c,clock());enqueue(s,c.campaign_id,input());activateCampaign(s,c.campaign_id,{operator_confirmed:true,reference:'mock-only',approved_microusd:c.ceiling_microusd},clock());
 const p=mockHistorical();p.preflight=async()=>{throw new Error('missing credential');};assert.equal((await runCampaign(s,c.campaign_id,p,clock)).state,'preflight_failed');assert.equal(p.calls,0);assert.equal(s.get('SELECT count(*) n FROM p1_campaign_requests').n,0);s.close();
});
test('campaign timeout accounts one attempt and retains the reservation even if provider ignores abort',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const s=memory(),c=pilot();createCampaign(s,c,clock());enqueue(s,c.campaign_id,input());activateCampaign(s,c.campaign_id,{operator_confirmed:true,reference:'mock-only',approved_microusd:c.ceiling_microusd},clock());
 const p=mockHistorical();p.complete=async()=>new Promise(()=>{});const waiting=runCampaign(s,c.campaign_id,p,clock);await Promise.resolve();t.mock.timers.tick(25000);const r=await waiting;assert.equal(r.requests,1);assert.equal(s.get('SELECT charged_microusd FROM p1_campaign_requests').charged_microusd,6000);s.close();
});
test('finite campaign and aggregate group budgets cannot be reset by a second campaign identity',async()=>{
 const s=memory(),a={...pilot(),limit_gbp:0.005,ceiling_microusd:6000,group_ceiling_microusd:6000},b={...a,campaign_id:'second-campaign'};
 for(const c of [a,b]){createCampaign(s,c,clock());activateCampaign(s,c.campaign_id,{operator_confirmed:true,reference:'mock-test-only',approved_microusd:c.ceiling_microusd},clock());}
 enqueue(s,a.campaign_id,input('first'));enqueue(s,b.campaign_id,input('second'));const provider=mockHistorical();
 await runCampaign(s,a.campaign_id,provider,clock);
 // A valid response settles below its cap. Reserve the remainder as uncertain
 // to model delayed/unknown billing without releasing its budget.
 s.run('UPDATE p1_campaign_requests SET charged_microusd=6000,uncertain=1');
 const r=await runCampaign(s,b.campaign_id,provider,clock);assert.equal(r.requests,0);assert.equal(r.state,'budget_exhausted');assert.equal(provider.calls,1);s.close();
});
test('two campaigns cannot dispatch concurrently through the durable global in-flight guard',async()=>{
 const s=memory(),a=pilot(),b={...a,campaign_id:'concurrent-campaign'};
 for(const c of[a,b]){createCampaign(s,c,clock());activateCampaign(s,c.campaign_id,{operator_confirmed:true,reference:'mock-only',approved_microusd:c.ceiling_microusd},clock());}
 enqueue(s,a.campaign_id,input('first concurrent'));enqueue(s,b.campaign_id,input('second concurrent'));
 const p=mockHistorical();let finish!:(v:unknown)=>void;p.complete=async()=>{p.calls++;return new Promise(resolve=>{finish=resolve;});};
 const first=runCampaign(s,a.campaign_id,p,clock);await Promise.resolve();
 const second=await runCampaign(s,b.campaign_id,p,clock);assert.equal(second.requests,0);assert.equal(p.calls,1);assert.equal(s.get('SELECT count(*) n FROM p1_campaign_requests').n,1);
 finish(await new MockProvider().complete(requestBody(input('first concurrent')),new AbortController().signal));await first;s.close();
});
test('prepared historical HTTP adapter retrieves no credential before preflight and validates documented balance/clock',async()=>{
 let keys=0,calls=0;const adapter=new HistoricalDeepSeek(async()=>{keys++;return 'synthetic-test-only';},async(url,opts)=>{
  calls++;assert.equal(new Headers(opts?.headers).get('authorization'),'Bearer synthetic-test-only');assert.equal(opts?.redirect,'error');
  if(String(url).endsWith('/models'))return Response.json({data:[{id:'deepseek-flash'}]},{headers:{date:clock().toUTCString()}});
  return Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:'10.00'}]});
 },clock);
 await assert.rejects(()=>adapter.complete(requestBody(input()),new AbortController().signal),/preflight/);assert.equal(keys,0);assert.equal(calls,0);
 await adapter.preflight();assert.equal(keys,1);assert.equal(calls,2);await adapter.postflight(0);
});
test('runner lock, crash receipts and schedule scripts preserve opt-in and paid/cloud exclusions',legacyDOnly,()=>{
 const d=storage(),unlock=acquireLock(d);assert.throws(()=>acquireLock(d));unlock();
 const s=memory();initialize(s);s.run("INSERT INTO p1_runs(run_id,workload,started_at,state) VALUES('interrupted','daily','2026-10-25','running')");recover(s);assert.equal(s.get('SELECT state FROM p1_runs').state,'interrupted');s.close();
 const schedule=readFileSync(new URL('../p1/schedule.ps1',import.meta.url),'utf8');assert.ok(schedule.includes('[switch]$Enable'));assert.ok(schedule.includes("'deterministic','local'"));assert.ok(!schedule.includes('paid-historical'));
 for(const file of ['runner.ts','transport.ts','cli.ts','catalogue.ts']){const body=readFileSync(new URL('../p1/'+file,import.meta.url),'utf8');for(const forbidden of ['/admin/ingest','TRACE_INTERNAL_SERVICE_SECRET','wrangler','workers/ingestion'])assert.ok(!body.includes(forbidden));}
});
