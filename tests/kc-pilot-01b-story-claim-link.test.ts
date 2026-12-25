// KC-PILOT-01B: a publisher links a selected captured canonical claim to an
// existing story. Fictional fixtures shaped like Preview: DeepMind registered
// inactive at id 10, a P4 item imported, released and promoted through the
// Desk into story 90203, and the article captured and extracted through the
// real KC-11C backfill into a private, locator-backed source version with
// pending/proposed claims and retained request/retrieval provenance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fixtureBundle,database,actor} from './fixtures/news-import/helpers';
import {importNewsPackage,listNewsProposals,resolveNewsProposal} from '../src/lib/server/news-import/service';
import {promoteCandidate} from '../src/lib/server/admin-page-writes';
import {sourceUrlHash} from '../src/lib/server/source-identity';
import {registration} from '../src/lib/server/news-import/runtime/registry';
import {captureAdmittedSource,normaliseSourceUrl} from '../src/lib/server/source-capture';
import {extractHtmlDocument} from '../src/lib/server/source-extraction';
import {extractStructuredSource} from '../src/lib/server/source-structured-extraction';
import {approveBackfillPlan,BACKFILL_POLICY_VERSION,buildBackfillPlan,establishAuthoritativeInventory,executeBackfill} from '../src/lib/server/knowledge-source-backfill';
import {linkCapturedClaimToStory,storyClaimLinkResponse,StoryClaimLinkError,STORY_CLAIM_LINK_MEMBERSHIP_LOOKAHEAD_SQL,STORY_CLAIM_LINK_MEMBER_LIMIT,STORY_CLAIM_LINK_PROVENANCE_SQL,strictArticleUrl,type StoryClaimLinkInput} from '../src/lib/server/story-claim-link';

type DB=ReturnType<typeof database>;
const STORY=90203;
const SLUG='fictional-on-device-scam-detection';
const ARTICLE=`https://deepmind.google/discover/blog/${SLUG}`;

function previewSources(db:DB){
 const deepmind=registration('trace-source-7');
 db.sqlite.prepare("UPDATE sources SET name=name||' (seed)' WHERE name=? AND id<>10").run(deepmind.name);
 db.sqlite.prepare("INSERT OR REPLACE INTO sources(id,name,url,feed_url,section,tier,treatment,ingestion_type,active) VALUES (10,?,?,?,'A','A','primary-vendor','rss',0)").run(deepmind.name,deepmind.home,deepmind.source.feed_url);
}

/** Imports, releases and promotes one fictional DeepMind item as the Desk does; the story becomes 90203. */
async function promotedStory(db:DB){
 db.sqlite.prepare("INSERT OR REPLACE INTO sqlite_sequence(name,seq) VALUES ('story_clusters',?)").run(STORY-1);
 const items=`<item><guid>dm-${SLUG}</guid><link>${ARTICLE}?utm_source=rss</link><title>Fictional on-device scam detection</title><pubDate>Sun, 25 Oct 2026 10:00:00 GMT</pubDate><description>A short fictional excerpt about on-device scam detection.</description></item>`;
 const xml=readFileSync('tests/fixtures/news-import/rss-template.xml','utf8').replace(/\r\n/g,'\n').replace('{{ITEMS}}',items);
 const bundle=fixtureBundle(1,{source:'trace-source-7',xml});
 await importNewsPackage(db.asD1(),bundle,bundle.bundle_sha256,actor(),false,40);
 const proposal=(await listNewsProposals(db.asD1(),actor())).find((p:any)=>p.proposal.canonical_url.includes(SLUG))!;
 await resolveNewsProposal(db.asD1(),{versionId:proposal.version_id,revision:0,action:'release',reason:'Publisher reviewed the fictional source span'},actor());
 const candidate=db.sqlite.prepare('SELECT * FROM editorial_candidates WHERE id=?').get(proposal.candidate_id) as any;
 const outcome=await promoteCandidate(db.asD1(),actor(),{candidateId:candidate.id,submittedUrl:candidate.submitted_url,urlHash:await sourceUrlHash(candidate.submitted_url),headline:candidate.lead_text.slice(0,150),summary:candidate.lead_text.slice(0,500),topic:'models',evidenceStatus:'vendor_reported'});
 assert.equal(outcome.kind,'created');
 assert.equal((outcome as {clusterId:number}).clusterId,STORY);
 return db.sqlite.prepare('SELECT fi.* FROM story_cluster_members m JOIN feed_items fi ON fi.id=m.feed_item_id WHERE m.cluster_id=?').get(STORY) as {id:number;url:string};
}

const page=(title:string,claim:string)=>`<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>
 <p>${claim}</p>
 <p>According to the authors, the result still needs independent verification.</p>
</main></body></html>`;

type Selection={claimAssertionId:string;canonicalClaimId:string;sourceDocumentVersionId:string};
const evidenceIn=(db:DB,versionId:string,url:string):Selection=>{
 const evidence=db.sqlite.prepare("SELECT id AS claimAssertionId, canonical_claim_id AS canonicalClaimId, source_document_version_id AS sourceDocumentVersionId FROM claim_assertions WHERE source_document_version_id=? AND source_chunk_id IS NOT NULL ORDER BY id LIMIT 1").get(versionId) as any;
 assert.ok(evidence,`extraction produced locator-backed evidence for ${url}`);
 return {...evidence};
};

/** What each fictional URL serves to the KC-11C retriever: a page, or a 301
 *  to another URL. KC-11C requests the plan's normalised canonical URL. */
type Served=Record<string,{html:string}|{redirect:string}>;
let backfills=0;
/** The real KC-11C path, as Preview runs it: an authorised inventory, an
 *  approved plan and an executed batch retrieve each requested URL, store
 *  private bytes, hash a version and extract pending/proposed claims. The
 *  retained request URL and retrieval are the link's capture provenance. */
