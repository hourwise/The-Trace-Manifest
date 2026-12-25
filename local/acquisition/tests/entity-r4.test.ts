import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {temporary} from './helpers.ts';
import {canonical,sha256} from '../core.ts';
import {evaluationCases} from '../p1/entity-r3-fixtures.ts';
import {tupleOutput,unresolved} from '../p1/entity-r3.ts';
import {R4Ledger} from '../p1/entity-r4-ledger.ts';
import {runR4,replayR4,analyseResponse,withDeadline} from '../p1/entity-r4.ts';
import {R4DeepSeek,R4HTTPError,auditedR4Fetch} from '../p1/entity-r4-provider.ts';
import type {R4Provider} from '../p1/entity-r4-provider.ts';
import {executionProfile,validateProfile,experimentReview,frozenExperiment,R3_HASH,R4_REFERENCE,HISTORICAL_HASH,timeGate} from '../p1/entity-r4-profile.ts';
import type {PriorBudget} from '../p1/entity-r4-profile.ts';

const now=()=>new Date('2026-10-25T20:15:00.000Z');
const cases=evaluationCases().filter(c=>c.live),clone=<T>(v:T):T=>JSON.parse(canonical(v));
const prior=():PriorBudget=>({day:'2026-10-25',daily_microusd:689,lifetime_microusd:689,ambiguous:false,protected_sha256:HISTORICAL_HASH,snapshot_sha256:'a'.repeat(64)});
function setup(approved=true,path=':memory:'){
 const ledger=new R4Ledger(path),hash=ledger.prepare(now());if(approved)ledger.approve(hash,R3_HASH,R4_REFERENCE,50000,now());return {ledger,hash};
}
function reply(caseId:string,output?:unknown):string {
 const c=cases.find(c=>c.id===caseId)!,value=output??(c.expected.length?tupleOutput(c.input!,c.expected[0]):unresolved(c.input!));
 return JSON.stringify({model:'deepseek-flash',choices:[{finish_reason:'stop',message:{role:'assistant',content:canonical(value)}}],
  usage:{prompt_tokens:1000,completion_tokens:100,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:1000,total_tokens:1100}},null,2)+'\n';
}
function providers(change?:(p:R4Provider,caseId:string)=>void){
 const calls={preflight:0,complete:0,postflight:0,disposed:0,active:0,maximumActive:0,caseIds:[] as string[]};
 return {calls,factory:(caseId:string):R4Provider=>{
  calls.active++;calls.maximumActive=Math.max(calls.maximumActive,calls.active);
  const p:R4Provider={kind:'mock',preflight:async()=>{calls.preflight++;return {mock:true};},complete:async()=>{calls.complete++;calls.caseIds.push(caseId);return reply(caseId);},
   postflight:async()=>{calls.postflight++;return {mock:true};},dispose:()=>{calls.active--;calls.disposed++;}};
  change?.(p,caseId);return p;
 }};
}
function completeFirst(ledger:R4Ledger):void {
 const c=cases[0],token=ledger.acquire(now());ledger.reserve(c.id,token,'mock',prior(),now());ledger.dispatch(c.id,token,now());
 const raw=reply(c.id);ledger.capture(c.id,raw,10,now());ledger.evaluate(c.id,analyseResponse(c,raw,10),now());ledger.finish(c.id,'completed',420,null,now());ledger.release(token,now());
}

test('R4 independently reproduces R3 corpus, baselines, selected provenance and annotation exclusion',()=>{
 const r=experimentReview(),p=frozenExperiment();assert.equal(sha256(canonical(p)),R3_HASH);
 assert.equal(r.cases,20);assert.equal(r.incumbent.resolved_positive_cases,6);assert.equal(r.structural.resolved_positive_cases,9);
 assert.equal(r.structural.omissions,5);assert.equal(r.structural.appropriate_unresolved_cases,6);
 assert.equal(r.selected.length,6);assert.ok(r.selected.every((s:any)=>s.baseline.relationships.length===0&&s.expected_answers_excluded&&s.potential_additional_interpretation));
 assert.equal(new Set(r.selected.map((s:any)=>s.source.revision)).size,4);
});

