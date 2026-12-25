import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import './helpers.ts';
import {canonical,sha256,verifySpan} from '../core.ts';
import {entityRequest,validateEntityInput,validateEntityOutput} from '../p1/entity-r1.ts';
import {evaluationCases,corpusHash} from '../p1/entity-r3-fixtures.ts';
import {baselineReport,deterministicBaseline,utilityRequest,validateUtility,scoreOutput,tupleOutput,unresolved,
 createR3Proposal,validateR3Proposal,offlineReport,replayMock,evidenceOnly,aggregateScores} from '../p1/entity-r3.ts';
import {reviewRecordedR2,reviewHistoricalBaseline} from '../p1/entity-r3-review.ts';

const clone=<T>(v:T):T=>JSON.parse(canonical(v));
const cases=evaluationCases(),live=cases.filter(c=>c.live);
const fixture=JSON.parse(readFileSync(new URL('../fixtures/entity-r3/frozen-identities.json',import.meta.url),'utf8'));

test('20 source-grounded cases cover metadata, history, purpose, runtime, quantisation and explicit uncertainty',()=>{
 assert.equal(cases.length,20);assert.equal(live.length,6);assert.equal(new Set(cases.map(c=>c.id)).size,20);
 assert.equal(corpusHash(),fixture.corpus_sha256);
 assert.equal(cases.filter(c=>c.resolution==='unsupported_contract').length,4);
 for(const c of cases)if(c.input){validateEntityInput(c.input);verifySpan(JSON.parse(c.document.body).body,c.input.evidence);assert.ok(c.input.bindings.every(b=>b.canonical_id===null));}
 assert.ok(cases.some(c=>c.category.includes('historical')));assert.ok(cases.some(c=>c.category.includes('quantisation')));
 assert.ok(cases.some(c=>c.id==='coding-owner'));assert.ok(cases.some(c=>c.id==='image-owner'));assert.ok(cases.some(c=>c.id==='audio-component-owner'));
});

test('incumbent and strengthened baselines have explicit, reproducible denominators and zero wrong relationships',()=>{
 const old=baselineReport(cases,false),next=baselineReport();
 assert.equal(old.resolved_positive_cases,6);assert.equal(next.resolved_positive_cases,9);assert.equal(next.positive_target_cases,14);
 assert.equal(next.omissions,5);assert.equal(next.incorrect_relationships,0);assert.equal(next.precision,1);assert.equal(next.appropriate_unresolved_cases,6);
 assert.equal(canonical(next),canonical(baselineReport()));
 for(const c of cases){const changed=clone(c);changed.expected=[];changed.id='unrelated';changed.question='wrong';changed.note='wrong';assert.deepEqual(deterministicBaseline(changed),deterministicBaseline(c));}
});

test('R2 genuine source, request, response and schema replay independently; no incremental utility is claimed',()=>{
 const review=reviewRecordedR2();assert.equal(review.json_schema_valid,true);assert.equal(review.typed_valid,true);
 assert.equal(review.permitted_relationships,1);assert.equal(review.additional_useful_candidates_over_structural_baseline,0);
 assert.equal(review.cost_per_incremental_useful_candidate,null);assert.equal(review.total_tokens,1450);
 assert.equal(review.original_failure.source_span_exact,true);assert.equal(review.original_failure.legacy_validation.valid,false);
 assert.equal(review.original_failure.rejected_entities.length,2);
});

test('P0 package and P1 candidate grouping independently reproduce from unchanged evidence',()=>{
 const review=reviewHistoricalBaseline() as any;assert.equal(review.package.candidates,1470);
 assert.equal(review.quality.grouped_catalogue_records,249);assert.equal(review.quality.evidence_review_bundles,10);
 assert.equal(review.quality.unresolved_bundles,15);assert.equal(review.quality.deterministic_unmatched_bullets,226);
});

test('structural ownership uses the nearest heading, not any earlier heading with the task',()=>{
 const c=clone(cases.find(c=>c.id==='r2-task-list')!),input=c.input!;
 // A wrong heading alias is still an exact source-bound entity, but is not the
 // nearest heading above this task. Do not transfer ownership across sections.
 const extra=input.bindings.find(b=>b.kind==='software_project')!;
 extra.kind='model_family';input.allowed_relationships.push({...input.allowed_relationships[0],subject_ref:extra.ref});
 assert.deepEqual(deterministicBaseline(c).relationships,[input.allowed_relationships[0]]);
});