async function backfill(db:DB,requested:string[],served:Served){
 const env={DB:db.asD1(),RAW_STORE:{put:async()=>undefined,delete:async()=>undefined},TRACE_ENVIRONMENT:'preview'} as any;
 const run=++backfills;
 const inventory={schemaVersion:'kc-11a-v1',generatedAt:'2026-10-25T00:00:00Z',categories:{source_url:requested.map((url,index)=>({id:`kc-pilot-01b-${run}-${index}`,label:`Fictional capture ${run}-${index}`,url}))}};
 const originalFetch=globalThis.fetch;
 try{
  globalThis.fetch=(async(url:string)=>{
   const response=served[String(url)];
   if(!response)return new Response('not served',{status:404});
   if('redirect' in response)return new Response(null,{status:301,headers:{Location:response.redirect}});
   return new Response(response.html,{status:200,headers:{'Content-Type':'text/html'}});
  }) as typeof fetch;
  const authority=await establishAuthoritativeInventory(env,inventory,BACKFILL_POLICY_VERSION,'reviewer@example.test',`kc-pilot-01b-authority-${run}`);
  const plan=await buildBackfillPlan(inventory,{category:'source_url',limit:requested.length,storageMode:'private_full_text'},authority.snapshotId);
  const approval=await approveBackfillPlan(env,plan,plan.planHash,'publisher@example.test',`kc-pilot-01b-approval-${run}`);
  const result=await executeBackfill(env,approval.batchId,plan.planHash,'publisher@example.test',`kc-pilot-01b-execute-${run}`);
  assert.equal(result.state,'completed');
 }finally{globalThis.fetch=originalFetch;}
 return requested.map((_url,index)=>({...db.sqlite.prepare("SELECT item.* FROM knowledge_source_backfill_items item JOIN knowledge_source_backfill_batches batch ON batch.id=item.batch_id WHERE batch.idempotency_key=? AND item.inventory_record_id=?").get(`kc-pilot-01b-approval-${run}`,`kc-pilot-01b-${run}-${index}`) as any}));
}

/** Captures each page through KC-11C; registered to DeepMind (source 10) as in Preview. */
async function capturedAll(db:DB,pages:Array<[url:string,html:string]>):Promise<Selection[]>{
 const items=await backfill(db,pages.map(([url])=>url),Object.fromEntries(pages.map(([url,html])=>[normaliseSourceUrl(url)!,{html}])));
 return items.map((item,index)=>{
  assert.equal(item.outcome,'captured_new_document',`${pages[index][0]} was captured`);
  db.sqlite.prepare('UPDATE source_documents SET source_id=10 WHERE id=?').run(item.source_document_id);
  return evidenceIn(db,item.source_document_version_id,pages[index][0]);
 });
}
const captured=async(db:DB,url:string,html:string)=>(await capturedAll(db,[[url,html]]))[0];

/** A capture outside KC-11C (the KC-03 direct path), which keeps no request URL. */
async function capturedDirectly(db:DB,url:string,html:string){
 const env={DB:db.asD1(),RAW_STORE:{put:async()=>undefined,delete:async()=>undefined} as any};
 const extraction=extractHtmlDocument(html);
 const capture=await captureAdmittedSource(env,{canonicalUrl:url,retrievedUrl:url,contentType:'text/html',body:html,extraction,mediaKind:'html',admissionState:'admitted',copyrightStorageMode:'private_full_text',sourceId:10,httpStatus:200});
 await extractStructuredSource(db.asD1(),{sourceDocumentVersionId:capture.sourceDocumentVersionId,sourceContentHash:capture.contentHash,extraction});
 return evidenceIn(db,capture.sourceDocumentVersionId,url);
}

const OWN_PAGE=page('Fictional on-device scam detection','The Orion scam model achieved 91% accuracy on the benchmark.');
async function setup(){
 const db=database();previewSources(db);
 const member=await promotedStory(db);
 const [own,sibling,unrelated]=await capturedAll(db,[
  [ARTICLE,OWN_PAGE],
  ['https://deepmind.google/discover/blog/fictional-other-article',page('Another fictional DeepMind article','The Vega model achieved 87% accuracy on the benchmark.')],
  ['https://unrelated.example/news/fictional-report',page('Unrelated fictional report','The Lyra model achieved 75% accuracy on the benchmark.')],
 ]);
 return {db,member,own,sibling,unrelated};
}

let requests=0;
const input=(selection:{claimAssertionId:string;canonicalClaimId:string;sourceDocumentVersionId:string},extra:Partial<StoryClaimLinkInput>={}):StoryClaimLinkInput=>
 ({clusterId:STORY,...selection,operatorEmail:'publisher@example.test',operatorRole:'publisher',requestId:`request-${String(++requests).padStart(4,'0')}`,...extra});
