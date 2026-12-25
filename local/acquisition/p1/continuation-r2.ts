import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {canonical,sha256,integer} from '../core.ts';
import {frozenExperiment,readPriorBudget} from './entity-r4-profile.ts';
import {continuationProposal,inspectHistoricalAccounting,EXPECTED_R4_STATE,EXPECTED_APPROVAL,RESPONSE_HASH} from './entity-r4-r1.ts';
import {analyseResponse,withDeadline} from './entity-r4.ts';
import {evaluationCases} from './entity-r3-fixtures.ts';
import {expectedPico,replayDiagnostic} from './postflight-r1.ts';
import {DiagnosticJournal} from './postflight-journal-r1.ts';
import {deterministicBaseline} from './entity-r3.ts';
import type {TokenUsage} from './postflight-r1.ts';

export const CONTINUATION='trace-r4-r2-continuation-v1';
export const APPROVAL_REFERENCE='OWNER-TRACE-ENTITY-R4-R2-CONTINUE-5-USD004';
export const R1_PROPOSAL_HASH='04cb07d4db09adfb5f02e1bdfba909d1a22624b36b467a0024faaf6df390535e';
export type Mode='live'|'mock';
export type RateMode='peak'|'off_peak';
const scopeCache=new Map<Mode,{signature:string;value:Record<string,any>}>();
export function r1Plan():Record<string,any>{
 const all=frozenExperiment(),p=continuationProposal({r4_logical_state_sha256:EXPECTED_R4_STATE,response_sha256:RESPONSE_HASH,approval_sha256:EXPECTED_APPROVAL,
  established_root_cause:'UNKNOWN',execution_sha256:'7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0',remaining_cases:all.jobs.slice(1)});
 if(sha256(canonical(p))!==R1_PROPOSAL_HASH)throw new Error('R4-R1 proposal identity changed');return p;
}
export function scope(mode:Mode):Record<string,any>{
 const files=['continuation-r2.ts','continuation-provider-r2.ts','continuation-cli-r2.ts','continuation-launch-r2.ps1'];
 const dependencies=[...files,'entity-r4-profile.ts','entity-r4-ledger.ts','entity-r4-provider.ts','entity-r4.ts','entity-r4-cli.ts','entity-r4-r1.ts','entity-r4-r1-cli.ts','entity-r4-r1-launch.ps1','postflight-r1.ts','postflight-journal-r1.ts',
  'entity-r1.ts','entity-r1-fixtures.ts','entity-r1-protection.ts','entity-r2-review.ts','entity-r3.ts','entity-r3-fixtures.ts','entity-r3-review.ts','historical-provider.ts','credential.ps1','storage.ts','runner.ts','launch.ps1','../core.ts','../model.ts',
  '../fixtures/recorded.json','../fixtures/p1-historical.json','../fixtures/entity-r1/paid-failure.json','../fixtures/entity-r1/typed-mock-response.json','../fixtures/entity-r2/recorded-live-response.json','../fixtures/entity-r3/frozen-identities.json','../fixtures/entity-r4/recorded-live-response.json'];
 const hashes=dependencies.map(path=>({path,sha256:sha256(readFileSync(new URL(path,import.meta.url)))})),signature=sha256(canonical(hashes)),prior=scopeCache.get(mode);
 if(prior?.signature===signature)return structuredClone(prior.value);
 const p=r1Plan();const value={version:CONTINUATION,mode,parent_proposal_sha256:R1_PROPOSAL_HASH,parent_state_sha256:EXPECTED_R4_STATE,dependency_sha256:signature,
  implementation_sha256:sha256(canonical(hashes.filter(h=>files.includes(h.path)))),
  parent_execution_sha256:p.parent_execution_sha256,parent_manifest_sha256:p.parent_manifest_sha256,parent_approval_sha256:EXPECTED_APPROVAL,
  parent_attempts:1,parent_retained_microusd:8000,parent_failure_cause:'UNKNOWN',maximum_new_attempts:5,maximum_total_attempts:6,
  reservation_microusd:8000,maximum_new_reservations_microusd:40000,maximum_campaign_reservations_microusd:48000,campaign_ceiling_microusd:50000,
  daily_ceiling_microusd:50000,lifetime_ceiling_microusd:250000,model:'deepseek-flash',thinking:'disabled',concurrency:1,retries:0,
  accounting_mode:'strict_evidence',balance_tolerance_microusd:10,window_selection:'explicit_utc_no_default',maximum_window_ms:3600000,closing_margin_ms:85000,
  jobs:frozenExperiment().jobs.slice(1),admission:'review_only',financial_reconciled:false,creation_identity:'2026-10-25T22:07:18.000Z'};
 scopeCache.set(mode,{signature,value});return structuredClone(value);
}
export interface ApprovalInput {scope_sha256:string;reference:string;from_utc:string;until_utc:string;tariff_verified_at:string;rate_mode:RateMode;rates:{input:number;hit:number;output:number};
 acknowledge_parent_uncertainty:true;remaining_five_only:true;approve_maximum_microusd:40000;conditions_reviewed:true;tariff_reviewed:true}
