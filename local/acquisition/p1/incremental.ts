import {canonical,sha256} from '../core.ts';
import type {Document,Source} from '../core.ts';
import type {Transport} from '../http.ts';
import {Store} from '../store.ts';
import {captureRelease} from './backfill.ts';
export async function incrementalGithub(store:Store,source:Source,http:Transport,now:Date):Promise<{documents:Document[];errors:{source_id:string;error:string}[]}> {
 const id=`github:${source.repo}`,previous=store.get("SELECT cursor_json FROM p1_cursors WHERE source_id=? AND workload='daily'",id);
 const cursor=previous?JSON.parse(previous.cursor_json):null,anchors=new Set<string>((cursor?.versions??[]).filter((v:any)=>v.path.startsWith('release/')).map((v:any)=>v.path.slice(8)));
 const documents:Document[]=[],errors:{source_id:string;error:string}[]=[],seen=new Set<number>();let foundAnchor=false,lastPage=1;
 for(let page=1;page<=(anchors.size?2:1);page++){
   lastPage=page;const url=`https://api.github.com/repos/${source.repo}/releases?per_page=3${page>1?`&page=${page}`:''}`;
   const response=await http.get(url,{conditional:true}),items=JSON.parse(Buffer.from(response.bytes).toString('utf8'));
   if(!Array.isArray(items)||items.length>3)throw new Error('Incremental listing cap exceeded');
   if(!items.length){foundAnchor=true;break;}
   for(const item of items){if(anchors.has(String(item.id)))foundAnchor=true;if(seen.has(item.id)||item.draft)continue;seen.add(item.id);
     try{documents.push(...await captureRelease(source,item,http));}catch(e){errors.push({source_id:id,error:e instanceof Error?e.message:'release_deferred'});}}
   if(foundAnchor)break;
 }
 if(anchors.size&&!foundAnchor){
   const from=String(cursor.checked_at).slice(0,10),to=now.toISOString().slice(0,10);
   store.run(`INSERT OR REPLACE INTO p1_coverage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,sha256(canonical({source:id,from,to,kind:'incremental_gap'})),id,source.repo.split('/')[0],null,null,from,to,'runtime_release','bounded_incremental_pages','incremental_gap',
     canonical({next_page:lastPage+1,previous_anchor_release_ids:[...anchors]}),now.toISOString(),canonical({complete:false,reason:'More than the bounded incremental page window changed. Run an explicit historical batch; nightly never performs unrestricted catch-up.'}));
   errors.push({source_id:id,error:'Incremental page cap reached before previous cursor; coverage gap recorded for explicit backfill'});
 }
 return {documents,errors};
}