const links=(db:DB)=>db.sqlite.prepare('SELECT story_cluster_id,canonical_claim_id,role,materiality,display_order,reviewed_by,reviewed_at IS NOT NULL AS reviewed FROM story_claims ORDER BY canonical_claim_id').all().map((r:any)=>({...r}));
const audits=(db:DB)=>db.sqlite.prepare("SELECT operator_email,operator_role,action,target_type,target_id,outcome,detail_code FROM admin_audit_log WHERE action='link_story_claim' ORDER BY id").all().map((r:any)=>({...r}));
async function refused(db:DB,promise:Promise<unknown>,code:string){
 const before={links:links(db),audits:audits(db)};
 await assert.rejects(promise,(error:unknown)=>error instanceof StoryClaimLinkError&&error.code===code,code);
 assert.deepEqual({links:links(db),audits:audits(db)},before,`${code}: nothing written`);
}
/** Runs `change` immediately before the link batch: the selection was verified, then went stale. */
function beforeWrite(db:DB,change:()=>void){
 const batch=db.batch.bind(db);let fired=false;
 db.batch=(async(statements:never)=>{if(!fired){fired=true;change();}return batch(statements);}) as typeof db.batch;
}
/** Every table's rows, except the two this action may write. */
function governanceSnapshot(db:DB){
 const tables=(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('story_claims','admin_audit_log','sqlite_sequence') AND name NOT LIKE '%_fts%' ORDER BY name").all() as Array<{name:string}>).map(t=>t.name);
 return Object.fromEntries(tables.map(name=>[name,JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${name}"`).all())]));
}

test('a captured claim from the story\'s own article is linked once, with no other effect', async()=>{
 const {db,member,own}=await setup();
 try{
  const assertionBefore={...db.sqlite.prepare('SELECT admission_state,reviewer_state,freshness_state FROM claim_assertions WHERE id=?').get(own.claimAssertionId) as any};
  assert.deepEqual(assertionBefore,{admission_state:'pending',reviewer_state:'proposed',freshness_state:'unknown'});
  const snapshot=governanceSnapshot(db);
  const result=await linkCapturedClaimToStory(db.asD1(),input(own));
  assert.equal(result.outcome,'linked');
  assert.equal(result.matchedFeedItemId,member.id);
  assert.equal(result.sourceDocumentVersionId,own.sourceDocumentVersionId);
  const rows=links(db);
  assert.equal(rows.length,1);
  assert.deepEqual({...rows[0],role:undefined,materiality:undefined},{story_cluster_id:STORY,canonical_claim_id:own.canonicalClaimId,role:undefined,materiality:undefined,display_order:member.id,reviewed_by:'publisher@example.test',reviewed:1});
  assert.deepEqual(audits(db),[{operator_email:'publisher@example.test',operator_role:'publisher',action:'link_story_claim',target_type:'story_claim',target_id:`${STORY}:${own.canonicalClaimId}`,outcome:'succeeded',detail_code:`assertion:${own.claimAssertionId};version:${own.sourceDocumentVersionId};feed_item:${member.id}`}]);
  // Zero governance, admission, freshness, scoring or publication side effects.
  assert.deepEqual(governanceSnapshot(db),snapshot,'only story_claims and the audit log changed');
  assert.deepEqual({...db.sqlite.prepare('SELECT admission_state,reviewer_state,freshness_state FROM claim_assertions WHERE id=?').get(own.claimAssertionId) as any},assertionBefore,'the evidence stays pending/proposed');

  // Replay: idempotent, no second row or audit event.
  const replay=await linkCapturedClaimToStory(db.asD1(),input(own));
  assert.equal(replay.outcome,'already_linked');
  assert.equal(links(db).length,1);
  assert.equal(audits(db).length,1);
 }finally{db.close();}
});

test('sources that are not one of the story\'s articles are refused', async()=>{
 const {db,member,sibling,unrelated}=await setup();
 try{
  // Same publisher and source registration, different article URL.
  const registrationOf=(versionId:string)=>(db.sqlite.prepare('SELECT d.source_id FROM source_document_versions v JOIN source_documents d ON d.id=v.source_document_id WHERE v.id=?').get(versionId) as any).source_id;
  assert.equal(registrationOf(sibling.sourceDocumentVersionId),(db.sqlite.prepare('SELECT source_id FROM feed_items WHERE id=?').get(member.id) as any).source_id,'the sibling shares the member item\'s source registration');
  await refused(db,linkCapturedClaimToStory(db.asD1(),input(sibling)),'source_mismatch');
  await refused(db,linkCapturedClaimToStory(db.asD1(),input(unrelated)),'source_mismatch');
 }finally{db.close();}
});

test('missing, mismatched or unverified captured evidence is refused', async()=>{
 const {db,own,sibling}=await setup();
 try{
  await refused(db,linkCapturedClaimToStory(db.asD1(),input({...own,claimAssertionId:'assertion-does-not-exist'})),'evidence_not_found');
  // An assertion for a different claim cannot stand in for this one.
  await refused(db,linkCapturedClaimToStory(db.asD1(),input({...own,claimAssertionId:sibling.claimAssertionId})),'evidence_not_found');
  // A version other than the one shown with the selection.
  await refused(db,linkCapturedClaimToStory(db.asD1(),input({...own,sourceDocumentVersionId:sibling.sourceDocumentVersionId})),'selection_stale');
  await refused(db,linkCapturedClaimToStory(db.asD1(),input({...own,canonicalClaimId:'canonical-claim-missing'})),'claim_not_found');
  for(const [column,value] of [['storage_state','metadata_only'],['r2_original_key',null],['extraction_state','extraction_failed'],['normalized_content_hash',null]] as const){
   const original=(db.sqlite.prepare(`SELECT ${column} AS value FROM source_document_versions WHERE id=?`).get(own.sourceDocumentVersionId) as any).value;
   db.sqlite.prepare(`UPDATE source_document_versions SET ${column}=? WHERE id=?`).run(value,own.sourceDocumentVersionId);
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),'source_version_unverified');
   db.sqlite.prepare(`UPDATE source_document_versions SET ${column}=? WHERE id=?`).run(original,own.sourceDocumentVersionId);
  }
  // Evidence without a locator chunk is not captured evidence.
  db.sqlite.prepare('UPDATE claim_assertions SET source_chunk_id=NULL WHERE id=?').run(own.claimAssertionId);
  await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),'source_version_unverified');
 }finally{db.close();}
});

test('retired, corrected and superseded claims are refused', async()=>{
 const {db,own}=await setup();
 try{
  for(const state of ['retired','corrected','superseded']){
   db.sqlite.prepare('UPDATE canonical_claims SET current_state=? WHERE id=?').run(state,own.canonicalClaimId);
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),'claim_inactive');
  }
 }finally{db.close();}
});

test('a withdrawn story or a story without live membership is refused', async()=>{
 const {db,member,own}=await setup();
 try{
  db.sqlite.prepare("UPDATE story_clusters SET publication_status='withdrawn' WHERE id=?").run(STORY);
  await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),'story_retired');
  db.sqlite.prepare("UPDATE story_clusters SET publication_status='draft' WHERE id=?").run(STORY);
  db.sqlite.prepare("UPDATE feed_items SET ingestion_status='rejected' WHERE id=?").run(member.id);
  await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),'story_has_no_live_members');
  await refused(db,linkCapturedClaimToStory(db.asD1(),input(own,{clusterId:99999})),'story_not_found');
 }finally{db.close();}
});

