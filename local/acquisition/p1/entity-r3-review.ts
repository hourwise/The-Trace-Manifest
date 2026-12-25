import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonical,sha256,verifySpan} from '../core.ts';
import {ownedCapabilityCase,reproduceFailure} from './entity-r1-fixtures.ts';
import {validateEntityOutput,entityRequest} from './entity-r1.ts';
import {schemaValidation} from './entity-r2-review.ts';
import {validateR2Manifest,LEGACY_STATE_HASH} from './entity-r2.ts';
import {readProtectedPilotState} from './entity-r1-protection.ts';
import {deterministicBaseline} from './entity-r3.ts';
import {verifyPackage} from '../packages.ts';
import {qualityAudit} from './catalogue.ts';

export const R2_MANIFEST_HASH='925827ef06d0988eb21eb04720f55a6f6a78c014378e1258221f2d20529ae399';
export const R2_RESPONSE_HASH='cad85aeb6d7aa736115f1866cf483c849495eed5da145ad45fb5b85082287ca8';
export function reviewHistoricalBaseline():Record<string,unknown>{
 const dir=new URL('../examples/TRACE-KNOW-20261025-0001/',import.meta.url);
 const lines=(name:string)=>readFileSync(new URL(name,dir),'utf8').trim().split('\n').map(s=>JSON.parse(s));
 const result=verifyPackage(fileURLToPath(dir));
 if(result.payload_sha256!=='1e82ec69214388058c3060e34b3576c81e2b860a4832799b78549b66cca7c4aa'||result.candidates!==1470)throw new Error('P0 preserved package changed');
 return {package:result,quality:qualityAudit(lines('items.jsonl'),lines('sources.jsonl')),
  interpretation:'P0 fixture mappings are mock. P1 grouping controls review volume; neither demonstrates model-assisted semantic extraction. No catalogue was opened for writes.'};
}
export function reviewRecordedR2():Record<string,any>{
 const fixture=JSON.parse(readFileSync(new URL('../fixtures/entity-r2/recorded-live-response.json',import.meta.url),'utf8'));
 const input=ownedCapabilityCase(),response=JSON.parse(fixture.response_json),output=JSON.parse(response.choices[0].message.content);
 if(sha256(fixture.response_json)!==R2_RESPONSE_HASH||fixture.response_sha256!==R2_RESPONSE_HASH||fixture.manifest_sha256!==R2_MANIFEST_HASH||
  fixture.request_sha256!==sha256(canonical(entityRequest(input)))||fixture.provider!=='live'||!fixture.paid_request_already_completed)throw new Error('Preserved R2 fixture identity mismatch');
 verifySpan(JSON.parse(input.document.body).body,output.evidence);
 const typed=validateEntityOutput(output,input),schema=schemaValidation(output,input);
 if(!typed.valid||!schema.valid)throw new Error('R2 schema/validator replay failed');
 const b=deterministicBaseline({document:input.document,input});
 const u=response.usage;
 return {manifest_sha256:R2_MANIFEST_HASH,request_sha256:fixture.request_sha256,response_sha256:R2_RESPONSE_HASH,
  json_schema_valid:schema.valid,typed_valid:typed.valid,exact_span:true,permitted_relationships:input.allowed_relationships.length,
  deterministic_relationships:b.relationships,additional_useful_candidates_over_structural_baseline:0,
  interpretation:'Genuine typed compliance on one preselected tuple; no demonstrated incremental utility.',
  source_scope:'Stored Transformers v4.35.0 SeamlessM4T heading and task list; reviewed local family/capability types, no canonical IDs.',
  input_tokens:u.prompt_tokens,output_tokens:u.completion_tokens,total_tokens:u.total_tokens,
  recorded_latency_ms:1224,conservative_ledger_microusd:548,recorded_sunday_estimate_usd:0.00027375,
  cost_per_incremental_useful_candidate:null,paid_requests_in_this_review:0,canonical_admission:false,
  original_failure:reproduceFailure()};
}
export function protectedState(root:string):Record<string,any>{
 const legacy=readProtectedPilotState(join(root,'state/catalogue.sqlite'));
 if(legacy.state_sha256!==LEGACY_STATE_HASH)throw new Error('Original pilot protected state changed');
 // Read-only handles only: never instantiate R2Ledger or Store on evidence.
 const db=new DatabaseSync(join(root,'state/entity-r2-one-request.sqlite'),{readOnly:true});
 try{
  const rows=Object.fromEntries(['proposal','approval','attempt','events'].map(table=>[table,db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()])) as Record<string,any[]>;
  const p=rows.proposal[0],a=rows.attempt[0],approval=JSON.parse(rows.approval[0]?.json??'null');
  if(!p||p.sha256!==R2_MANIFEST_HASH||sha256(p.json)!==R2_MANIFEST_HASH)throw new Error('R2 frozen proposal changed');
  const manifest=JSON.parse(p.json);validateR2Manifest(manifest);
  if(!approval||approval.manifest_sha256!==p.sha256||approval.ceiling_microusd!==10000||approval.maximum_attempts!==1||
   approval.request_sha256!==manifest.request_sha256||!a||a.provider!=='live'||a.state!=='completed_review_only'||a.attempt_count!==1||a.charged_microusd!==548||a.uncertain||
   a.response_sha256!==R2_RESPONSE_HASH||sha256(a.response_json)!==R2_RESPONSE_HASH)throw new Error('R2 approval or terminal attempt changed');
  const events=rows.events.map(e=>JSON.parse(e.event_json));
  if(events.filter(e=>e.event==='http_post_dispatch_started').length!==1)throw new Error('R2 paid dispatch count changed');
  const fixture=JSON.parse(readFileSync(new URL('../fixtures/entity-r2/recorded-live-response.json',import.meta.url),'utf8'));
  if(fixture.response_json!==a.response_json)throw new Error('R2 live evidence differs from permanent fixture');
  const report=reviewRecordedR2(),recordedResult=JSON.parse(a.result_json);
  if(recordedResult.usage.input_tokens!==report.input_tokens||recordedResult.usage.output_tokens!==report.output_tokens||a.duration_ms!==report.recorded_latency_ms||
   recordedResult.calculated_provider_cost_usd!==report.recorded_sunday_estimate_usd)throw new Error('R2 metrics mismatch');
  const evidence_files=['manifest.canonical.json','request.wire.json','result.json','replay.json','source-review.json','status.json'].map(name=>({name,sha256:sha256(readFileSync(join(root,'reports/entity-r2',name)))}));
  if(evidence_files[0].sha256!==R2_MANIFEST_HASH||evidence_files[1].sha256!==manifest.request_sha256)throw new Error('R2 evidence file mismatch');
  const r2_hash=sha256(canonical(rows));
  return {legacy,r2:{logical_state_sha256:r2_hash,paid_attempts:1,charged_microusd:548,approval_exhausted:true,response_sha256:R2_RESPONSE_HASH,evidence_files},
   combined_ledger_microusd:689,aggregate_sha256:sha256(canonical({legacy,r2_hash,evidence_files}))};
 }finally{db.close();}
}