export function rates(mode:RateMode):{input:number;hit:number;output:number}{return mode==='peak'?{input:0.3,hit:0.006,output:1.2}:{input:0.15,hit:0.003,output:0.6};}
export function validateApproval(a:ApprovalInput,hash:string,at:Date):void {
 if(Object.keys(a).sort().join(',')!=='acknowledge_parent_uncertainty,approve_maximum_microusd,conditions_reviewed,from_utc,rate_mode,rates,reference,remaining_five_only,scope_sha256,tariff_reviewed,tariff_verified_at,until_utc'||
  a.scope_sha256!==hash||a.reference!==APPROVAL_REFERENCE||a.approve_maximum_microusd!==40000||a.acknowledge_parent_uncertainty!==true||a.remaining_five_only!==true||a.conditions_reviewed!==true||a.tariff_reviewed!==true||
  !['peak','off_peak'].includes(a.rate_mode)||canonical(a.rates)!==canonical(rates(a.rate_mode)))throw new Error('Specific continuation approval and unchanged tariff required');
 const from=Date.parse(a.from_utc),until=Date.parse(a.until_utc),verified=Date.parse(a.tariff_verified_at),n=at.getTime();
 if(![from,until,verified,n].every(Number.isFinite)||![a.from_utc,a.until_utc,a.tariff_verified_at].every(s=>new Date(s).toISOString()===s)||
  from<Date.parse('2026-10-25T20:49:06.210Z')||until<=from||until-from>3600000||n>=until-85000||verified>n||n-verified>86400000)throw new Error('Explicit finite new UTC window or fresh tariff missing');
}
export function windowGate(a:ApprovalInput,now:Date,approvedAt:string):string|null {
 const n=now.getTime();if(!Number.isFinite(n)||n<Date.parse(approvedAt)||n<Date.parse(a.tariff_verified_at)||n-Date.parse(a.tariff_verified_at)>86400000)return 'tariff_or_clock_invalid';
 return n<Date.parse(a.from_utc)||n+85000>=Date.parse(a.until_utc)?'outside_explicit_window':null;
}
const schema=`PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
 CREATE TABLE manifest(slot INTEGER PRIMARY KEY CHECK(slot=1),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE approval(slot INTEGER PRIMARY KEY CHECK(slot=1),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE lease(slot INTEGER PRIMARY KEY CHECK(slot=1),pid INTEGER NOT NULL,token TEXT NOT NULL);
 CREATE TABLE attempts(case_id TEXT PRIMARY KEY,position INTEGER UNIQUE CHECK(position BETWEEN 1 AND 5),request_sha256 TEXT NOT NULL,mode TEXT NOT NULL,owner_pid INTEGER NOT NULL,token TEXT NOT NULL,started_at TEXT NOT NULL,diagnostic_id TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('reserved','completed','rejected','uncertain')),dispatched INTEGER NOT NULL CHECK(dispatched IN (0,1)),charged_microusd INTEGER NOT NULL CHECK(charged_microusd BETWEEN 0 AND 8000),error_code TEXT);
 CREATE TABLE responses(case_id TEXT PRIMARY KEY REFERENCES attempts(case_id),text TEXT NOT NULL,sha256 TEXT NOT NULL,duration_ms INTEGER NOT NULL,received_at TEXT NOT NULL);
 CREATE TABLE evaluations(case_id TEXT PRIMARY KEY REFERENCES responses(case_id),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE accounting(case_id TEXT PRIMARY KEY REFERENCES attempts(case_id),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE events(seq INTEGER PRIMARY KEY,json TEXT NOT NULL,previous TEXT NOT NULL,sha256 TEXT NOT NULL);
 ${['manifest','approval','responses','evaluations','accounting','events'].map(t=>`CREATE TRIGGER ${t}_immutable_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'Immutable continuation evidence'); END; CREATE TRIGGER ${t}_immutable_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'Immutable continuation evidence'); END;`).join('\n')}
 CREATE TRIGGER attempt_delete BEFORE DELETE ON attempts BEGIN SELECT RAISE(ABORT,'Lifetime attempt immutable'); END;
 CREATE TRIGGER attempt_terminal BEFORE UPDATE ON attempts WHEN OLD.state!='reserved' BEGIN SELECT RAISE(ABORT,'Terminal attempt immutable'); END;
 CREATE TRIGGER attempt_identity BEFORE UPDATE ON attempts WHEN NEW.case_id!=OLD.case_id OR NEW.position!=OLD.position OR NEW.request_sha256!=OLD.request_sha256 OR NEW.mode!=OLD.mode OR NEW.owner_pid!=OLD.owner_pid OR NEW.token!=OLD.token OR NEW.started_at!=OLD.started_at OR NEW.diagnostic_id!=OLD.diagnostic_id OR NEW.dispatched<OLD.dispatched BEGIN SELECT RAISE(ABORT,'Attempt identity immutable'); END;`;