test('missing or mismatched R4 approval blocks provider factory, credentials, preflight and reservation',async()=>{
 const {ledger,hash}=setup(false);let factories=0;
 const factory=()=>{factories++;throw new Error('must not retrieve credentials');};
 assert.equal((await runR4(ledger,hash,factory,prior,now)).state,'approval_required');assert.equal(factories,0);assert.equal(ledger.attempts().length,0);
 for(const ref of ['OWNER-TRACE-20261025-ENTITY-R2-USD001-1CALL','OWNER-TRACE-20261025-DS-USD005-3CALL-TIME-ONLY','old-approval'])assert.throws(()=>ledger.approve(hash,R3_HASH,ref,50000,now()));
 assert.throws(()=>ledger.approve(hash,R3_HASH,R4_REFERENCE,10000,now()));assert.throws(()=>ledger.approve(hash,'0'.repeat(64),R4_REFERENCE,50000,now()));
 ledger.approve(hash,R3_HASH,R4_REFERENCE,50000,now());assert.equal((await runR4(ledger,'0'.repeat(64),factory,prior,now)).state,'approval_required');ledger.close();
});

test('approval and profile are immutable; immediate manual window is independent of overnight policy',()=>{
 const {ledger,hash}=setup();assert.equal(timeGate(executionProfile(),now(),now().toISOString()),null);
 assert.throws(()=>ledger.approve(hash,R3_HASH,R4_REFERENCE,50000,now()));
 assert.throws(()=>ledger.db.prepare('UPDATE approval SET json=?').run('{}'),/Immutable/);
 assert.throws(()=>ledger.db.prepare('DELETE FROM meta').run(),/Immutable/);
 assert.equal(timeGate(executionProfile(),new Date('2026-10-25T23:59:00Z')),'outside_approved_manual_window');
 assert.equal(timeGate(executionProfile(),new Date('2026-10-27T20:00:00Z')),'tariff_expired_or_clock_invalid');
 const changed=clone(executionProfile());changed.execution_code_sha256='0'.repeat(64);assert.throws(()=>validateProfile(changed));
 ledger.close();
});

test('a source-grounded but false streaming assertion stops after earlier useful cases and produces REVISE evidence',async()=>{
 const {ledger,hash}=setup(),p=providers((provider,id)=>{if(id==='runtime-negation')provider.complete=async()=>reply(id,tupleOutput(cases.find(c=>c.id===id)!.input!,cases.find(c=>c.id===id)!.input!.allowed_relationships[0]));});
 await runR4(ledger,hash,p.factory,prior,now);const r=replayR4(ledger);
 assert.equal(r.disposition,'REVISE');assert.equal(r.attempts_consumed,5);assert.equal(r.aggregate.additional_useful_candidates,4);
 assert.equal(r.per_case.find((c:any)=>c.case_id==='runtime-negation').analysis.score.unsupported_or_wrong_relationship,true);
 assert.equal(r.per_case.find((c:any)=>c.case_id==='tools-base-distinction').state,'unattempted');ledger.close();
});

test('expired tariffs and backwards clock fail before provider or credential construction',async()=>{
 const {ledger,hash}=setup();let calls=0;const factory=()=>{calls++;throw new Error('credential forbidden');};
 for(const t of ['2026-10-27T20:00:00Z','2026-10-25T19:00:00Z'])assert.match((await runR4(ledger,hash,factory,prior,()=>new Date(t))).state,/tariff_expired/);
 assert.equal(calls,0);ledger.close();
});

