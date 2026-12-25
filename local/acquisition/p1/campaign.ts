import {canonical,integer,sha256} from '../core.ts';
import {MODEL,POLICY,requestBody,validateMapping,inWindow,ProviderHTTPError} from '../model.ts';
import type {MapInput,ModelRequest} from '../model.ts';
import {Store} from '../store.ts';
import {initialize} from './catalogue.ts';
import {campaignWindowAllowed} from './pilot-window.ts';

export interface CampaignConfig {
 campaign_id:string;group_id:'historical-bootstrap-v1';model:'deepseek-flash';limit_gbp:number;usd_per_gbp:number;
 ceiling_microusd:number;group_ceiling_microusd:number;tariff:{verified_at:string;source_url:string;input_peak:number;output_peak:number;cache_hit_peak:number};
 max_request_microusd:number;max_input_tokens:number;max_output_tokens:number;concurrency:1;max_sample:number;
 pilot?:{source_campaign_id:string;selected_job_ids:string[];max_total_requests:3;currency:'USD'};
}
export function validateCampaign(c:CampaignConfig,now:Date):void {
  if(!/^[A-Za-z0-9-]{3,80}$/.test(c.campaign_id)||c.group_id!=='historical-bootstrap-v1'||c.model!==MODEL||c.limit_gbp<=0||c.limit_gbp>5||c.usd_per_gbp<=0||c.usd_per_gbp>2)throw new Error('Invalid campaign/model/GBP ceiling');
  integer(c.ceiling_microusd);integer(c.group_ceiling_microusd);
  if(c.ceiling_microusd>Math.floor(c.limit_gbp*c.usd_per_gbp*1e6)||c.group_ceiling_microusd>Math.floor(5*c.usd_per_gbp*1e6)||c.ceiling_microusd>c.group_ceiling_microusd)throw new Error('USD conversion/group ceiling mismatch');
  const age=now.getTime()-Date.parse(c.tariff.verified_at);
  if(!Number.isFinite(age)||age<0||age>30*86400000)throw new Error('Tariff snapshot expired; verify immediately before activation');
  if(c.tariff.source_url!=='https://api-docs.deepseek.com/quick_start/pricing/'||c.tariff.input_peak!==0.3||c.tariff.output_peak!==1.2||c.tariff.cache_hit_peak!==0.006)throw new Error('Unreviewed tariff');
  if(c.max_input_tokens!==12000||c.max_output_tokens!==2000||c.max_request_microusd!==6000||c.concurrency!==1||c.max_sample<1||c.max_sample>3)throw new Error('Unapproved throughput/token limits');
  if(c.pilot&&(c.pilot.currency!=='USD'||c.ceiling_microusd>50000||c.pilot.max_total_requests!==3||c.pilot.selected_job_ids.length!==3||new Set(c.pilot.selected_job_ids).size!==3||c.pilot.selected_job_ids.some(id=>!/^[a-f0-9]{64}$/.test(id))||!c.pilot.source_campaign_id))throw new Error('Invalid fixed three-job USD pilot');
}
export function createCampaign(store:Store,config:CampaignConfig,now:Date):void {
  initialize(store);validateCampaign(config,now);const previous=store.get('SELECT config_json FROM p1_campaigns WHERE campaign_id=?',config.campaign_id);
  if(previous&&previous.config_json!==canonical(config))throw new Error('Campaign identities/configurations are immutable');
  store.run("INSERT OR IGNORE INTO p1_campaigns VALUES(?,?,'proposed',?,?,NULL)",config.campaign_id,canonical(config),config.ceiling_microusd,now.toISOString());
}
export function activateCampaign(store:Store,id:string,approval:{operator_confirmed:boolean;reference:string;approved_microusd:number},now:Date):void {
  const row=store.get('SELECT * FROM p1_campaigns WHERE campaign_id=?',id);if(!row)throw new Error('Campaign not found');const config=JSON.parse(row.config_json);validateCampaign(config,now);
  if(now.getTime()-Date.parse(config.tariff.verified_at)>86400000)throw new Error('Activation needs a tariff snapshot re-verified within 24 hours');
  if(approval.operator_confirmed!==true||!approval.reference||approval.reference.length>200||approval.approved_microusd!==row.approved_microusd)throw new Error('Separate explicit campaign spending approval required');
  if(row.state==='closed')throw new Error('Closed campaign cannot be reactivated');
  store.run("UPDATE p1_campaigns SET state='active',approval_json=? WHERE campaign_id=?",canonical(approval),id);
}
export function enqueue(store:Store,campaignId:string,input:MapInput):string {
  requestBody(input);const id=sha256(canonical({task:'map_release_change',input,version:'historical-span-v1'}));
  if(!store.get('SELECT campaign_id FROM p1_campaigns WHERE campaign_id=?',campaignId))throw new Error('Campaign not found');
  if(store.get('SELECT count(*) n FROM p1_queue WHERE campaign_id=?',campaignId).n>=1000&&!store.get('SELECT job_id FROM p1_queue WHERE job_id=?',id))throw new Error('Finite queue cap reached');
  store.run("INSERT OR IGNORE INTO p1_queue VALUES(?,?,?,'pending',NULL,NULL)",id,campaignId,canonical(input));return id;
}
export interface HistoricalProvider {kind:'mock'|'live';preflight():Promise<void>;complete(body:ModelRequest,signal:AbortSignal):Promise<any>;postflight(localChargeMicrousd:number):Promise<void>}
export async function runCampaign(store:Store,id:string,provider:HistoricalProvider,now:()=>Date,options:{manualWindowAmendment?:string}={}):Promise<{requests:number;valid:number;state:string}> {
  const row=store.get('SELECT * FROM p1_campaigns WHERE campaign_id=?',id);if(!row||row.state!=='active')return {requests:0,valid:0,state:row?.state??'missing'};
  const config:CampaignConfig=JSON.parse(row.config_json);validateCampaign(config,now());
  if(!row.approval_json)throw new Error('Active campaign is missing explicit approval');
  const approval=JSON.parse(row.approval_json);
  if(approval.operator_confirmed!==true||!approval.reference||approval.approved_microusd!==config.ceiling_microusd)throw new Error('Campaign approval does not match the immutable ceiling');
  if(config.pilot){
    const queue=store.all('SELECT job_id,input_json FROM p1_queue WHERE campaign_id=?',id);
    if(canonical(queue.map(r=>r.job_id).sort())!==canonical([...config.pilot.selected_job_ids].sort()))throw new Error('Pilot queue differs from its fixed selection');
    const frozen=store.setting(`quality-pilot:${id}:manifest`);
    if(!frozen)throw new Error('Pilot selection manifest missing');
    const manifest=JSON.parse(frozen);
    for(const job of queue){const item=manifest.selection?.find((r:any)=>r.job_id===job.job_id);
      if(!item||item.input_sha256!==sha256(job.input_json)||item.request_sha256!==sha256(canonical(requestBody(JSON.parse(job.input_json)))))throw new Error('Pilot input differs from the frozen manifest');}
    if(store.get('SELECT count(*) n FROM p1_campaign_requests WHERE campaign_id=?',id).n>=3)return {requests:0,valid:0,state:'sample_complete'};
  }
  if(provider.kind==='live'&&!campaignWindowAllowed(store,id,now(),options.manualWindowAmendment))return {requests:0,valid:0,state:'outside_utc_window'};
  const jobs=store.all("SELECT * FROM p1_queue WHERE campaign_id=? AND state='pending' ORDER BY job_id LIMIT ?",id,config.max_sample);
  if(!jobs.length)return {requests:0,valid:0,state:'no_pending_work'};
  // Keys are retrieved only here, after approval, tariffs, mode and pending work.
  try{await provider.preflight();}catch{store.run("UPDATE p1_campaigns SET state='paused' WHERE campaign_id=?",id);store.set(`campaign:${id}:last_error`,'preflight_failed_no_dispatch');return {requests:0,valid:0,state:'preflight_failed'};}
  let requests=0,valid=0,charged=0;
  for(const job of jobs){
    if(provider.kind==='live'&&!campaignWindowAllowed(store,id,now(),options.manualWindowAmendment))break;
    const requestId=sha256(canonical({job:job.job_id,model:MODEL,prompt:'historical-span-v1'}));
    const allowed=store.transaction(()=>{
      if(store.get('SELECT state FROM p1_campaigns WHERE campaign_id=?',id)?.state!=='active')return false;
      if(config.pilot&&store.get('SELECT count(*) n FROM p1_campaign_requests WHERE campaign_id=?',id).n>=3)return false;
      const used=store.get('SELECT coalesce(sum(charged_microusd),0) n FROM p1_campaign_requests WHERE campaign_id=?',id).n;
      const all=store.get('SELECT coalesce(sum(charged_microusd),0) n FROM p1_campaign_requests').n;
      const approved=store.all('SELECT config_json FROM p1_campaigns').map(r=>JSON.parse(r.config_json));
      const groupCap=Math.min(config.group_ceiling_microusd,...approved.map(c=>c.group_ceiling_microusd));
      if(used+6000>config.ceiling_microusd||all+6000>groupCap){store.run("UPDATE p1_campaigns SET state='budget_exhausted' WHERE campaign_id=?",id);return false;}
      if(store.get("SELECT request_id FROM p1_campaign_requests WHERE state='in_flight'")||store.get('SELECT request_id FROM p1_campaign_requests WHERE request_id=?',requestId))return false;
      store.run("INSERT INTO p1_campaign_requests(request_id,campaign_id,job_id,state,reserved_microusd,charged_microusd,attempt_count) VALUES(?,?,?,'in_flight',6000,6000,1)",requestId,id,job.job_id);
      store.run('INSERT INTO p1_campaign_request_modes VALUES(?,?)',requestId,provider.kind);
      store.run('INSERT INTO p1_campaign_attempt_times VALUES(?,?)',requestId,now().toISOString());
      if(options.manualWindowAmendment)store.run('INSERT INTO p1_campaign_request_windows VALUES(?,?)',requestId,options.manualWindowAmendment);
      store.run("UPDATE p1_queue SET state='in_flight',request_id=? WHERE job_id=?",requestId,job.job_id);return true;
    });
    if(!allowed)break;requests++;
    let amount=6000,uncertain=1,response:string|null=null,error:string|null=null,ok=false,inputTokens:number|null=null,outputTokens:number|null=null;
    const started=performance.now(),controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const input:MapInput=JSON.parse(job.input_json);
      const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('Historical request timeout'));},25000);});
      const reply=await Promise.race([provider.complete(requestBody(input),controller.signal),timeout]);response=canonical(reply);
      if(Buffer.byteLength(response)>65536){response=null;throw new Error('Oversized response');}
      const usage=reply.usage,prompt=integer(usage.prompt_tokens,12000),out=integer(usage.completion_tokens,2000),hit=integer(usage.prompt_cache_hit_tokens??0,prompt);
      inputTokens=prompt;outputTokens=out;
      amount=Math.ceil((prompt-hit)*config.tariff.input_peak+hit*config.tariff.cache_hit_peak+out*config.tariff.output_peak);uncertain=0;
      const msg=reply.choices?.[0]?.message;
      if(reply.model!==MODEL||reply.choices?.length!==1||!msg||Object.hasOwn(msg,'reasoning_content')||usage.completion_tokens_details?.reasoning_tokens||msg.tool_calls||msg.function_call||reply.choices[0].finish_reason!=='stop')throw new Error('Model/thinking/tools guard');
      let value:unknown;try{value=JSON.parse(msg.content);}catch{uncertain=1;throw new Error('Unparseable model JSON');}if(!validateMapping(value,input).valid)throw new Error('Invalid source mapping');ok=true;valid++;
    }catch(e){error=e instanceof ProviderHTTPError?`provider_http_${e.status}`:'provider_or_validation_failure';if(e instanceof ProviderHTTPError&&[400,401,402,429].includes(e.status)){amount=0;uncertain=0;}}
    finally{clearTimeout(timer);}
    store.transaction(()=>{
      store.run('UPDATE p1_campaign_requests SET state=?,charged_microusd=?,uncertain=?,response_json=?,response_hash=?,error=? WHERE request_id=?',ok?'completed':uncertain?'uncertain':'failed',amount,uncertain,response,response?sha256(response):null,error,requestId);
      store.run('UPDATE p1_queue SET state=?,reason=? WHERE job_id=?',ok?'validated_pending_review':uncertain?'uncertain':'failed',error,job.job_id);
      store.run('INSERT INTO p1_campaign_metrics VALUES(?,?,?,?,?)',requestId,Math.round(performance.now()-started),inputTokens,outputTokens,ok?1:0);
      if(!ok)store.run("UPDATE p1_campaigns SET state='paused' WHERE campaign_id=?",id);
    });charged+=amount;if(!ok)break;
  }
  try{await provider.postflight(charged);}catch{store.run("UPDATE p1_campaigns SET state='paused' WHERE campaign_id=?",id);}
  return {requests,valid,state:store.get('SELECT state FROM p1_campaigns WHERE campaign_id=?',id).state};
}
export function replayCampaign(store:Store,requestId:string):unknown {
  const row=store.get('SELECT * FROM p1_campaign_requests WHERE request_id=?',requestId);if(!row||row.state!=='completed'||!row.response_json||sha256(row.response_json)!==row.response_hash)throw new Error('Replay unavailable or corrupt');
  const input=JSON.parse(store.get('SELECT input_json FROM p1_queue WHERE job_id=?',row.job_id).input_json),response=JSON.parse(row.response_json),mapping=JSON.parse(response.choices[0].message.content);
  if(!validateMapping(mapping,input).valid)throw new Error('Stored mapping does not revalidate');return mapping;
}