const dbShape=(db:DatabaseSync)=>canonical(db.prepare("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all());
let expectedShape:string|null=null;
export class ContinuationLedger {
 readonly db:DatabaseSync;
 constructor(path:string,readonly mode:Mode='live',readOnly=false){
  if(path!==':memory:'&&(process.platform==='win32'&&!/^D:[\\/]/i.test(path)||!path.endsWith('continuation.sqlite')))throw new Error('Separate D: continuation ledger required');
  const existing=path!==':memory:'&&existsSync(path);this.db=new DatabaseSync(path,{readOnly});
  try{if(!existing&&!readOnly){this.db.exec(schema);if(path!==':memory:')this.db.exec('PRAGMA journal_mode=WAL');}this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
   if(!expectedShape){const memory=new DatabaseSync(':memory:');try{memory.exec(schema);expectedShape=dbShape(memory);}finally{memory.close();}}this.checkSchema();
  }catch(e){this.db.close();throw e;}
 }
 close():void{this.db.close();}
 all(sql:string,...v:any[]):any[]{return this.db.prepare(sql).all(...v);}
 get(sql:string,...v:any[]):any{return this.db.prepare(sql).get(...v);}
 tx<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const r=fn();this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 private checkSchema():void {if(dbShape(this.db)!==expectedShape||this.get('PRAGMA quick_check').quick_check!=='ok'||this.all('PRAGMA foreign_key_check').length)throw new Error('Continuation schema/storage corrupt');}
 event(v:Record<string,unknown>,now:Date):void {
  const previous=this.get('SELECT * FROM events ORDER BY seq DESC LIMIT 1'),at=now.toISOString();if(previous&&at<JSON.parse(previous.json).at)throw new Error('Clock moved backwards');
  const json=canonical({...v,at}),prior=previous?.sha256??'0'.repeat(64);this.db.prepare('INSERT INTO events(json,previous,sha256) VALUES(?,?,?)').run(json,prior,sha256(canonical({prior,json})));
 }
 prepare(now:Date):string {const json=canonical(scope(this.mode)),hash=sha256(json);this.tx(()=>{if(this.get('SELECT * FROM manifest')){this.verify();return;}
  this.db.prepare('INSERT INTO manifest VALUES(1,?,?)').run(json,hash);this.event({event:'prepared',scope_sha256:hash,activation:false},now);});return hash;}
 frozen():{scope:Record<string,any>;hash:string}{const r=this.get('SELECT * FROM manifest');if(!r||sha256(r.json)!==r.sha256||r.json!==canonical(scope(this.mode)))throw new Error('Frozen continuation identity changed');return {scope:JSON.parse(r.json),hash:r.sha256};}
 approval():any {const r=this.get('SELECT * FROM approval');return r?JSON.parse(r.json):null;}
 verify():void {
  this.checkSchema();const f=this.frozen();let previous='0'.repeat(64),seq=0,last='';const events=this.all('SELECT * FROM events ORDER BY seq');
  for(const r of events){const e=JSON.parse(r.json);if(r.seq!==++seq||r.previous!==previous||r.sha256!==sha256(canonical({prior:previous,json:r.json}))||e.at<last)throw new Error('Continuation audit corrupt');previous=r.sha256;last=e.at;}
  const a=this.get('SELECT * FROM approval');if(a){const v=JSON.parse(a.json);if(sha256(a.json)!==a.sha256)throw new Error('Approval checksum corrupt');validateApproval(v.conditions,f.hash,new Date(v.approved_at));}
  const attempts=this.attempts();if(attempts.length>5||attempts.filter(a=>a.state==='reserved').length>1)throw new Error('Request/concurrency violation');
  for(const [i,a]of attempts.entries()){
   const j=f.scope.jobs[i];if(!this.approval()||a.case_id!==j.case_id||a.position!==i+1||a.request_sha256!==j.request_sha256||a.mode!==this.mode||a.state==='uncertain'&&a.charged_microusd!==8000||a.state==='reserved'&&a.charged_microusd!==8000)throw new Error('Inherited attempt identity/accounting corrupt');
   const reserved=events.filter(r=>{const e=JSON.parse(r.json);return e.event==='reserved'&&e.case_id===a.case_id;});
   const dispatch=events.filter(r=>{const e=JSON.parse(r.json);return e.event==='http_post_started'&&e.case_id===a.case_id;});
   if(reserved.length!==1||dispatch.length>1||dispatch.length&&!a.dispatched||['completed','rejected'].includes(a.state)&&(!this.get('SELECT * FROM responses WHERE case_id=?',a.case_id)||!this.get('SELECT * FROM evaluations WHERE case_id=?',a.case_id)||!this.get('SELECT * FROM accounting WHERE case_id=?',a.case_id)))throw new Error('Attempt lifecycle corrupt');
  }
  for(const t of ['responses','evaluations','accounting'])for(const r of this.all(`SELECT * FROM ${t}`))if(sha256(t==='responses'?r.text:r.json)!==r.sha256)throw new Error('Continuation evidence corrupt');
 }
 activate(input:ApprovalInput,now:Date):string {
  this.verify();validateApproval(input,this.frozen().hash,now);const json=canonical({conditions:input,approved_at:now.toISOString(),implementation_approval_is_spend_authority:false});
  this.tx(()=>{if(this.approval())throw new Error('Approval immutable');this.db.prepare('INSERT INTO approval VALUES(1,?,?)').run(json,sha256(json));this.event({event:'continuation_approved',approval_sha256:sha256(json)},now);});return sha256(json);
 }
 attempts():any[]{return this.all('SELECT * FROM attempts ORDER BY position');}
 stopped():boolean{return this.attempts().some(a=>['uncertain','rejected'].includes(a.state));}
 acquire(now:Date):string {const token=randomUUID();this.tx(()=>{this.verify();if(this.get('SELECT * FROM lease'))throw new Error('Continuation already leased');this.db.prepare('INSERT INTO lease VALUES(1,?,?)').run(process.pid,token);this.event({event:'run_started'},now);});return token;}
 release(token:string,now:Date):void {this.tx(()=>{if(this.get('SELECT token FROM lease')?.token!==token)throw new Error('Run lease mismatch');this.db.prepare('DELETE FROM lease').run();this.event({event:'run_finished'},now);});}
 gate(now:Date):string|null {this.verify();const a=this.approval();return !a?'approval_required':windowGate(a.conditions,now,a.approved_at);}
 reserve(caseId:string,token:string,diagnosticId:string,prior:BudgetSnapshot,now:Date):void {
  this.tx(()=>{this.verify();if(this.gate(now)||this.stopped()||this.get('SELECT token FROM lease')?.token!==token)throw new Error('Continuation approval/window/stop/lease gate');
   budgetGate(this,prior);const list=this.attempts(),job=this.frozen().scope.jobs[list.length];
   if(!job||job.case_id!==caseId||list.some(a=>a.state==='reserved'))throw new Error('Only the next unattempted frozen case is eligible');
   this.db.prepare("INSERT INTO attempts VALUES(?,?,?,?,?,?,?,?,'reserved',0,8000,NULL)").run(caseId,list.length+1,job.request_sha256,this.mode,process.pid,token,now.toISOString(),diagnosticId);
   this.event({event:'reserved',case_id:caseId,liability_microusd:8000,parent_retained_microusd:8000,diagnostic_id:diagnosticId},now);
  });
 }
 intent(caseId:string,token:string,now:Date):void {this.tx(()=>{this.verify();const a=this.get('SELECT * FROM attempts WHERE case_id=?',caseId);if(!a||a.state!=='reserved'||a.dispatched||a.token!==token||this.gate(now))throw new Error('One approved dispatch only');this.db.prepare('UPDATE attempts SET dispatched=1 WHERE case_id=?').run(caseId);this.event({event:'dispatch_intent',case_id:caseId},now);});}
 httpPost(caseId:string,token:string,wire:string,now:Date):void {this.tx(()=>{this.verify();const a=this.get('SELECT * FROM attempts WHERE case_id=?',caseId);
  if(!a||a.token!==token||a.state!=='reserved'||!a.dispatched||this.get('SELECT token FROM lease')?.token!==token||this.gate(now)||sha256(wire)!==a.request_sha256||this.all('SELECT json FROM events').some(r=>{const e=JSON.parse(r.json);return e.event==='http_post_started'&&e.case_id===caseId;}))throw new Error('Exact frozen one-POST guard');
  this.event({event:'http_post_started',case_id:caseId,mode:this.mode,request_sha256:a.request_sha256},now);
 });}
 capture(caseId:string,text:string,duration:number,now:Date):void {if(Buffer.byteLength(text)>65536)throw new Error('Response cap');this.tx(()=>{this.db.prepare('INSERT INTO responses VALUES(?,?,?,?,?)').run(caseId,text,sha256(text),integer(duration),now.toISOString());this.event({event:'response_captured',case_id:caseId,response_sha256:sha256(text)},now);});}
 evaluation(caseId:string,result:unknown,now:Date):void {this.tx(()=>{const json=canonical(result);this.db.prepare('INSERT INTO evaluations VALUES(?,?,?)').run(caseId,json,sha256(json));this.event({event:'evaluated',case_id:caseId},now);});}
 accounting(caseId:string,result:unknown,now:Date):void {this.tx(()=>{const json=canonical(result);this.db.prepare('INSERT INTO accounting VALUES(?,?,?)').run(caseId,json,sha256(json));this.event({event:'accounting_receipt_captured',case_id:caseId},now);});}
 finish(caseId:string,state:'completed'|'rejected'|'uncertain',charge:number,error:string|null,now:Date):void {this.tx(()=>{
  if(this.get('SELECT state FROM attempts WHERE case_id=?',caseId)?.state!=='reserved'||state==='uncertain'&&charge!==8000)throw new Error('Terminal or uncertain-liability guard');
  if(state==='completed'){
   const e=this.get('SELECT json FROM evaluations WHERE case_id=?',caseId),r=this.get('SELECT json FROM accounting WHERE case_id=?',caseId);
   if(!e||!r||!JSON.parse(e.json).quality_pass||JSON.parse(e.json).conservative_token_charge_microusd!==charge||JSON.parse(r.json).accounting_check_passed!==true)throw new Error('Completion needs durable quality/accounting evidence');
  }
  this.db.prepare('UPDATE attempts SET state=?,charged_microusd=?,error_code=? WHERE case_id=?').run(state,integer(charge,8000),error,caseId);this.event({event:'settled',case_id:caseId,state,charged_microusd:charge,error_code:error},now);
 });}
 recover(now:Date,alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}}):number {
  this.verify();const lease=this.get('SELECT * FROM lease');if(lease&&alive(lease.pid))throw new Error('Active owner cannot be recovered');let n=0;
  for(const a of this.attempts().filter(a=>a.state==='reserved')){if(alive(a.owner_pid))throw new Error('Active attempt');this.finish(a.case_id,'uncertain',8000,'interrupted_execution',now);n++;}
  if(lease)this.tx(()=>{this.db.prepare('DELETE FROM lease').run();this.event({event:'stale_lease_recovered'},now);});return n;
 }
 status():Record<string,any>{this.verify();const attempts=this.attempts();return {version:CONTINUATION,mode:this.mode,scope_sha256:this.frozen().hash,approval_sha256:this.get('SELECT sha256 FROM approval')?.sha256??null,
  state:this.stopped()?'halted':attempts.some(a=>a.state==='reserved')?'in_flight':attempts.length===5?'completed_review_only':this.approval()?'approved':'approval_required',
  parent_attempts:1,new_attempts:attempts.length,total_attempts:1+attempts.length,remaining_allowance:5-attempts.length,parent_liability_microusd:8000,
  new_liability_microusd:attempts.reduce((n,a)=>n+a.charged_microusd,0),paid_posts:this.all('SELECT json FROM events').filter(r=>{const e=JSON.parse(r.json);return e.event==='http_post_started'&&e.mode==='live';}).length,
  financial_reconciled:false,canonical_admission:false};}
}
export interface BudgetSnapshot {parent_state_sha256:string;original_daily_microusd:number;original_lifetime_microusd:number;ambiguous_other_spending:boolean}
export function budgetGate(l:ContinuationLedger,p:BudgetSnapshot):void {const newCharge=l.attempts().reduce((n,a)=>n+integer(a.charged_microusd),0);
 if(p.parent_state_sha256!==EXPECTED_R4_STATE||p.ambiguous_other_spending||newCharge+8000>40000||8000+newCharge+8000>50000||integer(p.original_daily_microusd)+8000+newCharge+8000>50000||integer(p.original_lifetime_microusd)+8000+newCharge+8000>250000)throw new Error('Inherited aggregate budget/accounting guard');}