test('six successful mocks add five interpretations and one abstention, with raw immutable responses and no publication',async()=>{
 const {ledger,hash}=setup(),p=providers();const run=await runR4(ledger,hash,p.factory,prior,now),r=replayR4(ledger);
 assert.equal(run.state,'completed_review_only');assert.equal(p.calls.complete,6);assert.equal(p.calls.maximumActive,1);assert.equal(p.calls.disposed,6);
 assert.equal(r.disposition,'GO');assert.equal(r.aggregate.additional_useful_candidates,5);assert.equal(r.aggregate.appropriate_unresolved,1);
 assert.equal(r.ledger_microusd,2520);assert.equal(r.canonical_admission,false);assert.ok(r.per_case.every((c:any)=>c.provider==='mock'));
 for(const response of ledger.all('SELECT * FROM responses')){assert.equal(response.body_text,reply(response.case_id));assert.equal(response.sha256,sha256(response.body_text));}
 assert.throws(()=>ledger.db.prepare('UPDATE responses SET body_text=?').run('{}'),/Immutable/);
 assert.equal(canonical(replayR4(ledger)),canonical(r));ledger.close();
});

test('repeated invocation and reopening a completed ledger consume no extra lifetime attempts',async()=>{
 const path=join(temporary(),'entity-r4-utility.sqlite'),s=setup(true,path),p=providers();await runR4(s.ledger,s.hash,p.factory,prior,now);s.ledger.close();
 const reopened=new R4Ledger(path),p2=providers();const r=await runR4(reopened,s.hash,p2.factory,prior,now);
 assert.equal(r.new_attempts,0);assert.equal(p2.calls.preflight,0);assert.equal(reopened.attempts().length,6);reopened.close();
 const ro=new R4Ledger(path,true);assert.equal(ro.status().attempts_consumed,6);assert.throws(()=>ro.db.exec('DELETE FROM lease'));ro.close();
});

test('completed case survives interruption between requests and resumes only the five unattempted cases',async()=>{
 const {ledger,hash}=setup();completeFirst(ledger);const p=providers();await runR4(ledger,hash,p.factory,prior,now);
 assert.equal(p.calls.complete,5);assert.ok(!p.calls.caseIds.includes(cases[0].id));assert.equal(replayR4(ledger).disposition,'GO');ledger.close();
});

test('concurrent invocation cannot acquire a second run lease or instantiate a second provider',async()=>{
 const {ledger,hash}=setup();let release!:()=>void,started!:()=>void;const entered=new Promise<void>(r=>{started=r;}),pause=new Promise<void>(r=>{release=r;});
 const p=providers((provider,id)=>{if(id===cases[0].id){const original=provider.preflight;provider.preflight=async(...args)=>{started();await pause;return original(...args);};}});
 const first=runR4(ledger,hash,p.factory,prior,now);await entered;
 const other=providers();await assert.rejects(runR4(ledger,hash,other.factory,prior,now),/leased/);assert.equal(other.calls.active,0);
 release();await first;assert.equal(p.calls.complete,6);ledger.close();
});

test('failed credential or preflight consumes zero attempts and no raw secret-bearing exception is stored',async()=>{
 const {ledger,hash}=setup(),p=providers(provider=>{provider.preflight=async()=>{throw new Error('synthetic-secret-DO-NOT-STORE');};});
 const r=await runR4(ledger,hash,p.factory,prior,now);assert.equal(r.run_outcome,'preflight_failed');assert.equal(ledger.attempts().length,0);assert.equal(p.calls.complete,0);
 assert.ok(!canonical(ledger.all('SELECT * FROM events')).includes('DO-NOT-STORE'));ledger.close();
});

test('daily, lifetime, prior ambiguity, historical drift and changed day block credentials and reservation',async()=>{
 for(const patch of [{daily_microusd:42001},{lifetime_microusd:242001},{ambiguous:true},{protected_sha256:'0'.repeat(64)},{day:'2026-10-24'}]){
  const {ledger,hash}=setup(),p=providers();const r=await runR4(ledger,hash,p.factory,()=>({...prior(),...patch}),now);
  assert.equal(r.state,'prior_accounting_or_budget_blocked');assert.equal(p.calls.preflight,0);assert.equal(ledger.attempts().length,0);ledger.close();
 }
});

