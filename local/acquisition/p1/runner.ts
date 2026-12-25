import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,openSync,closeSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {canonical,documentIdentity,sha256,sourceId} from '../core.ts';
import type {Document} from '../core.ts';
import {acquireGithub,acquireHF} from '../adapters.ts';
import {Store} from '../store.ts';
import {initialize,ingestDocuments} from './catalogue.ts';
import {approvedSource,loadRegistry,registryHash} from './registry.ts';
import {Storage} from './storage.ts';
import {OperationalHttp} from './transport.ts';
import {buildOperationalPackage,verifyOperationalPackage} from './packages.ts';
import {incrementalGithub} from './incremental.ts';
export const DEFAULT_DAILY_SOURCES=['github:ollama/ollama','huggingface:Qwen/Qwen3.5-9B','huggingface:unsloth/Qwen3.5-9B-GGUF'];
export function acquireLock(storage:Storage):()=>void {
  const file=storage.path('state/runner.lock');
  if(existsSync(file)){const pid=Number(readFileSync(file,'utf8'));if(!Number.isSafeInteger(pid)||pid<1)throw new Error('Invalid runner lock; inspect manually');
    let dead=false;try{process.kill(pid,0);}catch(e){dead=(e as NodeJS.ErrnoException).code==='ESRCH';}if(!dead)throw new Error('Another TRACE runner owns this data root');unlinkSync(file);}
  const fd=openSync(file,'wx');writeFileSync(fd,String(process.pid));closeSync(fd);return()=>unlinkSync(file);
}
export function saveSnapshots(storage:Storage,docs:Document[]):void {
  for(const doc of docs){const name=storage.path(`snapshots/${documentIdentity(doc)}.json`),body=canonical(doc)+'\n';
    if(existsSync(name)){if(readFileSync(name,'utf8')!==body)throw new Error('Immutable snapshot mismatch');}else{storage.check(Buffer.byteLength(body));writeFileSync(name,body);}}
}
export function stats(store:Store):Record<string,unknown> {
  const head=store.all('SELECT o.record_json FROM p1_observations o JOIN p1_heads h ON h.version_id=o.version_id').map(r=>JSON.parse(r.record_json));
  const count=(type:string):number=>head.filter(r=>r.record_type===type).length;
  return {catalogue_versions:store.get('SELECT count(*) n FROM p1_observations').n,catalogue_records:head.length,
    unique_models:new Set(head.filter(r=>r.record_type==='model_release').map(r=>r.data.repository)).size,
    model_repository_revisions:count('model_release'),runtime_releases:count('runtime_release'),unique_artefacts:count('artefact_file'),runtime_assets:count('runtime_asset'),
    quantisations:head.filter(r=>r.record_type==='artefact_file'&&r.data.quantisation.variant).length,engine_updates:count('runtime_release'),capability_records:count('capability_declarations'),
    pending_evidence_claims:head.filter(r=>['B','C'].includes(r.category)).length,unresolved_bundles:head.filter(r=>r.category==='D').length,
    records_requiring_human_review:head.filter(r=>r.category!=='A').length,rejected_candidates:store.get("SELECT count(*) n FROM p1_observations WHERE disposition='rejected'").n,
    deferred_candidates:head.filter(r=>r.category==='D').length,incremental_coverage_gaps:store.get("SELECT count(*) n FROM p1_coverage WHERE status='incremental_gap'").n,
    routine_metadata_records:head.filter(r=>r.category==='A').length,individual_editorial_items_for_routine_metadata:0,
    paid_inference_requests:store.get("SELECT count(*) n FROM p1_campaign_requests r JOIN p1_campaign_request_modes m USING(request_id) WHERE m.provider='live'").n,
    paid_expenditure_microusd:store.get("SELECT coalesce(sum(r.charged_microusd),0) n FROM p1_campaign_requests r JOIN p1_campaign_request_modes m USING(request_id) WHERE m.provider='live'").n,
    local_model_requests:store.get("SELECT count(*) n FROM p1_model_responses WHERE provider='local'").n};
}
export function writeSummary(store:Store,storage:Storage,runId:string,summary:Record<string,any>):string {
  const day=summary.started_at.slice(0,10),dir=storage.path(`reports/${day}`);mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,`${runId}.json`),canonical(summary)+'\n');
  writeFileSync(storage.path(`logs/${runId}.jsonl`),canonical({event:'run_finished',...summary})+'\n');
  const escape=(s:string):string=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const cards=[['Sources checked',summary.sources_checked],['New source versions',summary.new_versions],['Unchanged versions',summary.unchanged_versions],['Catalogue metadata',summary.routine_metadata_records],['Evidence review bundles',summary.pending_evidence_claims],['Unresolved bundles',summary.unresolved_bundles],['Paid inference spend',`US$${((summary.paid_expenditure_microusd??0)/1e6).toFixed(6)}`],['HTTP bytes',summary.bytes_downloaded]].map(([label,value])=>`<section><strong>${escape(String(value??0))}</strong><span>${escape(String(label))}</span></section>`).join('');
  const html=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>TRACE daily summary</title><style>body{font:16px system-ui;max-width:1000px;margin:40px auto;background:#f4f7fa;color:#152434;padding:0 20px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}section,pre{background:white;padding:20px;border:1px solid #ccd5df;border-radius:8px}strong{display:block;font-size:28px}span{color:#536578}pre{white-space:pre-wrap;overflow-wrap:anywhere}h1{letter-spacing:-1px}</style><h1>TRACE local acquisition</h1><p>${escape(summary.started_at)} · ${escape(summary.state)} · local proposals only</p><div class="cards">${cards}</div><p>Routine metadata is retained in catalogue batches, with zero individual editorial review items. Capability and performance statements remain unverified; unresolved notes require triage. No evidence has been admitted or marked current.</p><h2>Run receipt and recovery details</h2><pre>${escape(JSON.stringify(summary,null,2))}</pre>`;
  const path=join(dir,`${runId}.html`);writeFileSync(path,html);writeFileSync(storage.path('reports/latest.json'),canonical({...summary,report:path})+'\n');
  store.run('UPDATE p1_runs SET state=?,summary_json=? WHERE run_id=?',summary.state,canonical(summary),runId);return path;
}
export async function daily(store:Store,storage:Storage,options:{live?:boolean;fixtures?:Document[];sources?:string[];reextract?:boolean;headers?:boolean;now?:()=>Date}={}):Promise<Record<string,any>> {
  initialize(store);const registry=loadRegistry(),selected=options.sources??DEFAULT_DAILY_SOURCES;selected.forEach(id=>approvedSource(registry,id));
  const now=options.now??(()=>new Date()),runId=randomUUID(),started=performance.now(),errors:{source_id:string;error:string}[]=[];
  const capacity=storage.check(options.headers?40*1024**2:16*1024**2);
  if(!options.live&&!options.fixtures)return {dry_run:true,sources:selected,registry_sha256:registryHash(registry),request_budget:20,byte_budget:8*1024**2,paid_mode:false,storage:capacity};
  store.run("INSERT INTO p1_runs(run_id,workload,started_at,state) VALUES(?,'daily',?,'running')",runId,now().toISOString());
  const http=new OperationalHttp(store,'daily',storage,20,options.headers?40*1024**2:8*1024**2);
  const docs:Document[]=[];
  if(options.fixtures)docs.push(...options.fixtures);
  else if(options.live)for(const id of selected){const s=approvedSource(registry,id);try{if(s.kind==='github'){const result=await incrementalGithub(store,s,http,now());docs.push(...result.documents);errors.push(...result.errors);}else docs.push(...await acquireHF(s,http,store,{expanded:true,headers:options.headers??false}));}
    catch(e){errors.push({source_id:id,error:e instanceof Error?e.message:'source_unavailable'});}}
  saveSnapshots(storage,docs);
  const processed=ingestDocuments(store,docs,{reextract:options.reextract});
  for(const id of new Set(docs.map(d=>d.source_id)))store.run(`INSERT INTO p1_cursors VALUES(?,'daily',?) ON CONFLICT(source_id,workload) DO UPDATE SET cursor_json=excluded.cursor_json`,id,
    canonical({versions:docs.filter(d=>d.source_id===id).map(d=>({path:d.path,revision:d.revision,hash:d.normalized_content_hash})),checked_at:now().toISOString()}));
  const metrics=stats(store),summary:Record<string,any>={run_id:runId,started_at:now().toISOString(),state:errors.length||processed.failed_extractions?'partial':'completed',workload:'daily',
    registry_sha256:registryHash(registry),source_ids:options.fixtures?[...new Set(docs.map(d=>d.source_id))]:selected,sources_checked:options.fixtures?new Set(docs.map(d=>d.source_id)).size:selected.length,http_requests:http.requests,bytes_downloaded:http.bytes,
    ...processed,...metrics,duplicate_suppression_rate:docs.length?processed.unchanged_versions/docs.length:0,errors,failed_extraction_count:processed.failed_extractions,
    memory_peak_bytes:process.resourceUsage().maxRSS*1024,elapsed_ms:Math.round(performance.now()-started),storage:capacity,provider_mode:'deterministic'};
  const pkg=buildOperationalPackage(store,storage,now(),{run_id:runId,workload:'daily',http_requests:http.requests,bytes:http.bytes});
  summary.package=pkg?{path:pkg,...verifyOperationalPackage(pkg)}:null;
  summary.report=writeSummary(store,storage,runId,summary);return summary;
}
export function recover(store:Store):void {
  initialize(store);store.recoverAI();store.run("UPDATE p1_runs SET state='interrupted',error='Runner stopped before final receipt; source checkpoints and staged packages retained' WHERE state='running'");
  store.run("UPDATE p1_campaign_requests SET state='uncertain',uncertain=1,error='interrupted' WHERE state='in_flight'");
  store.run("UPDATE p1_queue SET state='uncertain',reason='interrupted; full reservation retained' WHERE request_id IN (SELECT request_id FROM p1_campaign_requests WHERE state='uncertain')");
  store.run("UPDATE p1_campaigns SET state='paused' WHERE campaign_id IN (SELECT campaign_id FROM p1_campaign_requests WHERE state='uncertain') AND state='active'");
}