export function realBudget(root:string,now:Date):BudgetSnapshot {const proof=inspectHistoricalAccounting(root),p=readPriorBudget(root,now);return {parent_state_sha256:proof.r4_logical_state_sha256,original_daily_microusd:p.daily_microusd,original_lifetime_microusd:p.lifetime_microusd,ambiguous_other_spending:p.ambiguous};}
export function numericMode(mode:RateMode):'peak'|'r4-sunday-off-peak' {return mode==='peak'?'peak':'r4-sunday-off-peak';} // R1 numeric-table identifier; not a calendar assertion.
export function analyseContinuation(caseId:string,raw:string,duration:number,mode:RateMode):Record<string,any>{
 const c=evaluationCases().find(c=>c.id===caseId)!,a=analyseResponse(c,raw,duration);
 return {...a,tariff_mode:mode,calculated_provider_cost_usd:a.usage?Number(expectedPico(a.usage,numericMode(mode)))/1e12:null};
}
export interface ContinuationProvider {kind:Mode;diagnosticId:string;preflight(signal:AbortSignal):Promise<{model_available:true;balance_sufficient:true;precision_sufficient:true}>;complete(wire:string,signal:AbortSignal):Promise<string>;
 postflight(responseHash:string,receivedAt:string,usage:TokenUsage|null,mode:RateMode,signal:AbortSignal):Promise<Record<string,any>>;dispose():void}