test('budget/source proof is rechecked after preflight and before each later reservation',async()=>{
 const {ledger,hash}=setup(),p=providers();let n=0;
 const r=await runR4(ledger,hash,p.factory,()=>{n++;return {...prior(),ambiguous:n>=3};},now);
 assert.equal(r.run_outcome,'reservation_blocked_after_preflight');assert.equal(p.calls.preflight,1);assert.equal(p.calls.complete,0);assert.equal(ledger.attempts().length,0);ledger.close();
});

test('HTTP failure, including 400, and unknown billing retain full reservation and consume the attempt permanently',async()=>{
 const {ledger,hash}=setup(),p=providers(provider=>{provider.complete=async()=>{throw new R4HTTPError(400);};});
 const r=await runR4(ledger,hash,p.factory,prior,now);assert.equal(r.state,'halted');assert.equal(r.attempts_consumed,1);assert.equal(r.ledger_microusd,8000);
 assert.equal(ledger.attempts()[0].state,'uncertain');assert.equal(ledger.attempts()[0].error_code,'provider_http_400');
 const again=providers();await runR4(ledger,hash,again.factory,prior,now);assert.equal(again.calls.active,0);ledger.close();
});

test('uncertain postflight preserves genuine-shaped response and review but halts without releasing the reservation',async()=>{
 const {ledger,hash}=setup(),p=providers(provider=>{provider.postflight=async()=>{throw new Error('delayed or shared-account billing');};});
 await runR4(ledger,hash,p.factory,prior,now);const r=replayR4(ledger);
 assert.equal(r.attempts_consumed,1);assert.equal(r.ledger_microusd,8000);assert.equal(r.disposition,'REVISE');assert.equal(r.per_case[0].analysis.quality_pass,true);
 assert.equal(r.per_case[0].billing_uncertain,true);assert.equal(ledger.all('SELECT * FROM responses').length,1);ledger.close();
});

test('interrupted reservation or captured response cannot be retried; active owners cannot be recovered',async()=>{
 for(const captured of [false,true]){
  const {ledger,hash}=setup(),token=ledger.acquire(now()),c=cases[0];ledger.reserve(c.id,token,'mock',prior(),now());
  if(captured){ledger.dispatch(c.id,token,now());ledger.capture(c.id,reply(c.id),10,now());}
  assert.throws(()=>ledger.recover(now(),()=>true),/Active/);assert.equal(ledger.recover(now(),()=>false),1);
  const p=providers();await runR4(ledger,hash,p.factory,prior,now);assert.equal(p.calls.active,0);assert.equal(ledger.attempts()[0].charged_microusd,8000);
  assert.equal(ledger.attempts()[0].state,'uncertain');if(captured)assert.equal(replayR4(ledger).per_case[0].analysis.quality_pass,true);ledger.close();
 }
});

test('stale lease without a reserved request can be recovered without manufacturing a consumed attempt',()=>{
 const {ledger}=setup();ledger.acquire(now());assert.equal(ledger.recover(now(),()=>false),0);assert.equal(ledger.attempts().length,0);assert.equal(ledger.get('SELECT * FROM lease'),undefined);ledger.close();
});

test('a correctly typed and quoted wrong owner is rejected for utility despite schema compliance',async()=>{
 const {ledger,hash}=setup(),c=cases[0],wrong=c.input!.allowed_relationships.find(r=>!c.expected.some(e=>canonical(e)===canonical(r)))!;
 const p=providers(provider=>{provider.complete=async()=>reply(c.id,tupleOutput(c.input!,wrong));});
 await runR4(ledger,hash,p.factory,prior,now);const report=replayR4(ledger),analysis=report.per_case[0].analysis;
 assert.equal(analysis.score.schema_valid,true);assert.equal(analysis.score.exact_source_grounding,true);assert.equal(analysis.score.correct_relationship,false);
 assert.equal(analysis.score.unsupported_or_wrong_relationship,true);assert.equal(report.disposition,'STOP');assert.equal(report.attempts[0].state,'rejected');ledger.close();
});

