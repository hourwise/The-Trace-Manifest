// Provider-free evaluation and proposal construction. No live provider,
// credential, queue, catalogue writer or campaign activation is imported.
import {createRequire} from 'node:module';
import {canonical,sha256,verifySpan} from '../core.ts';
import {extract} from '../extract.ts';
import {POLICY} from '../model.ts';
import type {ModelRequest} from '../model.ts';
import {entityRequest,validateEntityOutput,validateEntityInput,ENTITY_CONTRACT} from './entity-r1.ts';
import type {AllowedRelationship,EntityInput,EntityOutput} from './entity-r1.ts';
import {corpusHash,evaluationCases} from './entity-r3-fixtures.ts';
import type {EvalCase} from './entity-r3-fixtures.ts';

const Ajv=createRequire(import.meta.url)('ajv');
export const R3_PROFILE='trace-entity-utility-r3.1';
export const R3_BASE='955a3cd0db3105137013dd0038480e5ab58b953f';
export const R3_CREATED='2026-10-25T19:40:00.000Z'; // Proposal identity, never a dispatch clock.
const tuple=(r:AllowedRelationship):string=>canonical(r);
export function outputTuple(output:EntityOutput):AllowedRelationship|null {
 return output.status==='candidate'?{subject_ref:output.subject!.ref,relation:output.relation!,object_ref:output.object?.ref??null}:null;
}
export function unresolved(input:EntityInput):EntityOutput {
 return {schema_version:ENTITY_CONTRACT,status:'unresolved',subject:null,relation:null,object:null,evidence:input.evidence,uncertainty:'insufficient_context'};
}
export function tupleOutput(input:EntityInput,r:AllowedRelationship):EntityOutput {
 const mention=(ref:string,object=false)=>{
  const b=input.bindings.find(b=>b.ref===ref);if(!b)throw new Error('Unknown fixture ref');
  const a=b.aliases.find(a=>!object||a.start>=input.evidence.start&&a.end<=input.evidence.end);if(!a)throw new Error('Missing scoped alias');
  return {ref,kind:b.kind,alias:a.quote};
 };
 return {...unresolved(input),status:'candidate',subject:mention(r.subject_ref),relation:r.relation,object:r.object_ref?mention(r.object_ref,true):null,uncertainty:'source_claim_unverified'};
}
export interface Baseline {version:string;metadata_resolved:boolean;relationships:AllowedRelationship[];rule:string;incumbent_release_labels:number}
// No gold answers, questions or case IDs are read here. This deliberately small
// structural baseline is separate from P0 extraction; P0 bytes stay unchanged.
export function deterministicBaseline(c:Pick<EvalCase,'document'|'metadata'|'input'>,enhanced=true):Baseline {
 const records=extract(c.document).candidates;
 const metadata_resolved=!!c.metadata&&records.some(r=>r.field===c.metadata!.field&&canonical(r.value)===canonical(c.metadata!.value));
 const relationships:AllowedRelationship[]=[];let rule=metadata_resolved?'incumbent-structured-field':'no-typed-fact';
 const input=c.input;
 if(enhanced&&input){
  for(const r of input.allowed_relationships){
   const s=input.bindings.find(b=>b.ref===r.subject_ref)!,o=input.bindings.find(b=>b.ref===r.object_ref);
   const exactMention=r.relation==='mentions_subject'&&s.aliases.some(a=>a.start>=input.evidence.start&&a.end<=input.evidence.end);
   const nearestHeading=[...input.context.quote.slice(0,input.evidence.start-input.context.start).matchAll(/^### ([^\r\n]+)\r?$/gm)].at(-1)?.[1];
   const headingList=r.relation==='supports_capability'&&s.aliases.some(a=>{
    const before=input.context.quote.slice(0,a.start-input.context.start),after=input.context.quote.slice(a.end-input.context.start);
    return nearestHeading===a.quote&&/###\s*$/.test(before)&&/enables multiple tasks|supports the following tasks/i.test(after)&&
     /[-*]\s*$/.test(JSON.parse(input.document.body).body.slice(Math.max(0,input.evidence.start-4),input.evidence.start))&&
     !!o?.aliases.some(a=>a.start>=input.evidence.start&&a.end<=input.evidence.end);
   });
   // A bounded explicit native-support sentence; no pronoun task ownership or
   // implicit model inheritance is guessed. Reject negated statements.
   const native=r.relation==='integrates_model'&&s.aliases.some(a=>input.context.quote.includes(`natively supported in ${a.quote}`))&&
    !!o?.aliases.some(a=>input.context.quote.includes(`${a.quote} is `))&&!/not (?:yet )?(?:natively )?supported/i.test(input.context.quote);
   if(exactMention||headingList||native){relationships.push(r);rule=exactMention?'exact-typed-mention':headingList?'heading-owned-task-list':'explicit-native-integration';}
  }
 }
 return {version:enhanced?'r3-structural-baseline-v1':'p0-p1-incumbent',metadata_resolved,relationships,rule,
  incumbent_release_labels:records.filter(r=>r.record_type==='release_change').length};
}
export function baselineReport(cases=evaluationCases(),enhanced=true):Record<string,any>{
 const rows=cases.map(c=>{
  const b=deterministicBaseline(c,enhanced),correct=b.relationships.filter(r=>c.expected.some(e=>tuple(e)===tuple(r))),wrong=b.relationships.length-correct.length;
  const resolved=b.metadata_resolved||correct.length>0;
  return {id:c.id,category:c.category,resolution:c.resolution,...b,correct_relationships:correct.length,incorrect_relationships:wrong,
   omission:!resolved&&['metadata','candidate'].includes(c.resolution),unresolved:!resolved,
   appropriate_unresolved:!resolved&&['unresolved','unsupported_contract'].includes(c.resolution),
   metadata_correct:b.metadata_resolved,source_claim_verified:false};
 });
 const emitted=rows.reduce((n,r)=>n+Number(r.metadata_resolved)+r.relationships.length,0),wrong=rows.reduce((n,r)=>n+r.incorrect_relationships,0);
 const eligible=cases.filter(c=>['metadata','candidate'].includes(c.resolution)).length,resolved=rows.filter(r=>r.metadata_correct||r.correct_relationships).length;
 return {version:enhanced?'r3-structural-baseline-v1':'p0-p1-incumbent',cases:rows.length,emitted_facts:emitted,incorrect_relationships:wrong,
  precision:emitted?(emitted-wrong)/emitted:null,positive_target_cases:eligible,resolved_positive_cases:resolved,target_case_recall:resolved/eligible,
  omissions:rows.filter(r=>r.omission).length,unresolved_cases:rows.filter(r=>r.unresolved).length,appropriate_unresolved_cases:rows.filter(r=>r.appropriate_unresolved).length,
  denominator:'One target fact per positive case; where multiple gold tuples exist any one satisfies the target. Generic change labels do not earn typed-relationship credit.',
  sampling_limitation:'Small curated recorded-source set, not a population accuracy estimate or independent truth verification',rows};
}
export function utilityRequest(c:EvalCase):ModelRequest {
 if(!c.input||!c.live)throw new Error('Only the six frozen interpretation cases can form requests');
 const base=entityRequest(c.input),system=base.messages[0].content,split=system.lastIndexOf('\n');
 // Keep the strict R1.1 output schema and validator. The new prompt/profile
 // makes the resolver's hypothesis-vs-evidence trust boundary explicit.
 const prefix=`Evaluation prompt ${R3_PROFILE}. Allowed relationships are competing typed HYPOTHESES, NOT approved factual answers. A quoted alias and type permission do not prove a relationship. Use only this recorded passage; follow negation, pronouns, component/base distinctions and checkpoint-specific scope. Return one relationship answering the focus only if stated by the passage; otherwise unresolved. Do not transfer tasks to neighbouring models, component models, base models or every checkpoint. Advertised purpose/support remains an unverified source claim, not demonstrated suitability. No outside knowledge.\n`;
 const request:ModelRequest={...base,messages:[{role:'system',content:prefix+system.slice(0,split)+'\n'+system.slice(split+1)},
  {role:'user',content:canonical({focus:c.question,...JSON.parse(base.messages[1].content)})}]};
 if(Buffer.byteLength(canonical(request))+256>POLICY.inputTokens)throw new Error('R3 bounded input reservation exceeded');
 return request;
}
export function validateUtility(value:unknown,c:EvalCase):{schema_valid:boolean;typed_valid:boolean;errors:unknown[]} {
 const request=utilityRequest(c),prompt=request.messages[0].content,schema=JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1));
 const check=new Ajv({strict:true,allErrors:true}).compile(schema),schema_valid=!!check(value),typed=validateEntityOutput(value,c.input!);
 return {schema_valid,typed_valid:typed.valid,errors:[...(check.errors??[]),...typed.errors]};
}
export function scoreOutput(c:EvalCase,value:unknown,metrics:{tokens:number|null;duration_ms:number|null;cost_microusd:number|null}={tokens:null,duration_ms:null,cost_microusd:null}):Record<string,any>{
 if(Object.values(metrics).some(v=>v!==null&&(!Number.isSafeInteger(v)||v<0)))throw new Error('Usage/cost metrics must be nonnegative integers or explicitly unknown');
 const checked=validateUtility(value,c),valid=checked.schema_valid&&checked.typed_valid,output=value as EntityOutput;
 const asserted=valid?outputTuple(output):null,baseline=deterministicBaseline(c);
 const correct=!!asserted&&c.expected.some(e=>tuple(e)===tuple(asserted)),abstention=valid&&output.status==='unresolved'&&c.resolution==='unresolved';
 const useful=correct&&!baseline.relationships.some(r=>tuple(r)===tuple(asserted!));
 let exact_span=false;try{verifySpan(JSON.parse(c.document.body).body,(value as any)?.evidence);exact_span=canonical((value as any)?.evidence)===canonical(c.input!.evidence);}catch{/* Report independently of schema. */}
 const mentions=[(value as any)?.subject,(value as any)?.object].filter(Boolean);
 const aliases_grounded=mentions.every(m=>c.input!.bindings.some(b=>b.aliases.some(a=>a.quote===m.alias)));
 return {case_id:c.id,...checked,exact_evidence_span:exact_span,aliases_source_grounded:aliases_grounded,exact_source_grounding:exact_span&&aliases_grounded,correct_relationship:correct,
  invalid_response:!valid,
  unsupported_or_wrong_relationship:valid&&!!asserted&&!correct,appropriate_unresolved:abstention,
  omission:valid&&output.status==='unresolved'&&c.resolution==='candidate',incremental_useful_candidate:useful,
  evaluation_acceptance:correct||abstention,canonical_admission:false,independent_factual_verification:false,
  ...metrics,cost_per_useful_candidate_usd:useful&&metrics.cost_microusd!==null?metrics.cost_microusd/1e6:null};
}
export function aggregateScores(scores:Record<string,any>[]):Record<string,unknown>{
 if(new Set(scores.map(s=>s.case_id)).size!==scores.length||scores.some(s=>!evaluationCases().some(c=>c.live&&c.id===s.case_id)))throw new Error('One result per frozen case only');
 const useful=scores.filter(s=>s.incremental_useful_candidate).length;
 const cost=scores.every(s=>s.cost_microusd!==null)?scores.reduce((n,s)=>n+s.cost_microusd,0):null;
 return {requests:scores.length,schema_valid:scores.filter(s=>s.schema_valid).length,source_grounded:scores.filter(s=>s.exact_source_grounding).length,
  correct_relationships:scores.filter(s=>s.correct_relationship).length,wrong_relationships:scores.filter(s=>s.unsupported_or_wrong_relationship).length,
  invalid_responses:scores.filter(s=>s.invalid_response).length,appropriate_unresolved:scores.filter(s=>s.appropriate_unresolved).length,
  additional_useful_candidates:useful,total_estimated_microusd:cost,cost_per_useful_candidate_usd:cost!==null&&useful?cost/1e6/useful:null,
  canonical_admission:false,cost_basis:'All supplied attempt costs including failures; null if any cost is unknown. Provider invoice reconciliation is separate.'};
}
export function contextRequirements(c:EvalCase):Record<string,unknown>{
 const input=c.input!;let start=input.evidence.start,end=input.evidence.end;
 for(const binding of input.bindings)for(const a of binding.aliases){start=Math.min(start,a.start);end=Math.max(end,a.end);}
 return {case_id:c.id,full_context_characters:input.context.quote.length,minimum_contiguous_alias_and_evidence_characters:end-start,
  note:'Lower bound for legal source spans, not a measured minimum for correct model interpretation. Sentence/heading ownership context may still be required.',
  permitted_hypotheses:input.allowed_relationships.length,
  exact_aliases_and_kinds_required:true,relation_choices:[...new Set(input.allowed_relationships.map(r=>r.relation))],
  relation_limitation:'These six cases vary owner/object under supports_capability. Cross-relation selection is covered offline, not a broader real-model relation benchmark.'};
}
export function evidenceOnly(input:EntityInput):EntityInput {
 const bindings=input.bindings.map(b=>({...b,aliases:b.aliases.filter(a=>a.start>=input.evidence.start&&a.end<=input.evidence.end)})).filter(b=>b.aliases.length);
 const refs=new Set(bindings.map(b=>b.ref));
 const result={...input,context:input.evidence,bindings,allowed_relationships:input.allowed_relationships.filter(r=>refs.has(r.subject_ref)&&(r.object_ref===null||refs.has(r.object_ref)))};
 validateEntityInput(result);return result;
}
export function createR3Proposal():Record<string,any>{
 const cases=evaluationCases(),selected=cases.filter(c=>c.live);
 const jobs=selected.map(c=>{
  const request_json=canonical(utilityRequest(c));return {case_id:c.id,input_sha256:sha256(canonical(c.input)),request_sha256:sha256(request_json),request_json,
   source:{source_id:c.document.source_id,path:c.document.path,revision:c.document.revision,content_sha256:c.document.content_hash,normalized_sha256:c.document.normalized_content_hash},
   maximum_attempts:1,reservation_microusd:8000,...contextRequirements(c)};
 });
 return {profile:R3_PROFILE,campaign_id:'trace-entity-r3-utility-proposal-001',starting_commit:R3_BASE,created_at:R3_CREATED,
  state:'proposal_only',activation_enabled:false,approval:null,existing_approvals_apply:false,corpus_sha256:corpusHash(cases),
  contract:ENTITY_CONTRACT,model:'deepseek-flash',thinking:'disabled',concurrency:1,maximum_lifetime_attempts:6,ceiling_microusd:50000,
  maximum_reserved_microusd:48000,input_token_limit:12000,output_token_limit:2000,timeout_ms:25000,jobs,
  tariff_reference:{status:'historical_reference_not_reverified_no_provider_access',reviewed_by_r2:'2026-10-25',input_peak_usd_per_million:0.3,output_peak_usd_per_million:1.2,
   expected_peak_max_per_request_microusd:6000,requires_fresh_model_pricing_balance_and_http_clock_checks:true},
  activation_requirements:{separate_owner_approval_of_manifest_hash_and_usd005:true,explicit_manual_start_and_end_utc_required:true,
   new_finite_campaign_ledger_required:true,dpapi_existing_operator_key_only:true,read_only_provider_preflight_only_after_authorisation:true,
   no_dispatch_implementation_in_r3:true,retain_r2_time_and_clock_guard_semantics:true,nightly_policy_unchanged:true,
   retain_existing_daily_usd005_and_lifetime_usd025:true,aggregate_prior_paid_attempt_ledgers_before_each_reservation:true},
  future_execution_controls:{no_retries:true,stop_on_first_schema_grounding_or_quality_failure:true,uncertain_billing_retains_full_reservation:true,
   durable_reservation_before_dispatch:true,one_lifetime_slot_per_case:true,restart_never_resends_uncertain_or_completed_jobs:true,
   append_only_attempt_audit:true,response_bytes_recorded_before_validation:true,manual_resume_after_review_required:true},
  admission:'evaluation_only_no_catalogue_or_canonical_writes',expected_live_results:null,paid_requests_in_this_task:0};
}
export function validateR3Proposal(value:unknown):void {
 if(canonical(value)!==canonical(createR3Proposal()))throw new Error('Frozen R3 proposal differs; require separately versioned review');
}
export function offlineReport():Record<string,any>{
 const cases=evaluationCases(),selected=cases.filter(c=>c.live);
 const mocks=selected.map(c=>{
  const response=c.expected.length?tupleOutput(c.input!,c.expected[0]):unresolved(c.input!);
  const response_json=canonical(response);
  return {case_id:c.id,provider:'mock',response_json,response_sha256:sha256(response_json),score:scoreOutput(c,response),
   ablation:{evidence_only_binding_count:evidenceOnly(c.input!).bindings.length,full_binding_count:c.input!.bindings.length}};
 });
 return {schema:'trace-entity-r3-offline-report-v1',corpus_sha256:corpusHash(cases),incumbent:baselineReport(cases,false),structural:baselineReport(cases,true),
  context_requirements:selected.map(contextRequirements),mock_replays:mocks,
  mock_interpretation:'Gold-derived mocks test scoring, validation and replay only. They demonstrate no real inference accuracy or incremental model utility.',
  live_evaluation:{state:'not_authorised_not_run',paid_requests:0,additional_useful_candidates:null,tokens:null,latency_ms:null,cost_per_useful_candidate:null},
  uncovered:['Independent model quality/performance','CPU/GPU execution','Negative/versioned runtime compatibility representation','True minimum context for real inference','General cross-relation inference','Broader historical/source coverage']};
}
export function replayMock(c:EvalCase,response_json:string,hash:string):Record<string,any>{
 if(sha256(response_json)!==hash)throw new Error('Stored response checksum mismatch');return scoreOutput(c,JSON.parse(response_json));
}
