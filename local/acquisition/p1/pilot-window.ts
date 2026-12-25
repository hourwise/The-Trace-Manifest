import {canonical,sha256} from '../core.ts';
import {inWindow,POLICY} from '../model.ts';
import {Store} from '../store.ts';

export const MANUAL_PILOT='trace-deepseek-quality-usd005-001';
export const MANUAL_AMENDMENT='OWNER-TRACE-20261025-DS-USD005-3CALL-TIME-ONLY';
const OWNER_APPROVAL='OWNER-TRACE-20261025-DS-USD005-3CALL';
interface WindowAmendment {
 schema:'trace-pilot-window-amendment-v1';amendment_id:string;campaign_id:string;
 owner_approval_reference:string;original_approval_json:string;original_approval_sha256:string;original_config_sha256:string;
 recorded_at:string;from_utc:'2026-10-25T00:00:00.000Z';until_utc:'2026-10-26T00:00:00.000Z';
 scope:'manual-current-three-job-pilot-only';financial_changes:false;
 pricing_source:'https://api-docs.deepseek.com/quick_start/pricing/';pricing_verified_at:string;
}
export function recordManualWindowAmendment(store:Store,reference:string,now:Date):WindowAmendment {
 if(reference!==OWNER_APPROVAL||now.toISOString().slice(0,10)!=='2026-10-25'||now.getUTCDay()!==0)throw new Error('Time-only amendment is limited to the explicit owner approval and Sunday 25 October 2026');
 const campaign=store.get('SELECT * FROM p1_campaigns WHERE campaign_id=?',MANUAL_PILOT);
 const config=campaign?JSON.parse(campaign.config_json):null,approval=campaign?.approval_json?JSON.parse(campaign.approval_json):null;
 if(campaign?.state!=='active'||!config?.pilot||config.pilot.max_total_requests!==3||config.ceiling_microusd!==50000||config.model!=='deepseek-flash'||approval?.operator_confirmed!==true||approval.approved_microusd!==50000)throw new Error('Existing approved, active USD0.05 three-job pilot required');
 if(now.getTime()<Date.parse(campaign.created_at)||now.getTime()<Date.parse(config.tariff.verified_at))throw new Error('Clock precedes the existing campaign or reviewed tariff');
 const existing=store.get('SELECT amendment_json,amendment_sha256 FROM p1_campaign_window_amendments WHERE amendment_id=?',MANUAL_AMENDMENT);
 if(existing){if(sha256(existing.amendment_json)!==existing.amendment_sha256)throw new Error('Corrupt amendment');return JSON.parse(existing.amendment_json);}
 const amendment:WindowAmendment={schema:'trace-pilot-window-amendment-v1',amendment_id:MANUAL_AMENDMENT,campaign_id:MANUAL_PILOT,owner_approval_reference:reference,
  original_approval_json:campaign.approval_json,original_approval_sha256:sha256(campaign.approval_json),original_config_sha256:sha256(campaign.config_json),
  recorded_at:now.toISOString(),from_utc:'2026-10-25T00:00:00.000Z',until_utc:'2026-10-26T00:00:00.000Z',scope:'manual-current-three-job-pilot-only',financial_changes:false,
  pricing_source:'https://api-docs.deepseek.com/quick_start/pricing/',pricing_verified_at:now.toISOString()};
 const json=canonical(amendment);store.run('INSERT INTO p1_campaign_window_amendments VALUES(?,?,?,?)',MANUAL_AMENDMENT,MANUAL_PILOT,json,sha256(json));return amendment;
}
export function campaignWindowAllowed(store:Store,campaignId:string,now:Date,manualAmendment?:string):boolean {
 if(!manualAmendment)return inWindow(now);
 if(campaignId!==MANUAL_PILOT||manualAmendment!==MANUAL_AMENDMENT)throw new Error('Manual amendment cannot change another campaign or nightly policy');
 const row=store.get('SELECT * FROM p1_campaign_window_amendments WHERE amendment_id=? AND campaign_id=?',manualAmendment,campaignId);
 if(!row||sha256(row.amendment_json)!==row.amendment_sha256)throw new Error('Missing/corrupt manual amendment');
 const amendment:WindowAmendment=JSON.parse(row.amendment_json),campaign=store.get('SELECT config_json,approval_json FROM p1_campaigns WHERE campaign_id=?',campaignId);
 if(amendment.schema!=='trace-pilot-window-amendment-v1'||amendment.scope!=='manual-current-three-job-pilot-only'||amendment.financial_changes!==false||amendment.owner_approval_reference!==OWNER_APPROVAL||
    amendment.from_utc!=='2026-10-25T00:00:00.000Z'||amendment.until_utc!=='2026-10-26T00:00:00.000Z'||
    amendment.original_config_sha256!==sha256(campaign.config_json)||amendment.original_approval_sha256!==sha256(campaign.approval_json)||amendment.original_approval_json!==campaign.approval_json)throw new Error('Amendment scope or original approval/configuration mismatch');
 const time=now.getTime();return Number.isFinite(time)&&now.getUTCDay()===0&&time>=Date.parse(amendment.recorded_at)&&time>=Date.parse(amendment.from_utc)&&time+POLICY.timeoutMs+60000<Date.parse(amendment.until_utc);
}