test('six live proposals have competing legal hypotheses with no gold tuples or evaluation annotations in the wire request',()=>{
 for(const c of live){
  const req=utilityRequest(c),user=JSON.parse(req.messages[1].content);
  assert.ok(c.input!.allowed_relationships.length>=2);assert.ok(c.input!.allowed_relationships.some(r=>!c.expected.some(e=>canonical(e)===canonical(r))));
  assert.deepEqual(Object.keys(user).sort(),['allowed_relationships','bindings','context','evidence','focus','schema_version']);
  assert.match(req.messages[0].content,/HYPOTHESES, NOT approved factual answers/);
  assert.equal(req.model,'deepseek-flash');assert.deepEqual(req.thinking,{type:'disabled'});assert.equal(req.max_tokens,2000);assert.equal(req.stream,false);
  assert.ok(Buffer.byteLength(canonical(req))+256<=12000);
  const changed=clone(c);changed.expected=[];changed.note='SECRET_GOLD';assert.deepEqual(utilityRequest(changed),req);
 }
});

test('every permitted hypothesis passes the identical strict R1 schema and validator, but wrong ownership fails quality review',()=>{
 for(const c of live){
  for(const r of c.input!.allowed_relationships){
   const output=tupleOutput(c.input!,r),validation=validateUtility(output,c),score=scoreOutput(c,output);
   assert.equal(validation.schema_valid,true);assert.equal(validation.typed_valid,true);assert.equal(score.exact_source_grounding,true);
   const correct=c.expected.some(e=>canonical(e)===canonical(r));assert.equal(score.correct_relationship,correct);assert.equal(score.unsupported_or_wrong_relationship,!correct);
   assert.equal(score.canonical_admission,false);assert.equal(score.independent_factual_verification,false);
  }
 }
});

test('negated runtime statement has no affirmative gold tuple despite correctly quoted model and capability aliases',()=>{
 const c=live.find(c=>c.id==='runtime-negation')!;assert.match(c.input!.evidence.quote,/native realtime streaming is not yet supported/);
 assert.equal(scoreOutput(c,unresolved(c.input!)).appropriate_unresolved,true);
 for(const r of c.input!.allowed_relationships){const s=scoreOutput(c,tupleOutput(c.input!,r));assert.equal(s.evaluation_acceptance,false);assert.equal(s.incremental_useful_candidate,false);}
});

test('abstention is schema-valid but scored as omission when source supplies a supported target',()=>{
 for(const c of live.filter(c=>c.expected.length)){
  const s=scoreOutput(c,unresolved(c.input!));assert.equal(s.schema_valid,true);assert.equal(s.omission,true);assert.equal(s.appropriate_unresolved,false);
 }
});

test('source-grounded wrong type, invented identity, hallucinated alias, canonical grants and version changes stay rejected',()=>{
 const c=live[0],original=tupleOutput(c.input!,c.expected[0]);
 const mutations=[(o:any)=>{o.subject.kind='software_project';},(o:any)=>{o.subject.ref='canonical:invented';},(o:any)=>{o.object.kind='software_project';},
  (o:any)=>{o.object.alias='hallucinated';},(o:any)=>{o.canonical_id='invented';},(o:any)=>{o.uncertainty='verified';},(o:any)=>{o.schema_version='trace-entity-mapping-r2';},(o:any)=>{o.relation='executes_on';}];
 for(const mutate of mutations){const output=clone(original);mutate(output);const s=scoreOutput(c,output);assert.equal(s.schema_valid,false);assert.equal(s.typed_valid,false);assert.equal(s.incremental_useful_candidate,false);assert.equal(s.exact_evidence_span,true);}
});

test('exact span corruption is distinguished from schema compliance and a source-grounded wrong relationship',()=>{
 const c=live[0],output=tupleOutput(c.input!,c.expected[0]);output.evidence={...output.evidence,start:output.evidence.start+1};
 const s=scoreOutput(c,output);assert.equal(s.exact_evidence_span,false);assert.equal(s.schema_valid,false);assert.equal(s.typed_valid,false);
});

test('cross-relation permissions do not supply factual acceptance; focus and source review remain independent',()=>{
 const c=clone(cases.find(c=>c.id==='native-integration')!);c.live=true;
 c.input!.allowed_relationships.push({subject_ref:'eval:transformers',relation:'mentions_subject',object_ref:null});
 validateEntityInput(c.input!);const mention=tupleOutput(c.input!,c.input!.allowed_relationships[1]);
 assert.equal(validateUtility(mention,c).schema_valid,true);assert.equal(scoreOutput(c,mention).correct_relationship,false);
 assert.equal(scoreOutput(c,tupleOutput(c.input!,c.expected[0])).correct_relationship,true);
});

test('removed owner context removes legal ownership bindings and cannot be repaired with model memory',()=>{
 const c=cases.find(c=>c.id==='r2-task-list')!,ablated=evidenceOnly(c.input!);
 assert.equal(ablated.allowed_relationships.length,0);assert.equal(validateEntityOutput(unresolved(ablated),ablated).valid,true);
 assert.equal(validateEntityOutput(tupleOutput(c.input!,c.expected[0]),ablated).valid,false);
 for(const testCase of live){const a=evidenceOnly(testCase.input!);validateEntityInput(a);assert.ok(a.context.quote.length<=testCase.input!.context.quote.length);}
});

