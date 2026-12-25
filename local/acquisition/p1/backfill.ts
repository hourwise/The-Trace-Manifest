import {canonical,integer,sha256,sourceId} from '../core.ts';
import type {Document,Source} from '../core.ts';
import type {Transport,HttpResult} from '../http.ts';
import {acquireGithub,acquireHF} from '../adapters.ts';
import {Store} from '../store.ts';
import {initialize,ingestDocuments} from './catalogue.ts';

function date(s:string):string{if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)throw new Error('ISO date required');return s;}
export function startBackfill(store:Store,source:Source,from:string,to:string,page=1):string {
  initialize(store);date(from);date(to);integer(page,10000);if(page<1||from>to)throw new Error('Invalid historical window/page');
  const id='BF-'+sha256(canonical({source:sourceId(source),from,to,page,per_page:3})).slice(0,20);
  store.run(`INSERT OR IGNORE INTO p1_backfills(batch_id,source_id,from_date,to_date,page,per_page,state) VALUES(?,?,?,?,?,3,'pending')`,id,sourceId(source),from,to,page);return id;
}
function pageResponse(entries:any[]):HttpResult{return {status:200,headers:new Headers(),bytes:Buffer.from(canonical(entries)),unchanged:false};}
export async function captureRelease(source:Source,entry:any,http:Transport):Promise<Document[]> {
  return acquireGithub(source,{get:async(url,opts)=>url===`https://api.github.com/repos/${source.repo}/releases?per_page=3`?pageResponse([entry]):http.get(url,opts)});
}
export async function backfillBatch(store:Store,id:string,source:Source,http:Transport,now:()=>Date,limit=3,maxPages=2):Promise<{batch_id:string;documents:Document[];state:string;scanned:number;captured:number}> {
  integer(limit,10);integer(maxPages,2);if(!limit||!maxPages)throw new Error('Positive historical limits required');
  const job=store.get('SELECT * FROM p1_backfills WHERE batch_id=?',id);if(!job||job.source_id!==sourceId(source))throw new Error('Unknown/mismatched historical batch');
  if(job.state==='paused')throw new Error('Backfill is paused');
  const docs:Document[]=[];let scanned=0,captured=0;
  if(source.kind==='huggingface') {
    // Snapshot metadata cannot prove repository history; never mark this as a
    // historical scan. Future commit-list routes need separate approval.
    store.run("UPDATE p1_backfills SET state='unavailable',error=? WHERE batch_id=?",'HF history adapter is not approved; current metadata is not historical coverage',id);
    coverage(store,job,now,'unavailable');return {batch_id:id,documents:[],state:'unavailable',scanned:0,captured:0};
  }
  store.db.exec('CREATE TABLE IF NOT EXISTS p1_backfill_pages(batch_id TEXT NOT NULL,page INTEGER NOT NULL,body TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(batch_id,page))');
  try {
    store.run("UPDATE p1_backfills SET state='running',error=NULL WHERE batch_id=?",id);
    for(let pages=0;pages<maxPages&&captured<limit;pages++) {
      const current=store.get('SELECT * FROM p1_backfills WHERE batch_id=?',id);
      let cached=store.get('SELECT * FROM p1_backfill_pages WHERE batch_id=? AND page=?',id,current.page);
      if(!cached){
        const response=await http.get(`https://api.github.com/repos/${source.repo}/releases?per_page=3&page=${current.page}`,{conditional:true});
        const body=Buffer.from(response.bytes).toString('utf8'),entries=JSON.parse(body);
        if(!Array.isArray(entries)||entries.length>3)throw new Error('Historical page exceeds bounded listing');
        store.run('INSERT INTO p1_backfill_pages VALUES(?,?,?,?)',id,current.page,body,sha256(body));cached={body,hash:sha256(body)};
      }
      if(sha256(cached.body)!==cached.hash)throw new Error('Historical page snapshot corrupt');
      const entries=JSON.parse(cached.body);
      if(!entries.length){store.run("UPDATE p1_backfills SET state='api_exhausted' WHERE batch_id=?",id);break;}
      for(let offset=current.item_offset;offset<entries.length&&captured<limit;offset++) {
        const item=entries[offset],published=String(item.published_at??'').slice(0,10);scanned++;
        if(published>=job.from_date&&published<=job.to_date&&!item.draft) {
          const capturedDocs=await captureRelease(source,item,http);
          const extraction=ingestDocuments(store,capturedDocs);if(extraction.failed_extractions)throw new Error('Historical extraction failed; cursor retained');docs.push(...capturedDocs);captured++;
          const identity=`runtime-release:${source.repo}:${item.id}`;
          const interval={...current,captured:1,discovered:1,item_offset:offset+1,from_date:published,to_date:published};
          coverage(store,interval,now,'deterministically_extracted',identity);
        }
        store.run('UPDATE p1_backfills SET item_offset=?,captured=captured+?,discovered=discovered+1,last_checked_at=? WHERE batch_id=?',offset+1,published>=job.from_date&&published<=job.to_date&&!item.draft?1:0,now().toISOString(),id);
      }
      const after=store.get('SELECT * FROM p1_backfills WHERE batch_id=?',id);
      if(after.item_offset>=entries.length)store.run('UPDATE p1_backfills SET page=page+1,item_offset=0 WHERE batch_id=?',id);
    }
    store.run("UPDATE p1_backfills SET state=CASE WHEN state='api_exhausted' THEN state ELSE 'partial' END,last_checked_at=? WHERE batch_id=?",now().toISOString(),id);
  }catch(e){store.run("UPDATE p1_backfills SET state='deferred',error=?,last_checked_at=? WHERE batch_id=?",e instanceof Error?e.message:'historical_failure',now().toISOString(),id);}
  const result=store.get('SELECT * FROM p1_backfills WHERE batch_id=?',id);coverage(store,result,now,result.state);
  return {batch_id:id,documents:docs,state:result.state,scanned,captured};
}
function coverage(store:Store,job:any,now:()=>Date,status:string,release:string|null=null):void {
  const coverageId=sha256(canonical({source:job.source_id,from:job.from_date,to:job.to_date,release}));
  store.run(`INSERT INTO p1_coverage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(coverage_id) DO UPDATE SET status=excluded.status,position_json=excluded.position_json,checked_at=excluded.checked_at,details_json=excluded.details_json`,
    coverageId,job.source_id,job.source_id.split(':')[1].split('/')[0],null,release,job.from_date,job.to_date,'runtime_release','github_release_pagination',status,
    canonical({page:job.page,offset:job.item_offset??0}),now().toISOString(),canonical({complete:false,captured:job.captured??0,discovered:job.discovered??0,
      stages:{discovered:job.discovered??0,captured:job.captured??0,deterministically_extracted:job.captured??0,model_assisted:0,locally_validated:job.captured??0,pending_review:'unadmitted_catalogue_and_claim_bundles'},
      error:job.error??null,reason:'A bounded page scan is not proof of complete historical coverage.'}));
}
export function coverageGaps(store:Store):unknown {
  initialize(store);return {horizon_from:'2022-01-01',foundational_before_2022:'selective_not_started',complete:false,
    intervals:store.all('SELECT * FROM p1_coverage ORDER BY source_id,from_date'),jobs:store.all('SELECT * FROM p1_backfills ORDER BY batch_id'),
    gaps:['Model family/release histories beyond the two approved HF repositories remain unbackfilled.','Publisher, benchmark, speech, music, image/video and evaluation sources require registry review.',
      'HF commit history, archived docs, tag-only releases, withdrawals and older-release correction sweeps require additional reviewed adapters.']};
}
