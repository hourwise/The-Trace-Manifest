import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {clock,memory} from './helpers.ts';
import {canonical,sha256} from '../core.ts';
import type {Document} from '../core.ts';
import {extract} from '../extract.ts';
import {MockProvider,requestBody} from '../model.ts';
import type {MapInput} from '../model.ts';
import {ingestDocuments} from '../p1/catalogue.ts';
import {activateCampaign,createCampaign,enqueue,runCampaign} from '../p1/campaign.ts';
import type {CampaignConfig,HistoricalProvider} from '../p1/campaign.ts';
import {HistoricalDeepSeek} from '../p1/historical-provider.ts';
import {prepareQualityPilot,qualityPilotReport,QUALITY_JOBS,QUALITY_PILOT_ID,QUALITY_SOURCE_CAMPAIGN} from '../p1/quality-pilot.ts';
import {campaignWindowAllowed,recordManualWindowAmendment,MANUAL_AMENDMENT} from '../p1/pilot-window.ts';

function setup(now=clock()){
 const s=memory(),config:CampaignConfig=JSON.parse(readFileSync(new URL('../p1/campaign-pilot.json',import.meta.url),'utf8'));
 createCampaign(s,config,now);
 const docs:Document[]=JSON.parse(readFileSync(new URL('../fixtures/p1-historical.json',import.meta.url),'utf8')).documents;
 ingestDocuments(s,docs);
 const doc=docs.find(d=>d.path==='release/127680127')!,content=JSON.parse(doc.body);
 for(const bullet of extract(doc).unmatched.slice(0,10))enqueue(s,QUALITY_SOURCE_CAMPAIGN,{source:{kind:'github',repo:'huggingface/transformers'},source_revision:doc.revision,source_hash:doc.normalized_content_hash,body:content.body,bullet,aliases:['huggingface/transformers','transformers']});
 prepareQualityPilot(s,now);return s;
}
function approved(s:ReturnType<typeof setup>,now=clock()){activateCampaign(s,QUALITY_PILOT_ID,{operator_confirmed:true,reference:'offline-mock-test-only',approved_microusd:50000},now);}
function mock():HistoricalProvider&{calls:number;preflights:number}{
 const p={kind:'mock' as const,calls:0,preflights:0,preflight:async()=>{p.preflights++;},postflight:async()=>{},complete:async(body:Parameters<HistoricalProvider['complete']>[0],signal:AbortSignal)=>{p.calls++;return new MockProvider().complete(body,signal);}};return p;
}
test('USD 0.05 pilot moves exactly three existing jobs, freezes proof, keeps seven held and remains proposed',async()=>{
 const s=setup(),report=qualityPilotReport(s);assert.equal(report.ceiling_usd,0.05);assert.equal(report.explicitly_approved,false);
 assert.deepEqual(s.all('SELECT job_id FROM p1_queue WHERE campaign_id=? ORDER BY job_id',QUALITY_PILOT_ID).map(r=>r.job_id),[...QUALITY_JOBS]);
 assert.equal(s.get('SELECT count(*) n FROM p1_queue WHERE campaign_id=?',QUALITY_SOURCE_CAMPAIGN).n,7);
 assert.equal(s.get('SELECT count(*) n FROM p1_queue').n,10);
 const digest=report.manifest_sha256;assert.equal(prepareQualityPilot(s,clock()).manifest_sha256,digest);
 const p=mock();assert.equal((await runCampaign(s,QUALITY_PILOT_ID,p,clock)).requests,0);assert.equal(p.preflights,0);s.close();
});
test('pilot dispatch is capped at three lifetime attempts and replay never resends',async()=>{
 const s=setup();approved(s);const p=mock();assert.equal((await runCampaign(s,QUALITY_PILOT_ID,p,clock)).requests,3);
 assert.equal((await runCampaign(s,QUALITY_PILOT_ID,p,clock)).state,'sample_complete');assert.equal(p.calls,3);assert.equal(p.preflights,1);
 const report=qualityPilotReport(s);assert.equal(report.paid_requests,3);assert.ok((report.requests as any[]).every(r=>r.schema_and_span_valid&&r.attempt_count===1&&typeof r.calculated_token_cost_usd==='number'&&r.calculated_token_cost_usd<=r.ledger_microusd/1e6));s.close();
});
test('pilot refuses any additional queue job or changed frozen input before credentials/preflight',async()=>{
 const s=setup();approved(s);const p=mock(),job=s.get('SELECT * FROM p1_queue WHERE campaign_id=? LIMIT 1',QUALITY_SOURCE_CAMPAIGN);
 s.run('UPDATE p1_queue SET campaign_id=? WHERE job_id=?',QUALITY_PILOT_ID,job.job_id);
 await assert.rejects(()=>runCampaign(s,QUALITY_PILOT_ID,p,clock),/fixed selection/);assert.equal(p.preflights,0);
 s.run('UPDATE p1_queue SET campaign_id=? WHERE job_id=?',QUALITY_SOURCE_CAMPAIGN,job.job_id);
 const row=s.get('SELECT * FROM p1_queue WHERE campaign_id=? LIMIT 1',QUALITY_PILOT_ID),input=JSON.parse(row.input_json);input.aliases=[];
 s.run('UPDATE p1_queue SET input_json=? WHERE job_id=?',canonical(input),row.job_id);
 await assert.rejects(()=>runCampaign(s,QUALITY_PILOT_ID,p,clock),/frozen manifest/);assert.equal(p.calls,0);s.close();
});
test('pilot approval must match the separate USD ceiling and unknown charges cannot be released by reactivation',async()=>{
 const s=setup();assert.throws(()=>activateCampaign(s,QUALITY_PILOT_ID,{operator_confirmed:true,reference:'wrong allocation',approved_microusd:2400000},clock()));approved(s);
 const p=mock();p.complete=async()=>{p.calls++;throw new Error('uncertain timeout');};
 await runCampaign(s,QUALITY_PILOT_ID,p,clock);assert.equal(qualityPilotReport(s).ledger_used_usd,0.006);
 approved(s);await runCampaign(s,QUALITY_PILOT_ID,p,clock);approved(s);await runCampaign(s,QUALITY_PILOT_ID,p,clock);approved(s);
 assert.equal((await runCampaign(s,QUALITY_PILOT_ID,p,clock)).state,'sample_complete');assert.equal(p.calls,3);assert.equal(qualityPilotReport(s).ledger_used_usd,0.018);s.close();
});
test('read-only provider inspection performs two GETs, never POSTs, discards key and rejects invalid provider clocks',async()=>{
 let keys=0;const methods:string[]=[],p=new HistoricalDeepSeek(async()=>{keys++;return 'synthetic-test-only';},async(url,options)=>{
  methods.push(options!.method!);assert.equal(options?.redirect,'error');
  return String(url).endsWith('/models')?Response.json({data:[{id:'deepseek-flash'}]},{headers:{date:clock().toUTCString()}}):Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:'0.10'}]});
 },clock);
 const result=await p.inspectReadOnly();assert.equal(result.inference_requests,0);assert.equal(result.balance_usd,0.1);assert.deepEqual(methods,['GET','GET']);assert.equal(keys,1);
 const input:MapInput=JSON.parse(setupInput());await assert.rejects(()=>p.complete(requestBody(input),new AbortController().signal),/preflight/);assert.equal(methods.length,2);
 const bad=new HistoricalDeepSeek(async()=> 'synthetic-test-only',async()=>Response.json({data:[{id:'deepseek-flash'}]},{headers:{date:'not-a-date'}}),clock);
 await assert.rejects(()=>bad.inspectReadOnly(),/clock/);
});
function setupInput():string{const s=setup(),row=s.get('SELECT input_json FROM p1_queue WHERE campaign_id=? LIMIT 1',QUALITY_PILOT_ID);s.close();return row.input_json;}
test('pilot request shape is non-thinking, bounded JSON, exact-source-span only and one-attempt',()=>{
 const input:MapInput=JSON.parse(setupInput()),request=requestBody(input);
 assert.equal(request.thinking.type,'disabled');assert.equal(request.max_tokens,2000);assert.equal(request.stream,false);assert.equal(request.response_format.type,'json_object');assert.ok(!('tools' in request));
 const manifestInputHash=sha256(canonical(input));assert.match(manifestInputHash,/^[a-f0-9]{64}$/);
 const credential=readFileSync(new URL('../p1/credential.ps1',import.meta.url),'utf8');
 assert.ok(credential.includes('SetAccessRuleProtection($true,$false)'));assert.ok(credential.includes('ReparsePoint'));assert.ok(credential.includes('Read-Host'));assert.ok(!credential.includes('DEEPSEEK_API_KEY='));
});
test('time-only Sunday amendment preserves original approval/config, is append-only and never changes default windows',()=>{
 const now=new Date('2026-10-25T17:00:00Z'),s=setup(now);approved(s,now);const before=s.get('SELECT config_json,approval_json FROM p1_campaigns WHERE campaign_id=?',QUALITY_PILOT_ID);
 const amendment=recordManualWindowAmendment(s,'OWNER-TRACE-20261025-DS-USD005-3CALL',now);
 assert.equal(amendment.financial_changes,false);assert.equal(amendment.original_approval_json,before.approval_json);
 assert.deepEqual(s.get('SELECT config_json,approval_json FROM p1_campaigns WHERE campaign_id=?',QUALITY_PILOT_ID),before);
 assert.equal(campaignWindowAllowed(s,QUALITY_PILOT_ID,now),false);assert.equal(campaignWindowAllowed(s,QUALITY_PILOT_ID,now,MANUAL_AMENDMENT),true);
 assert.equal(campaignWindowAllowed(s,QUALITY_PILOT_ID,new Date('2026-10-25T16:59:59Z'),MANUAL_AMENDMENT),false);
 assert.equal(campaignWindowAllowed(s,QUALITY_PILOT_ID,new Date('2026-10-25T23:59:00Z'),MANUAL_AMENDMENT),false);
 for(const time of ['2026-10-26T00:00:00Z','2026-11-01T17:00:00Z'])assert.equal(campaignWindowAllowed(s,QUALITY_PILOT_ID,new Date(time),MANUAL_AMENDMENT),false);
 assert.throws(()=>campaignWindowAllowed(s,QUALITY_SOURCE_CAMPAIGN,now,MANUAL_AMENDMENT),/another campaign/);
 assert.throws(()=>s.run('UPDATE p1_campaign_window_amendments SET amendment_sha256=?','0'.repeat(64)),/append-only/);
 assert.throws(()=>s.run('DELETE FROM p1_campaign_window_amendments'),/append-only/);
 assert.equal(s.get('SELECT count(*) n FROM p1_campaign_requests').n,0);s.close();
});
test('amended manual pilot passes the real window gate with mock HTTP only, keeps clock checks and three lifetime attempts',async()=>{
 const now=()=>new Date('2026-10-25T17:00:00Z'),s=setup(now());approved(s,now());const base=mock(),p:HistoricalProvider={...base,kind:'live'};
 assert.equal((await runCampaign(s,QUALITY_PILOT_ID,p,now)).state,'outside_utc_window');assert.equal(base.preflights,0);
 recordManualWindowAmendment(s,'OWNER-TRACE-20261025-DS-USD005-3CALL',now());
 const result=await runCampaign(s,QUALITY_PILOT_ID,p,now,{manualWindowAmendment:MANUAL_AMENDMENT});assert.equal(result.requests,3);assert.equal(base.calls,3);
 assert.equal(s.get('SELECT count(*) n FROM p1_campaign_request_windows WHERE amendment_id=?',MANUAL_AMENDMENT).n,3);
 assert.equal((await runCampaign(s,QUALITY_PILOT_ID,p,now,{manualWindowAmendment:MANUAL_AMENDMENT})).state,'sample_complete');assert.equal(base.calls,3);
 assert.ok((qualityPilotReport(s).requests as any[]).every(r=>r.manual_window_amendment===MANUAL_AMENDMENT&&typeof r.calculated_token_cost_usd==='number'));
 assert.throws(()=>s.run('DELETE FROM p1_campaign_request_windows'),/append-only/);s.close();
});
test('amendment cannot be recorded without matching owner authority and existing financial approval',()=>{
 const now=new Date('2026-10-25T17:00:00Z'),s=setup(now);
 assert.throws(()=>recordManualWindowAmendment(s,'OWNER-TRACE-20261025-DS-USD005-3CALL',now),/approved/);approved(s,now);
 assert.throws(()=>recordManualWindowAmendment(s,'wrong-reference',now),/explicit owner/);
 assert.throws(()=>recordManualWindowAmendment(s,'OWNER-TRACE-20261025-DS-USD005-3CALL',new Date('2026-10-26T17:00:00Z')),/Sunday/);s.close();
});
