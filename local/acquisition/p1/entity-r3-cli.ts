import {existsSync,mkdirSync,readFileSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {canonical,sha256} from '../core.ts';
import {Storage} from './storage.ts';
import {evaluationCases,corpusHash} from './entity-r3-fixtures.ts';
import {createR3Proposal,offlineReport,validateR3Proposal,replayMock} from './entity-r3.ts';
import {protectedState,reviewRecordedR2,reviewHistoricalBaseline} from './entity-r3-review.ts';

// This command has no paid or credential path, including under old approvals.
globalThis.fetch=async()=>{throw new Error('Network/provider access disabled for R3 evaluation preparation');};
function immutable(path:string,bytes:string):void {
 if(existsSync(path)){if(readFileSync(path,'utf8')!==bytes)throw new Error('Immutable R3 evidence differs; version the proposal explicitly');return;}
 const fd=openSync(path,'wx');try{writeSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
}
function main():void {
 const [command='review',...args]=process.argv.slice(2);
 if(!['review','prepare','check'].includes(command)||args.length)throw new Error('R3 supports offline review, prepare or check only; no activation/approval/dispatch command');
 const storage=new Storage();const capacity=storage.check(4*1024**2),before=protectedState(storage.root);
 const proposal=createR3Proposal();validateR3Proposal(proposal);
 const pin=JSON.parse(readFileSync(new URL('../fixtures/entity-r3/frozen-identities.json',import.meta.url),'utf8'));
 const hash=sha256(canonical(proposal));
 if(pin.manifest_sha256!==hash||pin.corpus_sha256!==corpusHash()||canonical(pin.requests)!==canonical(proposal.jobs.map((j:any)=>({case_id:j.case_id,request_sha256:j.request_sha256}))))throw new Error('Committed R3 frozen identities differ');
 const dir=storage.path('reports/entity-r3');mkdirSync(dir,{recursive:true});
 const report=offlineReport(),cases=evaluationCases();
 for(const record of report.mock_replays){
  const c=cases.find(c=>c.id===record.case_id)!;
  if(canonical(replayMock(c,record.response_json,record.response_sha256))!==canonical(record.score))throw new Error('Offline replay is not deterministic');
 }
 if(command==='check'){
  if(readFileSync(join(dir,'manifest.canonical.json'),'utf8')!==canonical(proposal))throw new Error('Frozen proposal disk checksum mismatch');
  for(const job of proposal.jobs)if(readFileSync(join(dir,`${job.case_id}.wire.json`),'utf8')!==job.request_json)throw new Error('Frozen request disk mismatch');
 }else{
  immutable(join(dir,'manifest.canonical.json'),canonical(proposal));
  immutable(join(dir,'corpus.json'),canonical(cases)+'\n');
  immutable(join(dir,'offline-report.json'),canonical(report)+'\n');
  immutable(join(dir,'r2-independent-review.json'),canonical(reviewRecordedR2())+'\n');
  immutable(join(dir,'historical-independent-review.json'),canonical(reviewHistoricalBaseline())+'\n');
  for(const job of proposal.jobs)immutable(join(dir,`${job.case_id}.wire.json`),job.request_json);
  immutable(join(dir,'protected-state.json'),canonical(before)+'\n');
 }
 const after=protectedState(storage.root);if(canonical(before)!==canonical(after))throw new Error('Preserved campaign evidence changed during R3 preparation');
 console.log(canonical({profile:proposal.profile,state:'PROPOSAL_ONLY_NOT_AUTHORISED',manifest_sha256:hash,corpus_sha256:corpusHash(),
  cases:cases.length,proposed_requests:proposal.jobs.length,maximum_usd:0.05,new_paid_attempts:0,new_expenditure_usd:0,credentials_retrieved:0,
  baseline:{incumbent_resolved:report.incumbent.resolved_positive_cases,structural_resolved:report.structural.resolved_positive_cases,positive_targets:report.structural.positive_target_cases,omissions:report.structural.omissions,incorrect_relationships:report.structural.incorrect_relationships},
  protected_state_unchanged:true,protected_sha256:after.aggregate_sha256,paths:{reports:dir,original_catalogue:storage.path('state/catalogue.sqlite'),r2_ledger:storage.path('state/entity-r2-one-request.sqlite')},
  storage:{root:storage.root,available_bytes:capacity.free_bytes,used_bytes:capacity.used_bytes},canonical_admission:false}));
}
try{main();}catch(e){console.error(e instanceof Error?e.message:'R3 offline preparation failed');process.exitCode=1;}
