import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonical,sha256,integer} from '../core.ts';
import {createR3Proposal,baselineReport,deterministicBaseline,utilityRequest,R3_PROFILE} from './entity-r3.ts';
import {evaluationCases,corpusHash} from './entity-r3-fixtures.ts';
import {protectedState} from './entity-r3-review.ts';

export const R4_PROFILE='trace-entity-r4-manual-executor-v1';
export const R4_ID='trace-entity-r4-utility-001';
export const R3_HASH='1fb7fb6042bc6f9ec936c4fbe6b339873866139adda562ea4cb829f852cd3628';
export const HISTORICAL_HASH='e4f6bebde01561b1e59f6c313beb2f36333560570c896bc11de86ebb470b5652';
export const R4_REFERENCE='OWNER-TRACE-20261025-ENTITY-R4-USD005-6CALL';
export function executorCodeIdentity():string {
 const files=['entity-r4-profile.ts','entity-r4-ledger.ts','entity-r4-provider.ts','entity-r4.ts','entity-r4-cli.ts',
  'entity-r1.ts','entity-r3.ts','entity-r3-fixtures.ts','entity-r3-review.ts','historical-provider.ts','credential.ps1','storage.ts','runner.ts','launch.ps1',
  '../core.ts','../model.ts'];
 return sha256(canonical(files.map(path=>({path,sha256:sha256(readFileSync(new URL(path,import.meta.url)))}))));
}
export function frozenExperiment():Record<string,any>{
 const proposal=createR3Proposal(),pin=JSON.parse(readFileSync(new URL('../fixtures/entity-r3/frozen-identities.json',import.meta.url),'utf8'));
 if(sha256(canonical(proposal))!==R3_HASH||pin.manifest_sha256!==R3_HASH||pin.corpus_sha256!==corpusHash()||proposal.profile!==R3_PROFILE||
  canonical(pin.requests)!==canonical(proposal.jobs.map((j:any)=>({case_id:j.case_id,request_sha256:j.request_sha256}))))throw new Error('Frozen experiment/source/request identity mismatch');
 for(const c of evaluationCases().filter(c=>c.live)){
  const j=proposal.jobs.find((j:any)=>j.case_id===c.id),user=JSON.parse(utilityRequest(c).messages[1].content);
  if(!j||sha256(canonical(c.input))!==j.input_sha256||sha256(canonical(utilityRequest(c)))!==j.request_sha256||
   Object.keys(user).sort().join(',')!=='allowed_relationships,bindings,context,evidence,focus,schema_version')throw new Error('Request provenance or annotation separation mismatch');
 }
 return proposal;
}
export function executionProfile():Record<string,any>{
 frozenExperiment();
 return {profile:R4_PROFILE,campaign_id:R4_ID,starting_commit:'fe803355e9eed4ea93e540e18bf879f89cc9d96f',
  r3_manifest_sha256:R3_HASH,execution_code_sha256:executorCodeIdentity(),created_at:'2026-10-25T19:58:14.000Z',historical_protected_sha256:HISTORICAL_HASH,
  model:'deepseek-flash',thinking:'disabled',maximum_attempts:6,per_case_attempts:1,concurrency:1,
  ceiling_microusd:50000,reservation_microusd:8000,daily_microusd:50000,lifetime_microusd:250000,
  input_token_limit:12000,output_token_limit:2000,timeout_ms:25000,preflight_timeout_ms:25000,
  response_cap_bytes:65536,no_automatic_retries:true,stop_on_quality_or_accounting_failure:true,
  time:{mode:'immediate-manual-only',from_utc:'2026-10-25T19:58:14.000Z',until_utc:'2026-10-26T00:00:00.000Z',closing_margin_ms:85000},
  tariff:{verified_at:'2026-10-25T19:58:14.000Z',maximum_age_ms:86400000,source_url:'https://api-docs.deepseek.com/quick_start/pricing/',
   model_version:'DeepSeek-V4.1-Flash-1017',input_peak:0.3,cache_hit_peak:0.006,output_peak:1.2,
   input_off_peak:0.15,cache_hit_off_peak:0.003,output_off_peak:0.6,off_peak_scope:'Sunday 25 October 2026 only',
   balance_tolerance_microusd:10},
  approval_reference:R4_REFERENCE,old_approvals_apply:false,canonical_admission:false,
  billing_scope:'Local estimated expenditure only; shared account activity and provider invoicing are not controlled locally'};
}
export function validateProfile(value:unknown):void {
 if(canonical(value)!==canonical(executionProfile()))throw new Error('Frozen R4 execution profile changed; require separate versioned review');
}
export function timeGate(profile:Record<string,any>,now:Date,approvedAt?:string):string|null {
 const n=now.getTime(),age=n-Date.parse(profile.tariff.verified_at);
 if(!Number.isFinite(n)||age<0||age>profile.tariff.maximum_age_ms)return 'tariff_expired_or_clock_invalid';
 if(n<Date.parse(profile.created_at)||approvedAt&&n<Date.parse(approvedAt)||n<Date.parse(profile.time.from_utc)||
  n+profile.time.closing_margin_ms>=Date.parse(profile.time.until_utc))return 'outside_approved_manual_window';
 return null;
}
export interface PriorBudget {day:string;daily_microusd:number;lifetime_microusd:number;ambiguous:boolean;protected_sha256:string;snapshot_sha256:string}
export function readPriorBudget(root:string,now:Date):PriorBudget {
 const protection=protectedState(root);if(protection.aggregate_sha256!==HISTORICAL_HASH)throw new Error('Historical pilot/R2 preservation proof changed');
 const known=['catalogue.sqlite','entity-r2-one-request.sqlite','entity-r4-utility.sqlite'];
 if(readdirSync(join(root,'state')).some(n=>n.endsWith('.sqlite')&&!known.includes(n)))throw new Error('Unknown local ledger requires budget review');
 const db=new DatabaseSync(join(root,'state/catalogue.sqlite'),{readOnly:true});
 try{
  const ai=db.prepare('SELECT request_id,state,day,attempt_count,started_ms,reserved_microusd,charged_microusd,billing_uncertain FROM ai_requests WHERE attempt_count>0 ORDER BY request_id').all() as any[];
  const campaigns=db.prepare('SELECT r.request_id,r.state,r.reserved_microusd,r.charged_microusd,r.uncertain,m.provider,t.started_at FROM p1_campaign_requests r LEFT JOIN p1_campaign_request_modes m USING(request_id) LEFT JOIN p1_campaign_attempt_times t USING(request_id) ORDER BY r.request_id').all() as any[];
  const active=db.prepare("SELECT campaign_id FROM p1_campaigns WHERE state='active' AND approval_json IS NOT NULL ORDER BY campaign_id").all();
  const day=now.toISOString().slice(0,10);let daily=0,lifetime=0,ambiguous=active.length>0;
  for(const row of ai){
   const charge=integer(row.charged_microusd),reserved=integer(row.reserved_microusd),pending=row.billing_uncertain||row.state==='model_in_progress';
   ambiguous||=!!pending;const amount=pending?Math.max(charge,reserved):charge;lifetime+=amount;if(row.day===day)daily+=amount;
  }
  for(const row of campaigns){
   if(row.provider==='mock')continue;
   if(row.provider!=='live'||!Number.isFinite(Date.parse(row.started_at)))throw new Error('Unclassified paid ledger row or missing request time');
   const charge=integer(row.charged_microusd),reserved=integer(row.reserved_microusd),pending=row.uncertain||row.state==='in_flight';
   ambiguous||=!!pending;const amount=pending?Math.max(charge,reserved):charge;lifetime+=amount;if(row.started_at.slice(0,10)===day)daily+=amount;
  }
  // R2 is independently verified terminal by protectedState; retain its charge.
  lifetime+=548;if(day==='2026-10-25')daily+=548;
  return {day,daily_microusd:daily,lifetime_microusd:lifetime,ambiguous,protected_sha256:protection.aggregate_sha256,
   snapshot_sha256:sha256(canonical({ai,campaigns,active,protection}))};
 }finally{db.close();}
}
export function experimentReview():Record<string,any>{
 const proposal=frozenExperiment(),cases=evaluationCases(),old=baselineReport(cases,false),next=baselineReport(cases,true);
 if(cases.length!==20||old.resolved_positive_cases!==6||next.resolved_positive_cases!==9||next.positive_target_cases!==14||next.omissions!==5||next.appropriate_unresolved_cases!==6)throw new Error('Deterministic baseline changed');
 return {schema:'trace-entity-r4-independent-review-v1',manifest_sha256:R3_HASH,corpus_sha256:corpusHash(),cases:20,
  incumbent:old,structural:next,selected:cases.filter(c=>c.live).map(c=>({case_id:c.id,baseline:deterministicBaseline(c),
   potential_additional_interpretation:c.question,review_note:c.note,source:proposal.jobs.find((j:any)=>j.case_id===c.id).source,
   input_sha256:sha256(canonical(c.input)),request_sha256:sha256(canonical(utilityRequest(c))),expected_answers_excluded:true})),
  canonical_admission:false,actual_model_utility:'not_yet_measured'};
}
