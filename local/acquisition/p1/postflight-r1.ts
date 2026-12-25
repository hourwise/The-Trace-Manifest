// No fetch, provider, credential or financial writer is imported here. A future
// authorised caller may inject a bounded balance-only transport. Current CLI
// commands inject fixtures only and cannot dispatch inference.
import {integer} from '../core.ts';
import {frozenExperiment} from './entity-r4-profile.ts';
import {DiagnosticJournal} from './postflight-journal-r1.ts';
import type {Category,Phase,Stage} from './postflight-journal-r1.ts';

const SCALE=1_000_000_000_000n,TOLERANCE=10_000_000n,RESERVATION=8_000_000_000n;
export const ACCOUNTING_POLICY='trace-postflight-accounting-r1.1';
class EvidenceFailure extends Error {constructor(readonly category:Category){super('Sanitised accounting evidence failure');}}
export interface DecimalAmount {amount:bigint;quantum:bigint;digits:number}
export function decimalAmount(value:unknown):DecimalAmount {
 if(typeof value!=='string'||!/^\d{1,12}(?:\.\d{1,9})?$/.test(value)){
  if(typeof value==='string'&&/^\d{1,12}\.\d{10,}$/.test(value))throw new EvidenceFailure('unsupported_precision');
  throw new EvidenceFailure('schema_invalid');
 }
 const [whole,fraction='']=value.split('.'),digits=fraction.length;
 return {amount:BigInt(whole)*SCALE+BigInt(fraction.padEnd(12,'0')),quantum:10n**BigInt(12-digits),digits};
}
export function parseBalance(data:unknown):DecimalAmount {
 const v=data as any;
 if(!v||typeof v!=='object'||Array.isArray(v)||typeof v.is_available!=='boolean'||!Array.isArray(v.balance_infos)||v.balance_infos.length>10)throw new EvidenceFailure('schema_invalid');
 const rows=v.balance_infos.filter((r:any)=>r&&r.currency==='USD');if(rows.length!==1)throw new EvidenceFailure('schema_invalid');
 const row=rows[0],total=decimalAmount(row.total_balance);
 if('granted_balance'in row||'topped_up_balance'in row){
  const granted=decimalAmount(row.granted_balance),topped=decimalAmount(row.topped_up_balance);
  if(abs(total.amount-granted.amount-topped.amount)>total.quantum+granted.quantum+topped.quantum)throw new EvidenceFailure('schema_invalid');
 }
 if(!v.is_available)throw new EvidenceFailure('account_unavailable');return total;
}
const abs=(n:bigint):bigint=>n<0n?-n:n;
export interface TokenUsage {input_tokens:number;output_tokens:number;cache_hit_tokens:number;total_tokens:number}
export function expectedPico(usage:TokenUsage|null,mode:'peak'|'r4-sunday-off-peak'):bigint {
 if(!usage)throw new EvidenceFailure('missing_usage');
 try{
  const input=integer(usage.input_tokens,12000),out=integer(usage.output_tokens,2000),hit=integer(usage.cache_hit_tokens,input);
  if(integer(usage.total_tokens)!==input+out)throw new Error('Usage consistency');
  if(!['peak','r4-sunday-off-peak'].includes(mode))throw new Error('Reviewed tariff mode required');
  return BigInt(input-hit)*(mode==='peak'?300000n:150000n)+BigInt(hit)*(mode==='peak'?6000n:3000n)+BigInt(out)*(mode==='peak'?1200000n:600000n);
 }catch{throw new EvidenceFailure('inconsistent_usage');}
}
export interface RelativeEvidence {
 schema:'trace-relative-balance-evidence-r1';expected_pico_usd:string;delta_pico_usd:string|null;
 delta_bound:'within_reservation'|'above_reservation'|'below_negative_reservation';before_quantum_pico_usd:string;after_quantum_pico_usd:string;
 tolerance_pico_usd:'10000000';response_sha256:string;
}
export function relativeEvidence(before:DecimalAmount,after:DecimalAmount,expected:bigint,responseHash:string):RelativeEvidence {
 if(!/^[a-f0-9]{64}$/.test(responseHash)||expected<0n||expected>6_000_000_000n)throw new EvidenceFailure('invalid_response_identity');
 const delta=before.amount-after.amount,bound=delta>RESERVATION?'above_reservation':delta< -RESERVATION?'below_negative_reservation':'within_reservation';
 return {schema:'trace-relative-balance-evidence-r1',expected_pico_usd:String(expected),delta_pico_usd:bound==='within_reservation'?String(delta):null,
  delta_bound:bound,before_quantum_pico_usd:String(before.quantum),after_quantum_pico_usd:String(after.quantum),tolerance_pico_usd:'10000000',response_sha256:responseHash};
}
export function reconcile(e:RelativeEvidence):{accounting_check_passed:boolean;evidence_status:'consistent'|'insufficient'|'conflicting';category:Category;expected_within_display_precision:boolean|null} {
 if(Object.keys(e).sort().join(',')!=='after_quantum_pico_usd,before_quantum_pico_usd,delta_bound,delta_pico_usd,expected_pico_usd,response_sha256,schema,tolerance_pico_usd'||
  e.schema!=='trace-relative-balance-evidence-r1'||e.tolerance_pico_usd!=='10000000'||!/^[a-f0-9]{64}$/.test(e.response_sha256)||
  !/^\d{1,10}$/.test(e.expected_pico_usd)||![e.before_quantum_pico_usd,e.after_quantum_pico_usd].every(q=>/^10{3,12}$/.test(q)))throw new Error('Invalid relative evidence');
 const expected=BigInt(e.expected_pico_usd),q=BigInt(e.before_quantum_pico_usd)+BigInt(e.after_quantum_pico_usd);
 if(expected>6_000_000_000n)throw new Error('Expected usage outside reviewed bounds');
 if(e.delta_bound!=='within_reservation'){
  if(!['above_reservation','below_negative_reservation'].includes(e.delta_bound)||e.delta_pico_usd!==null)throw new Error('Invalid delta bound');
  return {accounting_check_passed:false,evidence_status:q>TOLERANCE?'insufficient':'conflicting',category:'account_movement_exceeds_reservation',expected_within_display_precision:null};
 }
 if(typeof e.delta_pico_usd!=='string'||! /^-?\d{1,10}$/.test(e.delta_pico_usd)||abs(BigInt(e.delta_pico_usd))>RESERVATION)throw new Error('Invalid bounded relative delta');
 const delta=BigInt(e.delta_pico_usd),difference=abs(delta-expected),precisionMatches=difference<=q;
 if(q>TOLERANCE)return {accounting_check_passed:false,evidence_status:'insufficient',category:'insufficient_precision',expected_within_display_precision:precisionMatches};
 // Precision never widens the approved ten-micro-USD tolerance. A pass requires
 // the entire conservative display-error interval to fit inside it.
 if(delta>=0n&&difference+q<=TOLERANCE)return {accounting_check_passed:true,evidence_status:'consistent',category:'consistent_token_estimate',expected_within_display_precision:precisionMatches};
 const category:Category=difference-q<=TOLERANCE?'rounding_boundary_indeterminate':delta===0n&&expected>0n?'debit_not_observed_yet':delta>expected?'additional_consumption_or_mismatch':'debit_below_estimate';
 return {accounting_check_passed:false,evidence_status:category==='additional_consumption_or_mismatch'?'conflicting':'insufficient',category,expected_within_display_precision:precisionMatches};
}
export interface BalanceReceipt {status:number;date:string|null;body:Uint8Array}
export type BalanceTransport=(signal:AbortSignal)=>Promise<BalanceReceipt>;
export interface ResponseEvidence {response_sha256:string;received_at:string;usage:TokenUsage|null;tariff_mode:'peak'|'r4-sunday-off-peak'}
export class DiagnosedAccountingSession {
 readonly id:string;private before:{value:DecimalAmount;at:string}|null=null;private phase:Phase='preflight';private stage:Stage='session';private inProgress=false;
 constructor(private journal:DiagnosticJournal,caseId:string,requestHash:string,private now=()=>new Date(),private deadlineMs=25000){
  if(!frozenExperiment().jobs.some((j:any)=>j.case_id===caseId&&j.request_sha256===requestHash))throw new Error('Source-bound request context required');
  if(!Number.isSafeInteger(deadlineMs)||deadlineMs<1||deadlineMs>25000)throw new Error('Bounded diagnostic deadline required');
  this.id=journal.start(caseId,requestHash,now());
 }
 private mark(stage:Stage,result:'started'|'passed'|'failed',category:Category='none',details:Record<string,unknown>={}):void {
  this.stage=stage;
  try{this.journal.record(this.id,this.phase,stage,result,category,details,this.now());}
  catch{throw new EvidenceFailure('diagnostic_persistence_failure');}
 }
 private failure(error:unknown):Record<string,any>{
  const terminal=this.journal.outcome(this.id);if(terminal)return terminal;
  const category=error instanceof EvidenceFailure?error.category:'accounting_evidence_failure';
  try{
   this.mark(this.stage,'failed',category);
   return this.journal.finish(this.id,{policy:ACCOUNTING_POLICY,accounting_check_passed:false,evidence_status:'unavailable',category,failure_stage:this.stage,relative_evidence:null},this.now(),this.phase);
  }catch{throw new EvidenceFailure('diagnostic_persistence_failure');}
 }
 private async probe(transport:BalanceTransport,external?:AbortSignal):Promise<DecimalAmount>{
  this.mark('transport','started');const controller=new AbortController(),signal=external?AbortSignal.any([controller.signal,external]):controller.signal,start=performance.now();
  let timer:ReturnType<typeof setTimeout>|undefined,abortHandler:(()=>void)|undefined,timedOut=false,receipt:BalanceReceipt;
  try{
   receipt=await Promise.race([Promise.resolve().then(()=>{if(signal.aborted)throw new EvidenceFailure('transport_aborted');return transport(signal);}),
    new Promise<never>((_,reject)=>{timer=setTimeout(()=>{timedOut=true;controller.abort();reject(new EvidenceFailure('transport_timeout'));},this.deadlineMs);
     abortHandler=()=>reject(new EvidenceFailure(timedOut?'transport_timeout':'transport_aborted'));signal.addEventListener('abort',abortHandler,{once:true});})]);
   if(signal.aborted)throw new EvidenceFailure(timedOut?'transport_timeout':'transport_aborted');
  }catch(e){throw e instanceof EvidenceFailure?e:new EvidenceFailure(signal.aborted?'transport_aborted':'transport_failure');}
  finally{clearTimeout(timer);if(abortHandler)signal.removeEventListener('abort',abortHandler);}
  this.mark('transport','passed','none',{elapsed_ms:Math.min(86400000,Math.round(performance.now()-start))});
  this.mark('http_status','started');if(!receipt||typeof receipt!=='object'||!Number.isSafeInteger(receipt.status)||receipt.status<100||receipt.status>599)throw new EvidenceFailure('http_status_rejected');
  if(receipt.status!==200){this.mark('http_status','failed','http_status_rejected',{http_status:receipt.status});throw new EvidenceFailure('http_status_rejected');}
  this.mark('http_status','passed','none',{http_status:receipt.status});
  this.mark('body','started');if(!(receipt.body instanceof Uint8Array)||receipt.body.byteLength>65536)throw new EvidenceFailure('body_limit');
  let text:string;try{text=new TextDecoder('utf-8',{fatal:true}).decode(receipt.body);}catch{throw new EvidenceFailure('invalid_utf8');}
  this.mark('body','passed','none',{body_bytes:receipt.body.byteLength});
  this.mark('json','started');let data:unknown;try{data=JSON.parse(text);}catch{throw new EvidenceFailure('invalid_json');}
  this.mark('json','passed');
  this.mark('clock','started');const date=Date.parse(receipt.date??'');if(!Number.isFinite(date))throw new EvidenceFailure('clock_missing');
  const skew=this.now().getTime()-date;if(Math.abs(skew)>60000)throw new EvidenceFailure('clock_skew');
  this.mark('clock','passed','none',{clock_skew_ms:skew});
  this.mark('balance_schema','started');let value:DecimalAmount;
  try{value=parseBalance(data);}catch(e){if(e instanceof EvidenceFailure&&e.category==='unsupported_precision')this.mark('precision','started');throw e;}
  this.mark('balance_schema','passed');
  this.mark('precision','passed','none',{precision_digits:value.digits});return value;
 }
 async captureBefore(transport:BalanceTransport,signal?:AbortSignal):Promise<boolean>{
  if(this.before||this.inProgress||this.journal.outcome(this.id))throw new Error('One diagnostic baseline capture only');this.inProgress=true;
  try{const value=await this.probe(transport,signal);this.before={value,at:this.now().toISOString()};this.mark('baseline','passed');return true;}
  catch(e){this.failure(e);return false;}finally{this.inProgress=false;}
 }
 async postflight(response:ResponseEvidence,transport:BalanceTransport,signal?:AbortSignal):Promise<Record<string,any>>{
  if(this.inProgress)throw new Error('Diagnostic concurrency is one');const terminal=this.journal.outcome(this.id);if(terminal)return terminal;
  this.inProgress=true;this.phase='postflight';
  try{
   this.mark('baseline','started');if(!this.before)throw new EvidenceFailure('missing_baseline');this.mark('baseline','passed');
   this.mark('usage_evidence','started');if(!/^[a-f0-9]{64}$/.test(response.response_sha256))throw new EvidenceFailure('invalid_response_identity');
   const expected=expectedPico(response.usage,response.tariff_mode),received=Date.parse(response.received_at),before=Date.parse(this.before.at);
   if(!Number.isFinite(received)||before>received||received>this.now().getTime()||this.now().getTime()-received>60000)throw new EvidenceFailure('invalid_evidence_timing');
   this.mark('usage_evidence','passed','none',{expected_pico_usd:String(expected),response_sha256:response.response_sha256,
    input_tokens:response.usage!.input_tokens,output_tokens:response.usage!.output_tokens,cache_hit_tokens:response.usage!.cache_hit_tokens});
   const after=await this.probe(transport,signal);
   if(this.now().getTime()<received||this.now().getTime()-received>60000)throw new EvidenceFailure('invalid_evidence_timing');
   this.mark('reconciliation','started');const evidence=relativeEvidence(this.before.value,after,expected,response.response_sha256),result=reconcile(evidence);
   const {schema,response_sha256,delta_pico_usd,...details}=evidence;
   this.mark('reconciliation',result.accounting_check_passed?'passed':'failed',result.category,{...details,
    ...(delta_pico_usd===null?{}:{delta_pico_usd}),expected_within_display_precision:result.expected_within_display_precision});
   this.stage='completion';
   try{return this.journal.finish(this.id,{policy:ACCOUNTING_POLICY,...result,failure_stage:result.accounting_check_passed?null:'reconciliation',relative_evidence:evidence},this.now());}
   catch{throw new EvidenceFailure('diagnostic_persistence_failure');}
  }catch(e){return this.failure(e);}finally{this.inProgress=false;}
 }
}
export function replayDiagnostic(journal:DiagnosticJournal,id:string):Record<string,any>{
 journal.verify();const outcome=journal.outcome(id);if(!outcome)return {state:'in_progress',redispatch:false};
 if(outcome.relative_evidence){const result=reconcile(outcome.relative_evidence);for(const key of Object.keys(result))if(result[key as keyof typeof result]!==outcome[key])throw new Error('Diagnostic replay mismatch');}
 return {...outcome,redispatch:false,credential_access:false};
}
