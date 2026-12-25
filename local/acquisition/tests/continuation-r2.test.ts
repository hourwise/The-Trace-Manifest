import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import './helpers.ts';
import {temporary} from './helpers.ts';
import {canonical,sha256} from '../core.ts';
import {evaluationCases} from '../p1/entity-r3-fixtures.ts';
import {tupleOutput,unresolved} from '../p1/entity-r3.ts';
import {DiagnosticJournal} from '../p1/postflight-journal-r1.ts';
import {ContinuationLedger,APPROVAL_REFERENCE,runContinuation,continuationReport,rates,scope,r1Plan,analyseContinuation} from '../p1/continuation-r2.ts';
import type {ApprovalInput,BudgetSnapshot} from '../p1/continuation-r2.ts';
import {DiagnosedContinuationProvider,continuationFetch} from '../p1/continuation-provider-r2.ts';
import {EXPECTED_R4_STATE} from '../p1/entity-r4-r1.ts';

const now=()=>new Date('2026-10-26T18:00:00.000Z'),cases=evaluationCases().filter(c=>c.live).slice(1);
const budget=():BudgetSnapshot=>({parent_state_sha256:EXPECTED_R4_STATE,original_daily_microusd:689,original_lifetime_microusd:689,ambiguous_other_spending:false});
function input(hash:string):ApprovalInput{return {scope_sha256:hash,reference:APPROVAL_REFERENCE,from_utc:'2026-10-26T18:00:00.000Z',until_utc:'2026-10-26T18:45:00.000Z',
 tariff_verified_at:'2026-10-26T17:59:00.000Z',rate_mode:'off_peak',rates:rates('off_peak'),acknowledge_parent_uncertainty:true,remaining_five_only:true,approve_maximum_microusd:40000,conditions_reviewed:true,tariff_reviewed:true};}
function setup(approved=true,path=':memory:'){
 const ledger=new ContinuationLedger(path,'mock'),journal=new DiagnosticJournal(':memory:'),hash=ledger.prepare(now());let approval='';
 if(approved)approval=ledger.activate(input(hash),now());return {ledger,journal,hash,approval};
}
function raw(id:string,value?:unknown):string {
 const c=cases.find(c=>c.id===id)!,output=value??(c.expected.length?tupleOutput(c.input!,c.expected[0]):unresolved(c.input!));
 return JSON.stringify({model:'deepseek-flash',choices:[{finish_reason:'stop',message:{role:'assistant',content:canonical(output)}}],
  usage:{prompt_tokens:1000,completion_tokens:100,total_tokens:1100,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:1000}},null,2)+'\n';
}
interface Mutation {reply?:(id:string,original:string)=>string;before?:string;after?:string;transport?:boolean;status?:number;models?:boolean;date?:string}
function factory(s:ReturnType<typeof setup>,mutate:(id:string)=>Mutation=()=>({})){
 const metrics={keys:0,posts:[] as string[],gets:0,active:0,max:0};
 const create=(id:string,token:string)=>{
  const m=mutate(id);let balances=0;metrics.active++;metrics.max=Math.max(metrics.max,metrics.active);
  const fetcher:typeof fetch=async(url,init)=>{
   const path=new URL(String(url)).pathname;assert.equal(new Headers(init?.headers).get('authorization'),'Bearer synthetic-continuation-key');
   if(m.transport)throw new Error('secret-bearing transport text MUST NOT LOG');
   let body:string,status=200;
   if(path==='/models'){metrics.gets++;body=canonical({data:m.models===false?[]:[{id:'deepseek-flash'}]});}
   else if(path==='/user/balance'){metrics.gets++;const balance=++balances===1?m.before??'10.000000000':m.after??'9.999790000';body=canonical({is_available:true,balance_infos:[{currency:'USD',total_balance:balance}]});if(balances===2&&m.status)status=m.status;}
   else{metrics.posts.push(id);assert.equal(init?.body,s.ledger.frozen().scope.jobs.find((j:any)=>j.case_id===id).request_json);body=m.reply?m.reply(id,raw(id)):raw(id);}
   return new Response(body,{status,headers:{date:m.date??now().toUTCString()}});
  };
  const p=new DiagnosedContinuationProvider('mock',s.ledger,s.journal,id,token,async()=>{metrics.keys++;return 'synthetic-continuation-key';},continuationFetch(s.ledger,token,id,fetcher,now),now);
  const dispose=p.dispose.bind(p);p.dispose=()=>{dispose();metrics.active--;};return p;
 };
 return {create,metrics};
}

