import {canonical,sha256,validateDocument} from '../core.ts';
import {MODEL,requestBody,validateMapping,inWindow} from '../model.ts';
import type {MapInput} from '../model.ts';
import {Store} from '../store.ts';
import {createCampaign,replayCampaign} from './campaign.ts';
import type {CampaignConfig} from './campaign.ts';
import {campaignWindowAllowed} from './pilot-window.ts';

export const QUALITY_PILOT_ID='trace-deepseek-quality-usd005-001';
export const QUALITY_SOURCE_CAMPAIGN='trace-history-pilot-001';
export const QUALITY_JOBS=[
 '0bb3a507df8d05b15065b89390b85cfaca8f492213afce0e55bb52819bfa2b49',
 '266332c742b4341f5187383dec2dd6c3986acc6c5ce020f64b38df4abf4aa65c',
 '32b62b487a884a2438fafd4a74591af90e1c15060d6ca51740efa9812c43ce4f',
] as const;

export function prepareQualityPilot(store:Store,now:Date):Record<string,unknown> {
 const prior=store.get('SELECT config_json FROM p1_campaigns WHERE campaign_id=?',QUALITY_PILOT_ID);
 const config:CampaignConfig=prior?JSON.parse(prior.config_json):{
  campaign_id:QUALITY_PILOT_ID,group_id:'historical-bootstrap-v1',model:MODEL,
  // Legacy GBP fields remain a conservative outer guard; the separate pilot
  // approval is exactly USD 0.05, not an FX-derived or broader allocation.
  limit_gbp:0.05,usd_per_gbp:1.2,ceiling_microusd:50000,group_ceiling_microusd:6000000,
  tariff:{verified_at:now.toISOString(),source_url:'https://api-docs.deepseek.com/quick_start/pricing/',input_peak:0.3,output_peak:1.2,cache_hit_peak:0.006},
  max_request_microusd:6000,max_input_tokens:12000,max_output_tokens:2000,concurrency:1,max_sample:3,
  pilot:{source_campaign_id:QUALITY_SOURCE_CAMPAIGN,selected_job_ids:[...QUALITY_JOBS],max_total_requests:3,currency:'USD'},
 };
 const selection=QUALITY_JOBS.map(id=>{
  const row=store.get('SELECT * FROM p1_queue WHERE job_id=?',id);
  if(!row||![QUALITY_SOURCE_CAMPAIGN,QUALITY_PILOT_ID].includes(row.campaign_id)||row.state!=='pending'||row.request_id)throw new Error('Pilot selection must be three existing, unattempted public jobs');
  const input:MapInput=JSON.parse(row.input_json);requestBody(input);
  const proof=store.all('SELECT document_json FROM documents').map(r=>JSON.parse(r.document_json)).find(d=>d.source_id===`${input.source.kind}:${input.source.repo}`&&d.revision===input.source_revision&&d.normalized_content_hash===input.source_hash&&JSON.parse(d.body).body===input.body);
  if(!proof)throw new Error('Pilot input does not reproduce from a stored source snapshot');
  validateDocument(proof);
  return {job_id:id,source_campaign_id:QUALITY_SOURCE_CAMPAIGN,source_url:proof.source_url,source_revision:input.source_revision,source_hash:input.source_hash,bullet:input.bullet,input_sha256:sha256(row.input_json),request_sha256:sha256(canonical(requestBody(input)))};
 });
 store.transaction(()=>{
  createCampaign(store,config,now);
  for(const item of selection)store.run('UPDATE p1_queue SET campaign_id=? WHERE job_id=? AND state=\'pending\' AND request_id IS NULL',QUALITY_PILOT_ID,item.job_id);
  const manifest=canonical({schema:'trace-three-job-quality-pilot-v1',campaign_id:QUALITY_PILOT_ID,ceiling_microusd:50000,max_total_requests:3,selection});
  const existing=store.setting(`quality-pilot:${QUALITY_PILOT_ID}:manifest`);
  if(existing&&existing!==manifest)throw new Error('Pilot selection manifest is immutable');
  store.set(`quality-pilot:${QUALITY_PILOT_ID}:manifest`,manifest);
 });
 return qualityPilotReport(store);
}

