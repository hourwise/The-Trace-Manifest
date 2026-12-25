import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import './helpers.ts'; // Blocks every real fetch before any test executes.
import {APPROVED,canonical,document,sha256} from '../core.ts';
import {MAP_RELEASE_SCHEMA,requestBody,validateMapping} from '../model.ts';
import {ENTITY_CONTRACT,ENTITY_KINDS,entityCandidate,entityRequest,replayOffline,storeOfflineReplay,supersessionProposal,validateEntityInput,validateEntityOutput} from '../p1/entity-r1.ts';
import type {EntityInput,EntityOutput} from '../p1/entity-r1.ts';
import {ownedCapabilityCase,preservedFailure,reproduceFailure,softwareMentionCase,storedTypedMock,unownedCapabilityCase} from '../p1/entity-r1-fixtures.ts';

const clone=<T>(value:T):T=>JSON.parse(canonical(value));
test('permanent paid failure reproduces exact original prompt, response bytes, valid span and two rejected aliases',()=>{
 const {fixture,input,mapping}=preservedFailure(),result=reproduceFailure();
 assert.equal(sha256(canonical(requestBody(input))),'fd87b97c3845518bd6810efd00b409d88616c84f83b4379c3ae6e913cff478b5');
 assert.equal(sha256(fixture.original_response_json),'ce73e80cdc8ab31a8c282b8eb320ba61b4dd30d606c03531a412317f17db3cc7');
 assert.equal(validateMapping(mapping,input).valid,false);assert.equal(result.source_span_exact,true);
 assert.deepEqual(result.rejected_entities,['Speech-to-text translation','S2TT']);assert.deepEqual(result.legal_legacy_aliases,[]);
 assert.equal(result.prompt_includes_owner_context,false);assert.equal(result.prompt_includes_full_source_body,false);
 assert.deepEqual(result.original_user_fields,['aliases','bullet','task']);
});
test('legacy prompt exposes unconstrained strings while validator requires supplied aliases; empty is valid, arbitrary source strings are not',()=>{
 const {input,mapping}=preservedFailure();
 assert.deepEqual(MAP_RELEASE_SCHEMA.properties.entities.items,{type:'string'});
 assert.equal(validateMapping({...mapping,entities:[]},input).valid,true);
 assert.equal(validateMapping({...mapping,entities:['S2TT']},input).valid,false);
 assert.equal(validateMapping({...mapping,entities:['transformers']},input).valid,false); // Not in this bullet.
});
test('valid software aliases remain accepted by legacy rules and the typed software mention contract',()=>{
 const input=softwareMentionCase(),legacy=preservedFailure().input;
 assert.equal(validateMapping({label:'documentation',span:input.evidence,entities:['transformers']},{...legacy,bullet:input.evidence}).valid,true);
 const output:EntityOutput={schema_version:ENTITY_CONTRACT,status:'candidate',subject:{ref:input.document.source_id,kind:'software_project',alias:'transformers'},relation:'mentions_subject',object:null,evidence:input.evidence,uncertainty:'source_claim_unverified'};
 assert.equal(validateEntityOutput(output,input).valid,true);assert.equal(entityCandidate(input,output)?.canonical_subject_id,null);
});
test('source-reviewed capability fixture assigns S2TT to a capability object owned by SeamlessM4T, not the repository',()=>{
 const input=ownedCapabilityCase(),output=storedTypedMock();
 assert.equal(validateEntityOutput(output,input).valid,true);assert.equal(output.subject?.kind,'model_family');assert.equal(output.object?.kind,'capability');
 assert.equal(output.object?.alias,'S2TT');assert.notEqual(output.subject?.ref,input.document.source_id);
 const candidate=entityCandidate(input,output)!;assert.equal(candidate.admission_state,'not_admitted');assert.equal(candidate.verification_status,'unverified');assert.equal(candidate.requires_separate_approval,true);
});
test('source-grounded wrong-type and cross-binding aliases are rejected rather than added to the project alias list',()=>{
 const input=ownedCapabilityCase(),valid=storedTypedMock();
 const wrongType=clone(valid);wrongType.object!.kind='software_project';assert.equal(validateEntityOutput(wrongType,input).valid,false);
 const wrongOwner=clone(valid);wrongOwner.subject={ref:input.document.source_id,kind:'software_project',alias:'transformers'};
 assert.equal(validateEntityOutput(wrongOwner,input).valid,false);
 const wrongAlias=clone(valid);wrongAlias.subject={ref:input.document.source_id,kind:'software_project',alias:'S2TT'};
 assert.equal(validateEntityOutput(wrongAlias,input).valid,false);
});
test('hallucinated aliases, refs and canonical identity/governance injections fail strict validation',()=>{
 const input=ownedCapabilityCase(),valid=storedTypedMock();
 for(const mutate of [(v:any)=>{v.object.alias='Whisper';},(v:any)=>{v.object.ref='invented:capability';},(v:any)=>{v.subject.canonical_id='admitted-model-id';},(v:any)=>{v.admission_state='admitted';},(v:any)=>{v.uncertainty='verified';}]){
  const changed=clone(valid);mutate(changed);assert.equal(validateEntityOutput(changed,input).valid,false);
 }
});
test('invalid offsets, paraphrases, truncated quotations and altered alias locators fail exact source checks',()=>{
 const input=ownedCapabilityCase(),valid=storedTypedMock();
 for(const mutate of [(v:any)=>{v.evidence.start++;},(v:any)=>{v.evidence.quote='Speech translation';},(v:any)=>{v.evidence.end--;},(v:any)=>{v.evidence.start=-1;}]){
  const changed=clone(valid);mutate(changed);assert.equal(validateEntityOutput(changed,input).valid,false);
 }
 const badInput=clone(input);badInput.bindings[1].aliases[0].start++;assert.throws(()=>validateEntityInput(badInput));
});
test('wrong relationship type or software-to-model-capability reassignment is rejected in input and output',()=>{
 const input=ownedCapabilityCase(),valid=storedTypedMock(),output=clone(valid);output.relation='integrates_model';assert.equal(validateEntityOutput(output,input).valid,false);
 const bad=clone(input);bad.allowed_relationships[0].subject_ref=bad.document.source_id;assert.throws(()=>validateEntityInput(bad),/typed relationship/);
 const unknown:any=clone(valid);unknown.relation='verified_performance';assert.equal(validateEntityOutput(unknown,input).valid,false);
});
test('missing owner context yields explicit unresolved data and no candidate, never guessed repository ownership',()=>{
 const input=unownedCapabilityCase();assert.equal(validateEntityOutput(storedTypedMock(),input).valid,false);
 const output:EntityOutput={schema_version:ENTITY_CONTRACT,status:'unresolved',subject:null,relation:null,object:null,evidence:input.evidence,uncertainty:'insufficient_context'};
 assert.equal(validateEntityOutput(output,input).valid,true);assert.equal(entityCandidate(input,output),null);
 assert.equal(replayOffline(storeOfflineReplay(input,output)),null);
});
test('context-only software aliases cannot be presented as mentions inside the capability evidence',()=>{
 const input=ownedCapabilityCase();input.allowed_relationships=[{subject_ref:input.document.source_id,relation:'mentions_subject',object_ref:null}];
 assert.throws(()=>validateEntityInput(input),/inside evidence/);
});
test('versioned contract rejects legacy and unknown versions without changing the original validator or frozen request',()=>{
 const input=ownedCapabilityCase(),output=storedTypedMock(),legacy=preservedFailure();
 assert.equal(validateEntityOutput(legacy.mapping,input).valid,false);assert.equal(validateMapping(output,legacy.input).valid,false);
 assert.equal(validateEntityOutput({...output,schema_version:'trace-entity-mapping-r2' as any},input).valid,false);
 assert.throws(()=>entityRequest({...input,schema_version:'trace-entity-mapping-r2' as any}),/version/);
 assert.equal(sha256(canonical(requestBody(legacy.input))),legacy.fixture.original_request_sha256);
 assert.notEqual(sha256(canonical(entityRequest(input))),legacy.fixture.original_request_sha256);
});
test('revised prompt/schema constrain role-specific references, aliases, relations, exact spans and uncertainty',()=>{
 const request=entityRequest(ownedCapabilityCase()),system=request.messages[0].content;
 assert.ok(system.includes('Select ref, kind and alias ONLY'));assert.ok(system.includes('source repository is provenance'));
 assert.ok(system.includes('insufficient_context'));assert.ok(system.includes('oneOf'));assert.ok(system.includes('"enum":["Speech-to-text translation","S2TT"]'));
 assert.equal(request.thinking.type,'disabled');assert.equal(request.response_format.type,'json_object');assert.equal(request.stream,false);assert.ok(!('tools' in request));
});
test('independent offline replays are byte-identical and response variations do not mint new actionable fact identities',()=>{
 const input=ownedCapabilityCase(),output=storedTypedMock(),a=storeOfflineReplay(input,output),b=storeOfflineReplay(clone(input),clone(output));
 assert.equal(canonical(a),canonical(b));assert.deepEqual(replayOffline(a),entityCandidate(input,output));
 const alias=clone(output);alias.object!.alias='Speech-to-text translation';
 assert.equal(entityCandidate(input,alias)!.candidate_id,entityCandidate(input,output)!.candidate_id);
});
test('stored response or replay payload tampering fails, including a rehashed but semantically invalid output',()=>{
 const record=storeOfflineReplay(ownedCapabilityCase(),storedTypedMock());
 const broken=clone(record);broken.response_json+=' ';assert.throws(()=>replayOffline(broken));
 const rehashed=clone(record),bad=JSON.parse(rehashed.response_json);bad.object.kind='software_project';rehashed.response_json=canonical(bad);rehashed.response_sha256=sha256(rehashed.response_json);
 const {record_sha256,...payload}=rehashed;rehashed.record_sha256=sha256(canonical(payload));assert.throws(()=>replayOffline(rehashed));
});
test('source corrections create separate proposals and require explicit same-fact supersession without rewriting old candidates',async()=>{
 const input=ownedCapabilityCase(),output=storedTypedMock(),before=entityCandidate(input,output)!,prior=canonical(before);
 const content=JSON.parse(input.document.body);content.body+='\r\nOffline test correction marker.';
 const changed={...input,document:await document(APPROVED[4],input.document.source_url,input.document.revision,input.document.path,canonical(content))};
 const after=entityCandidate(changed,output)!;assert.notEqual(before.candidate_id,after.candidate_id);assert.equal(before.fact_slot,after.fact_slot);
 assert.throws(()=>supersessionProposal(before,after));assert.equal(supersessionProposal(before,before),null);
 assert.equal(supersessionProposal(before,after,true)?.supersedes_candidate_id,before.candidate_id);assert.equal(canonical(before),prior);
 assert.throws(()=>supersessionProposal(preservedFailure().mapping,after,true),/legacy rejected/);
});
test('model family/release, engine, quantisation and artefact types remain distinct, with typed quantisation ownership',async()=>{
 assert.deepEqual(ENTITY_KINDS,['software_project','model_family','model_release','inference_engine','quantisation','artefact','capability']);
 const body='Q4_K_M is an artefact derived from Model-9B.',evidence={start:0,end:body.length,quote:body};
 const doc=await document(APPROVED[0],'https://api.github.com/repos/ggml-org/llama.cpp/releases/999','a'.repeat(40),'release/999',canonical({body,fixture_only:true}));
 const input:EntityInput={schema_version:ENTITY_CONTRACT,document:doc,evidence,context:evidence,bindings:[
  {ref:'fixture:artefact',kind:'artefact',canonical_id:null,aliases:[{start:0,end:6,quote:'Q4_K_M'}]},
  {ref:'fixture:model-release',kind:'model_release',canonical_id:null,aliases:[{start:34,end:42,quote:'Model-9B'}]},
 ],allowed_relationships:[{subject_ref:'fixture:artefact',relation:'quantised_from',object_ref:'fixture:model-release'}]};
 // Obtain the exact synthetic fixture offset, rather than assuming whitespace.
 input.bindings[1].aliases[0]={start:body.indexOf('Model-9B'),end:body.indexOf('Model-9B')+8,quote:'Model-9B'};
 const output:EntityOutput={schema_version:ENTITY_CONTRACT,status:'candidate',subject:{ref:'fixture:artefact',kind:'artefact',alias:'Q4_K_M'},relation:'quantised_from',object:{ref:'fixture:model-release',kind:'model_release',alias:'Model-9B'},evidence,uncertainty:'source_claim_unverified'};
 assert.equal(validateEntityOutput(output,input).valid,true);const wrong=clone(output);wrong.subject!.kind='quantisation';assert.equal(validateEntityOutput(wrong,input).valid,false);
});
test('offline entrypoint has no campaign/credential access, rejects live mode and protection uses a read-only SQLite handle',()=>{
 const cli=readFileSync(new URL('../p1/entity-r1-cli.ts',import.meta.url),'utf8'),module=readFileSync(new URL('../p1/entity-r1.ts',import.meta.url),'utf8');
 for(const code of [cli,module]){assert.ok(!code.includes('secureCredential'));assert.ok(!code.includes('runCampaign'));assert.ok(!code.includes('new Store'));}
 assert.ok(cli.includes('Network disabled'));assert.ok(cli.includes("a!=='--check-ledger'"));
 const protection=readFileSync(new URL('../p1/entity-r1-protection.ts',import.meta.url),'utf8');assert.ok(protection.includes('{readOnly:true}'));assert.ok(!protection.includes('.run('));
});