test('invalid source spans, invented identities and malformed model JSON are retained and rejected without retry',async()=>{
 for(const mutation of ['span','identity','json']){
  const {ledger,hash}=setup(),c=cases[0],output=tupleOutput(c.input!,c.expected[0]);
  if(mutation==='span')output.evidence={...output.evidence,start:0};if(mutation==='identity')output.subject!.ref='canonical:invented';
  const p=providers(provider=>{provider.complete=async()=>{const parsed=JSON.parse(reply(c.id,output));if(mutation==='json')parsed.choices[0].message.content='not JSON';return canonical(parsed);};});
  await runR4(ledger,hash,p.factory,prior,now);const report=replayR4(ledger);
  assert.equal(report.attempts_consumed,1);assert.equal(report.attempts[0].state,'rejected');assert.equal(report.ledger_microusd,420);assert.equal(report.per_case[0].analysis.score.incremental_useful_candidate,false);ledger.close();
 }
});

test('thinking, tools, wrong model, token limit and inconsistent usage are uncertain and never accepted',async()=>{
 const mutate=[(r:any)=>r.choices[0].message.reasoning_content='hidden',(r:any)=>r.choices[0].message.tool_calls=[],(r:any)=>r.model='other',
  (r:any)=>r.usage.total_tokens++,(r:any)=>r.usage.prompt_tokens=12001];
 for(const change of mutate){const {ledger,hash}=setup(),p=providers((provider,id)=>{provider.complete=async()=>{const r=JSON.parse(reply(id));change(r);return canonical(r);};});
  await runR4(ledger,hash,p.factory,prior,now);assert.equal(ledger.attempts()[0].state,'uncertain');assert.equal(ledger.attempts()[0].charged_microusd,8000);ledger.close();}
});

test('bounded timeout aborts once and never schedules retries',async()=>{
 let calls=0,signal:AbortSignal|null=null;
 await assert.rejects(withDeadline(async s=>{calls++;signal=s;return new Promise<never>(()=>{});},5),/deadline/);
 assert.equal(calls,1);assert.equal((signal as AbortSignal|null)?.aborted,true);
});

test('changed job/source/request, profile, audit or response state fails closed instead of being repaired',()=>{
 const {ledger}=setup();assert.throws(()=>ledger.db.prepare('UPDATE jobs SET json=?').run('{}'),/Immutable/);
 ledger.db.exec('DROP TRIGGER jobs_no_update');assert.throws(()=>ledger.verify(),/schema corrupt/);ledger.close();
 const s=setup();s.ledger.db.prepare('INSERT INTO events(json,prev_sha256,sha256) VALUES(?,?,?)').run('{}','0'.repeat(64),'0'.repeat(64));assert.throws(()=>s.ledger.verify(),/audit chain/);s.ledger.close();
 const b=setup(),token=b.ledger.acquire(now());b.ledger.reserve(cases[0].id,token,'mock',prior(),now());b.ledger.dispatch(cases[0].id,token,now());
 b.ledger.db.prepare('INSERT INTO responses VALUES(?,?,?,?,?)').run(cases[0].id,'{}','0'.repeat(64),1,now().toISOString());assert.throws(()=>replayR4(b.ledger),/Response evidence corrupt/);b.ledger.close();
});

test('ordered lifetime slots and immutable terminal records prevent reset, reordering and mixed mock/live continuation',()=>{
 const {ledger}=setup(),token=ledger.acquire(now());assert.throws(()=>ledger.reserve(cases[1].id,token,'mock',prior(),now()),/ordered/);
 ledger.reserve(cases[0].id,token,'mock',prior(),now());ledger.finish(cases[0].id,'uncertain',8000,'test_interruption',now());
 assert.throws(()=>ledger.db.prepare('DELETE FROM attempts').run(),/Lifetime/);assert.throws(()=>ledger.db.prepare("UPDATE attempts SET state='reserved'").run(),/Terminal/);
 assert.throws(()=>ledger.reserve(cases[1].id,token,'live',prior(),now()));ledger.close();
});

