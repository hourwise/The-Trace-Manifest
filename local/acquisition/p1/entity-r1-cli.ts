import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {canonical,documentIdentity,sha256} from '../core.ts';
import {Storage} from './storage.ts';
import {entityCandidate,entityRequest,ENTITY_CONTRACT,ENTITY_PROMPT,replayOffline,storeOfflineReplay,validateEntityOutput} from './entity-r1.ts';
import {ownedCapabilityCase,preservedFailure,reproduceFailure,storedTypedMock,unownedCapabilityCase} from './entity-r1-fixtures.ts';
import {readProtectedPilotState} from './entity-r1-protection.ts';

// This command is intentionally separate from p1/cli.ts: no Store constructor,
// campaign activation/recovery or credential adapter may run during this audit.
globalThis.fetch=async()=>{throw new Error('Network disabled for entity R1 offline investigation');};
function main():void {
 const args=process.argv.slice(2);if(args.some(a=>a!=='--check-ledger')||new Set(args).size!==args.length)throw new Error('Only --check-ledger is accepted; live inference is unavailable');
 const storage=new Storage();storage.check(8*1024**2);
 const expected=JSON.parse(readFileSync(new URL('../fixtures/entity-r1/protected-state.json',import.meta.url),'utf8'));
 const before=args.includes('--check-ledger')?readProtectedPilotState(storage.path('state/catalogue.sqlite')):null;
 if(before&&canonical(before)!==canonical(expected))throw new Error('Protected operational evidence differs from baseline');
 const reproduction=reproduceFailure(),input=ownedCapabilityCase(),output=storedTypedMock();
 if((reproduction.legacy_validation as any).valid||!reproduction.source_span_exact)throw new Error('Legacy negative replay regression');
 const replay=storeOfflineReplay(input,output),candidate=replayOffline(replay);
 const unresolved={schema_version:ENTITY_CONTRACT,status:'unresolved',subject:null,relation:null,object:null,evidence:input.evidence,uncertainty:'insufficient_context'};
 if(!validateEntityOutput(unresolved,unownedCapabilityCase()).valid)throw new Error('Missing-owner uncertainty regression');
 const failure=preservedFailure();
 const canonicalExtraction={contract:ENTITY_CONTRACT,prompt:ENTITY_PROMPT,source_document_id:documentIdentity(input.document),source_id:input.document.source_id,
  source_revision:input.document.revision,source_hash:input.document.normalized_content_hash,evidence:input.evidence,context:input.context,
  bindings:input.bindings,allowed_relationships:input.allowed_relationships,binding_authority:'offline_source_review_proposal_only',canonical_identity_grants:0};
 const request=entityRequest(input);
 const proposal={proposal_schema:'trace-entity-r1-request-proposal-v1',proposal_id:sha256(canonical({contract:ENTITY_CONTRACT,prompt:ENTITY_PROMPT,request_sha256:sha256(canonical(request)),source_hash:input.document.normalized_content_hash})),
  contract:ENTITY_CONTRACT,prompt:ENTITY_PROMPT,request,request_sha256:sha256(canonical(request)),candidate,
  status:'offline_mock_only_requires_new_approval',existing_approval_applicable:false,requires_separate_approval:true,dispatch_available:false,
  prior_rejected_request_id:failure.fixture.request_id,prior_response_is_accepted:false,supersedes_approved_instruments:[],supersedes_candidates:[]};
 const files:Record<string,unknown>={'legacy-negative-replay.json':reproduction,'canonical-extraction.json':canonicalExtraction,'stored-mock-replay.json':replay,'request-proposal.json':proposal,'unresolved-owner.json':unresolved};
 const checksums:Record<string,string>={};mkdirSync(storage.path('reports/entity-contract-r1'),{recursive:true});
 for(const[name,value]of Object.entries(files)){
  const bytes=canonical(value)+'\n';checksums[name]=sha256(bytes);writeFileSync(storage.path(`reports/entity-contract-r1/${name}`),bytes);
 }
 const after=before?readProtectedPilotState(storage.path('state/catalogue.sqlite')):null;
 if(before&&canonical(before)!==canonical(after))throw new Error('Protected evidence changed during offline run');
 const receipt={conclusion:'ENTITY_CONTRACT_DEFECT_CONFIRMED',contract:ENTITY_CONTRACT,proposal_id:proposal.proposal_id,request_sha256:proposal.request_sha256,
  canonical_extraction_sha256:checksums['canonical-extraction.json'],checksums,legacy_rejected:true,typed_mock_valid:true,real_typed_model_quality:'unmeasured',
  paid_requests_this_run:0,credential_reads:0,network_requests:0,existing_approval_applicable:false,requires_separate_approval:true,
  protected_state_before:before?.state_sha256??null,protected_state_after:after?.state_sha256??null,protected_state_unchanged:before?canonical(before)===canonical(after):'not_checked',
  output_root:storage.path('reports/entity-contract-r1')};
 writeFileSync(storage.path('reports/entity-contract-r1/validation.json'),canonical(receipt)+'\n');
 console.log(canonical(receipt));
}
try{main();}catch(e){console.error(e instanceof Error?e.message:'Offline entity R1 audit failed');process.exitCode=1;}