export async function runContinuation(l:ContinuationLedger,approvalHash:string,factory:(caseId:string,token:string)=>ContinuationProvider,budget:(now:Date)=>BudgetSnapshot,now=()=>new Date()):Promise<Record<string,any>> {
 const gate=l.gate(now());if(gate||l.get('SELECT sha256 FROM approval')?.sha256!==approvalHash)return {state:gate??'approval_mismatch',new_dispatches:0};
 if(l.attempts().some(a=>a.state==='reserved'))return {...l.status(),state:'recovery_required',new_dispatches:0};
 if(l.stopped()||l.attempts().length===5)return l.status();try{budgetGate(l,budget(now()));}catch{return {state:'budget_or_parent_blocked',new_dispatches:0};}
 const token=l.acquire(now());try{
  for(const job of l.frozen().scope.jobs){if(l.get('SELECT * FROM attempts WHERE case_id=?',job.case_id))continue;if(l.gate(now()))break;
   budgetGate(l,budget(now()));const p=factory(job.case_id,token);if(p.kind!==l.mode)throw new Error('Mock/live ledger separation');
   try{
    let proof;try{proof=await withDeadline(s=>p.preflight(s),25000);}catch(e){l.tx(()=>l.event({event:'preflight_failed',case_id:job.case_id,diagnostic_id:p.diagnosticId||null,category:safeFailure(e,'preflight_evidence_unavailable')},now()));break;}
    if(proof.model_available!==true||proof.balance_sufficient!==true||proof.precision_sufficient!==true)throw new Error('Required preflight evidence missing');
    l.reserve(job.case_id,token,p.diagnosticId,budget(now()),now());let a:Record<string,any>|null=null,raw:string|null=null,error:string|null=null;const start=performance.now();
    try{l.intent(job.case_id,token,now());raw=await withDeadline(s=>p.complete(job.request_json,s),25000);const duration=Math.round(performance.now()-start);l.capture(job.case_id,raw,duration,now());a=analyseContinuation(job.case_id,raw,duration,l.approval().conditions.rate_mode);l.evaluation(job.case_id,a,now());}
    catch(e){error=safeFailure(e,'response_or_storage_failure');}
    let accounting:Record<string,any>|null=null;
    try{const r=l.get('SELECT * FROM responses WHERE case_id=?',job.case_id);accounting=await withDeadline(s=>p.postflight(raw?sha256(raw):'0'.repeat(64),r?.received_at??now().toISOString(),a?.usage??null,l.approval().conditions.rate_mode,s),25000);l.accounting(job.case_id,accounting,now());}
    catch(e){error=safeFailure(e,'receipt_persistence_failure');accounting=null;}
    const known=!error&&!!a&&a.conservative_token_charge_microusd!==null&&accounting?.accounting_check_passed===true;
    const state=known?(a!.quality_pass?'completed':'rejected'):'uncertain';l.finish(job.case_id,state,known?a!.conservative_token_charge_microusd:8000,state==='completed'?null:error??accounting?.category??a?.error_code??'accounting_unavailable',now());
    if(state!=='completed')break;
   }finally{p.dispose();}
  }
 }finally{l.release(token,now());}return l.status();
}
const SAFE_FAILURES=new Set(['request_guard_failure','provider_transport_failure','provider_response_limit','credential_unavailable','model_http_status_failure','model_clock_anomaly','model_response_invalid','model_unavailable',
 'balance_baseline_failure','balance_funds_insufficient','balance_precision_insufficient','provider_http_failure','provider_decoding_failure','diagnostic_persistence_failure']);
