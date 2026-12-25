import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {temporary} from './helpers.ts';
import {canonical,sha256,verifySpan} from '../core.ts';
import {ProviderHTTPError} from '../model.ts';
import {validateEntityInput,validateEntityOutput,entityRequest} from '../p1/entity-r1.ts';
import {ownedCapabilityCase,storedTypedMock,unownedCapabilityCase,softwareMentionCase,preservedFailure} from '../p1/entity-r1-fixtures.ts';
import {schemaValidation,reviewEntityOutput} from '../p1/entity-r2-review.ts';
import {R2Ledger,createR2Manifest,validateR2Manifest,r2Window,executeR2,replayR2,R1_REQUEST_HASH,auditedR2Fetch} from '../p1/entity-r2.ts';
import type {R2Provider} from '../p1/entity-r2.ts';
import {HistoricalDeepSeek} from '../p1/historical-provider.ts';

const now=():Date=>new Date('2026-10-25T18:30:00Z');
const clone=<T>(value:T):T=>JSON.parse(canonical(value));
const reply=(output:unknown=storedTypedMock()):any=>({model:'deepseek-flash',choices:[{finish_reason:'stop',message:{content:canonical(output)}}],usage:{prompt_tokens:1000,completion_tokens:100,prompt_cache_hit_tokens:100,prompt_cache_miss_tokens:900,total_tokens:1100}});
function setup(approved=false,path=':memory:'){
 const ledger=new R2Ledger(path),manifest=createR2Manifest(now()),hash=ledger.prepare(manifest);
 if(approved)ledger.approve(hash,'offline-test-new-R2-approval',10000,now());return {ledger,manifest,hash};
}
function mock():R2Provider&{preflights:number;calls:number;postflights:number}{
 const p={kind:'mock' as const,preflights:0,calls:0,postflights:0,preflight:async()=>{p.preflights++;},complete:async()=>{p.calls++;return reply();},postflight:async()=>{p.postflights++;}};return p;
}
test('independent AJV and R1 validator agree across positive, negative and mutated response corpora',()=>{
 for(const input of [ownedCapabilityCase(),unownedCapabilityCase(),softwareMentionCase()]){
  const unresolved={schema_version:'trace-entity-mapping-r1.1',status:'unresolved',subject:null,relation:null,object:null,evidence:input.evidence,uncertainty:'insufficient_context'};
  const software={schema_version:'trace-entity-mapping-r1.1',status:'candidate',subject:{ref:input.document.source_id,kind:'software_project',alias:'transformers'},relation:'mentions_subject',object:null,evidence:input.evidence,uncertainty:'source_claim_unverified'};
  const corpus:any[]=[storedTypedMock(),unresolved,software,preservedFailure().mapping,null,{},[],true,'text'];
  for(const base of [storedTypedMock(),unresolved]){
   for(const key of Object.keys(base)){const missing:any=clone(base);delete missing[key];corpus.push(missing);}
   corpus.push({...clone(base),canonical_id:'invented'},{...clone(base),uncertainty:'verified'},{...clone(base),schema_version:'wrong-version'},
    {...clone(base),evidence:{...base.evidence,start:0}},{...clone(base),subject:{ref:input.document.source_id,kind:'model_release',alias:'transformers'}},
    {...clone(base),object:{ref:'local-review:capability:speech-to-text-translation',kind:'software_project',alias:'S2TT'}});
  }
  for(const output of corpus)assert.equal(schemaValidation(output,input).valid,validateEntityOutput(output,input).valid,canonical(output));
 }
});
test('stored primary source contains the owner section and task, while local binding labels remain reviewed proposals',()=>{
 const input=ownedCapabilityCase(),body=JSON.parse(input.document.body).body;
 verifySpan(body,input.context);verifySpan(body,input.evidence);
 assert.ok(input.context.quote.startsWith('### SeamlessM4T'));assert.ok(input.context.quote.includes('SeamlessM4T is a collection of models'));
 assert.ok(input.context.quote.includes('SeamlessM4T enables multiple tasks'));assert.ok(input.context.quote.includes('Speech-to-text translation (S2TT)'));
 assert.ok(input.bindings.every(b=>b.canonical_id===null));assert.equal(input.allowed_relationships.length,1);
 assert.equal(input.allowed_relationships[0].subject_ref,'local-review:model-family:seamlessm4t');
 assert.equal(input.bindings.find(b=>b.ref===input.document.source_id)!.kind,'software_project');
});
test('frozen R2 profile rejects canonical inventions, software-release relabelling and all reviewed binding/request changes',()=>{
 const {ledger,manifest}=setup();assert.equal(manifest.request_sha256,R1_REQUEST_HASH);
 for(const mutate of [(m:any)=>{m.source.source_id='invented:canonical';},(m:any)=>{m.bindings_sha256='0'.repeat(64);},(m:any)=>{m.ceiling_microusd=20000;},(m:any)=>{m.attempt_limit=2;},(m:any)=>{m.contract='legacy';},(m:any)=>{m.model='deepseek-v4-pro';},(m:any)=>{m.request_json+=' ';m.request_sha256=sha256(m.request_json);}]){
  const changed=clone(manifest);mutate(changed);assert.throws(()=>validateR2Manifest(changed));
 }
 // Generic R1 trusts a producer's roster; it cannot prove real-world types.
 // The integration therefore freezes the reviewed roster, rather than claiming
 // that arbitrary relabelled caller inputs have been independently verified.
 const altered=ownedCapabilityCase();altered.bindings.find(b=>b.ref===altered.document.source_id)!.kind='model_release';
 altered.allowed_relationships[0].subject_ref=altered.document.source_id;validateEntityInput(altered);
 const bad=clone(manifest);bad.request_json=canonical(entityRequest(altered));bad.request_sha256=sha256(bad.request_json);assert.throws(()=>validateR2Manifest(bad));ledger.close();
});
test('missing-context case accepts only unresolved data, without claiming a real missing-context model test',()=>{
 const input=unownedCapabilityCase(),output={schema_version:'trace-entity-mapping-r1.1',status:'unresolved',subject:null,relation:null,object:null,evidence:input.evidence,uncertainty:'insufficient_context'};
 assert.equal(schemaValidation(output,input).valid,true);assert.equal(validateEntityOutput(output,input).valid,true);assert.equal(schemaValidation(storedTypedMock(),input).valid,false);
 assert.equal(reviewEntityOutput(storedTypedMock()).missing_context_live_test,'not_run_single_context_present_request');
});
test('proposal is immutable, exactly one request, USD0.01, non-thinking and retains the accepted R1 request hash',()=>{
 const {ledger,manifest,hash}=setup();assert.equal(manifest.ceiling_microusd,10000);assert.equal(manifest.reservation_microusd,10000);
 const request=JSON.parse(manifest.request_json);assert.equal(request.thinking.type,'disabled');assert.equal(request.max_tokens,2000);assert.equal(request.stream,false);assert.ok(!request.tools);
 assert.equal(hash,sha256(canonical(manifest)));assert.equal(ledger.prepare(clone(manifest)),hash);
 assert.throws(()=>ledger.db.prepare('UPDATE proposal SET sha256=?').run('0'.repeat(64)),/Immutable/);
 assert.throws(()=>ledger.db.prepare('DELETE FROM proposal').run(),/Immutable/);ledger.close();
});
test('unapproved R2 cannot retrieve credentials or call preflight/provider, even with the old financial authority',async()=>{
 const {ledger,hash}=setup();let keys=0,network=0;
 const provider=new HistoricalDeepSeek(async()=>{keys++;return 'synthetic-test-only';},async()=>{network++;throw new Error('not allowed');},now);
 assert.equal((await executeR2(ledger,hash,provider,now)).state,'approval_required');assert.equal(keys,0);assert.equal(network,0);
 assert.throws(()=>ledger.approve(hash,'OWNER-TRACE-20261025-DS-USD005-3CALL-TIME-ONLY',10000,now()),/Separate/);
 assert.throws(()=>ledger.approve(hash,'owner-chat-2026-10-25-USD0.05-maximum-three-fixed-calls',10000,now()),/Separate/);ledger.close();
});
test('approval is bound to the exact new manifest, amount, one attempt and immutable reference',()=>{
 const {ledger,hash}=setup();assert.throws(()=>ledger.approve('0'.repeat(64),'new-review',10000,now()));assert.throws(()=>ledger.approve(hash,'new-review',50000,now()));
 ledger.approve(hash,'new-R2-only',10000,now());assert.throws(()=>ledger.approve(hash,'replacement',10000,now()),/already recorded/);
 assert.throws(()=>ledger.db.prepare('DELETE FROM approval').run(),/Immutable/);ledger.close();
});
test('date expiry, close margin, stale pricing and clock rollback stop before credential/preflight access',async()=>{
 const {ledger,manifest,hash}=setup(true),p=mock();
 for(const date of ['2026-10-25T18:29:59Z','2026-10-25T23:59:00Z','2026-10-26T00:00:00Z','2026-11-01T18:30:00Z']){
  const result=await executeR2(ledger,hash,p,()=>new Date(date));assert.equal(result.requests,0);
 }
 assert.equal(r2Window(manifest,new Date('invalid')),false);assert.equal(p.preflights,0);assert.equal(p.calls,0);ledger.close();
 const stale=setup();stale.ledger.close();const l=new R2Ledger(':memory:'),m=createR2Manifest(now());m.tariff.verified_at='2026-10-23T18:30:00Z';const h=l.prepare(m);
 assert.throws(()=>l.approve(h,'new-R2-only',10000,now()),/pricing/);l.close();
});
test('successful mock stores the genuine response envelope, exact-span review, usage, cost, latency and unadmitted candidate',async()=>{
 const {ledger,hash}=setup(true),p=mock();
 const original=p.complete;p.complete=async(body,signal)=>{assert.equal(ledger.attempt().charged_microusd,10000);assert.equal(ledger.attempt().state,'in_flight');return original(body,signal);};
 const result=await executeR2(ledger,hash,p,now);assert.equal(result.state,'completed_review_only');assert.equal(p.calls,1);
 assert.equal(result.result.json_schema_valid,true);assert.equal(result.result.typed_validator_valid,true);assert.equal(result.result.semantically_agrees_with_mock,true);
 assert.equal(result.result.candidate.admission_state,'not_admitted');assert.equal(result.result.candidate.reviewer_state,'not_accepted');assert.equal(result.result.factual_verification,'not_established_by_schema_or_fixture_agreement');
 assert.equal(ledger.attempt().response_sha256,sha256(ledger.attempt().response_json));assert.ok(ledger.attempt().duration_ms>=0);
 assert.ok(result.ledger_charge_usd<=0.006);assert.ok(result.result.calculated_provider_cost_usd<=result.ledger_charge_usd);assert.equal(result.paid_attempts,0);assert.equal(result.attempts_consumed,1);ledger.close();
});
test('one lifetime attempt remains consumed after success, reopen and attempted identity/ledger reset',async()=>{
 const path=join(temporary(),'entity-r2-one-request.sqlite'),first=setup(true,path),p=mock();await executeR2(first.ledger,first.hash,p,now);first.ledger.close();
 const second=new R2Ledger(path);assert.equal((await executeR2(second,first.hash,p,now)).requests,0);assert.equal(p.calls,1);
 assert.throws(()=>second.db.prepare('DELETE FROM attempt').run(),/cannot be deleted/);assert.throws(()=>second.db.prepare('UPDATE attempt SET charged_microusd=0').run(),/immutable/);
 assert.throws(()=>second.prepare({...first.manifest,experiment_id:'another-id'} as any));second.close();
});
test('two connections cannot dispatch concurrently or reserve more than the single USD0.01 slot',async()=>{
 const path=join(temporary(),'entity-r2-one-request.sqlite'),first=setup(true,path),second=new R2Ledger(path),p=mock();let finish!:(value:unknown)=>void;
 p.complete=async()=>{p.calls++;return new Promise(resolve=>{finish=resolve;});};const running=executeR2(first.ledger,first.hash,p,now);
 for(let i=0;i<12&&!first.ledger.attempt();i++)await Promise.resolve();assert.ok(first.ledger.attempt());
 assert.equal((await executeR2(second,first.hash,p,now)).requests,0);assert.equal(p.calls,1);finish(reply());await running;
 assert.equal(first.ledger.status().attempts_consumed,1);first.ledger.close();second.close();
});
test('missing credential or model/balance preflight failure makes no attempt and reserves no expenditure',async()=>{
 const {ledger,hash}=setup(true);let calls=0;
 const provider=new HistoricalDeepSeek(async()=>{throw new Error('synthetic missing credential');},async()=>{calls++;throw new Error('offline');},now);
 assert.equal((await executeR2(ledger,hash,provider,now)).state,'preflight_failed');assert.equal(ledger.attempt(),undefined);assert.equal(calls,0);assert.equal(ledger.status().ledger_charge_usd,0);ledger.close();
});
for(const status of [400,401,402,429])test(`known pre-generation HTTP ${status} settles at zero but cannot retry`,async()=>{
 const {ledger,hash}=setup(true),p=mock();p.complete=async()=>{p.calls++;throw new ProviderHTTPError(status);};
 const result=await executeR2(ledger,hash,p,now);assert.equal(result.state,'failed');assert.equal(result.ledger_charge_usd,0);
 assert.equal((await executeR2(ledger,hash,p,now)).requests,0);assert.equal(p.calls,1);ledger.close();
});
for(const status of [500,503])test(`HTTP ${status} retains the full USD0.01 uncertain reservation with no resend`,async()=>{
 const {ledger,hash}=setup(true),p=mock();p.complete=async()=>{p.calls++;throw new ProviderHTTPError(status);};
 const result=await executeR2(ledger,hash,p,now);assert.equal(result.state,'uncertain');assert.equal(result.ledger_charge_usd,0.01);
 assert.equal((await executeR2(ledger,hash,p,now)).requests,0);assert.equal(p.calls,1);ledger.close();
});
test('timeout of a provider ignoring cancellation consumes exactly one attempt and retains the full budget',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const {ledger,hash}=setup(true),p=mock();p.complete=async()=>{p.calls++;return new Promise(()=>{});};
 const running=executeR2(ledger,hash,p,now);for(let i=0;i<12&&!ledger.attempt();i++)await Promise.resolve();assert.ok(ledger.attempt());
 t.mock.timers.tick(25000);const result=await running;assert.equal(result.ledger_charge_usd,0.01);assert.equal(result.uncertain,true);assert.equal(p.calls,1);ledger.close();
});
test('preflight timeout never reaches a paid reservation or inference attempt',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const {ledger,hash}=setup(true),p=mock();p.preflight=async()=>new Promise(()=>{});
 const running=executeR2(ledger,hash,p,now);t.mock.timers.tick(25000);assert.equal((await running).state,'preflight_failed');assert.equal(p.calls,0);assert.equal(ledger.attempt(),undefined);ledger.close();
});
test('interruption recovery preserves unknown reservation and never redispatches; active owners are not recovered',async()=>{
 const {ledger,hash}=setup(true);assert.equal(ledger.reserve(hash,now(),'mock'),true);assert.equal(ledger.recover(()=>true),false);assert.equal(ledger.recover(()=>false),true);
 assert.equal(ledger.attempt().state,'uncertain');assert.equal(ledger.attempt().charged_microusd,10000);
 const p=mock();assert.equal((await executeR2(ledger,hash,p,now)).requests,0);assert.equal(p.preflights,0);ledger.close();
});
test('unknown, excessive or inconsistent usage and unexpected model/thinking/tools retain the full reservation',async()=>{
 for(const mutate of [(r:any)=>{delete r.usage;},(r:any)=>{r.usage.prompt_tokens=12001;},(r:any)=>{r.usage.completion_tokens=2001;},(r:any)=>{r.usage.total_tokens=7;},(r:any)=>{r.usage.prompt_cache_hit_tokens=1001;},(r:any)=>{r.model='deepseek-v4-pro';},(r:any)=>{r.choices[0].message.reasoning_content='unexpected';},(r:any)=>{r.choices[0].message.tool_calls=[];}]){
  const {ledger,hash}=setup(true),p=mock(),r=reply();mutate(r);p.complete=async()=>r;
  const result=await executeR2(ledger,hash,p,now);assert.equal(result.ledger_charge_usd,0.01);assert.equal(result.state,'uncertain');ledger.close();
 }
});
test('invalid model JSON and oversized response fail closed without regeneration',async()=>{
 for(const content of ['{broken','x'.repeat(70000)]){
  const {ledger,hash}=setup(true),p=mock(),r=reply();r.choices[0].message.content=content;p.complete=async()=>{p.calls++;return r;};
  const result=await executeR2(ledger,hash,p,now);assert.equal(result.ledger_charge_usd,0.01);assert.equal(result.state,'uncertain');assert.equal((await executeR2(ledger,hash,p,now)).requests,0);assert.equal(p.calls,1);ledger.close();
 }
});
test('source-grounded wrong types, new aliases, unsupported facts and invalid spans are rejected without canonical acceptance',async()=>{
 for(const mutate of [(v:any)=>{v.object.kind='software_project';},(v:any)=>{v.subject.kind='model_release';},(v:any)=>{v.object.alias='ASR';},(v:any)=>{v.relation='integrates_model';},(v:any)=>{v.evidence.start++;},(v:any)=>{v.benchmark='verified excellent';},(v:any)=>{v.uncertainty='verified';},(v:any)=>{v.subject.canonical_id='new-model';}]){
  const {ledger,hash}=setup(true),p=mock(),output=storedTypedMock();mutate(output);p.complete=async()=>reply(output);
  const result=await executeR2(ledger,hash,p,now);assert.equal(result.state,'rejected');assert.equal(result.result.candidate,null);assert.equal(result.canonical_admission,false);assert.equal(result.uncertain,false);ledger.close();
 }
});
test('valid unresolved response and equivalent capability alias are distinct from factual verification',async()=>{
 for(const output of [{schema_version:'trace-entity-mapping-r1.1',status:'unresolved',subject:null,relation:null,object:null,evidence:ownedCapabilityCase().evidence,uncertainty:'insufficient_context'},(()=>{const o=storedTypedMock();o.object!.alias='Speech-to-text translation';return o;})()]){
  const {ledger,hash}=setup(true),p=mock();p.complete=async()=>reply(output);const result=await executeR2(ledger,hash,p,now);
  assert.equal(result.state,'completed_review_only');assert.equal(result.result.json_schema_valid,true);assert.equal(result.result.canonical_admission,false);
  if(output.status==='unresolved'){assert.equal(result.result.candidate,null);assert.equal(result.result.semantically_agrees_with_mock,false);}else assert.equal(result.result.semantically_agrees_with_mock,true);ledger.close();
 }
});
test('truncated finish and postflight accounting failures are visible and never cause another paid request',async()=>{
 const {ledger,hash}=setup(true),p=mock(),r=reply();r.choices[0].finish_reason='length';p.complete=async()=>{p.calls++;return r;};p.postflight=async()=>{throw new Error('balance mismatch');};
 const result=await executeR2(ledger,hash,p,now);assert.equal(result.state,'uncertain');assert.equal(result.ledger_charge_usd,0.01);assert.equal(result.postflight_manual_reconciliation,true);assert.equal(result.result.candidate,null);assert.ok(ledger.attempt().response_json);
 assert.equal((await executeR2(ledger,hash,p,now)).requests,0);assert.equal(p.calls,1);ledger.close();
});
test('stored live-format response replays offline, with no provider access, without mixing it with the R1 mock cache',async()=>{
 const {ledger,hash}=setup(true),p=mock();await executeR2(ledger,hash,p,now);
 const replay=replayR2(ledger);assert.equal(replay.revalidated_review.json_schema_valid,true);assert.equal(replay.canonical_admission,false);assert.equal(replay.factual_verification,false);assert.equal(p.calls,1);
 ledger.db.exec('DROP TRIGGER attempt_terminal');ledger.db.prepare('UPDATE attempt SET response_sha256=?').run('0'.repeat(64));assert.throws(()=>replayR2(ledger),/corrupt/);ledger.close();
});
test('existing DPAPI provider contract and audited mock HTTP perform exact one POST only after reservation',async()=>{
 const {ledger,hash}=setup(true);let keys=0,posts=0,gets=0;
 const fetcher:typeof fetch=async(url,init)=>{
  assert.equal(new Headers(init?.headers).get('authorization'),'Bearer synthetic-test-only');assert.equal(init?.redirect,'error');assert.ok(init?.signal);
  if(String(url).endsWith('/models')){gets++;return Response.json({data:[{id:'deepseek-flash'}]},{headers:{date:now().toUTCString()}});}
  if(String(url).endsWith('/user/balance')){gets++;return Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:'10.00'}]});}
  posts++;assert.equal(ledger.attempt().charged_microusd,10000);assert.equal(sha256(init!.body as string),R1_REQUEST_HASH);return Response.json(reply());
 };
 const provider=new HistoricalDeepSeek(async()=>{keys++;return 'synthetic-test-only';},auditedR2Fetch(ledger,fetcher,now),now);
 const result=await executeR2(ledger,hash,provider,now);assert.equal(result.state,'completed_review_only');assert.equal(posts,1);assert.equal(gets,3);assert.equal(keys,1);assert.equal(result.http_post_dispatches,1);
 assert.equal((await executeR2(ledger,hash,provider,now)).requests,0);assert.equal(posts,1);
 assert.ok(!JSON.stringify(ledger.db.prepare('SELECT * FROM events').all()).includes('synthetic-test-only'));ledger.close();
});
test('HTTP model/clock/balance errors stop before reservation, while audited POST blocks any unreserved or duplicate send',async()=>{
 for(const mode of ['bad-clock','missing-model','unavailable-balance']){
  const {ledger,hash}=setup(true);let posts=0;
  const fetcher:typeof fetch=async(url,init)=>{
   if(init?.method==='POST'){posts++;throw new Error('must not send');}
   return String(url).endsWith('/models')?Response.json({data:mode==='missing-model'?[]:[{id:'deepseek-flash'}]},{headers:{date:mode==='bad-clock'?'not-a-date':now().toUTCString()}}):Response.json({is_available:false,balance_infos:[]});
  };
  const provider=new HistoricalDeepSeek(async()=> 'synthetic-test-only',auditedR2Fetch(ledger,fetcher,now),now);
  assert.equal((await executeR2(ledger,hash,provider,now)).state,'preflight_failed');assert.equal(posts,0);assert.equal(ledger.attempt(),undefined);ledger.close();
 }
 const {ledger,hash,manifest}=setup(true);let sends=0;const transport=auditedR2Fetch(ledger,async()=>{sends++;return Response.json(reply());},now);
 const options={method:'POST',body:manifest.request_json};await assert.rejects(()=>transport('https://api.deepseek.com/v1/chat/completions',options),/reserved/);
 ledger.reserve(hash,now());await transport('https://api.deepseek.com/v1/chat/completions',options);await assert.rejects(()=>transport('https://api.deepseek.com/v1/chat/completions',options),/reserved/);assert.equal(sends,1);ledger.close();
});
test('R2 storage rejects the original catalogue and all existing legacy/provider/identity paths remain unmodified',()=>{
 assert.throws(()=>new R2Ledger('D:/TRACE/local-acquisition/state/catalogue.sqlite'),/separate/);
 const cli=readFileSync(new URL('../p1/entity-r2-cli.ts',import.meta.url),'utf8');assert.ok(!cli.includes('new Store'));assert.ok(cli.includes('readProtectedPilotState'));
 assert.ok(cli.includes('state/entity-r2-one-request.sqlite'));assert.ok(!cli.includes('campaign-activate'));assert.ok(!cli.includes('Register-ScheduledTask'));
});
test('audited HTTP rejects credential URLs, wrong routes/bodies and expired paid starts without dispatch',async()=>{
 const {ledger,hash,manifest}=setup(true);let sends=0;
 const transport=auditedR2Fetch(ledger,async()=>{sends++;return Response.json(reply());},now);
 for(const url of ['https://synthetic:test@api.deepseek.com/models','https://example.test/models','https://api.deepseek.com/search','https://api.deepseek.com/models?extra=1'])await assert.rejects(()=>transport(url,{method:'GET'}));
 ledger.reserve(hash,now());await assert.rejects(()=>transport('https://api.deepseek.com/v1/chat/completions',{method:'POST',body:manifest.request_json+' '}),/body/);
 const expired=auditedR2Fetch(ledger,async()=>{sends++;return Response.json(reply());},()=>new Date('2026-10-26T00:00:00Z'));
 await assert.rejects(()=>expired('https://api.deepseek.com/v1/chat/completions',{method:'POST',body:manifest.request_json}),/window/);assert.equal(sends,0);ledger.close();
});
test('recorded genuine R2 response passes both validators with the permitted full alias and remains unverified',()=>{
 const fixture=JSON.parse(readFileSync(new URL('../fixtures/entity-r2/recorded-live-response.json',import.meta.url),'utf8'));
 assert.equal(fixture.provider,'live');assert.equal(fixture.paid_request_already_completed,true);assert.equal(fixture.request_sha256,R1_REQUEST_HASH);
 assert.equal(sha256(fixture.response_json),'cad85aeb6d7aa736115f1866cf483c849495eed5da145ad45fb5b85082287ca8');assert.equal(sha256(fixture.response_json),fixture.response_sha256);
 const response=JSON.parse(fixture.response_json),output=JSON.parse(response.choices[0].message.content),review=reviewEntityOutput(output);
 assert.equal(review.json_schema_valid,true);assert.equal(review.typed_validator_valid,true);assert.equal(review.exact_evidence_span,true);assert.equal(review.expected_subject,true);assert.equal(review.expected_relation,true);assert.equal(review.expected_object,true);
 assert.equal(output.object.alias,'Speech-to-text translation');assert.equal(review.identical_to_mock,false);assert.equal(review.semantically_agrees_with_mock,true);assert.equal(review.canonical_admission,false);
 assert.equal(response.usage.prompt_tokens,1325);assert.equal(response.usage.completion_tokens,125);assert.equal(response.model,'deepseek-flash');assert.ok(!Object.hasOwn(response.choices[0].message,'reasoning_content'));
});
