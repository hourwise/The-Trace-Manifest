import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import './helpers.ts';
import {canonical,sha256,verifySpan} from '../core.ts';
import {evaluationCases} from '../p1/entity-r3-fixtures.ts';
import {deterministicBaseline,scoreOutput,tupleOutput,validateUtility} from '../p1/entity-r3.ts';
import {analyseResponse} from '../p1/entity-r4.ts';
import {frozenExperiment} from '../p1/entity-r4-profile.ts';

const fixture=JSON.parse(readFileSync(new URL('../fixtures/entity-r4/recorded-live-response.json',import.meta.url),'utf8'));
const c=evaluationCases().find(c=>c.id==='audio-component-owner')!;
const reply=JSON.parse(fixture.raw_response_text),output=JSON.parse(reply.choices[0].message.content);

test('genuine R4 response preserves the paid request identity and source-bound MOSS ownership',()=>{
 const job=frozenExperiment().jobs.find((j:any)=>j.case_id===c.id);
 assert.equal(fixture.provider,'live');assert.equal(fixture.paid_request_already_completed,true);
 assert.equal(fixture.manifest_sha256,'1fb7fb6042bc6f9ec936c4fbe6b339873866139adda562ea4cb829f852cd3628');
 assert.equal(fixture.execution_sha256,'7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0');
 assert.equal(fixture.request_sha256,job.request_sha256);
 assert.equal(sha256(fixture.raw_response_text),'66b35b538d085feafe1b3831d5bb805515b59f3fd89e250ee9b4d5d6561b387d');
 assert.equal(fixture.response_sha256,sha256(fixture.raw_response_text));
 verifySpan(JSON.parse(c.document.body).body,output.evidence);
 assert.equal(output.evidence.start,4799);assert.equal(output.evidence.end,5325);
 assert.equal(output.subject.ref,'eval:moss');assert.equal(output.subject.kind,'model_family');
 assert.equal(output.relation,'supports_capability');assert.equal(output.object.ref,'eval:transcription');
 assert.equal(output.uncertainty,'source_claim_unverified');assert.match(c.input!.context.quote,/Qwen3 language model/);
 assert.equal(validateUtility(output,c).schema_valid,true);assert.equal(validateUtility(output,c).typed_valid,true);
});

test('genuine R4 offline replay adds one interpretation over the baseline while billing remains uncertain',()=>{
 const a=analyseResponse(c,fixture.raw_response_text,fixture.duration_ms),b=analyseResponse(c,fixture.raw_response_text,fixture.duration_ms);
 assert.equal(canonical(a),canonical(b));assert.equal(a.quality_pass,true);
 assert.equal(a.score.incremental_useful_candidate,true);assert.equal(deterministicBaseline(c).relationships.length,0);
 assert.deepEqual(a.usage,{input_tokens:2619,output_tokens:225,cache_hit_tokens:0,total_tokens:2844});
 assert.equal(fixture.duration_ms,2196);assert.equal(a.conservative_token_charge_microusd,1056);
 assert.equal(a.calculated_provider_cost_usd,0.00052785);assert.equal(a.provider_invoice_verified,false);
 assert.equal(fixture.billing.state,'uncertain');assert.equal(fixture.billing.retained_reservation_microusd,8000);
 assert.equal(fixture.billing.provider_invoice_verified,false);assert.equal(a.canonical_admission,false);
 assert.equal(Object.hasOwn(reply.choices[0].message,'reasoning_content'),false);
 assert.equal(Object.hasOwn(reply.choices[0].message,'tool_calls'),false);
});

test('source-quoted component attribution remains a quality error rather than weakening the genuine result validator',()=>{
 const wrong=c.input!.allowed_relationships.find(r=>r.subject_ref==='eval:qwen-component'&&r.object_ref==='eval:transcription')!;
 const value=tupleOutput(c.input!,wrong),validation=validateUtility(value,c),score=scoreOutput(c,value);
 assert.equal(validation.schema_valid,true);assert.equal(validation.typed_valid,true);assert.equal(score.exact_source_grounding,true);
 assert.equal(score.correct_relationship,false);assert.equal(score.incremental_useful_candidate,false);assert.equal(score.canonical_admission,false);
});
