import { acquireGithub, acquireHF } from './adapters.ts';
import { candidate, candidateSlot, canonical, NORMALIZATION_VERSION, PROMPT_VERSION, reviseCandidate, sha256, source, sourceId, sourceVersionKey, validateDocument, VERSION } from './core.ts';
import type { Document, Source } from './core.ts';
import { extract, extractionBytes } from './extract.ts';
import { LocalAIGovernance, MODEL, modelRequestKey } from './model.ts';
import type { MappingProvider } from './model.ts';
import type { Transport } from './http.ts';
import { buildPackage } from './packages.ts';
import { Store } from './store.ts';

export interface RunSummary {documents: number; added_candidates: number; matched_bullets: number;
  total_bullets: number; model_mapped: number; deferred_bullets: number; failed_sources: number;
  failed_documents:number;
  elapsed_ms: number; peak_rss_bytes: number; package: string|null}
export async function processDocuments(store: Store, docs: Document[], now: () => Date, provider?: MappingProvider, options:{extractionVersion?:string;reextract?:boolean}={}): Promise<Omit<RunSummary,'failed_sources'|'elapsed_ms'|'peak_rss_bytes'|'package'>> {
  const version=options.extractionVersion??VERSION;
  let added = 0, matched = 0, total = 0, mapped = 0, deferred = 0, failedDocuments=0;
  const ai = new LocalAIGovernance(store,now);
  const parsedDocs=new Map<Document,ReturnType<typeof extract>>();
  for (const doc of docs) {
    try {validateDocument(doc);const parsed=extract(doc);parsedDocs.set(doc,parsed);matched+=parsed.matched;total+=parsed.total;}
    catch {
      failedDocuments++;
      store.run(`INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?,?,?,?)`,sha256(canonical(doc)),doc.source_id,doc.content_hash,VERSION,'failed',null,'source_schema_or_extraction_invalid');
    }
  }
  // T1 is a per-task assignment, used only if measured corpus coverage is below
  // 80%, and only for bullets that the deterministic grammar left unmatched.
  const modelEligible=total>0 && matched/total<0.8;
  const observed=new Map<string,Document[]>();
  for (const [doc,parsed] of parsedDocs) {
    let records = parsed.candidates.map(c=>reviseCandidate(c,version));
    const s = source({kind:doc.source_id.split(':')[0],repo:doc.source_id.slice(doc.source_id.indexOf(':')+1)});
    store.register(s);
    const prior=store.processedVersion(doc);
    const contractChanged=prior && (prior.extraction_version!==version || prior.prompt_version!==PROMPT_VERSION || prior.normalization_version!==NORMALIZATION_VERSION);
    if(contractChanged && !options.reextract) {
      store.run(`INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?,?,?,?)`,`${sourceVersionKey(doc)}:${version}:held`,doc.source_id,doc.content_hash,version,'deferred',null,'version_change_requires_explicit_reextraction');
      continue;
    }
    for (const bullet of parsed.unmatched) {
      let mapping = null;
      const mapInput={source:s,source_revision:doc.revision,source_hash:doc.normalized_content_hash,body:JSON.parse(doc.body).body,bullet,aliases:[s.repo,s.repo.split('/')[1]]};
      if (provider && modelEligible) mapping = await ai.map(mapInput,provider);
      if (mapping) { mapped++;
        store.run("UPDATE checkpoints SET state='model_done',error=NULL WHERE identity=?",sha256(canonical({doc:doc.content_hash,bullet})));
        const requestID=modelRequestKey(mapInput,provider!.kind),response=store.get('SELECT response_hash FROM ai_requests WHERE request_id=?',requestID);
        records.push(reviseCandidate(candidate(doc,'release_change','change',{label:mapping.label,quote:mapping.span.quote,entities:mapping.entities}, {kind:'text_span',pointer:'/body',...mapping.span},'model_span_verified'),version,
          {request_id:requestID,model_id:MODEL,prompt_version:PROMPT_VERSION,response_hash:response.response_hash}));
      }
      else {
        deferred++;
        store.run(`INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?) ON CONFLICT(identity) DO NOTHING`, sha256(canonical({doc:doc.content_hash,bullet})),doc.source_id,doc.content_hash,VERSION,'model_pending',null,!provider ? 'model_disabled' : modelEligible ? 'model_deferred_or_failed' : 'deterministic_corpus_coverage_at_least_80_percent');
      }
    }
    if(contractChanged && options.reextract) {
      const oldKeys:string[]=JSON.parse(prior.actionable_keys_json);
      const oldSlots=new Map(oldKeys.flatMap(key=>{const row=store.get('SELECT candidate_json FROM candidates WHERE idempotency_key=?',key);return row?[[candidateSlot(JSON.parse(row.candidate_json)),key]]:[];}));
      records=records.map(c=>reviseCandidate(c,version,c.extraction.model,[oldSlots.get(candidateSlot(c))??oldKeys[0]].filter((k):k is string=>!!k)));
    }
    records.sort((a,b)=>a.candidate_id < b.candidate_id ? -1 : a.candidate_id > b.candidate_id ? 1 : 0);
    const outputHash = sha256(extractionBytes(records.filter(c=>c.extraction.method==='deterministic')));
    added += store.persist(doc,records,outputHash,version,options.reextract);
    if (doc.path.startsWith('release/')) store.run('INSERT OR IGNORE INTO releases VALUES(?,?,?,?)',doc.source_id,doc.path.slice(8),doc.revision,doc.content_hash);
    observed.set(doc.source_id,[...(observed.get(doc.source_id)??[]),doc]);
  }
  for(const [id,versions] of observed) {
    const head=versions[0].revision;
    const hash=sha256(canonical(versions.map(d=>({path:d.path,revision:d.revision,hash:d.normalized_content_hash})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)));
    const prior=store.get('SELECT last_revision,last_content_hash FROM sources WHERE source_id=?',id);
    const state=prior?.last_revision===head && prior?.last_content_hash===hash?'no_material_change':'observed';
    store.run(`UPDATE sources SET last_revision=?,last_content_hash=?,state=?,error=NULL,observed_at=? WHERE source_id=?`,head,hash,state,now().toISOString(),id);
  }
  return {documents:docs.length,added_candidates:added,matched_bullets:matched,total_bullets:total,model_mapped:mapped,deferred_bullets:deferred,failed_documents:failedDocuments};
}
export async function run(store: Store, out: string, now: () => Date, options: {fixtures?: Document[]; fixtureIdentity?:unknown; sources?: Source[]; http?: Transport; provider?: MappingProvider;extractionVersion?:string;reextract?:boolean}): Promise<RunSummary> {
  const started = performance.now();
  let docs = options.fixtures ?? [], failed = 0;
  if (!options.fixtures) {
    if (!options.http) throw new Error('Acquisition transport required');
    for (const raw of options.sources ?? []) {
      const s = source(raw); store.register(s);
      try { docs.push(...await (s.kind === 'github' ? acquireGithub(s,options.http) : acquireHF(s,options.http,store))); }
      catch (e) {
        failed++;
        // All transport errors are sanitized; no response bodies/secrets logged.
        const reason = e instanceof Error ? e.message : 'source_failed';
        store.run("UPDATE sources SET state='deferred',error=?,observed_at=? WHERE source_id=?",reason,now().toISOString(),sourceId(s));
      }
    }
  }
  const processed = await processDocuments(store,docs,now,options.provider,options);
  const summary: RunSummary = {...processed,failed_sources:failed,elapsed_ms:Math.round(performance.now()-started),peak_rss_bytes:process.resourceUsage().maxRSS*1024,package:null};
  const {package:_package,...receipt} = summary;
  summary.package = buildPackage(store,out,now(),{...receipt,fixture:options.fixtureIdentity??null});
  return summary;
}