export function qualityPilotReport(store:Store):Record<string,unknown> {
 const campaign=store.get('SELECT * FROM p1_campaigns WHERE campaign_id=?',QUALITY_PILOT_ID);
 if(!campaign)return {campaign_id:QUALITY_PILOT_ID,state:'not_prepared',paid_requests:0};
 const manifest=store.setting(`quality-pilot:${QUALITY_PILOT_ID}:manifest`);
 const requests=store.all(`SELECT r.*,t.started_at,m.duration_ms,m.input_tokens,m.output_tokens,m.valid_mapping
  FROM p1_campaign_requests r LEFT JOIN p1_campaign_attempt_times t USING(request_id)
  LEFT JOIN p1_campaign_metrics m USING(request_id) WHERE r.campaign_id=? ORDER BY t.started_at,r.request_id`,QUALITY_PILOT_ID).map(row=>{
   const input:MapInput=JSON.parse(store.get('SELECT input_json FROM p1_queue WHERE job_id=?',row.job_id).input_json);
   let mapping:unknown=null;try{mapping=replayCampaign(store,row.request_id);}catch{}
   const response=row.response_json?JSON.parse(row.response_json):null;
   const hit=response?.usage?.prompt_cache_hit_tokens??0;
   const window=store.get('SELECT amendment_id FROM p1_campaign_request_windows WHERE request_id=?',row.request_id);
   const offPeakKnown=!!row.started_at&&(window?campaignWindowAllowed(store,QUALITY_PILOT_ID,new Date(row.started_at),window.amendment_id):inWindow(new Date(row.started_at)));
   const calculatedCost=!row.uncertain&&row.input_tokens!==null&&row.output_tokens!==null&&offPeakKnown?
    Number((((row.input_tokens-hit)*0.15+hit*0.003+row.output_tokens*0.6)/1e6).toFixed(9)):null;
   return {request_id:row.request_id,job_id:row.job_id,state:row.state,attempt_count:row.attempt_count,started_at:row.started_at??null,
    ledger_microusd:row.charged_microusd,reserved_microusd:row.reserved_microusd,uncertain:!!row.uncertain,
    input_tokens:row.input_tokens??null,output_tokens:row.output_tokens??null,cache_hit_tokens:response?.usage?.prompt_cache_hit_tokens??null,
    duration_ms:row.duration_ms??null,schema_and_span_valid:!!mapping&&validateMapping(mapping,input).valid,mapping,source_bullet:input.bullet,error:row.error,
    manual_window_amendment:window?.amendment_id??null,
    calculated_token_cost_usd:calculatedCost,calculated_cost_basis:calculatedCost===null?'unknown':'Reviewed off-peak rates; validated original window or Sunday-only manual amendment; provider invoice not independently reconciled',
    human_quality_review:'required',factual_accuracy:'not_established_by_schema_validation'};
  });
 return {campaign_id:QUALITY_PILOT_ID,state:campaign.state,explicitly_approved:campaign.approval_json!==null,
  ceiling_usd:campaign.approved_microusd/1e6,manifest:manifest?JSON.parse(manifest):null,manifest_sha256:manifest?sha256(manifest):null,
  paid_requests:requests.length,maximum_total_requests:3,maximum_initial_reservation_usd:0.018,
  ledger_used_usd:requests.reduce((sum,r)=>sum+r.ledger_microusd,0)/1e6,requests,
  cost_basis:'Conservative peak-rate token estimates in local ledger; final provider billing is not independently established. Shared account balance changes are not per-request billing proof.',
  classification_scope:'Existing release-change labels only; no model-purpose or factual-claim expansion',return_mode:'deterministic'};
}
