import {existsSync,mkdirSync,readFileSync,openSync,writeSync,fsyncSync,closeSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {canonical,sha256} from '../core.ts';
import {Storage} from './storage.ts';
import {acquireLock} from './runner.ts';
import {secureCredential} from './historical-provider.ts';
import {protectedState} from './entity-r3-review.ts';
import {executionProfile,experimentReview,frozenExperiment,readPriorBudget,R3_HASH,HISTORICAL_HASH} from './entity-r4-profile.ts';
import {R4Ledger} from './entity-r4-ledger.ts';
import {R4DeepSeek,auditedR4Fetch} from './entity-r4-provider.ts';
import {runR4,replayR4} from './entity-r4.ts';

function immutable(path:string,bytes:string):void {
 if(existsSync(path)){if(readFileSync(path,'utf8')!==bytes)throw new Error('Immutable R4 artifact differs; stop for review');return;}
 const partial=path+'.partial';
 if(existsSync(partial)){if(readFileSync(partial,'utf8')!==bytes)throw new Error('Incomplete artifact requires manual inspection');}
 else{const fd=openSync(partial,'wx');try{writeSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}}
 renameSync(partial,path);
}
function checkArtifacts(storage:Storage,dir:string,ledger:R4Ledger):void {
 const experiment=frozenExperiment(),profile=canonical(executionProfile());
 if(readFileSync(join(dir,'execution-profile.canonical.json'),'utf8')!==profile||ledger.frozen().hash!==sha256(profile)||
  readFileSync(join(dir,'manifest.canonical.json'),'utf8')!==canonical(experiment)||
  readFileSync(storage.path('reports/entity-r3/manifest.canonical.json'),'utf8')!==canonical(experiment))throw new Error('Manifest/execution disk integrity mismatch');
 for(const job of experiment.jobs)for(const base of [dir,storage.path('reports/entity-r3')]){
  if(readFileSync(join(base,`${job.case_id}.wire.json`),'utf8')!==job.request_json)throw new Error('Frozen wire request changed');
 }
}
async function main():Promise<void>{
 const [command='status',...args]=process.argv.slice(2),flags=new Map<string,string>();
 const allowed:Record<string,string[]>={prepare:[],status:[],replay:[],recover:[],
  activate:['--approve-usd005','--confirm-tariff-reviewed','--execution-sha256','--manifest-sha256','--reference'],
  run:['--dispatch-six','--execution-sha256']};
 if(!allowed[command])throw new Error('Use prepare, activate, run, status, replay or recover');
 for(let i=0;i<args.length;i++){
  const key=args[i];if(flags.has(key)||!allowed[command].includes(key))throw new Error('Unknown/repeated R4 option');
  if(['--approve-usd005','--confirm-tariff-reviewed','--dispatch-six'].includes(key))flags.set(key,'true');
  else if(args[i+1]&&!args[i+1].startsWith('--'))flags.set(key,args[++i]);else throw new Error('Missing R4 option value');
 }
 if(command==='activate'&&flags.size!==5||command==='run'&&flags.size!==2)throw new Error('Specific R4 approval or manual dispatch flags required');
 if(command!=='run')globalThis.fetch=async()=>{throw new Error('Provider access disabled outside approved R4 run');};
 const storage=new Storage();storage.check(4*1024**2);
 const before=protectedState(storage.root);if(before.aggregate_sha256!==HISTORICAL_HASH)throw new Error('Historical evidence changed');
 const path=storage.path('state/entity-r4-utility.sqlite'),dir=storage.path('reports/entity-r4');
 if(command!=='prepare'&&!existsSync(path))throw new Error('R4 not prepared; no paid or credential action');
 const mutating=!['status','replay'].includes(command),unlock=mutating?acquireLock(storage):()=>{};
 let ledger:R4Ledger;try{ledger=new R4Ledger(path,!mutating);}catch(e){unlock();throw e;}
 try{
  let result:unknown;
  if(command==='prepare'){
   ledger.prepare(new Date());mkdirSync(dir,{recursive:true});
   immutable(join(dir,'execution-profile.canonical.json'),canonical(executionProfile()));
   immutable(join(dir,'manifest.canonical.json'),canonical(frozenExperiment()));
   immutable(join(dir,'independent-review.json'),canonical(experimentReview())+'\n');
   immutable(join(dir,'historical-protection.json'),canonical(before)+'\n');
   for(const job of frozenExperiment().jobs)immutable(join(dir,`${job.case_id}.wire.json`),job.request_json);
   checkArtifacts(storage,dir,ledger);result=ledger.status();
  }else{
   checkArtifacts(storage,dir,ledger);replayR4(ledger); // Detect altered stored scoring before any credentials.
   if(command==='activate'){
    const prior=readPriorBudget(storage.root,new Date());
    if(prior.ambiguous||prior.daily_microusd+48000>50000||prior.lifetime_microusd+48000>250000)throw new Error('Aggregate budget cannot cover the six-case proposal');
    ledger.approve(flags.get('--execution-sha256')!,flags.get('--manifest-sha256')!,flags.get('--reference')!,50000,new Date());result=ledger.status();
   }else if(command==='run'){
    result=await runR4(ledger,flags.get('--execution-sha256')!,
     (caseId,token)=>new R4DeepSeek(secureCredential(storage),auditedR4Fetch(ledger,token,caseId)),
     now=>{checkArtifacts(storage,dir,ledger);return readPriorBudget(storage.root,now);});
   }else if(command==='recover')result={recovered:ledger.recover(new Date()),...ledger.status()};
   else result=command==='replay'?replayR4(ledger):ledger.status();
  }
  const after=protectedState(storage.root);if(canonical(before)!==canonical(after))throw new Error('Historical ledger/evidence changed during R4 operation');
  const report=replayR4(ledger);writeFileSync(join(dir,'latest-report.json'),canonical(report)+'\n');
  const receipt={command,result,manifest_sha256:R3_HASH,execution_sha256:ledger.frozen().hash,historical_evidence_unchanged:true,
   historical_protected_sha256:after.aggregate_sha256,disposition:report.disposition,canonical_admission:false};
  writeFileSync(join(dir,`receipt-${Date.now()}-${command}.json`),canonical(receipt)+'\n');console.log(canonical(receipt));
 }finally{ledger.close();unlock();}
}
// Do not expose raw provider/child-process errors or secret-bearing headers.
main().catch(e=>{console.error(e instanceof Error&&/^[\w .,:;/()'-]{1,220}$/.test(e.message)?e.message:'R4 failed closed; inspect the local redacted audit and offline replay');process.exitCode=1;});