test('changes between verification and the write are refused atomically', async()=>{
 const cases:Array<[string,(db:DB,member:{id:number},own:{canonicalClaimId:string;claimAssertionId:string})=>void,string]>=[
  ['story withdrawn',(db)=>db.sqlite.prepare("UPDATE story_clusters SET publication_status='withdrawn' WHERE id=?").run(STORY),'story_retired'],
  ['membership removed',(db,member)=>db.sqlite.prepare('DELETE FROM story_cluster_members WHERE cluster_id=? AND feed_item_id=?').run(STORY,member.id),'story_has_no_live_members'],
  ['member item rejected',(db,member)=>db.sqlite.prepare("UPDATE feed_items SET ingestion_status='rejected' WHERE id=?").run(member.id),'story_has_no_live_members'],
  ['claim retired',(db,_m,own)=>db.sqlite.prepare("UPDATE canonical_claims SET current_state='retired' WHERE id=?").run(own.canonicalClaimId),'claim_inactive'],
  ['evidence rejected',(db,_m,own)=>db.sqlite.prepare("UPDATE claim_assertions SET admission_state='rejected' WHERE id=?").run(own.claimAssertionId),'evidence_not_found'],
 ];
 for(const [label,change,code] of cases){
  const {db,member,own}=await setup();
  try{
   beforeWrite(db,()=>change(db,member,own));
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),code);
   assert.equal(links(db).length,0,`${label}: no link`);
  }finally{db.close();}
 }
});

test('concurrent duplicate attempts create one link and one audit event', async()=>{
 const {db,own}=await setup();
 try{
  const outcomes=(await Promise.all([1,2,3].map(()=>linkCapturedClaimToStory(db.asD1(),input(own))))).map(r=>r.outcome).sort();
  assert.deepEqual(outcomes,['already_linked','already_linked','linked']);
  assert.equal(links(db).length,1);
  assert.equal(audits(db).length,1);
 }finally{db.close();}
});

test('only a publisher can link; a reader is refused before any write', async()=>{
 const {db,own}=await setup();
 try{
  const body=JSON.stringify({clusterId:STORY,...own});
  const reader=await storyClaimLinkResponse(db.asD1(),{email:'reader@example.test',role:'reader'},body,'request-reader-01');
  assert.equal(reader.status,403);
  await refused(db,linkCapturedClaimToStory(db.asD1(),input(own,{operatorRole:'reader'})),'forbidden');
  assert.equal(links(db).length,0);
  const malformed=await storyClaimLinkResponse(db.asD1(),{email:'publisher@example.test',role:'publisher'},JSON.stringify({clusterId:'x'}),'request-bad-0001');
  assert.equal(malformed.status,400);
  const publisher=await storyClaimLinkResponse(db.asD1(),{email:'publisher@example.test',role:'publisher'},body,'request-publisher-01');
  assert.equal(publisher.status,200);
  assert.equal(((await publisher.json()) as {outcome:string}).outcome,'linked');
  assert.equal(links(db).length,1);
 }finally{db.close();}
});

const documentOf=(db:DB,own:Selection)=>(db.sqlite.prepare('SELECT source_document_id AS id FROM source_document_versions WHERE id=?').get(own.sourceDocumentVersionId) as {id:string}).id;
const chunkOf=(db:DB,own:Selection)=>(db.sqlite.prepare('SELECT source_chunk_id AS id FROM claim_assertions WHERE id=?').get(own.claimAssertionId) as {id:string}).id;

test('evidence invalidated after verification is refused inside the write batch, writing nothing', async()=>{
 const version=(column:string,value:string|null)=>(db:DB,own:Selection)=>db.sqlite.prepare(`UPDATE source_document_versions SET ${column}=? WHERE id=?`).run(value,own.sourceDocumentVersionId);
 const cases:Array<[string,(db:DB,own:Selection)=>void,string]>=[
  ['document quarantined',(db,own)=>db.sqlite.prepare("UPDATE source_documents SET admission_state='quarantined' WHERE id=?").run(documentOf(db,own)),'source_version_unverified'],
  ['document rejected',(db,own)=>db.sqlite.prepare("UPDATE source_documents SET admission_state='rejected' WHERE id=?").run(documentOf(db,own)),'source_version_unverified'],
  ['storage metadata only',version('storage_state','metadata_only'),'source_version_unverified'],
  ['original bytes removed',version('r2_original_key',null),'source_version_unverified'],
  ['extracted bytes removed',version('r2_extracted_key',null),'source_version_unverified'],
  ['extraction failed',version('extraction_state','extraction_failed'),'source_version_unverified'],
  ['normalized content hash altered',version('normalized_content_hash','e'.repeat(64)),'source_version_unverified'],
  ['transport hash altered',version('transport_hash','d'.repeat(64)),'source_version_unverified'],
  ['assertion locators removed',(db,own)=>db.sqlite.prepare('UPDATE claim_assertions SET start_locator=NULL,end_locator=NULL WHERE id=?').run(own.claimAssertionId),'source_version_unverified'],
  ['chunk locators removed',(db,own)=>db.sqlite.prepare('UPDATE source_chunks SET start_locator=NULL,end_locator=NULL WHERE id=?').run(chunkOf(db,own)),'source_version_unverified'],
  ['assertion locator altered',(db,own)=>db.sqlite.prepare("UPDATE claim_assertions SET start_locator='html:0-1' WHERE id=?").run(own.claimAssertionId),'source_version_unverified'],
  ['assertion moved to another chunk of the version',(db,own)=>{
   const other=db.sqlite.prepare('SELECT id FROM source_chunks WHERE source_document_version_id=? AND id<>? ORDER BY chunk_index LIMIT 1').get(own.sourceDocumentVersionId,chunkOf(db,own)) as {id:string}|undefined;
   assert.ok(other,'the version has a second chunk');
   db.sqlite.prepare('UPDATE claim_assertions SET source_chunk_id=? WHERE id=?').run(other.id,own.claimAssertionId);
  },'source_version_unverified'],
  ['assertion marked duplicate',(db,own)=>db.sqlite.prepare("UPDATE claim_assertions SET reviewer_state='duplicate' WHERE id=?").run(own.claimAssertionId),'evidence_not_found'],
 ];
 for(const [label,change,code] of cases){
  const {db,own}=await setup();
  try{
   let afterChange:Record<string,string>|undefined;
   beforeWrite(db,()=>{change(db,own);afterChange=governanceSnapshot(db);});
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),code);
   assert.ok(afterChange,`${label}: the change ran after verification`);
   assert.equal(links(db).length,0,`${label}: no link`);
   assert.deepEqual(audits(db),[],`${label}: no link_story_claim audit of any outcome`);
   assert.deepEqual(governanceSnapshot(db),afterChange,`${label}: every other table unchanged`);
  }finally{db.close();}
 }
});