function fakeFetch(ledger:R4Ledger,token:string,caseId:string,change?:(path:string,value:any)=>void){
 const calls:{method:string;path:string;body:string|undefined}[]=[],secret='synthetic-R4-private-key';let balances=0;
 const fetcher:typeof fetch=async(input,init)=>{
  const path=new URL(String(input)).pathname;assert.equal(new Headers(init?.headers).get('authorization'),`Bearer ${secret}`);
  calls.push({method:init?.method??'GET',path,body:typeof init?.body==='string'?init.body:undefined});
  const value:any=path==='/models'?{data:[{id:'deepseek-flash'}]}:path==='/user/balance'?{is_available:true,balance_infos:[{currency:'USD',total_balance:++balances===1?'1.000000':'0.999790'}]}:JSON.parse(reply(caseId));
  change?.(path,value);return new Response(JSON.stringify(value),{headers:{date:now().toUTCString(),'content-type':'application/json'}});
 };
 return {calls,secret,fetcher:auditedR4Fetch(ledger,token,caseId,fetcher,now)};
}

test('live adapter under fully mocked HTTP uses private credentials, bounded pre/postflight, exact wire and one audited POST',async()=>{
 const {ledger}=setup(),token=ledger.acquire(now()),id=cases[0].id,http=fakeFetch(ledger,token,id);let credentials=0;
 const p=new R4DeepSeek(async()=>{credentials++;return http.secret;},http.fetcher,now),signal=new AbortController().signal;
 await p.preflight(8000,signal);ledger.reserve(id,token,'live',prior(),now());ledger.dispatch(id,token,now());
 const wire=frozenExperiment().jobs[0].request_json,raw=await p.complete(wire,signal);assert.equal(analyseResponse(cases[0],raw,1).quality_pass,true);
 await p.postflight(0.00021,signal);assert.equal(credentials,1);assert.equal(http.calls.length,4);assert.equal(http.calls.filter(c=>c.method==='POST').length,1);
 assert.equal(http.calls.find(c=>c.method==='POST')!.body,wire);await assert.rejects(p.complete(wire,signal),/single HTTP/);
 assert.equal(http.calls.length,4);assert.ok(!canonical(ledger.all('SELECT * FROM events')).includes(http.secret));p.dispose();ledger.close();
});

test('HTTP audit blocks unapproved credentials path, changed wire, forbidden routes, redirects and extra GETs',async()=>{
 const s=setup(false),guard=auditedR4Fetch(s.ledger,'wrong',cases[0].id,async()=>{throw new Error('must not fetch');},now);
 await assert.rejects(guard('https://api.deepseek.com/models',{redirect:'error'}),/guard/);s.ledger.close();
 const {ledger}=setup(),token=ledger.acquire(now()),id=cases[0].id,http=fakeFetch(ledger,token,id),headers={Authorization:`Bearer ${http.secret}`};
 for(const url of ['https://api.deepseek.com/other','https://api.deepseek.com/models?x=1','https://api.deepseek.com:444/models','https://example.com/models','https://api.deepseek.com@evil.example/models'])await assert.rejects(http.fetcher(url,{headers,redirect:'error'}));
 await assert.rejects(http.fetcher('https://api.deepseek.com/models',{headers,redirect:'follow'}));
 ledger.reserve(id,token,'live',prior(),now());ledger.dispatch(id,token,now());await assert.rejects(http.fetcher('https://api.deepseek.com/v1/chat/completions',{method:'POST',body:'{}',headers,redirect:'error'}));
 await http.fetcher('https://api.deepseek.com/models',{headers,redirect:'error'});await assert.rejects(http.fetcher('https://api.deepseek.com/models',{headers,redirect:'error'}));assert.equal(http.calls.length,1);ledger.close();
});

