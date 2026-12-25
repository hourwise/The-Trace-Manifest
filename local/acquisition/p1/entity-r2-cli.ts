import {existsSync,mkdirSync,readFileSync,writeFileSync,renameSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {canonical,sha256} from '../core.ts';
import {Storage} from './storage.ts';
import {HistoricalDeepSeek,secureCredential} from './historical-provider.ts';
import {readProtectedPilotState} from './entity-r1-protection.ts';
import {ownedCapabilityCase} from './entity-r1-fixtures.ts';
import {sourceIntegrationReview} from './entity-r2-review.ts';
import {R2Ledger,createR2Manifest,executeR2,replayR2,LEGACY_STATE_HASH,auditedR2Fetch} from './entity-r2.ts';

function immutableFile(path:string,bytes:string):void {
 if(existsSync(path)){if(readFileSync(path,'utf8')!==bytes)throw new Error('Immutable manifest file differs from ledger');return;}
 const partial=path+'.partial';
 if(existsSync(partial)){if(readFileSync(partial,'utf8')!==bytes)throw new Error('Conflicting partial manifest requires manual inspection');}
 else{const fd=openSync(partial,'wx');try{writeSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}}
 renameSync(partial,path);
}
async function main():Promise<void> {
 const [command='status',...args]=process.argv.slice(2),flags=new Map<string,string>();
 for(let i=0;i<args.length;i++){
  const key=args[i];if(flags.has(key))throw new Error('Repeated option');
  if(['--confirm-tariff-reviewed','--approve-usd001','--dispatch-one'].includes(key))flags.set(key,'true');
  else if(['--manifest-sha256','--reference'].includes(key)&&args[i+1]&&!args[i+1].startsWith('--'))flags.set(key,args[++i]);else throw new Error('Unknown/missing R2 option');
 }
 const allowed:Record<string,string[]>={prepare:['--confirm-tariff-reviewed'],status:[],approve:['--approve-usd001','--manifest-sha256','--reference'],run:['--dispatch-one','--manifest-sha256'],replay:[],recover:[]};
 if(!allowed[command]||[...flags.keys()].some(k=>!allowed[command].includes(k)))throw new Error('Options do not apply to this R2 command');
 // Preparation/status cannot accidentally call an inference/credential path.
 if(command!=='run')globalThis.fetch=async()=>{throw new Error('Provider access disabled outside explicitly approved R2 run');};
 const storage=new Storage();storage.check(4*1024**2);
 const protectedBefore=readProtectedPilotState(storage.path('state/catalogue.sqlite'));
 if(protectedBefore.state_sha256!==LEGACY_STATE_HASH)throw new Error('Original protected pilot changed; stop for independent review');
 const ledger=new R2Ledger(storage.path('state/entity-r2-one-request.sqlite'));
 const dir=storage.path('reports/entity-r2');mkdirSync(dir,{recursive:true});
 try{
  let result:unknown;
  if(command==='prepare'){
   if(!flags.has('--confirm-tariff-reviewed'))throw new Error('Current official Flash pricing must be reviewed before freezing');
   const prior=ledger.db.prepare('SELECT json FROM proposal').get() as any;
   const manifest=prior?JSON.parse(prior.json):createR2Manifest(new Date());ledger.prepare(manifest);
   immutableFile(storage.path('reports/entity-r2/manifest.json'),canonical(manifest)+'\n');
   immutableFile(storage.path('reports/entity-r2/request.json'),manifest.request_json+'\n');
   // Exact approval/wire bytes: hashes equal the ledger and HTTP body hashes.
   // Existing LF-terminated display copies remain unchanged.
   immutableFile(storage.path('reports/entity-r2/manifest.canonical.json'),canonical(manifest));
   immutableFile(storage.path('reports/entity-r2/request.wire.json'),manifest.request_json);
   writeFileSync(storage.path('reports/entity-r2/integration-review.json'),canonical(sourceIntegrationReview())+'\n');
   result={...ledger.status(),request_sha256:manifest.request_sha256,scope:manifest.purpose,time:manifest.time,approval_required:!ledger.status().explicitly_approved};
  }else if(command==='approve'){
   if(!flags.has('--approve-usd001')||!flags.get('--reference'))throw new Error('Separate explicit R2 owner approval required');
   ledger.approve(flags.get('--manifest-sha256')??'',flags.get('--reference')!,10000,new Date());result=ledger.status();
  }else if(command==='run'){
   if(!flags.has('--dispatch-one')||!flags.has('--manifest-sha256'))throw new Error('Explicit single dispatch and approved manifest hash required');
   const frozen=ledger.frozen();
   if(readFileSync(storage.path('reports/entity-r2/manifest.json'),'utf8')!==canonical(frozen.manifest)+'\n'||readFileSync(storage.path('reports/entity-r2/request.json'),'utf8')!==frozen.manifest.request_json+'\n'||
    readFileSync(storage.path('reports/entity-r2/manifest.canonical.json'),'utf8')!==canonical(frozen.manifest)||readFileSync(storage.path('reports/entity-r2/request.wire.json'),'utf8')!==frozen.manifest.request_json)throw new Error('Disk manifest/request integrity failure');
   result=await executeR2(ledger,flags.get('--manifest-sha256')!,new HistoricalDeepSeek(secureCredential(storage),auditedR2Fetch(ledger)));
   writeFileSync(storage.path('reports/entity-r2/result.json'),canonical(result)+'\n');
  }else if(command==='replay'){
   result=replayR2(ledger);writeFileSync(storage.path('reports/entity-r2/replay.json'),canonical(result)+'\n');
  }else if(command==='recover'){result={recovered:ledger.recover(),...ledger.status()};}
  else result=ledger.status();
  const protectedAfter=readProtectedPilotState(storage.path('state/catalogue.sqlite'));
  if(canonical(protectedBefore)!==canonical(protectedAfter))throw new Error('Original pilot changed during R2 operation');
  const receipt={command,result,original_pilot_unchanged:true,protected_state_sha256:protectedAfter.state_sha256,
   context_present:ownedCapabilityCase().context.quote.includes('SeamlessM4T enables multiple tasks'),new_manifest_sha256:ledger.status().manifest_sha256};
  writeFileSync(storage.path('reports/entity-r2/status.json'),canonical(receipt)+'\n');console.log(canonical(receipt));
 }finally{ledger.close();}
}
main().catch(e=>{console.error(e instanceof Error?e.message:'Entity R2 failed safely');process.exitCode=1;});