test('null, malformed or wrong-kind locators are refused at verification, writing nothing', async()=>{
 const both=(table:'claim_assertions'|'source_chunks',value:string|null)=>(db:DB,own:Selection)=>
  db.sqlite.prepare(`UPDATE ${table} SET start_locator=?,end_locator=? WHERE id=?`).run(value,value,table==='claim_assertions'?own.claimAssertionId:chunkOf(db,own));
 const cases:Array<[string,(db:DB,own:Selection)=>void]>=[
  ['assertion locators null',both('claim_assertions',null)],
  ['chunk locators null',both('source_chunks',null)],
  ['non-numeric locator',(db,own)=>{both('claim_assertions','html:abc')(db,own);both('source_chunks','html:abc')(db,own);}],
  ['reversed locator',(db,own)=>{both('claim_assertions','html:9-3')(db,own);both('source_chunks','html:9-3')(db,own);}],
  ['locator kind disagrees with the html document',(db,own)=>{both('claim_assertions','text:0-10')(db,own);both('source_chunks','text:0-10')(db,own);}],
 ];
 for(const [label,change] of cases){
  const {db,own}=await setup();
  try{
   change(db,own);
   const snapshot=governanceSnapshot(db);
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),'source_version_unverified');
   assert.deepEqual(audits(db),[],`${label}: no audit`);
   assert.deepEqual(governanceSnapshot(db),snapshot,`${label}: nothing written`);
  }finally{db.close();}
 }
});

test('an ordinary link writes exactly one story_claims row and one audit row, within the D1 parameter limit', async()=>{
 const {db,own}=await setup();
 try{
  const count=(table:string)=>(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n:number}).n;
  const before={claims:count('story_claims'),audit:count('admin_audit_log')};
  const logged=db.statementLog.length;
  assert.equal((await linkCapturedClaimToStory(db.asD1(),input(own))).outcome,'linked');
  assert.deepEqual({claims:count('story_claims'),audit:count('admin_audit_log')},{claims:before.claims+1,audit:before.audit+1});
  const largest=Math.max(...db.statementLog.slice(logged).map(entry=>entry.parameterCount));
  assert.ok(largest<=100,`largest statement binds ${largest} parameters`);
  console.log(JSON.stringify({case:'kc-pilot-01b-r1 largest bound parameters',largest}));
 }finally{db.close();}
});

test('a JSON body that is not an object is a 400, not a 500', async()=>{
 const {db}=await setup();
 try{
  const snapshot=governanceSnapshot(db);
  for(const body of ['null','[]','"text"','1','true']){
   const response=await storyClaimLinkResponse(db.asD1(),{email:'publisher@example.test',role:'publisher'},body,'request-shape-0001');
   assert.equal(response.status,400,body);
  }
  assert.deepEqual(links(db),[]);
  assert.deepEqual(audits(db),[]);
  assert.deepEqual(governanceSnapshot(db),snapshot);
 }finally{db.close();}
});

test('the membership lookahead is an index-only search with no sort', ()=>{
 const db=database();
 try{
  assert.equal(STORY_CLAIM_LINK_MEMBERSHIP_LOOKAHEAD_SQL,'SELECT feed_item_id FROM story_cluster_members WHERE cluster_id = ? LIMIT 11');
  const plan=(db.sqlite.prepare(`EXPLAIN QUERY PLAN ${STORY_CLAIM_LINK_MEMBERSHIP_LOOKAHEAD_SQL}`).all(STORY) as Array<{detail:string}>).map(row=>row.detail);
  assert.equal(plan.length,1,plan.join(' | '));
  assert.match(plan[0],/USING COVERING INDEX sqlite_autoindex_story_cluster_members_1 \(cluster_id=\?\)/);
  assert.ok(plan.every(detail=>!detail.includes('TEMP B-TREE')),plan.join(' | '));
 }finally{db.close();}
});

/** Counts membership index entries read by the lookahead and feed items read by the member load. */
function membershipVisits(db:DB){
 const visits={membership:0,feedItems:0};
 db.sqlite.function('visit',(_id:unknown)=>{visits.membership++;return 1;});
 db.sqlite.function('feed_visit',(_id:unknown)=>{visits.feedItems++;return 1;});
 const prepare=db.prepare.bind(db);
 db.prepare=((sql:string)=>prepare(sql===STORY_CLAIM_LINK_MEMBERSHIP_LOOKAHEAD_SQL
  ?sql.replace('WHERE cluster_id = ?','WHERE cluster_id = ? AND visit(feed_item_id)')
  :sql.includes('JOIN feed_items item ON item.id = member.feed_item_id')
   ?sql.replace('WHERE member.cluster_id = ?','WHERE member.cluster_id = ? AND feed_visit(item.id)')
   :sql)) as typeof db.prepare;
 return visits;
}