test('scope preserves original manifests, five hashes, parent liability and independent approval identity',()=>{
 const p=scope('mock');assert.equal(p.jobs.length,5);assert.equal(p.parent_attempts,1);assert.equal(p.parent_retained_microusd,8000);
 assert.equal(p.maximum_new_reservations_microusd,40000);assert.equal(p.maximum_campaign_reservations_microusd,48000);assert.equal(p.campaign_ceiling_microusd,50000);
 assert.equal(sha256(canonical(r1Plan())),'04cb07d4db09adfb5f02e1bdfba909d1a22624b36b467a0024faaf6df390535e');
 assert.ok(!p.jobs.some((j:any)=>j.case_id==='audio-component-owner'));assert.equal(p.accounting_mode,'strict_evidence');
});

test('unapproved or modified activation cannot construct providers or retrieve credentials',async()=>{
 const s=setup(false),f=factory(s);assert.equal((await runContinuation(s.ledger,'old',f.create,budget,now)).state,'approval_required');assert.equal(f.metrics.keys,0);
 for(const patch of [{reference:'OWNER-TRACE-20261025-ENTITY-R4-USD005-6CALL'},{scope_sha256:'0'.repeat(64)},{acknowledge_parent_uncertainty:false},{remaining_five_only:false},{approve_maximum_microusd:50000},
  {rates:{input:0,hit:0,output:0}},{from_utc:'2026-10-25T19:58:14.000Z',until_utc:'2026-10-26T00:00:00.000Z'}, {tariff_verified_at:'2026-10-24T00:00:00.000Z'}])assert.throws(()=>s.ledger.activate({...input(s.hash),...patch} as ApprovalInput,now()));
 s.ledger.close();s.journal.close();
});

test('all five successful HTTP simulations use one attempt each, integrate diagnostics and report useful interpretation separately from abstention',async()=>{
 const s=setup(),f=factory(s);await runContinuation(s.ledger,s.approval,f.create,budget,now);const r=continuationReport(s.ledger,s.journal);
 assert.equal(r.state,'completed_review_only');assert.equal(r.new_attempts,5);assert.equal(r.total_attempts,6);assert.equal(f.metrics.posts.length,5);assert.equal(f.metrics.max,1);
 assert.equal(r.additional_useful_interpretations,4);assert.equal(r.historical_useful_interpretations,1);assert.equal(r.disposition,'GO');assert.equal(r.financial_reconciled,false);
 assert.equal(r.parent_liability_microusd,8000);assert.equal(r.new_liability_microusd,2100);assert.ok(r.per_case.every((c:any)=>c.accounting_evidence.accounting_check_passed));
 assert.equal(r.per_case.find((c:any)=>c.case_id==='runtime-negation').appropriate_abstention,true);assert.ok(r.per_case.every((c:any)=>c.canonical_admission===false));
 assert.ok(!canonical(s.ledger.all('SELECT * FROM events')).includes('synthetic-continuation-key'));s.ledger.close();s.journal.close();
});

test('repeated invocation and exhausted allowance make zero additional dispatches',async()=>{
 const s=setup(),f=factory(s);await runContinuation(s.ledger,s.approval,f.create,budget,now);const second=factory(s);await runContinuation(s.ledger,s.approval,second.create,budget,now);
 assert.equal(second.metrics.keys,0);assert.equal(second.metrics.posts.length,0);assert.equal(s.ledger.attempts().length,5);s.ledger.close();s.journal.close();
});

test('incorrect owner, asserted negative-control relationship and invalid spans stop instead of merely passing JSON',async()=>{
 for(const kind of ['owner','span','negative']){
  const s=setup(),target=kind==='negative'?'runtime-negation':cases[0].id;
  const f=factory(s,id=>({reply:(caseId,original)=>{
   if(id!==target)return original;const c=cases.find(c=>c.id===caseId)!;let output:any;
   if(kind==='negative')output=tupleOutput(c.input!,c.input!.allowed_relationships[0]);
   else if(kind==='owner')output=tupleOutput(c.input!,c.input!.allowed_relationships.find(r=>!c.expected.some(e=>canonical(e)===canonical(r)))!);
   else{output=tupleOutput(c.input!,c.expected[0]);output.evidence={...output.evidence,start:0};}
   return raw(caseId,output);
  }}));
  await runContinuation(s.ledger,s.approval,f.create,budget,now);const r=continuationReport(s.ledger,s.journal);
  assert.equal(r.state,'halted');assert.equal(r.per_case.find((c:any)=>c.case_id===target).state,'rejected');assert.equal(r.per_case.find((c:any)=>c.case_id===target).additional_useful_interpretation,false);
  assert.equal(r.disposition,kind==='negative'?'REVISE':'STOP');assert.equal(f.metrics.posts.length,kind==='negative'?4:1);s.ledger.close();s.journal.close();
 }
});