test('binding role/alias information is mandatory; no broadening is needed for useful output',()=>{
 const input=clone(live[0].input!);input.bindings[0].canonical_id='invented' as any;assert.throws(()=>validateEntityInput(input));
 const wrong=clone(live[0].input!);wrong.bindings.find(b=>b.kind==='capability')!.kind='artefact';assert.throws(()=>validateEntityInput(wrong));
 const invented=clone(live[0].input!);invented.bindings[0].aliases[0].quote='invented';assert.throws(()=>validateEntityInput(invented));
});

test('stored mock responses replay byte-for-byte without provider access and never impersonate a live result',()=>{
 const a=offlineReport(),b=offlineReport();assert.equal(canonical(a),canonical(b));
 for(const r of a.mock_replays){assert.equal(r.provider,'mock');const c=live.find(c=>c.id===r.case_id)!;
  assert.deepEqual(replayMock(c,r.response_json,r.response_sha256),r.score);assert.throws(()=>replayMock(c,r.response_json+' ',r.response_sha256));}
 assert.equal(a.live_evaluation.additional_useful_candidates,null);assert.equal(a.live_evaluation.paid_requests,0);
});

test('utility denominator excludes abstentions, deterministic facts and incorrect claims; failures still cost money',()=>{
 const scores=live.map(c=>scoreOutput(c,c.expected.length?tupleOutput(c.input!,c.expected[0]):unresolved(c.input!),{tokens:100,duration_ms:50,cost_microusd:10}));
 const total=aggregateScores(scores);assert.equal(total.additional_useful_candidates,5);assert.equal(total.appropriate_unresolved,1);assert.equal(total.cost_per_useful_candidate_usd,60/1e6/5);
 const wrong=scoreOutput(live[0],tupleOutput(live[0].input!,live[0].input!.allowed_relationships.find(r=>!live[0].expected.some(e=>canonical(e)===canonical(r)))!),{tokens:100,duration_ms:50,cost_microusd:10});
 assert.equal(aggregateScores([wrong]).cost_per_useful_candidate_usd,null);assert.equal(aggregateScores([{...wrong,cost_microusd:null}]).total_estimated_microusd,null);
 assert.throws(()=>aggregateScores([scores[0],scores[0]]));
 assert.throws(()=>scoreOutput(live[0],unresolved(live[0].input!),{tokens:1,duration_ms:1,cost_microusd:-1}));
 assert.throws(()=>scoreOutput(live[0],unresolved(live[0].input!),{tokens:NaN,duration_ms:1,cost_microusd:null}));
});

test('immutable proposal fixes six requests, budget reservations and forward-only prompt; historical contracts are unchanged',()=>{
 const p=createR3Proposal();assert.equal(sha256(canonical(p)),fixture.manifest_sha256);validateR3Proposal(p);
 assert.deepEqual(p.jobs.map((j:any)=>({case_id:j.case_id,request_sha256:j.request_sha256})),fixture.requests);
 assert.equal(p.ceiling_microusd,50000);assert.equal(p.maximum_lifetime_attempts,6);assert.equal(p.maximum_reserved_microusd,48000);
 assert.equal(p.jobs.reduce((n:number,j:any)=>n+j.reservation_microusd,0),48000);
 assert.equal(p.activation_enabled,false);assert.equal(p.approval,null);assert.equal(p.existing_approvals_apply,false);
 assert.equal(p.activation_requirements.retain_existing_daily_usd005_and_lifetime_usd025,true);
 for(const change of [(p:any)=>p.ceiling_microusd++,(p:any)=>p.jobs.pop(),(p:any)=>p.approval='old-R2',(p:any)=>p.activation_enabled=true,(p:any)=>p.jobs[0].request_json+=' ']){const bad=clone(p);change(bad);assert.throws(()=>validateR3Proposal(bad));}
 const r2=cases.find(c=>c.id==='r2-task-list')!;assert.equal(sha256(canonical(entityRequest(r2.input!))),'a273875c81010c611a12a46d10ce9b5c4ec9507ba34ba0707168c6e184217a29');
});

test('no approval, paid run or credential path exists in the R3 command, even with old owner flags',()=>{
 const tsx=createRequire(import.meta.url).resolve('tsx/cli'),cli=fileURLToPath(new URL('../p1/entity-r3-cli.ts',import.meta.url));
 for(const args of [['run'],['approve','--approve-usd005'],['prepare','--dispatch-one']]){
  assert.throws(()=>execFileSync(process.execPath,[tsx,cli,...args],{env:process.env,stdio:'pipe',windowsHide:true}),e=>String((e as any).stderr).includes('no activation/approval/dispatch command'));
 }
});