test('membership work is bounded by the lookahead, not by the story\'s population', async()=>{
 const {db,member,own}=await setup();
 try{
  const visits=membershipVisits(db);
  const item=db.sqlite.prepare("INSERT INTO feed_items(source_id,url,url_hash,title,content_excerpt,ingestion_status) VALUES (10,?,?,'Additional fixture','Fixture','raw')");
  const membership=db.sqlite.prepare('INSERT INTO story_cluster_members(cluster_id,feed_item_id,is_primary) VALUES (?,?,0)');
  let population=1;
  const grow=(target:number)=>{db.sqlite.exec('BEGIN');for(;population<target;population++)membership.run(STORY,Number(item.run(`https://deepmind.google/blog/fixture-${population}`,`member-fixture-${population}`).lastInsertRowid));db.sqlite.exec('COMMIT');};
  const observed:Array<{members:number;membership:number;feedItems:number;outcome:string}>=[];
  grow(STORY_CLAIM_LINK_MEMBER_LIMIT);
  visits.membership=0;visits.feedItems=0;
  const ten=await linkCapturedClaimToStory(db.asD1(),input(own));
  assert.equal(ten.outcome,'linked');
  assert.equal(ten.matchedFeedItemId,member.id);
  observed.push({members:population,...visits,outcome:ten.outcome});
  assert.equal(visits.membership,10);
  assert.equal(visits.feedItems,10,'ten accepted members are loaded by id');
  for(const target of [11,1_000,20_000]){
   grow(target);
   const snapshot=governanceSnapshot(db);
   visits.membership=0;visits.feedItems=0;
   const statementsBefore=db.statementLog.length;
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),'story_too_large');
   observed.push({members:population,...visits,outcome:'story_too_large'});
   assert.ok(visits.membership<=11,`${target}: ${visits.membership} membership visits`);
   assert.equal(visits.feedItems,0,`${target}: no feed item is read for an oversized story`);
   assert.ok(db.statementLog.slice(statementsBefore).every(entry=>!/feed_items/.test(entry.sql)),`${target}: no statement reads feed_items`);
   assert.deepEqual(governanceSnapshot(db),snapshot,`${target}: nothing written`);
  }
  console.log(JSON.stringify({case:'kc-pilot-01b-r1 membership visits',observed}));
 }finally{db.close();}
});

test('the primary member is chosen first, then the lowest feed item id', async()=>{
 for(const primary of ['second','none'] as const){
  const {db,member,own}=await setup();
  try{
   // A second live member of the story at the same article, with a tracking alias.
   const second=Number(db.sqlite.prepare("INSERT INTO feed_items(source_id,url,url_hash,title,content_excerpt,ingestion_status) VALUES (10,?,'second-member-hash','Second member','Fixture','classified')").run(`${ARTICLE}?utm_medium=email`).lastInsertRowid);
   assert.ok(second>member.id);
   db.sqlite.prepare('INSERT INTO story_cluster_members(cluster_id,feed_item_id,is_primary) VALUES (?,?,?)').run(STORY,second,primary==='second'?1:0);
   db.sqlite.prepare('UPDATE story_cluster_members SET is_primary=0 WHERE cluster_id=? AND feed_item_id=?').run(STORY,member.id);
   const result=await linkCapturedClaimToStory(db.asD1(),input(own));
   assert.equal(result.outcome,'linked');
   assert.equal(result.matchedFeedItemId,primary==='second'?second:member.id,primary);
  }finally{db.close();}
 }
});

const memberAt=(db:DB,member:{id:number},url:string)=>db.sqlite.prepare('UPDATE feed_items SET url=? WHERE id=?').run(url,member.id);
const provenanceOf=(db:DB,versionId:string)=>db.sqlite.prepare('SELECT outcome,retrieved_url,redirect_count FROM knowledge_source_backfill_items WHERE source_document_version_id=? ORDER BY created_at,id').all(versionId).map((row:any)=>({...row}));
/** A page long enough (>= 200 extracted characters) that KC-11C extracts it after a redirect. */
const longPage=(title:string,claim:string)=>page(title,`${claim} ${'The fictional report describes the evaluation set, the method and its limits in detail. '.repeat(3)}`);

test('the DeepMind-shaped article captured through KC-11C links to its utm-tagged story member', async()=>{
 const {db,member,own}=await setup();
 try{
  // The Desk stores the promoted item at its canonical URL; the feed link carried ?utm_source=rss.
  assert.equal(member.url,ARTICLE);
  memberAt(db,member,`${ARTICLE}?utm_source=rss`);
  assert.deepEqual(provenanceOf(db,own.sourceDocumentVersionId),[{outcome:'captured_new_document',retrieved_url:ARTICLE,redirect_count:0}]);
  const version={...db.sqlite.prepare('SELECT extraction_method,extraction_version,hash_semantics_version FROM source_document_versions WHERE id=?').get(own.sourceDocumentVersionId) as any};
  const result=await linkCapturedClaimToStory(db.asD1(),input(own));
  assert.equal(result.outcome,'linked');
  console.log(JSON.stringify({case:'kc-pilot-01b-r1 deepmind-shaped KC-11C link',version,outcome:result.outcome}));
 }finally{db.close();}
});

test('a capture whose request discarded a source or ref selector is refused for every member', async()=>{
 for(const parameter of ['source','ref']){
  const {db,member}=await setup();
  try{
   const a=`https://publisher.example/read?${parameter}=article-a`,b=`https://publisher.example/read?${parameter}=article-b`;
   const selected=await captured(db,a,page('Article A','The Vega model achieved 89% accuracy on the benchmark for article A.'));
   assert.equal((db.sqlite.prepare('SELECT d.canonical_url AS url FROM source_document_versions v JOIN source_documents d ON d.id=v.source_document_id WHERE v.id=?').get(selected.sourceDocumentVersionId) as any).url,'https://publisher.example/read','capture normalisation discarded the selector');
   for(const story of [b,a]){
    memberAt(db,member,story);
    await refused(db,linkCapturedClaimToStory(db.asD1(),input(selected)),'source_identity_unverified');
   }
   assert.deepEqual(audits(db),[]);
  }finally{db.close();}
 }
});

test('a retrieval redirected away from the requested article is refused', async()=>{
 const requested='https://deepmind.google/discover/blog/fictional-redirect-start';
 for(const [label,target] of [
  ['another article','https://deepmind.google/discover/blog/fictional-redirected-different-article'],
  ['the same path with a selector',`${requested}?source=elsewhere`],
 ] as const){
  const {db,member}=await setup();
  try{
   const [item]=await backfill(db,[requested],{[requested]:{redirect:target},[target]:{html:longPage('A redirected fictional article','The redirected Vega model achieved 83% accuracy on the benchmark.')}});
   assert.equal(item.outcome,'captured_new_document',`${label}: captured and extracted`);
   assert.equal(item.redirect_count,1);
   assert.equal(item.retrieved_url,target);
   assert.equal((db.sqlite.prepare('SELECT canonical_url AS url FROM source_documents WHERE id=?').get(item.source_document_id) as any).url,requested,`${label}: the canonical stays the requested URL`);
   const selected=evidenceIn(db,item.source_document_version_id,requested);
   memberAt(db,member,requested);
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(selected)),'source_identity_unverified');
   assert.deepEqual(audits(db),[]);
  }finally{db.close();}
 }
});

