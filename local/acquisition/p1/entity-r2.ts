import {DatabaseSync} from 'node:sqlite';
import {basename} from 'node:path';
import {canonical,integer,sha256,documentIdentity} from '../core.ts';
import {MODEL,POLICY,ProviderHTTPError} from '../model.ts';
import type {ModelRequest} from '../model.ts';
import {ENTITY_CONTRACT,ENTITY_PROMPT,entityCandidate,entityRequest} from './entity-r1.ts';
import {ownedCapabilityCase} from './entity-r1-fixtures.ts';
import {reviewEntityOutput,reviewedInputHash} from './entity-r2-review.ts';

export const R2_ID='trace-entity-r2-one-request-001';
export const R2_PROFILE='trace-entity-r2-live-v1';
export const R1_REQUEST_HASH='a273875c81010c611a12a46d10ce9b5c4ec9507ba34ba0707168c6e184217a29';
export const LEGACY_STATE_HASH='0a6a3ad887e29bc01fc5dd2da301daacbdf60cc474d1f398d324a39662b61242';
export interface R2Manifest {
 profile:typeof R2_PROFILE;experiment_id:typeof R2_ID;accepted_commit:string;contract:string;prompt:string;created_at:string;
 input_sha256:string;bindings_sha256:string;source:{source_id:string;document_id:string;revision:string;normalized_hash:string};
 request_json:string;request_sha256:string;model:'deepseek-flash';thinking:'disabled';attempt_limit:1;
 ceiling_microusd:10000;reservation_microusd:10000;expected_flash_max_microusd:6000;
 input_token_limit:12000;output_token_limit:2000;timeout_ms:25000;
 time:{mode:'explicit-manual-sunday-only';from_utc:'2026-10-25T00:00:00.000Z';until_utc:'2026-10-26T00:00:00.000Z';closing_margin_ms:85000};
 tariff:{verified_at:string;source_url:string;input_peak:0.3;output_peak:1.2;cache_hit_peak:0.006;input_off_peak:0.15;output_off_peak:0.6;cache_hit_off_peak:0.003};
 legacy_protected_state_sha256:string;purpose:'schema-and-quality-compliance-only';canonical_admission:false;old_approval_applies:false;
}
export function createR2Manifest(now:Date):R2Manifest {
 if(now.toISOString().slice(0,10)!=='2026-10-25'||now.getUTCDay()!==0)throw new Error('Review a new date-specific proposal; no automatic window rollover');
 const input=ownedCapabilityCase(),request_json=canonical(entityRequest(input));
 return {profile:R2_PROFILE,experiment_id:R2_ID,accepted_commit:'3a2a6cca4870da6a4461642fbe8fe9212d7a62f0',contract:ENTITY_CONTRACT,prompt:ENTITY_PROMPT,created_at:now.toISOString(),
  input_sha256:reviewedInputHash(),bindings_sha256:sha256(canonical(input.bindings)),source:{source_id:input.document.source_id,document_id:documentIdentity(input.document),revision:input.document.revision,normalized_hash:input.document.normalized_content_hash},
  request_json,request_sha256:sha256(request_json),model:MODEL,thinking:'disabled',attempt_limit:1,ceiling_microusd:10000,reservation_microusd:10000,expected_flash_max_microusd:6000,
  input_token_limit:12000,output_token_limit:2000,timeout_ms:25000,
  time:{mode:'explicit-manual-sunday-only',from_utc:'2026-10-25T00:00:00.000Z',until_utc:'2026-10-26T00:00:00.000Z',closing_margin_ms:85000},
  tariff:{verified_at:now.toISOString(),source_url:'https://api-docs.deepseek.com/quick_start/pricing/',input_peak:0.3,output_peak:1.2,cache_hit_peak:0.006,input_off_peak:0.15,output_off_peak:0.6,cache_hit_off_peak:0.003},
  legacy_protected_state_sha256:LEGACY_STATE_HASH,purpose:'schema-and-quality-compliance-only',canonical_admission:false,old_approval_applies:false};
}
export function validateR2Manifest(manifest:R2Manifest):void {
 // Entire reviewed profile is fixed; source/binding/type changes cannot be
 // smuggled in through an otherwise syntactically valid R1 input roster.
 const expected=createR2Manifest(new Date(manifest.created_at));expected.tariff.verified_at=manifest.tariff.verified_at;
 if(canonical(manifest)!==canonical(expected)||manifest.request_sha256!==R1_REQUEST_HASH||sha256(manifest.request_json)!==manifest.request_sha256)throw new Error('Frozen R2 manifest/request differs from the independently reviewed R1 fixture');
 if(!Number.isFinite(Date.parse(manifest.tariff.verified_at))||Date.parse(manifest.tariff.verified_at)>Date.parse(manifest.created_at))throw new Error('Invalid pricing review timestamp');
}
export function r2Window(manifest:R2Manifest,now:Date):boolean {
 const time=now.getTime();return Number.isFinite(time)&&now.getUTCDay()===0&&time>=Date.parse(manifest.created_at)&&time>=Date.parse(manifest.time.from_utc)&&time+manifest.time.closing_margin_ms<Date.parse(manifest.time.until_utc);
}
const schema=`
 PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS proposal(slot INTEGER PRIMARY KEY CHECK(slot=1),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS approval(slot INTEGER PRIMARY KEY CHECK(slot=1),json TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS attempt(slot INTEGER PRIMARY KEY CHECK(slot=1),attempt_count INTEGER NOT NULL CHECK(attempt_count=1),provider TEXT NOT NULL CHECK(provider IN ('live','mock')),state TEXT NOT NULL,owner_pid INTEGER NOT NULL,started_at TEXT NOT NULL,reserved_microusd INTEGER NOT NULL CHECK(reserved_microusd=10000),charged_microusd INTEGER NOT NULL CHECK(charged_microusd>=0 AND charged_microusd<=10000),uncertain INTEGER NOT NULL,response_json TEXT,response_sha256 TEXT,result_json TEXT,duration_ms INTEGER,error TEXT);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,event_json TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS proposal_no_update BEFORE UPDATE ON proposal BEGIN SELECT RAISE(ABORT,'Immutable proposal'); END;
 CREATE TRIGGER IF NOT EXISTS proposal_no_delete BEFORE DELETE ON proposal BEGIN SELECT RAISE(ABORT,'Immutable proposal'); END;
 CREATE TRIGGER IF NOT EXISTS approval_no_update BEFORE UPDATE ON approval BEGIN SELECT RAISE(ABORT,'Immutable approval'); END;
 CREATE TRIGGER IF NOT EXISTS approval_no_delete BEFORE DELETE ON approval BEGIN SELECT RAISE(ABORT,'Immutable approval'); END;
 CREATE TRIGGER IF NOT EXISTS attempt_no_delete BEFORE DELETE ON attempt BEGIN SELECT RAISE(ABORT,'Consumed attempt cannot be deleted'); END;
 CREATE TRIGGER IF NOT EXISTS attempt_terminal BEFORE UPDATE ON attempt WHEN OLD.state!='in_flight' BEGIN SELECT RAISE(ABORT,'Terminal attempt is immutable'); END;
 CREATE TRIGGER IF NOT EXISTS attempt_identity BEFORE UPDATE ON attempt WHEN NEW.attempt_count!=OLD.attempt_count OR NEW.provider!=OLD.provider OR NEW.owner_pid!=OLD.owner_pid OR NEW.started_at!=OLD.started_at OR NEW.reserved_microusd!=OLD.reserved_microusd BEGIN SELECT RAISE(ABORT,'Immutable attempt identity'); END;
 CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'Append-only audit'); END;
 CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'Append-only audit'); END;`;