test('provider and postflight failures stop on the first or middle case with full uncertain reservation',async()=>{
 for(const position of [0,2]){
  const s=setup(),target=cases[position].id,f=factory(s,id=>id===target?{status:503}:{});
  await runContinuation(s.ledger,s.approval,f.create,budget,now);const r=continuationReport(s.ledger,s.journal);
  assert.equal(r.new_attempts,position+1);assert.equal(r.per_case[position].conservative_liability_microusd,8000);assert.equal(r.per_case[position].accounting_evidence.category,'http_status_rejected');
  const next=factory(s);await runContinuation(s.ledger,s.approval,next.create,budget,now);assert.equal(next.metrics.posts.length,0);s.ledger.close();s.journal.close();
 }
});

test('cent-rounded baseline is rejected before inference; delayed and shared-account postflight evidence remains uncertain',async()=>{
 for(const kind of ['baseline','cent-post','delayed','shared']){
  const s=setup(),f=factory(s,()=>kind==='baseline'?{before:'10.00'}:kind==='cent-post'?{after:'10.00'}:kind==='delayed'?{after:'10.000000000'}:{after:'9.998790000'});
  await runContinuation(s.ledger,s.approval,f.create,budget,now);const r=continuationReport(s.ledger,s.journal);
  if(kind==='baseline'){assert.equal(r.new_attempts,0);assert.equal(f.metrics.posts.length,0);assert.equal(r.new_liability_microusd,0);}
  else{assert.equal(r.state,'halted');assert.equal(r.new_liability_microusd,8000);assert.equal(r.per_case[0].accounting_evidence.accounting_check_passed,false);}
  s.ledger.close();s.journal.close();
 }
});

test('expired window, changed tariff/approval and parent/global budget changes fail before credentials',async()=>{
 const s=setup(),f=factory(s);assert.equal((await runContinuation(s.ledger,s.approval,f.create,budget,()=>new Date('2026-10-26T19:01:00.000Z'))).state,'outside_explicit_window');
 assert.equal(f.metrics.keys,0);assert.throws(()=>s.ledger.db.prepare('UPDATE approval SET json=?').run('{}'),/Immutable/);
 for(const patch of [{parent_state_sha256:'0'.repeat(64)},{original_daily_microusd:40000},{ambiguous_other_spending:true}]){
  const r=await runContinuation(s.ledger,s.approval,f.create,()=>({...budget(),...patch}),now);assert.equal(r.state,'budget_or_parent_blocked');
 }assert.equal(f.metrics.keys,0);s.ledger.close();s.journal.close();
});

test('concurrent starts cannot construct a second provider',async()=>{
 const s=setup(),f=factory(s);let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(r=>enter=r),wait=new Promise<void>(r=>release=r);
 const create=(id:string,token:string)=>{const p=f.create(id,token),old=p.preflight.bind(p);if(id===cases[0].id)p.preflight=async signal=>{enter();await wait;return old(signal);};return p;};
 const first=runContinuation(s.ledger,s.approval,create,budget,now);await entered;const second=factory(s);await assert.rejects(runContinuation(s.ledger,s.approval,second.create,budget,now),/leased/);
 assert.equal(second.metrics.keys,0);release();await first;assert.equal(f.metrics.posts.length,5);s.ledger.close();s.journal.close();
});

test('receipt persistence and raw/evaluation storage failures are not converted into provider success',async()=>{
 for(const stage of ['accounting','evaluation']){
  const s=setup(),f=factory(s);(s.ledger as any)[stage]=()=>{throw new Error('synthetic disk failure with secret-like text');};
  await runContinuation(s.ledger,s.approval,f.create,budget,now);assert.equal(s.ledger.status().state,'halted');assert.equal(s.ledger.attempts()[0].charged_microusd,8000);
  assert.ok(!canonical(s.ledger.all('SELECT * FROM events')).includes('secret-like'));assert.equal(f.metrics.posts.length,1);s.ledger.close();s.journal.close();
 }
});

test('preflight diagnostic persistence failure and unresolved reserved state cannot advance to a paid request',async()=>{
 const s=setup(),f=factory(s);s.journal.start=()=>{throw new Error('synthetic secret-bearing disk fault');};
 await runContinuation(s.ledger,s.approval,f.create,budget,now);assert.equal(f.metrics.posts.length,0);assert.equal(s.ledger.attempts().length,0);
 const event=s.ledger.all('SELECT json FROM events').map(r=>JSON.parse(r.json)).find(e=>e.event==='preflight_failed');assert.equal(event.category,'diagnostic_persistence_failure');s.ledger.close();s.journal.close();
 const other=setup(),token=other.ledger.acquire(now()),ff=factory(other),p=ff.create(cases[0].id,token);await p.preflight(new AbortController().signal);other.ledger.reserve(cases[0].id,token,p.diagnosticId,budget(),now());
 const second=factory(other);assert.equal((await runContinuation(other.ledger,other.approval,second.create,budget,now)).state,'recovery_required');assert.equal(second.metrics.keys,0);p.dispose();other.ledger.close();other.journal.close();
});