test('article aliases other than tracking parameters, fragment and host case are refused', async()=>{
 const {db,member,own}=await setup();
 try{
  const path=`/discover/blog/${SLUG}`;
  for(const url of [
   `http://deepmind.google${path}`,
   `https://www.deepmind.google${path}`,
   `${ARTICLE}/`,
   `https://deepmind.google/blog/${SLUG}`,
   `${ARTICLE}?ref=rss`,
   `${ARTICLE}?source=rss`,
  ]){
   memberAt(db,member,url);
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),'source_mismatch');
  }
  const query=await captured(db,'https://publisher.example/article?id=1&page=2',page('Fictional query article','The Lyra model achieved 81% accuracy on the benchmark.'));
  for(const url of ['https://publisher.example/article?page=2&id=1','https://publisher.example/article?id=2&page=2']){
   memberAt(db,member,url);
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(query)),'source_mismatch');
  }
  assert.deepEqual(audits(db),[]);
 }finally{db.close();}
});

test('tracking parameters, the fragment and host case are the only permitted aliases', async()=>{
 const path=`/discover/blog/${SLUG}`;
 for(const url of [
  `${ARTICLE}?utm_source=rss&utm_medium=feed&utm_campaign=launch&utm_term=scam&utm_content=card`,
  `${ARTICLE}?fbclid=fixture`,
  `${ARTICLE}?gclid=fixture`,
  `${ARTICLE}#results`,
  `https://DeepMind.Google${path}`,
  `https://deepmind.google:443${path}`,
 ]){
  assert.equal(strictArticleUrl(url),ARTICLE,url);
  const {db,member,own}=await setup();
  try{
   memberAt(db,member,url);
   assert.equal((await linkCapturedClaimToStory(db.asD1(),input(own))).outcome,'linked',url);
  }finally{db.close();}
 }
});

test('identity values changed after verification are refused inside the write batch, writing nothing', async()=>{
 const cases:Array<[string,(db:DB,member:{id:number},own:Selection)=>void,string]>=[
  ['version retrieved URL changed',(db,_m,own)=>db.sqlite.prepare('UPDATE source_document_versions SET retrieved_url=? WHERE id=?').run('https://deepmind.google/discover/blog/fictional-other-article',own.sourceDocumentVersionId),'source_identity_unverified'],
  ['document canonical URL changed',(db,_m,own)=>db.sqlite.prepare('UPDATE source_documents SET canonical_url=? WHERE id=?').run(`${ARTICLE}-changed`,documentOf(db,own)),'source_identity_unverified'],
  ['member URL changed to another article',(db,member)=>memberAt(db,member,'https://deepmind.google/discover/blog/fictional-other-article'),'source_mismatch'],
 ];
 for(const [label,change,code] of cases){
  const {db,member,own}=await setup();
  try{
   let afterChange:Record<string,string>|undefined;
   beforeWrite(db,()=>{change(db,member,own);afterChange=governanceSnapshot(db);});
   await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),code);
   assert.ok(afterChange,`${label}: the change ran after verification`);
   assert.deepEqual(audits(db),[],`${label}: no audit`);
   assert.deepEqual(governanceSnapshot(db),afterChange,`${label}: every other table unchanged`);
  }finally{db.close();}
 }
});

test('a version captured outside KC-11C has no provenance and is refused', async()=>{
 const {db,member}=await setup();
 try{
  const url='https://deepmind.google/discover/blog/fictional-direct-capture';
  const selected=await capturedDirectly(db,url,page('A directly captured fictional article','The Atlas model achieved 79% accuracy on the benchmark.'));
  assert.deepEqual(provenanceOf(db,selected.sourceDocumentVersionId),[]);
  memberAt(db,member,url);
  await refused(db,linkCapturedClaimToStory(db.asD1(),input(selected)),'source_identity_unverified');
 }finally{db.close();}
});

test('every KC-11C row for the version must agree: a consistent re-capture links, a contradicting one is refused', async()=>{
 for(const [label,request,code] of [
  ['identical re-capture',ARTICLE,null],
  ['re-capture requested with a discarded selector',`${ARTICLE}?source=newsletter`,'source_identity_unverified'],
 ] as const){
  const {db,own}=await setup();
  try{
   const [again]=await backfill(db,[request],{[ARTICLE]:{html:OWN_PAGE}});
   assert.equal(again.outcome,'unchanged',`${label}: settled unchanged`);
   assert.equal(again.source_document_version_id,own.sourceDocumentVersionId,`${label}: on the same version`);
   assert.equal(provenanceOf(db,own.sourceDocumentVersionId).length,2);
   if(code)await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),code);
   else assert.equal((await linkCapturedClaimToStory(db.asD1(),input(own))).outcome,'linked');
  }finally{db.close();}
 }
});

