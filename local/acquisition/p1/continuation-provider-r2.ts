import {canonical} from '../core.ts';
import {DiagnosticJournal} from './postflight-journal-r1.ts';
import {DiagnosedAccountingSession,parseBalance} from './postflight-r1.ts';
import type {BalanceReceipt,TokenUsage} from './postflight-r1.ts';
import {ContinuationLedger,SafeContinuationFailure,numericMode} from './continuation-r2.ts';
import type {Mode,RateMode,ContinuationProvider} from './continuation-r2.ts';

export function continuationFetch(l:ContinuationLedger,token:string,caseId:string,fetcher=globalThis.fetch,now=()=>new Date()):typeof fetch {
 return async(input,init)=>{
  l.verify();const u=new URL(String(input)),method=init?.method??'GET';
  if(l.gate(now())||l.get('SELECT token FROM lease')?.token!==token||u.origin!=='https://api.deepseek.com'||u.username||u.password||u.port||u.search||u.hash||init?.redirect!=='error')throw new SafeContinuationFailure('request_guard_failure');
  if(method==='POST'){
   if(u.pathname!=='/v1/chat/completions'||typeof init?.body!=='string')throw new SafeContinuationFailure('request_guard_failure');l.httpPost(caseId,token,init.body,now());
  }else{
   if(method!=='GET'||!['/models','/user/balance'].includes(u.pathname)||init?.body)throw new SafeContinuationFailure('request_guard_failure');
   const count=l.all('SELECT json FROM events').filter(r=>{const e=JSON.parse(r.json);return e.event==='provider_get'&&e.case_id===caseId&&e.run===token&&e.route===u.pathname;}).length;
   if(count>=(u.pathname==='/models'?1:2))throw new SafeContinuationFailure('request_guard_failure');
   l.tx(()=>l.event({event:'provider_get',case_id:caseId,route:u.pathname,run:token},now()));
  }
  try{return await fetcher(input,init);}catch{throw new SafeContinuationFailure('provider_transport_failure');}
 };
}
export class DiagnosedContinuationProvider implements ContinuationProvider {
 diagnosticId='';private key:string|null=null;private session:DiagnosedAccountingSession|null=null;
 constructor(readonly kind:Mode,private l:ContinuationLedger,private journal:DiagnosticJournal,private caseId:string,private token:string,
  private credential:()=>Promise<string>,private fetcher:typeof fetch,private now=()=>new Date()){}
 private authorised():void {if(this.l.gate(this.now())||this.l.get('SELECT token FROM lease')?.token!==this.token)throw new SafeContinuationFailure('request_guard_failure');}
 private async receipt(path:string,signal:AbortSignal,wire?:string):Promise<BalanceReceipt>{
  this.authorised();if(!this.key)throw new SafeContinuationFailure('request_guard_failure');
  const r=await this.fetcher('https://api.deepseek.com'+path,{method:wire?'POST':'GET',redirect:'error',signal,headers:{Authorization:`Bearer ${this.key}`,'Content-Type':'application/json'},...(wire?{body:wire}:{})});
  if(Number(r.headers.get('content-length')??0)>65536){await r.body?.cancel();throw new SafeContinuationFailure('provider_response_limit');}
  const parts:Uint8Array[]=[];let size=0;const reader=r.body?.getReader();
  try{if(reader)while(true){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>65536)throw new SafeContinuationFailure('provider_response_limit');parts.push(p.value);}}
  finally{await reader?.cancel().catch(()=>{});reader?.releaseLock();}
  return {status:r.status,date:r.headers.get('date'),body:Buffer.concat(parts)};
 }
 async preflight(signal:AbortSignal):Promise<{model_available:true;balance_sufficient:true;precision_sufficient:true}>{
  this.authorised();this.key=await this.credential();if(!this.key||this.key.length>512)throw new SafeContinuationFailure('credential_unavailable');
  const model=await this.receipt('/models',signal);if(model.status!==200)throw new SafeContinuationFailure('model_http_status_failure');
  const date=Date.parse(model.date??'');if(!Number.isFinite(date)||Math.abs(date-this.now().getTime())>60000)throw new SafeContinuationFailure('model_clock_anomaly');
  let json:any;try{json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(model.body));}catch{throw new SafeContinuationFailure('model_response_invalid');}
  if(!json.data?.some((m:any)=>m.id==='deepseek-flash'))throw new SafeContinuationFailure('model_unavailable');
  const job=this.l.frozen().scope.jobs.find((j:any)=>j.case_id===this.caseId);
  try{this.session=new DiagnosedAccountingSession(this.journal,this.caseId,job.request_sha256,this.now);this.diagnosticId=this.session.id;}
  catch{throw new SafeContinuationFailure('diagnostic_persistence_failure');}
  let sufficient=false,precise=false;
  let ok:boolean;try{ok=await this.session.captureBefore(async s=>{
   const r=await this.receipt('/user/balance',s);try{if(r.status===200){const balance=parseBalance(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(r.body)));sufficient=balance.amount>=8_002_000_000n;precise=balance.quantum*2n<=10_000_000n;}}catch{/* R1 records the sanitised parsing failure. */}return r;
  },signal);}catch{throw new SafeContinuationFailure('diagnostic_persistence_failure');}
  if(!ok)throw new SafeContinuationFailure('balance_baseline_failure');
  if(!sufficient||!precise){try{this.journal.finish(this.diagnosticId,{policy:'trace-postflight-accounting-r1.1',accounting_check_passed:false,evidence_status:'insufficient',category:!sufficient?'account_unavailable':'insufficient_precision',failure_stage:!sufficient?'baseline':'precision',relative_evidence:null},this.now(),'preflight');}catch{throw new SafeContinuationFailure('diagnostic_persistence_failure');}
   throw new SafeContinuationFailure(!sufficient?'balance_funds_insufficient':'balance_precision_insufficient');}
  return {model_available:true,balance_sufficient:true,precision_sufficient:true};
 }
 async complete(wire:string,signal:AbortSignal):Promise<string>{
  const request=JSON.parse(wire);if(canonical(request)!==wire||request.model!=='deepseek-flash'||request.thinking?.type!=='disabled'||request.max_tokens!==2000||request.stream!==false||request.response_format?.type!=='json_object')throw new SafeContinuationFailure('request_guard_failure');
  const r=await this.receipt('/v1/chat/completions',signal,wire);if(r.status!==200)throw new SafeContinuationFailure('provider_http_failure');
  let text:string;try{text=new TextDecoder('utf-8',{fatal:true}).decode(r.body);}catch{throw new SafeContinuationFailure('provider_decoding_failure');}
  if(!Buffer.from(text).equals(Buffer.from(r.body)))throw new SafeContinuationFailure('provider_decoding_failure');return text;
 }
 async postflight(responseHash:string,receivedAt:string,usage:TokenUsage|null,mode:RateMode,signal:AbortSignal):Promise<Record<string,any>>{
  if(!this.session)throw new SafeContinuationFailure('balance_baseline_failure');
  const a=this.l.get('SELECT * FROM attempts WHERE case_id=?',this.caseId),op=this.journal.db.prepare('SELECT * FROM operations WHERE id=?').get(this.diagnosticId) as any;
  if(a?.diagnostic_id!==this.diagnosticId||op?.case_id!==this.caseId||op.request_sha256!==a.request_sha256)throw new SafeContinuationFailure('request_guard_failure');
  const r=this.l.get('SELECT * FROM responses WHERE case_id=?',this.caseId);
  if(r&&(r.sha256!==responseHash||r.received_at!==receivedAt)||!r&&usage!==null)throw new SafeContinuationFailure('request_guard_failure');
  try{return await this.session.postflight({response_sha256:responseHash,received_at:receivedAt,usage,tariff_mode:numericMode(mode)},s=>this.receipt('/user/balance',s),signal);}
  catch{throw new SafeContinuationFailure('diagnostic_persistence_failure');}
 }
 dispose():void {this.key=null;this.session=null;}
}
