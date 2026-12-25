import {readFileSync} from 'node:fs';
import {canonical,sha256,validateDocument,verifySpan,sourceId} from '../core.ts';
import type {Document} from '../core.ts';
import {requestBody,validateMapping} from '../model.ts';
import type {MapInput} from '../model.ts';
import type {Bullet} from '../extract.ts';
import {ENTITY_CONTRACT,validateEntityInput} from './entity-r1.ts';
import type {EntityInput,EntityOutput,EntityBinding} from './entity-r1.ts';

export function preservedFailure():{fixture:any;document:Document;input:MapInput;mapping:any} {
 const fixture=JSON.parse(readFileSync(new URL('../fixtures/entity-r1/paid-failure.json',import.meta.url),'utf8'));
 const documents:Document[]=JSON.parse(readFileSync(new URL('../fixtures/p1-historical.json',import.meta.url),'utf8')).documents;
 const document=documents.find(d=>d.path===fixture.source_path&&d.revision===fixture.input_metadata.source_revision&&d.source_id===sourceId(fixture.input_metadata.source));
 if(!document)throw new Error('Preserved source snapshot missing');validateDocument(document);
 const input:MapInput={...fixture.input_metadata,body:JSON.parse(document.body).body};
 if(document.normalized_content_hash!==input.source_hash||sha256(fixture.original_response_json)!==fixture.original_response_sha256||
  sha256(fixture.original_request_json)!==fixture.original_request_sha256||canonical(requestBody(input))!==fixture.original_request_json)throw new Error('Preserved input/prompt/response bytes changed');
 return {fixture,document,input,mapping:JSON.parse(JSON.parse(fixture.original_response_json).choices[0].message.content)};
}
export function reproduceFailure():Record<string,unknown> {
 const {fixture,input,mapping}=preservedFailure();verifySpan(input.body,mapping.span);
 const request=JSON.parse(fixture.original_request_json),user=JSON.parse(request.messages[1].content);
 return {legacy_validation:validateMapping(mapping,input),source_span_exact:canonical(mapping.span)===canonical(input.bullet),
  source_grounded_entities:mapping.entities.filter((e:string)=>mapping.span.quote.includes(e)),
  rejected_entities:mapping.entities.filter((e:string)=>!input.aliases.includes(e)),legal_legacy_aliases:input.aliases.filter(a=>input.bullet.quote.includes(a)),
  original_request_sha256:fixture.original_request_sha256,original_response_sha256:fixture.original_response_sha256,
  prompt_includes_full_source_body:Object.hasOwn(user,'body'),prompt_includes_owner_context:Object.hasOwn(user,'context'),
  original_user_fields:Object.keys(user).sort(),original_system_prompt:request.messages[0].content,
  finding:'Original JSON schema declares entities as unconstrained strings; hidden validator requires exact supplied aliases within the bullet. Empty entities is the only valid legacy entity selection here.'};
}
function span(body:string,quote:string,from=0):Bullet {
 const start=body.indexOf(quote,from);if(start<0)throw new Error('Fixture source mention missing');return {start,end:start+quote.length,quote};
}
export function ownedCapabilityCase():EntityInput {
 const {document,input}=preservedFailure(),body=input.body;
 const start=body.indexOf('### SeamlessM4T'),end=body.indexOf('### Kosmos-2',start);
 if(start<0||end<start)throw new Error('Source ownership section missing');
 const context={start,end,quote:body.slice(start,end)};
 const model:EntityBinding={ref:'local-review:model-family:seamlessm4t',kind:'model_family',canonical_id:null,aliases:[span(body,'SeamlessM4T',start)]};
 const capability:EntityBinding={ref:'local-review:capability:speech-to-text-translation',kind:'capability',canonical_id:null,
  aliases:[span(body,'Speech-to-text translation',input.bullet.start),span(body,'S2TT',input.bullet.start)]};
 const project:EntityBinding={ref:document.source_id,kind:'software_project',canonical_id:null,
  aliases:input.aliases.flatMap(alias=>{const index=body.indexOf(alias,start);return index>=start&&index+alias.length<=end?[{start:index,end:index+alias.length,quote:alias}]:[];})};
 const result:EntityInput={schema_version:ENTITY_CONTRACT,document,evidence:input.bullet,context,bindings:[project,model,capability],
  allowed_relationships:[{subject_ref:model.ref,relation:'supports_capability',object_ref:capability.ref}]};
 validateEntityInput(result);return result;
}
export function unownedCapabilityCase():EntityInput {
 const input=ownedCapabilityCase();input.context=input.evidence;input.bindings=input.bindings.filter(b=>b.kind==='capability');input.allowed_relationships=[];
 validateEntityInput(input);return input;
}
export function softwareMentionCase():EntityInput {
 const {document,input}=preservedFailure(),quote='This is a significant change targeted at making users of the Hugging Face Hub, `transformers`, and any downstream library leveraging it safer.';
 const evidence=span(input.body,quote),alias=span(input.body,'transformers',evidence.start);
 const result:EntityInput={schema_version:ENTITY_CONTRACT,document,evidence,context:evidence,
  bindings:[{ref:document.source_id,kind:'software_project',canonical_id:null,aliases:[alias]}],allowed_relationships:[{subject_ref:document.source_id,relation:'mentions_subject',object_ref:null}]};
 validateEntityInput(result);return result;
}
export function storedTypedMock():EntityOutput {
 const fixture=JSON.parse(readFileSync(new URL('../fixtures/entity-r1/typed-mock-response.json',import.meta.url),'utf8'));
 if(fixture.provider!=='mock'||fixture.paid_inference!==false)throw new Error('Offline mock fixture required');return fixture.output;
}
