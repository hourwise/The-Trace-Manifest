import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {canonical,documentIdentity,sha256,validateDocument,verifySpan} from '../core.ts';
import type {Document} from '../core.ts';
import {Store} from '../store.ts';
import {CONTRACT,verifyRecord} from './catalogue.ts';
import type {RecordEntry} from './catalogue.ts';
import {Storage} from './storage.ts';
import {validLabel} from './taxonomy.ts';
const jsonl=(rows:unknown[]):string=>rows.map(canonical).join('\n')+(rows.length?'\n':'');
export function buildOperationalPackage(store:Store,storage:Storage,now:Date,receipt:unknown):string|null {
  store.db.exec('CREATE TABLE IF NOT EXISTS p1_package_ids(package_id TEXT PRIMARY KEY)');
  const row=store.transaction(()=>{
    const entries:RecordEntry[]=store.all("SELECT record_json FROM p1_observations WHERE package_id IS NULL AND disposition<>'rejected' ORDER BY version_id").map(r=>JSON.parse(r.record_json));
    if(!entries.length)return store.get('SELECT p.* FROM packages p JOIN p1_package_ids x USING(package_id) ORDER BY p.day DESC,p.number DESC LIMIT 1')??null;
    if(entries.length>5000)throw new Error('Operational package record cap exceeded');
    const ids=[...new Set(entries.flatMap(r=>r.provenance.map(p=>p.document_id)))].sort();
    const docs:Document[]=ids.map(id=>JSON.parse(store.get('SELECT document_json FROM documents WHERE document_id=?',id).document_json));
    const map=new Map(docs.map(d=>[documentIdentity(d),d]));entries.forEach(r=>verifyRecord(r,map));
    const metadata=entries.filter(r=>r.category==='A'),claims=entries.filter(r=>r.category!=='A');
    const files:Record<string,string>={
      'catalogue.jsonl':jsonl(metadata),'claims.jsonl':jsonl(claims),'items.jsonl':jsonl(entries),'sources.jsonl':jsonl(docs),
      'validation.json':canonical({contract:CONTRACT,records:entries.length,metadata_records:metadata.length,evidence_review_bundles:claims.filter(r=>r.category!=='D').length,
        unresolved_bundles:claims.filter(r=>r.category==='D').length,failures:0,admission:'not_admitted',reviewer:'not_accepted',freshness:'unknown'})+'\n',
    };
    const payload=canonical({schema_version:'trace-know-extraction-v2',contract:CONTRACT,files:Object.fromEntries(Object.entries(files).map(([k,v])=>[k,sha256(v)]))});
    const digest=sha256(payload),prior=store.get('SELECT * FROM packages WHERE payload_hash=?',digest);if(prior)return prior;
    const day=now.toISOString().slice(0,10).replaceAll('-',''),number=store.get('SELECT coalesce(max(number),0)+1 n FROM packages WHERE day=?',day).n;
    if(number>9999)throw new Error('Daily sequence exhausted');
    const id=`TRACE-KNOW-${day}-${String(number).padStart(4,'0')}`;
    files['extraction.json']=payload+'\n';
    // No inference is implicit. Model results, if separately requested, stay
    // in the durable response ledger and cannot become accepted catalogue facts.
    files['model-replay.jsonl']=jsonl(store.all("SELECT request_id,provider,task,input_json,response_json,response_hash FROM p1_model_responses WHERE state='completed' ORDER BY request_id").map(r=>({...r,input_json:JSON.parse(r.input_json),response_json:JSON.parse(r.response_json)})));
    files['usage.json']=canonical({paid_inference_enabled:false,paid_expenditure_microusd:0,model_requests:store.get('SELECT count(*) n FROM p1_model_responses').n})+'\n';
    files['receipt.json']=canonical({created_at:now.toISOString(),local_only:true,run:receipt})+'\n';
    files['manifest.json']=canonical({schema_version:'trace-know-batch-v2',package_id:id,payload_sha256:digest,authority:'untrusted_local_proposals',import_performed:false,
      candidate_count:entries.length,metadata_records:metadata.length,review_items:claims.filter(r=>r.category!=='D').length,
      files:Object.fromEntries(Object.entries(files).map(([k,v])=>[k,sha256(v)]))})+'\n';
    files['checksums.sha256']=Object.keys(files).sort().map(k=>`${sha256(files[k])}  ${k}\n`).join('');
    storage.check(Buffer.byteLength(canonical(files))*2);
    store.run('INSERT INTO packages VALUES(?,?,?,?,?,?)',id,day,number,digest,'staged',canonical(files));store.run('INSERT INTO p1_package_ids VALUES(?)',id);
    entries.forEach(r=>store.run('UPDATE p1_observations SET package_id=? WHERE version_id=?',id,r.version_id));
    return store.get('SELECT * FROM packages WHERE package_id=?',id);
  });
  if(!row)return null;return materializeOperational(store,storage,row.package_id);
}
export function materializeOperational(store:Store,storage:Storage,id:string):string {
  if(!/^TRACE-KNOW-\d{8}-\d{4}$/.test(id))throw new Error('Invalid package identity');
  const row=store.get('SELECT * FROM packages WHERE package_id=?',id);if(!row)throw new Error('Package not found');
  const files:Record<string,string>=JSON.parse(row.files_json),dir=storage.path(`packages/${id}`),stage=dir+'.partial';
  if(!existsSync(dir)){
    mkdirSync(stage,{recursive:true});for(const[name,body]of Object.entries(files)){if(!/^[a-z-]+\.[a-z0-9]+$/.test(name))throw new Error('Unsafe package filename');writeFileSync(join(stage,name),body);}
    verifyOperationalPackage(stage);renameSync(stage,dir);
  }
  verifyOperationalPackage(dir);for(const[name,body]of Object.entries(files))if(readFileSync(join(dir,name),'utf8')!==body)throw new Error('Existing package differs from staged bytes');
  store.run("UPDATE packages SET state='written' WHERE package_id=?",id);return dir;
}
export function verifyOperationalPackage(dir:string):{package_id:string;records:number;payload_sha256:string;checksum:string;bytes:number} {
  const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
  if(manifest.schema_version!=='trace-know-batch-v2'||manifest.authority!=='untrusted_local_proposals'||manifest.import_performed!==false)throw new Error('Invalid operational package schema');
  const expected=['catalogue.jsonl','claims.jsonl','items.jsonl','sources.jsonl','validation.json','extraction.json','model-replay.jsonl','usage.json','receipt.json','manifest.json','checksums.sha256'].sort();
  if(canonical(readdirSync(dir).sort())!==canonical(expected))throw new Error('Unexpected package files');
  const sums=readFileSync(join(dir,'checksums.sha256'),'utf8'),names:string[]=[];
  for(const line of sums.trim().split('\n')){const m=/^([a-f0-9]{64})  ([a-z-]+\.[a-z0-9]+)$/.exec(line);if(!m||!expected.includes(m[2])||sha256(readFileSync(join(dir,m[2])))!==m[1])throw new Error('Package checksum mismatch');names.push(m[2]);}
  if(canonical(names.sort())!==canonical(expected.filter(k=>k!=='checksums.sha256')))throw new Error('Incomplete checksum coverage');
  if(canonical(Object.keys(manifest.files).sort())!==canonical(expected.filter(k=>!['checksums.sha256','manifest.json'].includes(k))))throw new Error('Manifest files mismatch');
  for(const[name,hash]of Object.entries(manifest.files))if(sha256(readFileSync(join(dir,name)))!==hash)throw new Error('Manifest hash mismatch');
  const payload=readFileSync(join(dir,'extraction.json'),'utf8').trim();if(sha256(payload)!==manifest.payload_sha256)throw new Error('Payload digest mismatch');
  const extraction=JSON.parse(payload);for(const[name,hash]of Object.entries(extraction.files))if(!expected.includes(name)||sha256(readFileSync(join(dir,name)))!==hash)throw new Error('Deterministic file mismatch');
  const read=(name:string):any[]=>readFileSync(join(dir,name),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const docs:Document[]=read('sources.jsonl');docs.forEach(validateDocument);const map=new Map(docs.map(d=>[documentIdentity(d),d]));
  const entries:RecordEntry[]=read('items.jsonl');entries.forEach(r=>verifyRecord(r,map));
  if(new Set(entries.map(r=>r.version_id)).size!==entries.length||entries.length!==manifest.candidate_count)throw new Error('Duplicate/count mismatch');
  if(canonical(read('catalogue.jsonl'))!==canonical(entries.filter(r=>r.category==='A'))||canonical(read('claims.jsonl'))!==canonical(entries.filter(r=>r.category!=='A')))throw new Error('Catalogue/claim routing mismatch');
  for(const replay of read('model-replay.jsonl')){
    if(sha256(canonical(replay.response_json))!==replay.response_hash)throw new Error('Stored model response hash mismatch');
    if(replay.provider!=='local'||!Array.isArray(replay.response_json.suggestions))throw new Error('Unsupported replay schema');
    for(const suggestion of replay.response_json.suggestions){if(!validLabel(suggestion.dimension,suggestion.label)||suggestion.dimension==='demonstrated_suitability')throw new Error('Model replay authority violation');verifySpan(replay.input_json.text,suggestion);}
  }
  return {package_id:manifest.package_id,records:entries.length,payload_sha256:manifest.payload_sha256,checksum:sha256(sums),bytes:expected.reduce((n,f)=>n+Buffer.byteLength(readFileSync(join(dir,f))),0)};
}
