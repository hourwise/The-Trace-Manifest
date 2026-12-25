import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {canonical,sha256} from '../core.ts';
import {Storage} from './storage.ts';
import {acquireLock} from './runner.ts';
import {secureCredential} from './historical-provider.ts';
import {inspectHistoricalAccounting} from './entity-r4-r1.ts';
import {DiagnosticJournal} from './postflight-journal-r1.ts';
import {ContinuationLedger,scope,rates,runContinuation,realBudget,continuationReport,R1_PROPOSAL_HASH} from './continuation-r2.ts';
import type {ApprovalInput,RateMode} from './continuation-r2.ts';
import {DiagnosedContinuationProvider,continuationFetch} from './continuation-provider-r2.ts';

function immutable(path:string,bytes:string):void {if(existsSync(path)){if(readFileSync(path,'utf8')!==bytes)throw new Error('Frozen instrument mismatch');}else writeFileSync(path,bytes,{flag:'wx'});}
function artifacts(storage:Storage,reports:string,l:ContinuationLedger):void {
 if(readFileSync(join(reports,'scope.canonical.json'),'utf8')!==canonical(scope('live')))throw new Error('Disk scope mismatch');
 const parent=JSON.parse(readFileSync(storage.path('reports/entity-r4-r1/continuation-proposal.json'),'utf8'));
 if(sha256(canonical(parent))!==R1_PROPOSAL_HASH)throw new Error('R4-R1 proposal file changed');
 for(const j of l.frozen().scope.jobs)if(readFileSync(join(reports,`${j.case_id}.wire.json`),'utf8')!==j.request_json)throw new Error('Disk request mismatch');
}
async function main():Promise<void>{
 const [command='status',...args]=process.argv.slice(2),flags=new Map<string,string>();
 const valueFlags=['--scope-sha256','--reference','--from-utc','--until-utc','--tariff-verified-at','--rate-mode','--approval-sha256'];
 const booleans=['--approve-usd004','--ack-parent-uncertainty','--confirm-five-cases','--conditions-reviewed','--tariff-reviewed','--dispatch-remaining'];
 const allowed:Record<string,string[]>={prepare:[],status:[],replay:[],recover:[],activate:[...valueFlags.filter(k=>k!=='--approval-sha256'),...booleans.filter(k=>k!=='--dispatch-remaining')],run:['--approval-sha256','--dispatch-remaining']};
 if(!allowed[command])throw new Error('Unknown continuation command');
 for(let i=0;i<args.length;i++){const k=args[i];if(!allowed[command].includes(k)||flags.has(k))throw new Error('Unknown/repeated option');if(booleans.includes(k))flags.set(k,'true');else if(args[i+1]&&!args[i+1].startsWith('--'))flags.set(k,args[++i]);else throw new Error('Option value required');}
 if(command==='activate'&&flags.size!==11||command==='run'&&flags.size!==2)throw new Error('Specific new owner approval or dispatch flags missing');
 if(command!=='run')globalThis.fetch=async()=>{throw new Error('Provider access disabled outside approved continuation run');};
 const storage=new Storage();storage.check(8*1024**2);const before=inspectHistoricalAccounting(storage.root),directory=storage.path('state/entity-r4-r2'),reports=storage.path('reports/entity-r4-r2');
 mkdirSync(directory,{recursive:true});mkdirSync(reports,{recursive:true});const mutate=['prepare','activate','run','recover'].includes(command),unlock=mutate?acquireLock(storage):()=>{};
 let ledger:ContinuationLedger|undefined,journal:DiagnosticJournal|undefined;
 try{
  ledger=new ContinuationLedger(join(directory,'continuation.sqlite'),'live',!mutate);if(command==='prepare')ledger.prepare(new Date());
  journal=new DiagnosticJournal(join(directory,'postflight-diagnostics.sqlite'),!mutate);
  if(command==='prepare'){
   immutable(join(reports,'scope.canonical.json'),canonical(scope('live')));
   immutable(join(reports,'approval-instrument.json'),canonical({version:'trace-r4-r2-owner-approval-instrument-v1',scope_sha256:ledger.frozen().hash,
    owner_approval:null,from_utc:null,until_utc:null,required_new_authorisation:true,implementation_approval_is_not_spend_authority:true,maximum_additional_microusd:40000,maximum_additional_attempts:5,parent_retained_microusd:8000})+'\n');
   for(const j of ledger.frozen().scope.jobs)immutable(join(reports,`${j.case_id}.wire.json`),j.request_json);
  }
  artifacts(storage,reports,ledger);
  continuationReport(ledger,journal);let result:unknown;
  if(command==='activate'){
   const mode=flags.get('--rate-mode') as RateMode;
   const input:ApprovalInput={scope_sha256:flags.get('--scope-sha256')!,reference:flags.get('--reference')!,from_utc:flags.get('--from-utc')!,until_utc:flags.get('--until-utc')!,tariff_verified_at:flags.get('--tariff-verified-at')!,rate_mode:mode,rates:rates(mode),acknowledge_parent_uncertainty:true,remaining_five_only:true,approve_maximum_microusd:40000,conditions_reviewed:true,tariff_reviewed:true};
   result={approval_sha256:ledger.activate(input,new Date()),...ledger.status()};
  }else if(command==='run'){
   const active=ledger,j=journal;
   result=await runContinuation(active,flags.get('--approval-sha256')!,
    (id,token)=>new DiagnosedContinuationProvider('live',active,j,id,token,secureCredential(storage),continuationFetch(active,token,id)),
    now=>{artifacts(storage,reports,active);return realBudget(storage.root,now);});
  }else if(command==='recover')result={recovered:ledger.recover(new Date()),diagnostics_recovered:journal.recover(new Date()),...ledger.status()};
  else result=command==='replay'?continuationReport(ledger,journal):ledger.status();
  const after=inspectHistoricalAccounting(storage.root);if(canonical(before)!==canonical(after))throw new Error('Protected parent evidence changed');
  const report=continuationReport(ledger,journal);writeFileSync(join(reports,'latest-report.json'),canonical(report)+'\n');
  writeFileSync(join(reports,`receipt-${Date.now()}-${command}.json`),canonical({command,result,parent_preserved:true})+'\n');
  console.log(canonical({command,result,parent_preserved:true,disposition:report.disposition,reports}));
 }finally{journal?.close();ledger?.close();unlock();}
}
main().catch(()=>{console.error('Continuation failed closed; inspect sanitised local audit and offline replay');process.exitCode=1;});
