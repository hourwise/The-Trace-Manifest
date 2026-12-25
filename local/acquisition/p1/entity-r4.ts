import {canonical,integer,sha256} from '../core.ts';
import {evaluationCases} from './entity-r3-fixtures.ts';
import type {EvalCase} from './entity-r3-fixtures.ts';
import {scoreOutput,aggregateScores,deterministicBaseline} from './entity-r3.ts';
import {frozenExperiment,timeGate,HISTORICAL_HASH} from './entity-r4-profile.ts';
import type {PriorBudget} from './entity-r4-profile.ts';
import {R4Ledger} from './entity-r4-ledger.ts';
import {R4HTTPError} from './entity-r4-provider.ts';
import type {R4Provider} from './entity-r4-provider.ts';

export async function withDeadline<T>(operation:(signal:AbortSignal)=>Promise<T>,ms:number):Promise<T>{
 const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await Promise.race([operation(controller.signal),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('Bounded provider deadline'));},ms);})]);}
 finally{clearTimeout(timer);}
}
export function analyseResponse(c:EvalCase,raw:string,durationMs:number):Record<string,any>{
 let output:unknown=null,usage:Record<string,number>|null=null,charge:number|null=null,estimate:number|null=null,finish:string|null=null,error:string|null=null;
 try{
  const reply=JSON.parse(raw),u=reply.usage,choice=reply.choices?.[0];
  const input=integer(u.prompt_tokens,12000),out=integer(u.completion_tokens,2000),hit=integer(u.prompt_cache_hit_tokens,input);
  if(integer(u.total_tokens)!==input+out||integer(u.prompt_cache_miss_tokens)!==input-hit||reply.model!=='deepseek-flash'||reply.choices.length!==1||!choice.message||
   Object.hasOwn(choice.message,'reasoning_content')||u.completion_tokens_details?.reasoning_tokens||Object.hasOwn(choice.message,'tool_calls')||Object.hasOwn(choice.message,'function_call'))throw new Error('Envelope/usage guard');
  charge=Math.ceil((input-hit)*0.3+hit*0.006+out*1.2);if(charge>6000)throw new Error('Tariff reservation guard');
  usage={input_tokens:input,output_tokens:out,cache_hit_tokens:hit,total_tokens:input+out};
  estimate=Number((((input-hit)*0.15+hit*0.003+out*0.6)/1e6).toFixed(9));finish=choice.finish_reason;
  try{output=JSON.parse(choice.message.content);}catch{error='model_json_invalid';}
 }catch{usage=null;charge=null;estimate=null;error='envelope_or_usage_invalid';}
 const score=scoreOutput(c,output,{tokens:usage?.total_tokens??null,duration_ms:durationMs,cost_microusd:charge});
 const pass=!!usage&&finish==='stop'&&score.schema_valid&&score.typed_valid&&score.exact_source_grounding&&score.evaluation_acceptance;
 if(!pass&&!error)error='schema_grounding_finish_or_quality_rejected';
 return {schema:'trace-entity-r4-response-review-v1',case_id:c.id,response_sha256:sha256(raw),output,usage,finish_reason:finish,
  conservative_token_charge_microusd:charge,calculated_provider_cost_usd:estimate,provider_invoice_verified:false,
  score,quality_pass:pass,error_code:error,baseline:deterministicBaseline(c),canonical_admission:false};
}
function budgetGuard(ledger:R4Ledger,prior:PriorBudget,now:Date):void {
 const used=ledger.attempts().reduce((n,a)=>n+integer(a.charged_microusd),0);
 if(prior.ambiguous||prior.protected_sha256!==HISTORICAL_HASH||prior.day!==now.toISOString().slice(0,10)||
  used+8000>50000||integer(prior.daily_microusd)+used+8000>50000||integer(prior.lifetime_microusd)+used+8000>250000)throw new Error('Prior/local budget or accounting guard');
}
export async function runR4(ledger:R4Ledger,hash:string,factory:(caseId:string,token:string)=>R4Provider,
 priorBudget:(now:Date)=>PriorBudget,now=()=>new Date()):Promise<Record<string,any>>{
 ledger.verify();const frozen=ledger.frozen(),approved=ledger.approvedAt();
 if(hash!==frozen.hash||!approved)return {state:'approval_required',new_attempts:0};
 if(ledger.stopped())return {...ledger.status(),new_attempts:0};
 if(ledger.attempts().length===6)return {...ledger.status(),new_attempts:0};
 const gate=timeGate(frozen.profile,now(),approved);if(gate)return {state:gate,new_attempts:0};
 try{budgetGuard(ledger,priorBudget(now()),now());}catch{return {state:'prior_accounting_or_budget_blocked',new_attempts:0};}
 const token=ledger.acquire(now()),initial=ledger.attempts().length;let outcome:string|null=null;
 try{
  const cases=evaluationCases(),jobs=frozenExperiment().jobs;
  for(const job of jobs){
   if(ledger.get('SELECT * FROM attempts WHERE case_id=?',job.case_id))continue;
   const currentGate=timeGate(frozen.profile,now(),approved);if(currentGate){outcome=currentGate;break;}
   let prior:PriorBudget;try{prior=priorBudget(now());budgetGuard(ledger,prior,now());}catch{outcome='prior_accounting_or_budget_blocked';break;}
   const provider=factory(job.case_id,token);
   try{
    let preflight:unknown;
    try{preflight=await withDeadline(signal=>provider.preflight(8000,signal),25000);}
    catch{ledger.transaction(()=>ledger.event({event:'preflight_failed',case_id:job.case_id,paid_attempts:0},now()));outcome='preflight_failed';break;}
    ledger.transaction(()=>ledger.event({event:'preflight_passed',case_id:job.case_id,proof:preflight},now()));
    try{prior=priorBudget(now());budgetGuard(ledger,prior,now());ledger.reserve(job.case_id,token,provider.kind,prior,now());}
    catch{outcome='reservation_blocked_after_preflight';break;}
    let analysis:Record<string,any>|null=null,error:string|null=null;const start=performance.now();
    try{
     ledger.dispatch(job.case_id,token,now());
     const raw=await withDeadline(signal=>provider.complete(job.request_json,signal),25000),duration=Math.round(performance.now()-start);
     // Persist the exact UTF-8 response BEFORE parsing, scoring or postflight.
     ledger.capture(job.case_id,raw,duration,now());
     analysis=analyseResponse(cases.find(c=>c.id===job.case_id)!,raw,duration);
     ledger.evaluate(job.case_id,analysis,now());
    }catch(e){error=e instanceof R4HTTPError?`provider_http_${e.status}`:'dispatch_response_or_storage_failure';}
    let reconciled=false;
    try{
     const proof=await withDeadline(signal=>provider.postflight(analysis?.calculated_provider_cost_usd??null,signal),25000);
     ledger.transaction(()=>ledger.event({event:'postflight_passed',case_id:job.case_id,proof},now()));reconciled=true;
    }catch{ledger.transaction(()=>ledger.event({event:'postflight_accounting_unresolved',case_id:job.case_id},now()));}
    const known=reconciled&&analysis?.conservative_token_charge_microusd!==null&&analysis!==null;
    const state=known?(analysis!.quality_pass?'completed':'rejected'):'uncertain';
    ledger.finish(job.case_id,state,known?analysis!.conservative_token_charge_microusd:8000,
     state==='completed'?null:error??(known?analysis!.error_code:'billing_or_response_uncertain'),now());
    if(state!=='completed'){outcome='halted';break;}
   }finally{provider.dispose();}
  }
 }finally{ledger.release(token,now());}
 return {...ledger.status(),...(outcome?{run_outcome:outcome}:{}),new_attempts:ledger.attempts().length-initial};
}
export function replayR4(ledger:R4Ledger):Record<string,any>{
 ledger.verify();const cases=evaluationCases(),perCase=frozenExperiment().jobs.map((job:any)=>{
  const c=cases.find(c=>c.id===job.case_id)!,attempt=ledger.get('SELECT * FROM attempts WHERE case_id=?',job.case_id),response=ledger.get('SELECT * FROM responses WHERE case_id=?',job.case_id),stored=ledger.get('SELECT * FROM evaluations WHERE case_id=?',job.case_id);
  let analysis:Record<string,any>|null=null;
  if(response){analysis=analyseResponse(c,response.body_text,response.duration_ms);if(stored&&canonical(analysis)!==stored.json)throw new Error('Replay differs from immutable evaluation');}
  const score=analysis?.score??scoreOutput(c,null,{tokens:null,duration_ms:null,cost_microusd:null});
  return {case_id:c.id,source:job.source,request_sha256:job.request_sha256,response_sha256:response?.sha256??null,
   state:attempt?.state??'unattempted',provider:attempt?.provider??null,baseline:deterministicBaseline(c),analysis,
   conservative_ledger_microusd:attempt?.charged_microusd??0,
   score:{...score,cost_microusd:attempt?.charged_microusd??null},
   billing_uncertain:!!attempt?.uncertain,canonical_admission:false};
 });
 const attempted=perCase.filter((p:any)=>p.state!=='unattempted'),aggregate=aggregateScores(attempted.map((p:any)=>p.score));
 const useful=attempted.filter((p:any)=>p.analysis?.quality_pass&&p.analysis.score.incremental_useful_candidate).length;
 const finished=attempted.length===6&&attempted.every((p:any)=>p.state==='completed');
 const decision=!attempted.length?'NOT_RUN':!ledger.stopped()&&!finished?'INCOMPLETE':finished&&useful>=3?'GO':useful>0?'REVISE':'STOP';
 return {schema:'trace-entity-r4-engineering-report-v1',...ledger.status(),per_case:perCase,aggregate,
  disposition:decision,decision_basis:decision==='GO'?'All six source/contract/quality and local billing checks passed; at least three new interpretations.':
   decision==='REVISE'?'Some additional interpretation, but failure/incomplete coverage requires correction and review.':
   decision==='STOP'?'No demonstrated useful improvement in the attempted evidence; do not infer population accuracy.':'Await separately approved execution/completion.',
  billing_scope:'Conservative local ledger and token estimates, not independently reconciled provider invoices',human_source_review_required:attempted.length>0,
  canonical_admission:false,small_sample_population_accuracy_claim:false};
}