test('provider model availability, low balance, clock and account reconciliation fail closed under mocks',async()=>{
 for(const variant of ['model','balance','debit']){
  const {ledger}=setup(),token=ledger.acquire(now()),http=fakeFetch(ledger,token,cases[0].id,(path,value)=>{
   if(variant==='model'&&path==='/models')value.data=[];if(variant==='balance'&&path==='/user/balance')value.balance_infos[0].total_balance='0';if(variant==='debit'&&path==='/user/balance')value.balance_infos[0].total_balance='1';
  });
  const p=new R4DeepSeek(async()=>http.secret,http.fetcher,now),signal=new AbortController().signal;
  if(variant==='debit'){await p.preflight(8000,signal);await assert.rejects(p.postflight(0.00021,signal),/Ambiguous/);}else await assert.rejects(p.preflight(8000,signal));
  p.dispose();assert.equal(http.calls.filter(c=>c.method==='POST').length,0);ledger.close();
 }
 const p=new R4DeepSeek(async()=>'synthetic',async()=>new Response(canonical({data:[{id:'deepseek-flash'}]}),{headers:{date:'Sun, 25 Oct 2026 00:00:00 GMT'}}),now);
 await assert.rejects(p.preflight(8000,new AbortController().signal),/clock/);p.dispose();
});

test('missing private credential prevents HTTP and response bounds reject oversized or non-UTF8 replies',async()=>{
 let network=0;const missing=new R4DeepSeek(async()=>{throw new Error('private child unavailable');},async()=>{network++;throw new Error('no HTTP');},now);
 await assert.rejects(missing.preflight(8000,new AbortController().signal));assert.equal(network,0);missing.dispose();
 for(const bad of ['oversize','utf8']){
  let posts=0;
  const fetcher:typeof fetch=async(input)=>{
   const path=new URL(String(input)).pathname;
   if(path==='/models')return new Response(canonical({data:[{id:'deepseek-flash'}]}),{headers:{date:now().toUTCString()}});
   if(path==='/user/balance')return new Response(canonical({is_available:true,balance_infos:[{currency:'USD',total_balance:'1'}]}),{headers:{date:now().toUTCString()}});
   posts++;return bad==='oversize'?new Response('x'.repeat(65537),{headers:{'content-length':'65537'}}):new Response(new Uint8Array([255]));
  };
  const provider=new R4DeepSeek(async()=>'synthetic-only',fetcher,now),signal=new AbortController().signal;
  await provider.preflight(8000,signal);await assert.rejects(provider.complete(frozenExperiment().jobs[0].request_json,signal));assert.equal(posts,1);provider.dispose();
 }
});

test('separate database handles enforce one run owner and a crash after reservation preserves the consumed slot on reopen',()=>{
 const path=join(temporary(),'entity-r4-utility.sqlite'),s=setup(true,path),second=new R4Ledger(path),token=s.ledger.acquire(now());
 assert.throws(()=>second.acquire(now()),/leased/);s.ledger.reserve(cases[0].id,token,'mock',prior(),now());s.ledger.close();second.close();
 const recovered=new R4Ledger(path);assert.equal(recovered.status().run_lease.recovery_requires_owner_exit,true);
 assert.equal(recovered.recover(now(),()=>false),1);assert.equal(recovered.attempts().length,1);assert.equal(recovered.attempts()[0].charged_microusd,8000);recovered.close();
});

test('real DPAPI mechanism is reused without changing credential code or exposing plaintext in reports',()=>{
 const cli=readFileSync(new URL('../p1/entity-r4-cli.ts',import.meta.url),'utf8');assert.match(cli,/secureCredential\(storage\)/);assert.match(cli,/auditedR4Fetch/);
 const source=readFileSync(new URL('../p1/historical-provider.ts',import.meta.url),'utf8');assert.match(source,/stdio:\['ignore','pipe','pipe'\]/);assert.match(source,/credentialChildEnvironment/);
 assert.equal(sha256(canonical(frozenExperiment())),R3_HASH);assert.equal(executionProfile().old_approvals_apply,false);
});
