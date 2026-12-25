import {canonical,sha256} from '../core.ts';
import {protectedState} from './entity-r3-review.ts';
import {R4Ledger} from './entity-r4-ledger.ts';
import {replayR4} from './entity-r4.ts';
import {executionProfile,frozenExperiment,R3_HASH} from './entity-r4-profile.ts';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';

export const EXPECTED_R4_STATE='41100a2e3222038c0a44892b02ac107e12af8a4b8e89da7331423c71742a36be';
export const EXPECTED_APPROVAL='fd8a71a5709bb345837781875e50523654f698a8fe5f9485efef62bfdb1f81e7';
export const RESPONSE_HASH='66b35b538d085feafe1b3831d5bb805515b59f3fd89e250ee9b4d5d6561b387d';
export function inspectHistoricalAccounting(root:string):Record<string,any>{
 const original=protectedState(root),ledger=new R4Ledger(join(root,'state/entity-r4-utility.sqlite'),true);
 try{
  const tables=['meta','approval','jobs','attempts','responses','evaluations','events','lease'];
  const logical=sha256(canonical(Object.fromEntries(tables.map(t=>[t,ledger.all(`SELECT * FROM ${t} ORDER BY 1`)]))));
  if(logical!==EXPECTED_R4_STATE||original.aggregate_sha256!=='e4f6bebde01561b1e59f6c313beb2f36333560570c896bc11de86ebb470b5652')throw new Error('Protected historical state differs');
  const report=replayR4(ledger),approval=ledger.get('SELECT * FROM approval'),events=ledger.all('SELECT * FROM events ORDER BY seq');
  if(approval.sha256!==EXPECTED_APPROVAL||report.attempts_consumed!==1||report.http_paid_dispatches!==1||report.ledger_microusd!==8000||report.per_case[0].response_sha256!==RESPONSE_HASH||!report.per_case[0].analysis.quality_pass)throw new Error('Historical response/financial evidence mismatch');
  const timeline=events.map(row=>{const e=JSON.parse(row.json);return {at:e.at,event:e.event,case_id:e.case_id??null,route:e.route??null,audit_record_sha256:row.sha256};});
  return {schema:'trace-r4-r1-accounting-investigation-v1.1',revises_preliminary_failure_boundary:true,r4_logical_state_sha256:logical,original_protected_sha256:original.aggregate_sha256,
   approval_sha256:approval.sha256,manifest_sha256:R3_HASH,execution_sha256:ledger.frozen().hash,response_sha256:RESPONSE_HASH,
   established_root_cause:'UNKNOWN',established_failure_boundary:'postflight evidence acquisition, validation, reconciliation or proof persistence',
   established_defect:'Catch-all failure logging lost the failing stage and evidence class; raw before/after balance and postflight completion are unavailable.',
   not_established:['Successful postflight HTTP response','Actual USD decimal precision','Balance movement or model debit','Transport failure, HTTP error, clock/schema failure, delay or concurrent spending as the specific cause','Whether provider reconciliation succeeded but storing its proof failed inside the same catch-all'],
   original_comparison:{tolerance_microusd:10,parsed_balances:'JavaScript Number; displayed precision discarded',assumptions:['Sufficient decimal precision','Prompt account updates','No unrelated account movement']},
   original_limits:{campaign_ceiling_microusd:50000,reservation_microusd:8000,lifetime_attempts:6,consumed:1,unattempted:5},timeline,
   successful_mapping:{case_id:'audio-component-owner',subject:'eval:moss',relation:'supports_capability',object:'eval:transcription',
    exact_source_span:[4799,5325],source:report.per_case[0].source,source_claim_unverified:true,canonical_admission:false},
   observed_usage:report.per_case[0].analysis.usage,token_estimate_usd:report.per_case[0].analysis.calculated_provider_cost_usd,
   ledger_reservation_microusd:8000,provider_invoice_verified:false,
   remaining_cases:report.per_case.filter((c:any)=>c.state==='unattempted').map((c:any)=>({case_id:c.case_id,request_sha256:c.request_sha256,source:c.source})),
   diagnostic_module_changes_frozen_executor:false,provider_requests:0,credential_access:false};
 }finally{ledger.close();}
}
export function continuationProposal(proof:Record<string,any>):Record<string,any>{
 if(proof.r4_logical_state_sha256!==EXPECTED_R4_STATE||proof.response_sha256!==RESPONSE_HASH||proof.approval_sha256!==EXPECTED_APPROVAL||proof.established_root_cause!=='UNKNOWN')throw new Error('Parent campaign review required');
 const original=frozenExperiment(),remaining=original.jobs.slice(1);
 if(canonical(proof.remaining_cases.map((j:any)=>({case_id:j.case_id,request_sha256:j.request_sha256})))!==canonical(remaining.map((j:any)=>({case_id:j.case_id,request_sha256:j.request_sha256}))))throw new Error('Frozen remaining requests changed');
 const implementation=sha256(canonical(['entity-r4-r1.ts','entity-r4-r1-cli.ts','entity-r4-r1-launch.ps1','postflight-r1.ts','postflight-journal-r1.ts'].map(path=>({path,sha256:sha256(readFileSync(new URL(path,import.meta.url)))}))));
 return {schema:'trace-r4-r1-continuation-proposal-v1',parent_campaign_id:'trace-entity-r4-utility-001',experiment_proposal_id:original.campaign_id,accounting_implementation_sha256:implementation,
  parent_manifest_sha256:R3_HASH,parent_execution_sha256:proof.execution_sha256,parent_state_sha256:EXPECTED_R4_STATE,parent_approval_sha256:EXPECTED_APPROVAL,
  already_consumed_case_id:'audio-component-owner',already_consumed_response_sha256:RESPONSE_HASH,maximum_parent_lifetime_attempts:6,already_consumed_attempts:1,
  maximum_additional_attempts:5,per_case_lifetime_attempts:1,excluded_consumed_request_sha256:original.jobs[0].request_sha256,
  model:'deepseek-flash',thinking:'disabled',concurrency:1,automatic_retries:false,request_token_limits:{input:12000,output:2000},
  original_campaign_ceiling_microusd:50000,existing_uncertain_liability_microusd:8000,maximum_additional_reserved_microusd:40000,
  maximum_combined_campaign_reservations_microusd:48000,per_request_reservation_microusd:8000,original_and_r2_charge_microusd:689,
  combined_known_local_charges_and_maximum_reservations_microusd:48689,preserved_daily_ceiling_microusd:50000,preserved_lifetime_ceiling_microusd:250000,
  jobs:remaining.map((j:any)=>({case_id:j.case_id,request_sha256:j.request_sha256,input_sha256:j.input_sha256,source:j.source,maximum_attempts:1,reservation_microusd:8000})),
  state:'proposal_only_not_authorised',activation_enabled:false,approval:null,old_approval_allows_resume:false,
  execution_window:{from_utc:null,until_utc:null,mode:'owner-reviewed-finite-immediate-manual-window-required',old_window:executionProfile().time},
  required_reviews:['Separate owner authorisation after the stop condition, bound to exact five requests and continuation implementation',
   'New finite manual UTC window and current model/tariff review; no automatic overnight restriction or rollover',
   'Keep original uncertain US$0.008 fully reserved and immutable; explicitly acknowledge unresolved historical accounting',
   'Use a reviewed forward-only executor with aggregate old/new attempt and liability accounting; current R4 remains halted',
   'Acquire/validate fresh baseline and postflight evidence with adequate precision, date and consistent usage; halt on insufficient/conflicting evidence',
   'Recheck all local budgets and other consumers before every reservation; no campaign/approval reuse or hidden top-up'],
  remaining_implementation_gate:'The diagnostic component is implemented; a reviewed continuation executor/approval adapter is not activated or supplied by these offline commands.',
  canonical_admission:false,paid_calls_this_mission:0,credential_access_this_mission:false};
}