export class R2Ledger {
 readonly db:DatabaseSync;
 constructor(path:string){
  if(path!==':memory:'&&(basename(path)!=='entity-r2-one-request.sqlite'||process.platform==='win32'&&!/^D:[\\/]/i.test(path)))throw new Error('R2 requires its separate D: ledger, never the operational catalogue');
  this.db=new DatabaseSync(path);this.db.exec(schema);
 }
 close():void{this.db.close();}
 transaction<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const value=fn();this.db.exec('COMMIT');return value;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 event(value:unknown):void{this.db.prepare('INSERT INTO events(event_json) VALUES(?)').run(canonical(value));}
 prepare(manifest:R2Manifest):string {
  validateR2Manifest(manifest);const json=canonical(manifest),hash=sha256(json);
  this.transaction(()=>{const prior=this.db.prepare('SELECT * FROM proposal').get() as any;
   if(prior){if(prior.json!==json||prior.sha256!==hash)throw new Error('Existing R2 proposal is immutable');return;}
   this.db.prepare('INSERT INTO proposal VALUES(1,?,?)').run(json,hash);this.event({event:'proposed',manifest_sha256:hash,paid_attempts:0});});return hash;
 }
 frozen():{manifest:R2Manifest;hash:string} {
  const row=this.db.prepare('SELECT * FROM proposal').get() as any;if(!row||sha256(row.json)!==row.sha256)throw new Error('Missing/corrupt frozen R2 proposal');
  const manifest=JSON.parse(row.json);validateR2Manifest(manifest);return {manifest,hash:row.sha256};
 }
 approve(hash:string,reference:string,ceiling:number,now:Date):void {
  const frozen=this.frozen();
  if(hash!==frozen.hash||ceiling!==10000||!reference||reference.length>200||reference.includes('USD005-3CALL')||reference.startsWith('owner-chat-2026-10-25-USD0.05'))throw new Error('Separate R2 USD0.01 approval bound to this manifest required');
  if(!r2Window(frozen.manifest,now)||now.getTime()-Date.parse(frozen.manifest.tariff.verified_at)>86400000)throw new Error('Approval window or pricing review expired');
  const json=canonical({manifest_sha256:hash,request_sha256:frozen.manifest.request_sha256,reference,ceiling_microusd:ceiling,maximum_attempts:1,approved_at:now.toISOString()});
  this.transaction(()=>{const prior=this.db.prepare('SELECT json FROM approval').get() as any;
   if(prior)throw new Error('R2 approval already recorded; it cannot be replaced');
   this.db.prepare('INSERT INTO approval VALUES(1,?)').run(json);this.event({event:'approved',manifest_sha256:hash,reference});});
 }
 approved(hash:string,now?:Date):boolean {
  const row=this.db.prepare('SELECT json FROM approval').get() as any;if(!row)return false;const value=JSON.parse(row.json),frozen=this.frozen();
  return hash===frozen.hash&&value.manifest_sha256===hash&&value.request_sha256===frozen.manifest.request_sha256&&value.ceiling_microusd===10000&&value.maximum_attempts===1&&(!now||now.getTime()>=Date.parse(value.approved_at));
 }
 attempt():any{return this.db.prepare('SELECT * FROM attempt').get();}
 reserve(hash:string,now:Date,provider:'live'|'mock'='live'):boolean {
  return this.transaction(()=>{
   if(!this.approved(hash,now))throw new Error('Approval missing or mismatched');if(this.attempt())return false;
   const {manifest}=this.frozen();if(!r2Window(manifest,now))return false;
   this.db.prepare("INSERT INTO attempt VALUES(1,1,?,'in_flight',?,?,10000,10000,1,NULL,NULL,NULL,NULL,NULL)").run(provider,process.pid,now.toISOString());
   this.event({event:'reserved_before_dispatch',manifest_sha256:hash,reserved_microusd:10000,attempt_count:1,provider,at:now.toISOString()});return true;
  });
 }
 recover(isAlive=(pid:number):boolean=>{try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}}):boolean {
  return this.transaction(()=>{const attempt=this.attempt();if(!attempt||attempt.state!=='in_flight'||isAlive(attempt.owner_pid))return false;
   this.db.prepare("UPDATE attempt SET state='uncertain',error='interrupted; full reservation retained' WHERE slot=1").run();this.event({event:'recovered_uncertain',charged_microusd:10000,no_retry:true});return true;});
 }
 status():Record<string,any>{const row=this.db.prepare('SELECT * FROM proposal').get() as any,attempt=this.attempt(),events=(this.db.prepare('SELECT event_json FROM events ORDER BY seq').all() as any[]).map(r=>JSON.parse(r.event_json));return {experiment_id:R2_ID,profile:R2_PROFILE,manifest_sha256:row?.sha256??null,
  state:attempt?.state??(this.db.prepare('SELECT slot FROM approval').get()?'approved':row?'proposed':'not_prepared'),explicitly_approved:!!this.db.prepare('SELECT slot FROM approval').get(),maximum_attempts:1,attempts_consumed:attempt?1:0,paid_attempts:attempt?.provider==='live'?1:0,
  http_post_dispatches:events.filter(e=>e.event==='http_post_dispatch_started').length,last_audit_event:events.at(-1)?.event??null,postflight_manual_reconciliation:events.some(e=>e.event==='postflight_failed_manual_reconciliation'),
  request_started_at:attempt?.started_at??null,request_duration_ms:attempt?.duration_ms??null,response_sha256:attempt?.response_sha256??null,
  ceiling_usd:0.01,ledger_charge_usd:(attempt?.charged_microusd??0)/1e6,uncertain:!!attempt?.uncertain,canonical_admission:false};}
}
export function auditedR2Fetch(ledger:R2Ledger,fetcher=globalThis.fetch,now=()=>new Date()):typeof fetch {
 return async(input,init)=>{
  const url=new URL(String(input)),method=init?.method??'GET',frozen=ledger.frozen();
  if(url.origin!=='https://api.deepseek.com'||url.username||url.password||!['/models','/user/balance','/v1/chat/completions'].includes(url.pathname)||url.search||url.hash||!ledger.approved(frozen.hash,now()))throw new Error('Unapproved R2 HTTP route');
  if(method==='POST'){
   if(url.pathname!=='/v1/chat/completions'||!r2Window(frozen.manifest,now())||typeof init?.body!=='string'||sha256(init.body)!==frozen.manifest.request_sha256)throw new Error('Paid HTTP body/window guard');
   ledger.transaction(()=>{if(ledger.attempt()?.state!=='in_flight'||ledger.status().http_post_dispatches!==0)throw new Error('One reserved HTTP attempt only');ledger.event({event:'http_post_dispatch_started',at:now().toISOString(),request_sha256:frozen.manifest.request_sha256});});
  }else{
   if(method!=='GET'||!['/models','/user/balance'].includes(url.pathname))throw new Error('R2 HTTP method guard');
   ledger.event({event:'read_only_provider_check',route:url.pathname,at:now().toISOString()});
  }
  // Never persist headers, bearer tokens, request objects or raw fetch errors.
  return fetcher(input,init);
 };
}
export interface R2Provider {kind:'live'|'mock';preflight():Promise<void>;complete(body:ModelRequest,signal:AbortSignal):Promise<unknown>;postflight(charge:number):Promise<void>}
async function deadline<T>(operation:(signal:AbortSignal)=>Promise<T>):Promise<T>{
 const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await Promise.race([operation(controller.signal),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('Provider deadline'));},POLICY.timeoutMs);})]);}finally{clearTimeout(timer);}
}
export async function executeR2(ledger:R2Ledger,hash:string,provider:R2Provider,now=()=>new Date()):Promise<Record<string,any>> {
 const {manifest,hash:frozenHash}=ledger.frozen();
 if(hash!==frozenHash||!ledger.approved(hash,now()))return {state:'approval_required',requests:0};
 if(ledger.attempt())return {state:'attempt_already_consumed',requests:0};
 if(!r2Window(manifest,now()))return {state:'outside_approved_window',requests:0};
 const age=now().getTime()-Date.parse(manifest.tariff.verified_at);if(age<0||age>86400000)return {state:'pricing_expired',requests:0};
 try{await deadline(()=>provider.preflight());}catch{ledger.event({event:'preflight_failed',requests:0});return {state:'preflight_failed',requests:0};}
 if(!ledger.reserve(hash,now(),provider.kind))return {state:'not_reserved',requests:0};
 const started=performance.now();let response:string|null=null,result:Record<string,any>|null=null,error:string|null=null,state='uncertain',charge=10000,uncertain=1,responseDuration:number|null=null;
 try{
  const request=JSON.parse(manifest.request_json);if(sha256(canonical(request))!==manifest.request_sha256)throw new Error('Request integrity');
  const reply:any=await deadline(signal=>provider.complete(request,signal));
  responseDuration=Math.round(performance.now()-started);
  response=canonical(reply);if(Buffer.byteLength(response)>65536){response=null;throw new Error('Response cap');}
  const usage=reply.usage,prompt=integer(usage.prompt_tokens,12000),out=integer(usage.completion_tokens,2000),hit=integer(usage.prompt_cache_hit_tokens??0,prompt);
  if(usage.total_tokens!==undefined&&integer(usage.total_tokens)!==prompt+out||usage.prompt_cache_miss_tokens!==undefined&&integer(usage.prompt_cache_miss_tokens)!==prompt-hit)throw new Error('Inconsistent provider usage');
  if(reply.model!==MODEL||reply.choices?.length!==1||!reply.choices[0].message||Object.hasOwn(reply.choices[0].message,'reasoning_content')||usage.completion_tokens_details?.reasoning_tokens||reply.choices[0].message.tool_calls||reply.choices[0].message.function_call)throw new Error('Model/thinking/tools guard');
  const amount=Math.ceil((prompt-hit)*0.3+hit*0.006+out*1.2);if(amount>6000)throw new Error('Usage exceeds expected Flash reservation');
  charge=amount;uncertain=0;
  let output:unknown;try{output=JSON.parse(reply.choices[0].message.content);}catch{charge=10000;uncertain=1;throw new Error('Invalid model JSON');}
  const review=reviewEntityOutput(output),valid=review.json_schema_valid&&review.typed_validator_valid&&reply.choices[0].finish_reason==='stop';
  result={...review,finish_reason:reply.choices[0].finish_reason,output,provider:provider.kind,usage:{input_tokens:prompt,output_tokens:out,cache_hit_tokens:hit},
   calculated_provider_cost_usd:Number((((prompt-hit)*0.15+hit*0.003+out*0.6)/1e6).toFixed(9)),cost_basis:'Reviewed Sunday token estimate, not independently reconciled provider billing',
   candidate:valid?entityCandidate(ownedCapabilityCase(),output):null,requires_human_review:true};
  state=valid?'completed_review_only':'rejected';if(!valid)error='schema_span_type_relation_or_finish_rejected';
 }catch(e){
  error=e instanceof ProviderHTTPError?`provider_http_${e.status}`:'provider_or_envelope_validation_failure';
  if(e instanceof ProviderHTTPError&&[400,401,402,429].includes(e.status)){charge=0;uncertain=0;}
  state=uncertain?'uncertain':'failed';
 }
 const duration=responseDuration??Math.round(performance.now()-started);
 // Persist the returned evidence before any postflight network operation.
 // A crash here still leaves the full reservation and cannot permit a resend.
 ledger.transaction(()=>{
  ledger.db.prepare('UPDATE attempt SET response_json=?,response_sha256=?,result_json=?,duration_ms=?,error=? WHERE slot=1').run(response,response?sha256(response):null,result?canonical(result):null,duration,error);
  ledger.event({event:'response_or_failure_captured',response_sha256:response?sha256(response):null,duration_ms:duration});
 });
 try{await deadline(()=>provider.postflight(charge));}catch{
  charge=10000;uncertain=1;state='uncertain';error=`${error??'request_completed'};postflight_accounting_unresolved`;
  ledger.event({event:'postflight_failed_manual_reconciliation',no_retry:true});
 }
 ledger.transaction(()=>{
  ledger.db.prepare('UPDATE attempt SET state=?,charged_microusd=?,uncertain=?,error=? WHERE slot=1').run(state,charge,uncertain,error);
  ledger.event({event:'settled',state,charged_microusd:charge,uncertain:!!uncertain,response_sha256:response?sha256(response):null});
 });
 return {...ledger.status(),requests:1,result};
}
export function replayR2(ledger:R2Ledger):Record<string,any> {
 const frozen=ledger.frozen(),attempt=ledger.attempt();if(!attempt)return {...ledger.status(),result:null};
 if(!attempt.response_json||sha256(attempt.response_json)!==attempt.response_sha256)throw new Error('Stored response unavailable/corrupt; never redispatch');
 const reply=JSON.parse(attempt.response_json),stored=attempt.result_json?JSON.parse(attempt.result_json):null;
 let review:Record<string,any>|null=null;try{review=reviewEntityOutput(JSON.parse(reply.choices[0].message.content));}catch{}
 if(stored&&canonical(review)!==canonical(Object.fromEntries(Object.keys(review??{}).map(k=>[k,stored[k]]))))throw new Error('Stored review differs from validated replay');
 if(stored){const output=JSON.parse(reply.choices[0].message.content),valid=review?.json_schema_valid&&review?.typed_validator_valid&&reply.choices[0].finish_reason==='stop';
  if(canonical(stored.candidate)!==canonical(valid?entityCandidate(ownedCapabilityCase(),output):null))throw new Error('Stored candidate governance/replay mismatch');}
 return {...ledger.status(),request_sha256:frozen.manifest.request_sha256,response_sha256:attempt.response_sha256,duration_ms:attempt.duration_ms,attempt_count:1,stored_result:stored,revalidated_review:review,factual_verification:false,canonical_admission:false};
}
