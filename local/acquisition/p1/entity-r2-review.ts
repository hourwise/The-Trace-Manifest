import {createRequire} from 'node:module';
import {canonical,sha256} from '../core.ts';
import {entityRequest,validateEntityOutput} from './entity-r1.ts';
import type {EntityInput} from './entity-r1.ts';
import {ownedCapabilityCase,storedTypedMock} from './entity-r1-fixtures.ts';

// Independent JSON Schema implementation already pinned in the repository's
// root lockfile. No dependency installation or remote schema lookup is used.
const Ajv=createRequire(import.meta.url)('ajv');
export function generatedEntitySchema(input:EntityInput):Record<string,any> {
 const prompt=entityRequest(input).messages[0].content;
 return JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1));
}
export function schemaValidation(value:unknown,input:EntityInput):{valid:boolean;errors:unknown[]} {
 const check=new Ajv({strict:true,allErrors:true}).compile(generatedEntitySchema(input));
 return {valid:!!check(value),errors:check.errors??[]};
}
export function reviewEntityOutput(value:unknown,input=ownedCapabilityCase()):Record<string,any> {
 const schema=schemaValidation(value,input),typed=validateEntityOutput(value,input),output=value as any,expected=storedTypedMock();
 return {json_schema_valid:schema.valid,typed_validator_valid:typed.valid,schema_errors:schema.errors,typed_errors:typed.errors,
  exact_evidence_span:canonical(output?.evidence??null)===canonical(input.evidence),
  expected_subject:output?.subject?.ref===expected.subject?.ref&&output?.subject?.kind==='model_family',
  expected_relation:output?.relation==='supports_capability',expected_object:output?.object?.ref===expected.object?.ref&&output?.object?.kind==='capability',
  semantically_agrees_with_mock:typed.valid&&output?.status==='candidate'&&output.subject.ref===expected.subject!.ref&&output.relation===expected.relation&&output.object?.ref===expected.object!.ref,
  identical_to_mock:canonical(value)===canonical(expected),status:output?.status??null,
  factual_verification:'not_established_by_schema_or_fixture_agreement',canonical_admission:false,
  missing_context_live_test:'not_run_single_context_present_request',unsupported_assertions:'Closed schema rejects extra fields/refs/relations; independent factual review still required'};
}
export function reviewedInputHash():string{return sha256(canonical(ownedCapabilityCase()));}
export function sourceIntegrationReview():Record<string,unknown> {
 const input=ownedCapabilityCase(),schema=generatedEntitySchema(input),body=JSON.parse(input.document.body).body;
 return {review_schema:'trace-entity-r2-source-integration-v1',request_sha256:sha256(canonical(entityRequest(input))),input_sha256:reviewedInputHash(),
  schema_sha256:sha256(canonical(schema)),bindings_sha256:sha256(canonical(input.bindings)),context_sha256:sha256(input.context.quote),
  source:{locator:input.document.source_url,revision:input.document.revision,normalized_hash:input.document.normalized_content_hash},
  context:{start:input.context.start,end:input.context.end,characters:input.context.quote.length,exact_source_match:body.slice(input.context.start,input.context.end)===input.context.quote,
   model_collection_statement_present:input.context.quote.includes('SeamlessM4T is a collection of models'),owner_task_statement_present:input.context.quote.includes('SeamlessM4T enables multiple tasks'),s2tt_bullet_present:input.context.quote.includes(input.evidence.quote)},
  source_supported:['The stored section names SeamlessM4T and lists S2TT among its supported tasks'],
  manually_reviewed:['Assign model_family to the source-described model collection','Choose local review reference names','Bind this S2TT bullet to that model-family subject and supports_capability relation'],
  not_established:['Canonical model identity or checkpoint/release','Independent capability verification','Runtime or hardware compatibility','Live model performance with missing context'],
  output_subject_types:['model_family'],output_object_types:['capability'],allowed_relationships:input.allowed_relationships,
  canonical_identity_grants:0,binding_trust_boundary:'Generic R1 trusts supplied bindings; the R2 manifest fixes the exact independently reviewed roster/input/request hashes',
  schema_enforcement:'JSON-object API mode does not enforce this schema server-side; independent AJV plus the R1 validator enforce it locally'};
}