export class SafeContinuationFailure extends Error {constructor(readonly category:string){super('Sanitised continuation failure');if(!SAFE_FAILURES.has(category))throw new Error('Unknown sanitised failure category');}}
function safeFailure(e:unknown,fallback:string):string {return e instanceof SafeContinuationFailure?e.category:fallback;}
export function continuationReport(l:ContinuationLedger,journal:DiagnosticJournal):Record<string,any>{
 l.verify();const rows=l.frozen().scope.jobs.map((job:any)=>{
  const attempt=l.get('SELECT * FROM attempts WHERE case_id=?',job.case_id),response=l.get('SELECT * FROM responses WHERE case_id=?',job.case_id),evaluation=l.get('SELECT * FROM evaluations WHERE case_id=?',job.case_id),receipt=l.get('SELECT * FROM accounting WHERE case_id=?',job.case_id);
  let analysis:Record<string,any>|null=null;if(response){analysis=analyseContinuation(job.case_id,response.text,response.duration_ms,l.approval().conditions.rate_mode);if(evaluation&&evaluation.json!==canonical(analysis))throw new Error('Immutable evaluation replay mismatch');}
  const diagnostic=attempt?replayDiagnostic(journal,attempt.diagnostic_id):null;
  if(receipt&&canonical(diagnostic)!==canonical({...JSON.parse(receipt.json),redispatch:false,credential_access:false}))throw new Error('Accounting replay association mismatch');
  const output=analysis?.output,expected=evaluationCases().find(c=>c.id===job.case_id)!.expected;
  return {case_id:job.case_id,source:job.source,request_sha256:job.request_sha256,state:attempt?.state??'unattempted',baseline:deterministicBaseline(evaluationCases().find(c=>c.id===job.case_id)!),response:output??null,
   schema_valid:analysis?.score.schema_valid??null,typed_valid:analysis?.score.typed_valid??null,exact_source_grounding:analysis?.score.exact_source_grounding??null,
   subject_correct:output?.status==='candidate'?expected.some(e=>e.subject_ref===output.subject?.ref):null,object_correct:output?.status==='candidate'?expected.some(e=>e.object_ref===output.object?.ref):null,relationship_correct:analysis?.score.correct_relationship??null,
   appropriate_abstention:analysis?.score.appropriate_unresolved??null,unsupported_information:analysis?(analysis.score.invalid_response||analysis.score.unsupported_or_wrong_relationship):null,
   additional_useful_interpretation:analysis?.score.incremental_useful_candidate??null,usage:analysis?.usage??null,latency_ms:response?.duration_ms??null,
   conservative_liability_microusd:attempt?.charged_microusd??0,accounting_evidence:diagnostic,canonical_admission:false};
 });
 const attempted=rows.filter((r:any)=>r.state!=='unattempted'),useful=attempted.filter((r:any)=>r.additional_useful_interpretation).length;
 const completed=attempted.length===5&&attempted.every((r:any)=>r.state==='completed');const status=l.status();
 return {...status,per_case:rows,parent_mapping:{subject:'eval:moss',relation:'supports_capability',object:'eval:transcription',response_sha256:RESPONSE_HASH,review_only:true},
  disposition:!attempted.length?'NOT_RUN':completed&&useful>=3?'GO':!l.stopped()?'INCOMPLETE':useful>0?'REVISE':'STOP',
  disposition_scope:'Curated source interpretation only; historical accounting remains UNKNOWN and fully reserved; no population accuracy or invoice verification',
  additional_useful_interpretations:useful,historical_useful_interpretations:1,automatic_publication:false,canonical_admission:false};
}