/** Adds consistent KC-11C ledger rows for the version (an approved plan of at most 25 records requesting the canonical URL). */
function extraProvenance(db:DB,versionId:string,count:number){
 const real=db.sqlite.prepare('SELECT batch_id FROM knowledge_source_backfill_items WHERE source_document_version_id=? LIMIT 1').get(versionId) as {batch_id:string};
 const batchId=`kc-pilot-01b-extra-${count}`;
 const records=Array.from({length:count},(_v,index)=>({id:`extra-${index}`,label:`Extra ${index}`,url:ARTICLE,category:'source_url',canonicalUrl:ARTICLE}));
 db.sqlite.prepare(`INSERT INTO knowledge_source_backfill_batches(id,environment,inventory_schema_version,inventory_identity,plan_hash,plan_json,selection_json,ceilings_json,state,correlation_id)
  SELECT ?,environment,inventory_schema_version,inventory_identity,?,?,selection_json,ceilings_json,'completed',correlation_id FROM knowledge_source_backfill_batches WHERE id=?`).run(batchId,`extra-plan-${count}`,JSON.stringify({selected:records}),real.batch_id);
 const item=db.sqlite.prepare(`INSERT INTO knowledge_source_backfill_items(id,batch_id,inventory_record_id,category,canonical_url,source_document_id,source_document_version_id,outcome,reason_code,http_status,retrieved_url,redirect_count,byte_length,content_hash,correlation_id,idempotency_key,actor,transport_hash,normalized_content_hash,hash_semantics_version)
  SELECT ?,?,?,category,canonical_url,source_document_id,source_document_version_id,'unchanged','normalized_content_hash_unchanged',http_status,retrieved_url,redirect_count,byte_length,content_hash,correlation_id,?,actor,transport_hash,normalized_content_hash,hash_semantics_version
  FROM knowledge_source_backfill_items WHERE source_document_version_id=? AND batch_id=?`);
 for(const record of records)item.run(`${batchId}-${record.id}`,batchId,record.id,`${batchId}:${record.id}`,versionId,real.batch_id);
}

test('provenance is bounded: 25 agreeing rows link, a 26th refuses', async()=>{
 for(const [extra,code] of [[24,null],[25,'source_identity_unverified']] as const){
  const {db,own}=await setup();
  try{
   extraProvenance(db,own.sourceDocumentVersionId,extra);
   assert.equal(provenanceOf(db,own.sourceDocumentVersionId).length,extra+1);
   if(code)await refused(db,linkCapturedClaimToStory(db.asD1(),input(own)),code);
   else assert.equal((await linkCapturedClaimToStory(db.asD1(),input(own))).outcome,'linked');
  }finally{db.close();}
 }
});

test('the provenance read scans only the KC-11C ledger, linearly, and stays correct', async()=>{
 const {db,own}=await setup();
 try{
  const plan=(db.sqlite.prepare(`EXPLAIN QUERY PLAN ${STORY_CLAIM_LINK_PROVENANCE_SQL}`).all(own.sourceDocumentVersionId) as Array<{detail:string}>).map(row=>row.detail);
  let visits=0;
  db.sqlite.function('provenance_visit',(value:unknown)=>{visits++;return value as string;});
  const prepare=db.prepare.bind(db);
  db.prepare=((sql:string)=>prepare(sql===STORY_CLAIM_LINK_PROVENANCE_SQL?sql.replace('WHERE item.source_document_version_id = ?','WHERE provenance_visit(item.source_document_version_id) = ?'):sql)) as typeof db.prepare;
  const ledger=()=>(db.sqlite.prepare('SELECT COUNT(*) AS n FROM knowledge_source_backfill_items').get() as {n:number}).n;
  // 1,000 unrelated ledger items in another approved batch.
  const real=db.sqlite.prepare('SELECT * FROM knowledge_source_backfill_items WHERE source_document_version_id=?').get(own.sourceDocumentVersionId) as any;
  db.sqlite.prepare(`INSERT INTO knowledge_source_backfill_batches(id,environment,inventory_schema_version,inventory_identity,plan_hash,plan_json,selection_json,ceilings_json,state,correlation_id)
   SELECT 'kc-pilot-01b-unrelated',environment,inventory_schema_version,inventory_identity,'unrelated-plan','{"selected":[]}',selection_json,ceilings_json,'completed',correlation_id FROM knowledge_source_backfill_batches WHERE id=?`).run(real.batch_id);
  // Worst case: every unrelated item settled with a captured outcome, so the
  // outcome index cannot skip it (planned or failed items are never visited).
  const unrelated=db.sqlite.prepare(`INSERT INTO knowledge_source_backfill_items(id,batch_id,inventory_record_id,category,canonical_url,outcome,correlation_id,idempotency_key,actor) VALUES (?,'kc-pilot-01b-unrelated',?,'source_url',?,?,'unrelated','unrelated:'||?,'fixture')`);
  const outcomes=['captured_new_document','captured_new_version','unchanged'];
  const settled=()=>(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM knowledge_source_backfill_items WHERE outcome IN ('captured_new_document','captured_new_version','unchanged')`).get() as {n:number}).n;
  const before={ledger:ledger(),settled:settled()};
  db.sqlite.exec('BEGIN');for(let index=0;index<1_000;index++)unrelated.run(`unrelated-${index}`,`unrelated-${index}`,`https://unrelated.example/item-${index}`,outcomes[index%3],String(index));db.sqlite.exec('COMMIT');
  assert.equal(ledger(),before.ledger+1_000);
  assert.equal((await linkCapturedClaimToStory(db.asD1(),input(own))).outcome,'linked');
  assert.equal(visits,settled(),'one visit per captured KC-11C ledger row, and no other table');
  assert.equal(visits,before.settled+1_000);
  console.log(JSON.stringify({case:'kc-pilot-01b-r1 provenance read',plan,ledgerRows:ledger(),settledRowsBefore:before.settled,visits}));
 }finally{db.close();}
});

test('the route and Evidence Library expose the action to publishers only', ()=>{
 const route=readFileSync('src/pages/api/admin/knowledge/link-story-claim.ts','utf8');
 assert.match(route,/identity\.role !== "publisher"\) return Response\.json\(\{ error: "Forbidden" \}, \{ status: 403 \}\)/);
 assert.match(route,/sameOriginRequest/);
 const library=readFileSync('src/pages/admin/knowledge/evidence-library.astro','utf8').replace(/\r\n/g,'\n');
 const markup=library.slice(0,library.indexOf('<script>'));
 const form=markup.indexOf('data-story-link-form');
 assert.ok(form>0,'the link form is rendered');
 assert.ok(markup.lastIndexOf('{isPublisher && item.source.documentVersionId && (',form)>0,'the link form is publisher-only');
 assert.match(library,/\/api\/admin\/knowledge\/link-story-claim/);
});
