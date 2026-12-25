import {readFileSync} from 'node:fs';
import {canonical,documentIdentity,pointer,sha256,sourceVersionKey,validateDocument,verifySpan} from '../core.ts';
import type {Candidate,Document} from '../core.ts';
import {extract,releaseBullets} from '../extract.ts';
import {Store} from '../store.ts';
import {classifyPurpose,TAXONOMY_VERSION} from './taxonomy.ts';
import type {Label} from './taxonomy.ts';

export const CONTRACT=`local-ingest-p1.1:${TAXONOMY_VERSION}`;
export interface Provenance {document_id:string;source_id:string;source_revision:string;content_hash:string;source_url:string;pointer:string;span?:{start:number;end:number;quote:string}}
export interface RecordEntry {
 identity:string;version_id:string;record_type:string;category:'A'|'B'|'C'|'D';data:Record<string,any>;labels:Label[];
 provenance:Provenance[];admission_state:'not_admitted';reviewer_state:'not_accepted';freshness_state:'unknown';
 verification_status:'unverified';review_routing:'catalogue_batch'|'evidence_review'|'unresolved';
 supersedes_version_ids:string[];extraction_version:string;
  supersedes_legacy_keys?:string[];
}
export function initialize(store:Store):void {
  store.db.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
}
export function provenance(doc:Document,ptr:string,span?:Provenance['span']):Provenance {
  const p:Provenance={document_id:documentIdentity(doc),source_id:doc.source_id,source_revision:doc.revision,content_hash:doc.content_hash,source_url:doc.source_url,pointer:ptr};
  if(span)p.span=span;return p;
}
function seal(value:Omit<RecordEntry,'version_id'>):RecordEntry{return {...value,version_id:sha256(canonical(value))};}
function make(identity:string,type:string,data:Record<string,any>,proof:Provenance[],category:RecordEntry['category']='A',labels:Label[]=[]):RecordEntry {
  return seal({identity,record_type:type,category,data,labels,provenance:proof,admission_state:'not_admitted',reviewer_state:'not_accepted',freshness_state:'unknown',verification_status:'unverified',
    review_routing:category==='A'?'catalogue_batch':category==='D'?'unresolved':'evidence_review',supersedes_version_ids:[],extraction_version:CONTRACT});
}
export function quantisation(name:string):{format:string;variant:string|null;basis:string} {
  const q=name.match(/(?:^|[-_.])(IQ\d[_A-Z0-9]*|Q[2-8](?:_[A-Z0-9]+)+)(?=\.|-|$)/i);
  if(q)return {format:'GGUF',variant:q[1].toUpperCase(),basis:'filename_hint_unverified'};
  for(const re of [/EXL[23]/i,/GPTQ/i,/AWQ/i,/NVFP4/i,/MXFP4/i,/FP4/i,/FP8/i,/BF16/i,/FP16/i]){const m=name.match(re);if(m)return {format:m[0].toUpperCase(),variant:null,basis:'filename_hint_unverified'};}
  return {format:name.endsWith('.gguf')?'GGUF':name.endsWith('.safetensors')?'safetensors':'other',variant:null,basis:'file_extension_only'};
}
export function claimCategory(quote:string):'B'|'C'|'D' {
  if(/\b(faster|throughput|tokens?\s*\/\s*s|benchmark|accuracy|outperform|quality|speedup|performance|reliable)\b/i.test(quote))return 'C';
  if(/\b(support|supports|architecture|context|CUDA|ROCm|Vulkan|Metal|CPU|GPU|KV.cache|tool.call|batching|offload|tensor.parallel)\b/i.test(quote))return 'B';
  return 'D';
}
export function project(doc:Document):RecordEntry[] {
  validateDocument(doc);const v=JSON.parse(doc.body),out:RecordEntry[]=[],repo=doc.source_id.slice(doc.source_id.indexOf(':')+1);
  const release=`${doc.source_id}@${doc.revision}:${doc.path}`;
  if(doc.path.startsWith('release/')) {
    const identity=`runtime-release:${repo}:${v.id}`;
    out.push(make(identity,'runtime_release',{publisher:repo.split('/')[0],runtime:repo,release_id:v.id,tag:v.tag_name,commit_sha:doc.revision,published_at:v.published_at,
      prerelease:v.prerelease,name:v.name,status:v.prerelease?'prerelease':'published',withdrawal_status:'unknown'},[provenance(doc,'/')]));
    (v.assets??[]).forEach((a:any,i:number)=>out.push(make(`runtime-asset:${repo}:${a.id}`,'runtime_asset',{...a,runtime_release_identity:identity},[provenance(doc,`/assets/${i}`)])));
    const buckets=new Map<string,ReturnType<typeof releaseBullets>>();
    for(const b of releaseBullets(v.body,repo==='ggml-org/llama.cpp')){const c=claimCategory(b.quote);buckets.set(c,[...(buckets.get(c)??[]),b]);}
    // Prose outside bullet lists remains an explicit unresolved source change.
    if(!buckets.size && v.body.trim())buckets.set('D',[{start:0,end:v.body.length,quote:v.body}]);
    for(const [category,bullets]of buckets)out.push(make(`release-findings:${repo}:${v.id}:${category}`,'release_findings',
      {runtime:repo,runtime_release_identity:identity,runtime_version:v.tag_name,published_at:v.published_at,statements:bullets.map(b=>b.quote),
        compatibility:{format:'unknown',architecture:'unknown',execution:'unverified',hardware:'unknown'},semantic_interpretation:'requires_review'},
      bullets.map(b=>provenance(doc,'/body',b)),category as 'B'|'C'|'D'));
  } else if(doc.path==='model') {
    const card=v.cardData??{},labels=classifyPurpose(v),base=card.base_model??null;
    out.push(make(`model-release:${repo}@${doc.revision}`,'model_release',{
      publisher:repo.split('/')[0],repository:repo,release_revision:doc.revision,family:v.family??null,variant:v.variant??null,
      base_model_references:base,fine_tune_of:card.base_model_relation==='finetune'?base:null,
      quantisation_of:card.base_model_relation==='quantized'?base:null,base_model_relation:card.base_model_relation??'unknown',base_checkpoint_revision:null,architecture:v.config?.model_type??null,
      parameter_structure:'unknown',total_parameters:v.safetensors?.total??null,active_parameters:null,native_context:null,
      license:card.license??null,availability:{public_repository:true,downloadable_weights:'unverified',hosted_api:'unknown'},
      repository_created_at:v.createdAt??null,repository_modified_at:v.lastModified??null,release_date:v.release_date??null,
      declared_successor:v.superseded_by??null,demonstrated_suitability:[],card_metadata:card,
    },[provenance(doc,'/')], 'A',labels));
    if(labels.length)out.push(make(`capability-declarations:${repo}@${doc.revision}`,'capability_declarations',
      {model_release_identity:`model-release:${repo}@${doc.revision}`,claims:labels,quality:'unverified',independent_evaluation:false},
      labels.map(l=>provenance(doc,l.pointer)),'B',labels));
  } else if(doc.path==='tree') {
    v.forEach((f:any,i:number)=>{if(f.type==='file')out.push(make(`artefact:${repo}@${doc.revision}:${f.path}`,'artefact_file',{
      publisher:repo.split('/')[0],artefact_creator:repo.split('/')[0],repository:repo,repository_revision:doc.revision,
      path:f.path,size_bytes:f.size,git_blob_sha:f.oid??null,sha256:f.lfs?.oid??null,quantisation:quantisation(f.path),
      model_release_identity:`model-release:${repo}@${doc.revision}`,exact_base_checkpoint:'unknown',
      compatibility:{format:'unknown',architecture:'unknown',execution:'unverified'},memory_implications:'unknown',limitations:[],
    },[provenance(doc,`/${i}`)]));});
  } else if(doc.path==='config.json') {
    out.push(make(`model-config:${repo}@${doc.revision}`,'model_config',{model_release_identity:`model-release:${repo}@${doc.revision}`,config:v,
      architecture:v.model_type??v.text_config?.model_type??null,parameter_structure:v.num_experts||v.text_config?.num_experts?'declared_moe':'unknown',
      native_context:v.max_position_embeddings??v.text_config?.max_position_embeddings??null,observed_execution:'unverified'},[provenance(doc,'/')]));
  } else if(doc.media==='gguf')out.push(make(`gguf-header:${doc.file_sha256}`,'gguf_header',{repository:repo,path:doc.path,file_sha256:doc.file_sha256,
    header_sha256:v.header_sha256,file_size:v.file_size,header:v.header,architecture:v.header.facts.find((f:any)=>f.key==='general.architecture')?.value??null,
    declared_file_type:v.header.facts.find((f:any)=>f.key==='general.file_type')?.value??null,quantisation:quantisation(doc.path),execution_compatibility:'unverified'},[provenance(doc,'/')]));
  return out.sort((a,b)=>a.identity<b.identity?-1:a.identity>b.identity?1:0);
}
export function verifyRecord(record:RecordEntry,docs:Map<string,Document>):void {
  const {version_id,...body}=record;if(sha256(canonical(body))!==version_id)throw new Error('Catalogue record hash mismatch');
  if(record.admission_state!=='not_admitted'||record.reviewer_state!=='not_accepted'||record.freshness_state!=='unknown'||record.verification_status!=='unverified')throw new Error('Governance boundary violation');
  if(!record.provenance.length)throw new Error('Missing source provenance');
  for(const p of record.provenance){const doc=docs.get(p.document_id);if(!doc||doc.content_hash!==p.content_hash||doc.source_id!==p.source_id||doc.revision!==p.source_revision||doc.source_url!==p.source_url)throw new Error('Source identity mismatch');
    const raw=JSON.parse(doc.body),value=p.pointer==='/'?raw:pointer(raw,p.pointer);if(p.span)verifySpan(String(value),p.span);}
  const expected=project(docs.get(record.provenance[0].document_id)!).find(r=>r.identity===record.identity);
  if(!expected||canonical([record.data,record.labels,record.category,record.record_type,record.review_routing])!==canonical([expected.data,expected.labels,expected.category,expected.record_type,expected.review_routing]))throw new Error('Catalogue fields do not reproduce from the source snapshot');
}
export function ingestDocuments(store:Store,docs:Document[],options:{reextract?:boolean;contract?:string}={}):{new_versions:number;unchanged_versions:number;held:number;observations:number;failed_extractions:number} {
  initialize(store);const contract=options.contract??CONTRACT;let added=0,unchanged=0,held=0,observations=0,failed=0;
  for(const doc of docs){
    let projected:RecordEntry[];
    try{validateDocument(doc);}catch{failed++;store.run('INSERT OR REPLACE INTO p1_failures VALUES(?,?,?)',documentIdentity(doc),doc.source_id,'Source schema or extraction rejected');continue;}
    const key=sourceVersionKey(doc),prior=store.get('SELECT * FROM p1_processed WHERE version_key=? OR document_id=?',key,documentIdentity(doc));
    const legacy=store.processedVersion(doc);
    if(prior?.contract===contract){unchanged++;continue;}
    if(prior&&!options.reextract){held++;continue;}
    if(!prior&&legacy&&!options.reextract){held++;continue;}
    try{projected=project(doc);}catch{failed++;store.run('INSERT OR REPLACE INTO p1_failures VALUES(?,?,?)',documentIdentity(doc),doc.source_id,'Source schema or extraction rejected');continue;}
    const legacyCandidates=legacy?store.all('SELECT candidate_json,disposition FROM candidates WHERE document_id=?',documentIdentity(doc)).map(r=>({record:JSON.parse(r.candidate_json) as Candidate,disposition:r.disposition})):[];
    const legacyFor=(r:RecordEntry)=>legacyCandidates.filter(({record:c})=>{
      const types:Record<string,string[]>={runtime_release:['runtime_release'],runtime_asset:['release_asset'],model_release:['model_release','model_card_metadata'],capability_declarations:['model_release','model_card_metadata'],model_config:['model_config'],artefact_file:['artefact_file'],gguf_header:['artefact_header'],release_findings:['release_change']};
      if(!types[r.record_type]?.includes(c.record_type))return false;
      return r.provenance.some(p=>p.pointer==='/'||c.locator.kind==='json_pointer'&&(c.locator.pointer===p.pointer||c.locator.pointer.startsWith(p.pointer+'/'))||c.locator.kind==='text_span'&&p.span?.quote===c.locator.quote);
    });
    const entries=projected.map(r=>{
      const old=store.get('SELECT version_id FROM p1_heads WHERE identity=?',r.identity);
      const {version_id:_id,...body}=r;
      const keys=legacyFor(r).map(x=>x.record.idempotency_key).sort();
      return seal({...body,extraction_version:contract,supersedes_version_ids:old?[old.version_id]:[],...(keys.length?{supersedes_legacy_keys:keys}:{})});
    });
    const map=new Map([[documentIdentity(doc),doc]]);entries.forEach(r=>verifyRecord(r,map));
    const output=entries.map(canonical).join('\n')+'\n';
    store.transaction(()=>{
      store.run('INSERT OR IGNORE INTO documents VALUES(?,?,?)',documentIdentity(doc),doc.content_hash,canonical(doc));
      for(const record of entries){
        const n=store.run('INSERT OR IGNORE INTO p1_observations(version_id,identity,kind,source_id,source_version_key,record_json) VALUES(?,?,?,?,?,?)',record.version_id,record.identity,record.record_type,doc.source_id,key,canonical(record));
        observations+=n;
        if(legacyFor(record).some(r=>r.disposition==='rejected'))store.run("UPDATE p1_observations SET disposition='rejected' WHERE version_id=?",record.version_id);
        store.run('INSERT INTO p1_heads VALUES(?,?) ON CONFLICT(identity) DO UPDATE SET version_id=excluded.version_id',record.identity,record.version_id);
        store.run('DELETE FROM p1_fts WHERE identity=?',record.identity);store.run('INSERT INTO p1_fts VALUES(?,?,?)',record.identity,record.version_id,canonical(record.data));
        for(const l of record.labels)store.run('INSERT OR IGNORE INTO p1_labels VALUES(?,?,?,?)',record.version_id,l.dimension,l.label,l.verification);
      }
      store.run('INSERT INTO p1_processed VALUES(?,?,?,?,?) ON CONFLICT(version_key) DO UPDATE SET contract=excluded.contract,output_hash=excluded.output_hash,output_json=excluded.output_json',key,documentIdentity(doc),contract,sha256(output),output);
    });added++;
  }
  return {new_versions:added,unchanged_versions:unchanged,held,observations,failed_extractions:failed};
}
export function qualityAudit(candidates:Candidate[],docs:Document[]):unknown {
  const counts:Record<string,number>={A:0,B:0,C:0,D:0},byType:Record<string,number>={};
  for(const c of candidates){byType[c.record_type]=(byType[c.record_type]??0)+1;counts[c.record_type!=='release_change'?'A':c.extraction.method==='model_span_verified'?'D':claimCategory(String((c.value as any).quote))]++;}
  const projected=docs.flatMap(project),unmatched=docs.reduce((n,d)=>n+extract(d).unmatched.length,0);
  return {p0_candidates:candidates.length,by_record_type:byType,classification:counts,
    repeated_field_value_pairs:candidates.length-new Set(candidates.map(c=>canonical([c.record_type,c.field,c.value]))).size,
    unique_source_slots:new Set(candidates.map(c=>canonical([c.source_id,c.source_path,c.locator]))).size,
    grouped_catalogue_records:projected.filter(r=>r.category==='A').length,evidence_review_bundles:projected.filter(r=>r.category==='B'||r.category==='C').length,
    unresolved_bundles:projected.filter(r=>r.category==='D').length,deterministic_unmatched_bullets:unmatched,
    p0_mock_mappings:30,p0_unmatched_after_mock:196,notes:['Field/value repetition is not proof of duplicate semantics across different artefacts.',
      '30 mock mappings are excluded from evidence authority. 196 deferred bullets remain reproducible source spans.',
      'P1 keeps all source metadata; routine catalogue batches do not become individual editorial acceptance tasks.',
      'Cross-source equivalence and supersession remain unverified unless explicitly stated.']};
}
export function search(store:Store,query:{task?:string;q?:string;year?:string;quantisation?:string;runtime?:string;history?:boolean;vramGb?:number;cpu?:boolean}):unknown {
  initialize(store);const conditions:string[]=["o.disposition<>'rejected'"],args:any[]=[];
  if(!query.history)conditions.push('EXISTS(SELECT 1 FROM p1_heads h WHERE h.version_id=o.version_id)');
  if(query.task){const aliases:Record<string,string[]>={coding:['coding','code_generation'],tts:['tts','speech_generation'],stt:['speech_to_text'],video:['video_generation','text_to_video','image_to_video'],vision:['vision','image_understanding'],agents:['agents','tool_calling'],creative:['creative_writing'],music:['music_generation'],embeddings:['text_embeddings','reranking']};
    const labels=aliases[query.task]??[query.task];conditions.push(`EXISTS(SELECT 1 FROM p1_labels l WHERE l.version_id=o.version_id AND l.label IN (${labels.map(()=>'?').join(',')}))`);args.push(...labels);}
  if(query.q){conditions.push('o.version_id IN (SELECT version_id FROM p1_fts WHERE p1_fts MATCH ?)');args.push('"'+query.q.replaceAll('"','""')+'"');}
  let records=store.all(`SELECT o.record_json FROM p1_observations o ${conditions.length?'WHERE '+conditions.join(' AND '):''} ORDER BY o.identity,o.version_id LIMIT 500`,...args).map(r=>JSON.parse(r.record_json) as RecordEntry);
  if(query.year)records=records.filter(r=>String(r.data.release_date??r.data.published_at??'').startsWith(query.year!));
  if(query.quantisation)records=records.filter(r=>canonical(r.data.quantisation??{}).toLowerCase().includes(query.quantisation!.toLowerCase()));
  if(query.runtime)records=records.filter(r=>r.data.runtime===query.runtime);
  return {records,conclusion:records.length?'recorded_candidates':'insufficient_evidence',recommendation:null,
    demonstrated_suitability:'unverified',hardware_fit:query.vramGb||query.cpu?'insufficient_evidence':'not_evaluated',
    caveats:['Publisher declarations are not independently demonstrated suitability.','No timeless runtime compatibility or hardware recommendations are inferred.']};
}