test('a crash after dispatch permanently consumes the inherited slot and replay never re-dispatches',async()=>{
 const path=join(temporary(),'continuation.sqlite'),s=setup(true,path),token=s.ledger.acquire(now()),f=factory(s),p=f.create(cases[0].id,token);await p.preflight(new AbortController().signal);
 s.ledger.reserve(cases[0].id,token,p.diagnosticId,budget(),now());s.ledger.intent(cases[0].id,token,now());s.ledger.httpPost(cases[0].id,token,s.ledger.frozen().scope.jobs[0].request_json,now());p.dispose();s.ledger.close();
 const reopened=new ContinuationLedger(path,'mock');assert.throws(()=>reopened.recover(now(),()=>true),/Active/);assert.equal(reopened.recover(now(),()=>false),1);s.journal.recover(now(),()=>false);
 assert.equal(reopened.attempts()[0].charged_microusd,8000);assert.equal(reopened.status().total_attempts,2);assert.equal(continuationReport(reopened,s.journal).state,'halted');
 const f2=factory({...s,ledger:reopened});await runContinuation(reopened,s.approval,f2.create,budget,now);assert.equal(f2.metrics.keys,0);reopened.close();s.journal.close();
});

test('offline replay validates raw response and accounting identities without transport',async()=>{
 const s=setup(),f=factory(s);await runContinuation(s.ledger,s.approval,f.create,budget,now);const calls=f.metrics.posts.length,r=canonical(continuationReport(s.ledger,s.journal));
 assert.equal(canonical(continuationReport(s.ledger,s.journal)),r);assert.equal(f.metrics.posts.length,calls);
 assert.throws(()=>s.ledger.db.prepare('UPDATE responses SET text=?').run('{}'),/Immutable/);s.ledger.db.exec('DROP TRIGGER responses_immutable_update');assert.throws(()=>s.ledger.verify(),/corrupt/);s.ledger.close();s.journal.close();
});

test('restart after response capture and before postflight preserves the result and full liability without another dispatch',async()=>{
 const path=join(temporary(),'continuation.sqlite'),s=setup(true,path),token=s.ledger.acquire(now()),f=factory(s),p=f.create(cases[0].id,token);await p.preflight(new AbortController().signal);
 s.ledger.reserve(cases[0].id,token,p.diagnosticId,budget(),now());s.ledger.intent(cases[0].id,token,now());const text=await p.complete(s.ledger.frozen().scope.jobs[0].request_json,new AbortController().signal);
 s.ledger.capture(cases[0].id,text,20,now());s.ledger.evaluation(cases[0].id,analyseContinuation(cases[0].id,text,20,'off_peak'),now());p.dispose();s.ledger.close();
 const reopened=new ContinuationLedger(path,'mock');reopened.recover(now(),()=>false);s.journal.recover(now(),()=>false);const r=continuationReport(reopened,s.journal);
 assert.equal(r.per_case[0].schema_valid,true);assert.equal(r.per_case[0].additional_useful_interpretation,true);assert.equal(r.per_case[0].accounting_evidence.category,'interrupted_evidence_capture');assert.equal(r.new_liability_microusd,8000);
 assert.equal(r.disposition,'REVISE');const second=factory({...s,ledger:reopened});await runContinuation(reopened,s.approval,second.create,budget,now);assert.equal(second.metrics.posts.length,0);reopened.close();s.journal.close();
});

test('modified wire and preflight model/clock/transport failures cannot use a paid attempt',async()=>{
 for(const m of [{models:false},{date:'Mon, 26 Oct 2026 00:00:00 GMT'},{transport:true}]){
  const s=setup(),f=factory(s,()=>m);await runContinuation(s.ledger,s.approval,f.create,budget,now);assert.equal(s.ledger.attempts().length,0);assert.equal(f.metrics.posts.length,0);s.ledger.close();s.journal.close();
 }
 const s=setup(),token=s.ledger.acquire(now()),f=factory(s),p=f.create(cases[0].id,token);await p.preflight(new AbortController().signal);s.ledger.reserve(cases[0].id,token,p.diagnosticId,budget(),now());s.ledger.intent(cases[0].id,token,now());
 await assert.rejects(p.complete('{}',new AbortController().signal));assert.equal(f.metrics.posts.length,0);p.dispose();s.ledger.close();s.journal.close();
});
