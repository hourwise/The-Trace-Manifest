import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {canonical,sha256} from '../core.ts';
import {Storage} from './storage.ts';
import {inspectHistoricalAccounting,continuationProposal} from './entity-r4-r1.ts';
import {DiagnosticJournal} from './postflight-journal-r1.ts';
import {runAccountingFixtures} from './entity-r4-r1-fixtures.ts';
import {replayDiagnostic} from './postflight-r1.ts';

globalThis.fetch=async()=>{throw new Error('R4-R1 is offline only; provider access prohibited');};
function immutable(path:string,value:unknown):void {
 const bytes=canonical(value)+'\n';if(existsSync(path)){if(readFileSync(path,'utf8')!==bytes)throw new Error('Immutable R4-R1 report differs');}
 else writeFileSync(path,bytes,{flag:'wx'});
}
async function main():Promise<void>{
 const [command='investigate',...args]=process.argv.slice(2);
 if(args.length||!['investigate','fixtures','proposal','replay'].includes(command))throw new Error('Offline investigate, fixtures, proposal or replay only; no activation or campaign continuation');
 const storage=new Storage();storage.check(4*1024**2);const dir=storage.path('reports/entity-r4-r1');mkdirSync(dir,{recursive:true});
 const before=inspectHistoricalAccounting(storage.root);let result:unknown;
 if(command==='investigate'){immutable(join(dir,'investigation-v1.1.json'),before);result={cause:before.established_root_cause,failure_boundary:before.established_failure_boundary,timeline_events:before.timeline.length};}
 else if(command==='proposal'){
  const proposal=continuationProposal(before);immutable(join(dir,'continuation-proposal.json'),proposal);
  result={state:proposal.state,proposal_sha256:sha256(canonical(proposal)),remaining_jobs:proposal.jobs.length,maximum_additional_reserved_microusd:40000,combined_liability_limit_microusd:48000,window_review_required:true,approval_required:true};
 }else{
  const file=join(dir,'postflight-diagnostics.sqlite');
  if(command==='replay'&&!existsSync(file))throw new Error('Run the offline fixture diagnostics first');
  const journal=new DiagnosticJournal(file,command==='replay');
  try{
   if(command==='fixtures'){result=await runAccountingFixtures(journal);writeFileSync(join(dir,`fixture-report-${Date.now()}.json`),canonical(result)+'\n');}
   else{
    const operations=journal.db.prepare('SELECT id FROM operations ORDER BY created_at,id').all() as any[];
    result={provider_calls:0,credential_access:false,operations:operations.map(op=>({operation_id:op.id,...replayDiagnostic(journal,op.id)}))};
    writeFileSync(join(dir,'diagnostic-replay.json'),canonical(result)+'\n');
   }
  }finally{journal.close();}
 }
 const after=inspectHistoricalAccounting(storage.root);if(canonical(before)!==canonical(after))throw new Error('Historical financial/evaluation evidence changed');
 console.log(canonical({command,result,r4_state_sha256:after.r4_logical_state_sha256,original_protected_sha256:after.original_protected_sha256,
  historical_evidence_unchanged:true,paid_calls:0,credential_access:false,resume_authorised:false,reports:dir}));
}
main().catch(()=>{console.error('R4-R1 failed closed; inspect the local sanitised diagnostics and immutable evidence');process.exitCode=1;});
