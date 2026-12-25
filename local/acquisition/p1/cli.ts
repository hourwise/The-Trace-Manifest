import {readFileSync,writeFileSync,readdirSync,statSync,unlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {canonical} from '../core.ts';
import type {Candidate,Document} from '../core.ts';
import {extract} from '../extract.ts';
import {Store} from '../store.ts';
import {Storage} from './storage.ts';
import {approvedSource,loadRegistry} from './registry.ts';
import {initialize,qualityAudit,search,ingestDocuments} from './catalogue.ts';
import {acquireLock,daily,recover,saveSnapshots,stats,writeSummary} from './runner.ts';
import {backfillBatch,coverageGaps,startBackfill} from './backfill.ts';
import {OperationalHttp} from './transport.ts';
import {buildOperationalPackage,materializeOperational,verifyOperationalPackage} from './packages.ts';
import {LocalModel} from './local-model.ts';
import {activateCampaign,createCampaign,enqueue,replayCampaign,runCampaign} from './campaign.ts';
import {HistoricalDeepSeek,secureCredential} from './historical-provider.ts';
import {prepareQualityPilot,qualityPilotReport,QUALITY_PILOT_ID} from './quality-pilot.ts';
import {recordManualWindowAmendment} from './pilot-window.ts';

const acquisitionRoot=fileURLToPath(new URL('../',import.meta.url));
const emit=(v:unknown):void=>console.log(canonical(v));
async function main():Promise<void> {
  const [command='daily',...args]=process.argv.slice(2),flags=new Map<string,string>();
  const booleans=['live','dry-run','headers','reextract','history','cpu','apply','approve-paid-historical','confirm-tariff-reviewed'];
  const values=['source','from','to','limit','page','batch','provider','task','q','year','quantisation','runtime','vram-gb','fixture','config','campaign','reference','request','state','package','window-amendment'];
  for(let i=0;i<args.length;i++){const k=args[i].replace(/^--/,'');if(!args[i].startsWith('--')||flags.has(k)||![...booleans,...values].includes(k))throw new Error('Unknown/repeated operational option');
    if(booleans.includes(k))flags.set(k,'true');else{if(!args[i+1]||args[i+1].startsWith('--'))throw new Error('Missing option value');flags.set(k,args[++i]);}}
  const storage=new Storage();
  if(command==='test'||command==='typecheck') {
    const require=createRequire(import.meta.url),file=command==='test'?require.resolve('tsx/cli'):require.resolve('typescript/bin/tsc');
    const testFiles=readdirSync(join(acquisitionRoot,'tests')).filter(f=>f.endsWith('.test.ts')).map(f=>join(acquisitionRoot,'tests',f));
    execFileSync(process.execPath,[file,...(command==='test'?['--test',...testFiles]:['--noEmit','-p',join(acquisitionRoot,'tsconfig.json')])],{cwd:acquisitionRoot,env:{...process.env,...storage.environment()},stdio:'inherit',windowsHide:true});return;
  }
  if(command==='sources'){emit(loadRegistry());return;}
  if(command==='storage'){emit({...storage.check(0),environment:storage.environment()});return;}
  if(command==='verify'){emit(verifyOperationalPackage(storage.path(`packages/${flags.get('package')??''}`)));return;}
  const unlock=acquireLock(storage),store=new Store(storage.path('state/catalogue.sqlite'));
  try{
    initialize(store);recover(store);const registry=loadRegistry(),now=()=>new Date();
    if(command==='pilot-amend-window'){
      if(!flags.has('approve-paid-historical')||!flags.has('confirm-tariff-reviewed'))throw new Error('Explicit owner time amendment and reviewed Sunday tariff required');
      const result=recordManualWindowAmendment(store,flags.get('reference')??'',now());
      writeFileSync(storage.path('reports/deepseek-quality-pilot-window-amendment.json'),canonical(result)+'\n');emit(result);return;
    }
    if(command==='pilot-prepare'){
      if(!flags.has('confirm-tariff-reviewed'))throw new Error('Review current official model/pricing docs first, then --confirm-tariff-reviewed');
      const result=prepareQualityPilot(store,now());writeFileSync(storage.path('reports/deepseek-quality-pilot-preparation.json'),canonical(result)+'\n');emit(result);return;
    }
    if(command==='pilot-status'){
      const result=qualityPilotReport(store);writeFileSync(storage.path('reports/deepseek-quality-pilot-results.json'),canonical(result)+'\n');emit(result);return;
    }
    if(command==='provider-check'){
      const result=await new HistoricalDeepSeek(secureCredential(storage)).inspectReadOnly();
      writeFileSync(storage.path('reports/deepseek-read-only-preflight.json'),canonical(result)+'\n');emit(result);return;
    }
    if(command==='quality') {
      const base=join(acquisitionRoot,'examples/TRACE-KNOW-20261025-0001');
      const items:Candidate[]=readFileSync(join(base,'items.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
      const docs:Document[]=readFileSync(join(base,'sources.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
      const audit=qualityAudit(items,docs);writeFileSync(storage.path('reports/p0-quality.json'),canonical(audit)+'\n');emit(audit);return;
    }
    if(command==='daily') {
      const mode=flags.get('provider')??'deterministic';if(!['deterministic','local'].includes(mode))throw new Error('Nightly mode cannot use a paid provider');
      let fixtures:Document[]|undefined;
      if(flags.has('fixture')){const path=flags.get('fixture')==='p0'?join(acquisitionRoot,'fixtures/recorded.json'):flags.get('fixture')!;if(statSync(path).size>4*1024**2)throw new Error('Fixture exceeds 4 MiB');fixtures=JSON.parse(readFileSync(path,'utf8')).documents;}
      if(flags.has('live')&&fixtures)throw new Error('Choose fixture or live collection, not both');
      const summary=await daily(store,storage,{live:flags.has('live')&&!flags.has('dry-run'),fixtures,sources:flags.get('source')?.split(','),reextract:flags.has('reextract'),headers:flags.has('headers')});
      if(mode==='local'&&!summary.dry_run){const model=new LocalModel(store),status=await model.status();summary.provider_mode='local';summary.local_model=status;
        if(status.available){const row=store.get("SELECT record_json FROM p1_observations WHERE kind='release_findings' ORDER BY version_id LIMIT 1");
          if(row){const record=JSON.parse(row.record_json),text=record.data.statements.join('\n').slice(0,4000);summary.local_suggestions={source_record:record.version_id,proposals:await model.classify(text),authority:'unverified_suggestions_only'};}}
        summary.report=writeSummary(store,storage,summary.run_id,summary);}
      emit(summary);if(summary.state==='partial')process.exitCode=2;return;
    }
    if(command==='stats'){emit(stats(store));return;}
    if(command==='search'){emit(search(store,{task:flags.get('task'),q:flags.get('q'),year:flags.get('year'),quantisation:flags.get('quantisation'),runtime:flags.get('runtime'),history:flags.has('history'),vramGb:flags.has('vram-gb')?Number(flags.get('vram-gb')):undefined,cpu:flags.has('cpu')}));return;}
    if(command==='backfill-status'||command==='coverage'){emit(coverageGaps(store));return;}
    if(command==='backfill') {
      const source=approvedSource(registry,flags.get('source')??'github:huggingface/transformers');
      const id=flags.get('batch')??startBackfill(store,source,flags.get('from')??'2022-01-01',flags.get('to')??'2025-12-31',Number(flags.get('page')??1));
      storage.check(64*1024**2);if(!flags.has('live')){emit({batch_id:id,dry_run:true,job:store.get('SELECT * FROM p1_backfills WHERE batch_id=?',id),max_captures:Math.min(10,Number(flags.get('limit')??3)),request_allocation:'10/hour archive, separate from 40/hour daily'});return;}
      const http=new OperationalHttp(store,'backfill',storage,10,8*1024**2);
      const result=await backfillBatch(store,id,source,http,now,Number(flags.get('limit')??3));saveSnapshots(storage,result.documents);
      const pkg=buildOperationalPackage(store,storage,now(),{workload:'historical',batch_id:id,requests:http.requests,bytes:http.bytes});
      emit({...result,documents:result.documents.length,http_requests:http.requests,bytes:http.bytes,package:pkg?{path:pkg,...verifyOperationalPackage(pkg)}:null});if(result.state==='deferred'||result.state==='unavailable')process.exitCode=2;return;
    }
    if(command==='backfill-pause'||command==='backfill-resume') {if(!flags.get('batch'))throw new Error('Batch id required');store.run('UPDATE p1_backfills SET state=? WHERE batch_id=?',command.endsWith('pause')?'paused':'partial',flags.get('batch'));emit({batch_id:flags.get('batch'),state:command.endsWith('pause')?'paused':'partial'});return;}
    if(command==='report'){const latest=store.get('SELECT summary_json FROM p1_runs WHERE summary_json IS NOT NULL ORDER BY started_at DESC LIMIT 1');emit(latest?JSON.parse(latest.summary_json):{state:'no_runs'});return;}
    if(command==='rebuild'){emit({path:materializeOperational(store,storage,flags.get('package')??'')});return;}
    if(command==='backup'){const path=storage.path(`backups/catalogue-${new Date().toISOString().replaceAll(/[:.]/g,'-')}.sqlite`);storage.check(statSync(storage.path('state/catalogue.sqlite')).size*2);store.db.prepare('VACUUM INTO ?').run(path);emit({backup:path,bytes:statSync(path).size,restore:'Stop the runner; preserve existing DB/WAL and packages before restoring this consistent backup.'});return;}
    if(command==='local-status'){emit(await new LocalModel(store).status());return;}
    if(command==='local-smoke'){const model=new LocalModel(store),status=await model.status();emit({...status,suggestions:status.available?await model.classify('This model is intended for text-to-speech synthesis.'):null});return;}
    if(command==='campaign-create'){const file=flags.get('config')??fileURLToPath(new URL('./campaign-pilot.json',import.meta.url)),config=JSON.parse(readFileSync(file,'utf8'));createCampaign(store,config,now());emit({campaign_id:config.campaign_id,state:'proposed',paid_requests:0,activation_required:true});return;}
    if(command==='campaign-status'){emit({campaigns:store.all('SELECT campaign_id,state,approved_microusd AS configured_ceiling_microusd,approval_json IS NOT NULL AS explicitly_approved,created_at FROM p1_campaigns'),queue:store.all('SELECT campaign_id,state,count(*) count FROM p1_queue GROUP BY campaign_id,state'),usage:store.all('SELECT campaign_id,count(*) requests,sum(reserved_microusd) reserved_microusd,sum(charged_microusd) charged_microusd,sum(uncertain) uncertain FROM p1_campaign_requests GROUP BY campaign_id'),metrics:store.all('SELECT * FROM p1_campaign_metrics')});return;}
    if(command==='campaign-enqueue') {
      const campaign=flags.get('campaign'),batch=store.get('SELECT * FROM p1_backfills WHERE batch_id=?',flags.get('batch')??'');if(!campaign||!batch)throw new Error('Select an explicit historical batch and campaign');
      const before=store.get('SELECT count(*) n FROM p1_queue').n;let selected=0;const cap=Number(flags.get('limit')??10);if(!Number.isInteger(cap)||cap<1||cap>50)throw new Error('Queue selection limit must be 1..50');
      for(const row of store.all('SELECT document_json FROM documents')) {const doc:Document=JSON.parse(row.document_json);if(doc.source_id!==batch.source_id||!doc.path.startsWith('release/'))continue;
        const content=JSON.parse(doc.body),day=String(content.published_at).slice(0,10);if(day<batch.from_date||day>batch.to_date)continue;
        for(const bullet of extract(doc).unmatched){if(selected>=cap)break;const s=approvedSource(registry,doc.source_id);enqueue(store,campaign,{source:s,source_revision:doc.revision,source_hash:doc.normalized_content_hash,body:content.body,bullet,aliases:[s.repo,s.repo.split('/')[1]]});selected++;}}
      emit({campaign_id:campaign,selected,enqueued:store.get('SELECT count(*) n FROM p1_queue').n-before,paid_requests:0});return;
    }
    if(command==='campaign-activate') {
      if(!flags.has('approve-paid-historical')||!flags.get('reference'))throw new Error('Separate owner approval required: explicit --approve-paid-historical and recorded --reference');
      const id=flags.get('campaign')??'',row=store.get('SELECT approved_microusd FROM p1_campaigns WHERE campaign_id=?',id);if(!row)throw new Error('Campaign not found');
      activateCampaign(store,id,{operator_confirmed:true,reference:flags.get('reference')!,approved_microusd:row.approved_microusd},now());emit({campaign_id:id,state:'active',requests_made:0,notice:'No inference until explicit campaign-run; model/clock/balance/credential preflight then required'});return;
    }
    if(command==='campaign-pause'||command==='campaign-close'){const id=flags.get('campaign')??'';store.run('UPDATE p1_campaigns SET state=? WHERE campaign_id=?',command.endsWith('close')?'closed':'paused',id);emit({campaign_id:id,state:command.endsWith('close')?'closed':'paused',return_mode:'deterministic'});return;}
    if(command==='campaign-replay'){emit(replayCampaign(store,flags.get('request')??''));return;}
    if(command==='campaign-run') {
      if(!flags.has('approve-paid-historical'))throw new Error('Paid historical dispatch requires explicit operator opt-in; never used by nightly runner');
      const id=flags.get('campaign')??'';emit(await runCampaign(store,id,new HistoricalDeepSeek(secureCredential(storage)),now,{manualWindowAmendment:flags.get('window-amendment')}));
      if(id===QUALITY_PILOT_ID){const result=qualityPilotReport(store);writeFileSync(storage.path('reports/deepseek-quality-pilot-results.json'),canonical(result)+'\n');emit(result);}return;
    }
    if(command==='cleanup') {
      const tmp=storage.path('tmp'),cutoff=Date.now()-7*86400000,files=readdirSync(tmp,{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.tmp')&&statSync(join(tmp,e.name)).mtimeMs<cutoff).map(e=>join(tmp,e.name));
      if(flags.has('apply'))for(const f of files)unlinkSync(f);emit({eligible_temporary_files:files,applied:flags.has('apply'),evidence_and_packages_deleted:0});return;
    }
    throw new Error('Unknown command. See P1-OPERATOR.md.');
  }finally{store.close();unlock();}
}
main().catch(e=>{console.error(e instanceof Error?e.message:'Operational failure');process.exitCode=1;});
