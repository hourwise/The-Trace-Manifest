// EDITORIAL-05: story-targeted deterministic extraction, imported headlines and
// related coverage, on fictional fixtures shaped like Preview: Stratechery at
// id 7, DeepMind (10) and Apple (11) registered inactive, a P4 package
// imported, released and promoted through the Desk path.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fixtureBundle,database,actor} from './fixtures/news-import/helpers';
import {importNewsPackage,listNewsProposals,resolveNewsProposal} from '../src/lib/server/news-import/service';
import {promoteCandidate} from '../src/lib/server/admin-page-writes';
import {sourceUrlHash} from '../src/lib/server/source-identity';
import {registration} from '../src/lib/server/news-import/runtime/registry';
import {getEditorialClusterEvidence} from '../src/lib/server/editorial-evidence';
import {writeCanonicalClaim} from '../src/lib/server/canonical-claim-write';
import {extractClaimsFromItem} from '../workers/ingestion/extract-claims';
import {runClaimExtraction,runClusterClaimExtraction,planClusterClaimExtraction,CLUSTER_EXTRACTION_MEMBER_LIMIT} from '../workers/ingestion/extract-claims';
import {signInternalRequest} from '../src/security/internal-signature';
import {authorisedRoute} from '../src/pages/api/admin/[...path]';
import {describeExtractionPlan,describeExtractionRun,describeExtractionError,governanceNote} from '../src/lib/admin/story-extraction';
import worker,{type Env} from '../workers/ingestion/index';
// KC-PILOT-01B extends this story workflow. It registers here because the
// package.json test list is bound into the N4 identity and must not change.
import './kc-pilot-01b-story-claim-link.test';

const SECRET='e'.repeat(32);
const context={waitUntil(){},passThroughOnException(){},props:{}} as unknown as ExecutionContext;
type DB=ReturnType<typeof database>;

const CLAIM_TEXT='Google DeepMind announced a new model called Fictional Sentinel that detects scam calls on device.';
const PLAIN_TEXT='A fictional note about scam detection research with no deterministic claim pattern';

function previewSources(db:DB){
 const deepmind=registration('trace-source-7'),apple=registration('trace-source-20');
 db.sqlite.prepare("UPDATE sources SET name=name||' (seed)' WHERE name IN (?,?) AND id NOT IN (10,11)").run(deepmind.name,apple.name);
 const insert=db.sqlite.prepare("INSERT OR REPLACE INTO sources(id,name,url,feed_url,section,tier,treatment,ingestion_type,active) VALUES (?,?,?,?,'A','A',?,'rss',?)");
 insert.run(7,'Stratechery','https://stratechery.com/','https://stratechery.com/feed/','analysis',1);
 insert.run(10,deepmind.name,deepmind.home,deepmind.source.feed_url,'primary-vendor',0);
 insert.run(11,apple.name,apple.home,apple.source.feed_url,'primary-research',0);
}

/** Imports, releases and promotes one fictional DeepMind item exactly as the Desk does. */
async function promotedImport(db:DB,number:number,slug:string,title:string,description:string){
 const items=`<item><guid>dm-${slug}</guid><link>https://deepmind.google/discover/blog/${slug}</link><title>${title}</title><pubDate>Sun, 25 Oct 2026 10:00:00 GMT</pubDate><description>${description}</description></item>`;
 const xml=readFileSync('tests/fixtures/news-import/rss-template.xml','utf8').replace(/\r\n/g,'\n').replace('{{ITEMS}}',items);
 const bundle=fixtureBundle(number,{source:'trace-source-7',xml});
 await importNewsPackage(db.asD1(),bundle,bundle.bundle_sha256,actor(),false,40);
 const proposal=(await listNewsProposals(db.asD1(),actor())).find((p:any)=>p.proposal.canonical_url.includes(slug))!;
 await resolveNewsProposal(db.asD1(),{versionId:proposal.version_id,revision:0,action:'release',reason:'Publisher reviewed the fictional source span'},actor());
 const candidate=db.sqlite.prepare('SELECT * FROM editorial_candidates WHERE id=?').get(proposal.candidate_id) as any;
 // desk.astro's promotion inputs: the combined lead is the generic headline.
 const outcome=await promoteCandidate(db.asD1(),actor(),{candidateId:candidate.id,submittedUrl:candidate.submitted_url,urlHash:await sourceUrlHash(candidate.submitted_url),headline:candidate.lead_text.slice(0,150),summary:candidate.lead_text.slice(0,500),topic:'models',evidenceStatus:'vendor_reported'});
 assert.equal(outcome.kind,'created');
 const clusterId=(outcome as {clusterId:number}).clusterId;
 const feed=db.sqlite.prepare('SELECT fi.* FROM story_cluster_members m JOIN feed_items fi ON fi.id=m.feed_item_id WHERE m.cluster_id=?').get(clusterId) as any;
 return {clusterId,feed,proposal,lead:candidate.lead_text as string};
}

function env(db:DB):Env{return {DB:db.asD1(),RAW_STORE:{} as R2Bucket,TRACE_INTERNAL_SERVICE_SECRET:SECRET} as Env;}
async function signed(method:string,path:string,role:'reader'|'publisher',body=''){
 const timestamp=String(Date.now()),nonce=crypto.randomUUID(),operator=`${role}@example.test`;
 const signature=await signInternalRequest(SECRET,method,path,body,{operator,role,timestamp,nonce});
 const headers=new Headers({'X-Trace-Internal-Version':'v1','X-Trace-Operator':operator,'X-Trace-Role':role,'X-Trace-Timestamp':timestamp,'X-Trace-Nonce':nonce,'X-Trace-Signature':signature});
 if(method!=='GET')headers.set('Content-Type','application/json');
 return new Request(`https://worker.example${path}`,{method,headers,body:method==='GET'?undefined:body});
}
const call=async(db:DB,method:string,path:string,role:'reader'|'publisher',body='')=>worker.fetch(await signed(method,path,role,body),env(db),context);
const rows=(db:DB,sql:string,...args:unknown[])=>db.sqlite.prepare(sql).all(...(args as never[])) as any[];

test('EDITORIAL-05 promoted imported story uses the article title as headline and keeps the excerpt separately',async()=>{
 const db=database();try{
  previewSources(db);
  const {clusterId,feed,proposal,lead}=await promotedImport(db,501,'fictional-sentinel','Fictional Sentinel detects scam calls',CLAIM_TEXT);
  const cluster=db.sqlite.prepare('SELECT title,summary FROM story_clusters WHERE id=?').get(clusterId) as any;
  assert.ok(lead.includes('\n\n'),'the Desk lead combines title and excerpt');
  assert.equal(cluster.title,proposal.proposal.title);
  assert.equal(cluster.summary,proposal.proposal.excerpt);
  assert.equal(feed.title,proposal.proposal.title);
  assert.equal(feed.content_excerpt,proposal.proposal.excerpt);
  assert.equal(feed.source_id,10,'attributed to the mapped Preview DeepMind row');
  assert.equal(feed.ingestion_status,'raw');
  // Ordinary editorial editing of the headline is unchanged.
  db.sqlite.prepare("UPDATE story_clusters SET title='Edited headline' WHERE id=?").run(clusterId);
  assert.equal((db.sqlite.prepare('SELECT title FROM story_clusters WHERE id=?').get(clusterId) as any).title,'Edited headline');
 }finally{db.close();}
});

test('EDITORIAL-05 the queue runner never reaches a raw promoted item; targeted extraction maps its claims to the selected story only',async()=>{
 const db=database();try{
  previewSources(db);
  // A current story created first (lower id) that will also link the target
  // item: the queue runner maps by first membership; targeted extraction must not.
  const decoy=Number(db.sqlite.prepare("INSERT INTO story_clusters (title,publication_status,evidence_status) VALUES ('Older story sharing the source','draft','unverified')").run().lastInsertRowid);
  const target=await promotedImport(db,502,'fictional-sentinel','Fictional Sentinel detects scam calls',CLAIM_TEXT);
  const other=await promotedImport(db,503,'fictional-unrelated','Fictional unrelated release',CLAIM_TEXT.replace('Sentinel','Bystander'));
  db.sqlite.prepare('INSERT INTO story_cluster_members (cluster_id,feed_item_id,is_primary) VALUES (?,?,1)').run(decoy,target.feed.id);
  assert.equal((db.sqlite.prepare('SELECT cluster_id FROM story_cluster_members WHERE feed_item_id = ? LIMIT 1').get(target.feed.id) as any).cluster_id,decoy,'the decoy is the first membership');

  // The confirmed gap: the general runner selects no raw item.
  const queue=await runClaimExtraction(db.asD1(),undefined,{trigger:'manual_admin'});
  assert.equal(queue.selectedCount,0);

  const plan=await planClusterClaimExtraction(db.asD1(),target.clusterId);
  assert.deepEqual(plan.members.map(m=>[m.feedItemId,m.ingestionStatus,m.eligibility]),[[target.feed.id,'raw','eligible']]);

  const before=db.statementLog.length;
  const result=await runClusterClaimExtraction(db.asD1(),target.clusterId,{trigger:'manual_admin',operatorEmail:'publisher@example.test',operatorRole:'publisher'});
  const statements=db.statementLog.slice(before);
  assert.equal(result.run?.selectedCount,1);
  assert.equal(result.items.length,1);assert.equal(result.items[0].outcome,'extracted');
  assert.ok(result.run!.newAssertionCount>=1);
  assert.ok(statements.length<=40,`bounded statements: ${statements.length}`);
  assert.ok(statements.every(s=>s.parameterCount<=100));

  // Claims belong to the selected story, not the older story or the other import.
  const storyClaims=rows(db,'SELECT story_cluster_id FROM story_claims');
  assert.ok(storyClaims.length>=1);
  assert.ok(storyClaims.every(r=>r.story_cluster_id===target.clusterId));
  assert.equal(rows(db,"SELECT 1 FROM pipeline_stages WHERE feed_item_id=?",other.feed.id).length,0,'the other story is untouched');
  assert.equal(rows(db,'SELECT ingestion_status FROM feed_items WHERE id=?',target.feed.id)[0].ingestion_status,'raw','ingestion status is preserved');

  // Evidence integrity: proposed and pending on a metadata-only version, never admitted.
  const assertions=rows(db,'SELECT ca.admission_state,ca.reviewer_state,v.extraction_status FROM claim_assertions ca JOIN source_document_versions v ON v.id=ca.source_document_version_id');
  assert.ok(assertions.length>=1);
  assert.ok(assertions.every(a=>a.admission_state==='pending'&&a.reviewer_state==='proposed'&&a.extraction_status==='metadata_only'));
  const evidence=await getEditorialClusterEvidence(db.asD1(),target.clusterId);
  assert.ok(evidence!.claimCount>=1);assert.equal(evidence!.admittedAssertionCount,0);
  assert.match(governanceNote(evidence!.claimCount,evidence!.admittedAssertionCount)!,/No assertion is admitted/);

  // Idempotent: a repeat finds nothing eligible, records no run and writes nothing.
  const changes=db.totalChanges(),runs=rows(db,'SELECT COUNT(*) n FROM claim_extraction_runs')[0].n;
  const repeat=await runClusterClaimExtraction(db.asD1(),target.clusterId,{trigger:'manual_admin'});
  assert.equal(repeat.run,null);assert.equal(repeat.plan.members[0].eligibility,'linked');
  assert.equal(db.totalChanges(),changes);assert.equal(rows(db,'SELECT COUNT(*) n FROM claim_extraction_runs')[0].n,runs);
  assert.equal(describeExtractionPlan(repeat.plan,true).state,'linked');
 }finally{db.close();}
});

test('EDITORIAL-05 eligibility distinguishes no claims, missing content, ineligible items and refuses oversized or retired stories without writes',async()=>{
 const db=database();try{
  previewSources(db);
  const plain=await promotedImport(db,504,'fictional-plain','Fictional scam research note',PLAIN_TEXT);
  const run=await runClusterClaimExtraction(db.asD1(),plain.clusterId,{trigger:'manual_admin'});
  assert.equal(run.items[0].outcome,'no_claims');
  assert.equal(describeExtractionRun(run as any).state,'no_claims_found');

  // A member with no retained excerpt, and an archived member.
  const add=(id:number,status:string,excerpt:string|null)=>{
   db.sqlite.prepare("INSERT INTO feed_items (id,source_id,url,url_hash,title,summary,content_excerpt,ingestion_status) VALUES (?,10,?,?,?,NULL,?,?)").run(id,`https://deepmind.google/discover/blog/f-${id}`,`hash-${id}`,`Fictional ${id}`,excerpt,status);
   db.sqlite.prepare('INSERT INTO story_cluster_members (cluster_id,feed_item_id,is_primary) VALUES (?,?,0)').run(plain.clusterId,id);
  };
  add(70001,'raw',null);add(70002,'archived','Fictional archived text that would otherwise be read.');
  const plan=await planClusterClaimExtraction(db.asD1(),plain.clusterId);
  assert.deepEqual(plan.members.map(m=>m.eligibility).sort(),['ineligible_status','missing_source_content','no_claims_found']);
  assert.equal(plan.eligibleCount,0);

  db.sqlite.prepare("INSERT INTO story_clusters (id,title,publication_status,evidence_status) VALUES (90002,'Only missing content','draft','unverified')").run();
  db.sqlite.prepare("UPDATE story_cluster_members SET cluster_id=90002 WHERE feed_item_id=70001").run();
  assert.equal(describeExtractionPlan(await planClusterClaimExtraction(db.asD1(),90002),true).state,'missing_source');
  db.sqlite.prepare("INSERT INTO story_clusters (id,title,publication_status,evidence_status) VALUES (90003,'No sources','draft','unverified')").run();
  assert.equal(describeExtractionPlan(await planClusterClaimExtraction(db.asD1(),90003),true).state,'no_sources');

  // Oversized: one lookahead row refuses before any write.
  db.sqlite.prepare("INSERT INTO story_clusters (id,title,publication_status,evidence_status) VALUES (90004,'Oversized','draft','unverified')").run();
  for(let n=0;n<=CLUSTER_EXTRACTION_MEMBER_LIMIT;n++){
   db.sqlite.prepare("INSERT INTO feed_items (id,source_id,url,url_hash,title,content_excerpt,ingestion_status) VALUES (?,7,?,?,?,?,'classified')").run(80000+n,`https://example.test/${n}`,`big-${n}`,`Big ${n}`,CLAIM_TEXT);
   db.sqlite.prepare('INSERT INTO story_cluster_members (cluster_id,feed_item_id,is_primary) VALUES (90004,?,0)').run(80000+n);
  }
  db.sqlite.prepare("UPDATE story_clusters SET publication_status='withdrawn' WHERE id=?").run(plain.clusterId);
  const changes=db.totalChanges();
  await assert.rejects(()=>runClusterClaimExtraction(db.asD1(),90004,{trigger:'manual_admin'}),(e:any)=>e.code==='cluster_too_large');
  await assert.rejects(()=>runClusterClaimExtraction(db.asD1(),plain.clusterId,{trigger:'manual_admin'}),(e:any)=>e.code==='cluster_retired');
  await assert.rejects(()=>runClusterClaimExtraction(db.asD1(),99999,{trigger:'manual_admin'}),(e:any)=>e.code==='cluster_not_found');
  assert.equal(db.totalChanges(),changes,'refusals write nothing');
  assert.match(describeExtractionError(409,'cluster_too_large'),/Nothing was processed/);
  assert.match(describeExtractionError(500,undefined),/Nothing is implied about the source/);
 }finally{db.close();}
});

test('EDITORIAL-05 signed route: readers plan, only publishers run, and a failure is reported as operational',async()=>{
 const db=database();try{
  previewSources(db);
  const {clusterId}=await promotedImport(db,505,'fictional-sentinel','Fictional Sentinel detects scam calls',CLAIM_TEXT);
  assert.equal(authorisedRoute('extract-cluster-claims','GET','reader'),true);
  assert.equal(authorisedRoute('extract-cluster-claims','POST','reader'),false);
  assert.equal(authorisedRoute('extract-cluster-claims','POST','publisher'),true);

  const plan=await call(db,'GET',`/admin/extract-cluster-claims?clusterId=${clusterId}`,'reader');
  assert.equal(plan.status,200);
  const planned=await plan.json() as any;assert.equal(planned.plan.eligibleCount,1);
  assert.equal(describeExtractionPlan(planned.plan,false).canRun,false,'a reader sees eligibility but no run action');

  const extractionWrites=()=>rows(db,'SELECT (SELECT COUNT(*) FROM claim_extraction_runs)+(SELECT COUNT(*) FROM pipeline_stages)+(SELECT COUNT(*) FROM story_claims) AS n')[0].n;
  const before=extractionWrites();
  assert.equal((await call(db,'POST','/admin/extract-cluster-claims','reader',JSON.stringify({clusterId}))).status,403);
  assert.equal((await call(db,'POST','/admin/extract-cluster-claims','publisher',JSON.stringify({clusterId,extra:1}))).status,400);
  assert.equal((await call(db,'GET','/admin/extract-cluster-claims?clusterId=0','publisher')).status,400);
  assert.equal(extractionWrites(),before,'refused requests extract nothing (the Worker still audits them as before)');

  const ran=await call(db,'POST','/admin/extract-cluster-claims','publisher',JSON.stringify({clusterId}));
  assert.equal(ran.status,200);
  const body=await ran.json() as any;
  assert.equal(body.run.selectedCount,1);assert.equal(describeExtractionRun(body).state,'extracted');
  assert.match(describeExtractionRun(body).message,/pending: admission needs a full source capture/);
  const second=await (await call(db,'POST','/admin/extract-cluster-claims','publisher',JSON.stringify({clusterId}))).json() as any;
  assert.equal(second.run,null);

  // An operational failure is never worded as a source finding.
  assert.equal(describeExtractionRun({plan:body.plan,run:{...body.run,failedCount:1},items:[]}).state,'failed');
 }finally{db.close();}
});

test('EDITORIAL-05 Find Related works for a promoted import at Preview scale (127 stories) within the D1 parameter limit',async()=>{
 const db=database();try{
  previewSources(db);
  const {clusterId}=await promotedImport(db,506,'fictional-sentinel','Fictional Sentinel detects scam calls',CLAIM_TEXT);
  for(let n=1;n<=127;n++)db.sqlite.prepare("INSERT INTO story_clusters (title,publication_status,evidence_status) VALUES (?,'draft','unverified')").run(n===64?'Fictional Sentinel scam calls follow-up':`Unrelated fictional story ${n}`);
  db.sqlite.prepare("INSERT INTO feed_items (source_id,url,url_hash,title,content_excerpt,ingestion_status,fetched_at) VALUES (7,'https://stratechery.com/fictional-sentinel','strat-sentinel','Fictional Sentinel scam calls analysis','Analysis of the fictional Sentinel scam detection launch.','classified',datetime('now'))").run();
  const before=db.statementLog.length;
  const response=await call(db,'GET',`/admin/related-items?clusterId=${clusterId}`,'reader');
  assert.equal(response.status,200);
  const related=await response.json() as any;
  assert.ok(related.clusterItemCount>=1,'the raw promoted item is read as the story source');
  const titles=related.items.map((i:any)=>i.title);
  assert.ok(titles.includes('Fictional Sentinel scam calls follow-up'),'related story found');
  assert.ok(titles.includes('Fictional Sentinel scam calls analysis'),'related feed item found');
  assert.ok(db.statementLog.slice(before).every(s=>s.parameterCount<=100),'no statement exceeds D1 bound parameters');
 }finally{db.close();}
});

// ---------------------------------------------------------------------------
// EDITORIAL-05-R1: shared-source linkage (R1-A), atomic guards (R1-B) and the
// bounded membership lookup (R1-C).
// ---------------------------------------------------------------------------
const TWO_CLAIMS='Google DeepMind announced a new model called Fictional Sentinel that detects scam calls on device. The model achieves 97% accuracy on the MMLU benchmark in fictional tests.';

/** Two current stories sharing one raw feed item (source 10), as in Codex's reproduction. */
function sharedStories(db:DB,content=CLAIM_TEXT){
 const story=(title:string)=>Number(db.sqlite.prepare("INSERT INTO story_clusters(title,publication_status,evidence_status) VALUES (?,'review','unverified')").run(title).lastInsertRowid);
 const a=story('Story A'),b=story('Story B');
 const feed=Number(db.sqlite.prepare("INSERT INTO feed_items(source_id,url,url_hash,title,content_excerpt,ingestion_status) VALUES (10,'https://deepmind.google/discover/blog/shared','shared-fixture','Fictional release',?,'raw')").run(content).lastInsertRowid);
 for(const c of [a,b])db.sqlite.prepare('INSERT INTO story_cluster_members(cluster_id,feed_item_id,is_primary) VALUES (?,?,1)').run(c,feed);
 return {a,b,feed};
}
const count=(db:DB,sql:string,...args:unknown[])=>Number((db.sqlite.prepare(sql).get(...(args as never[])) as any).n);
const linksFor=(db:DB,story:number)=>count(db,'SELECT COUNT(*) n FROM story_claims WHERE story_cluster_id=?',story);
const graph=(db:DB)=>rows(db,"SELECT (SELECT COUNT(*) FROM canonical_claims) claims,(SELECT COUNT(*) FROM claim_assertions) assertions,(SELECT COUNT(*) FROM pipeline_stages) stages,(SELECT group_concat(admission_state||'/'||reviewer_state||'/'||freshness_state) FROM claim_assertions) states")[0];
/** Runs `change` immediately before the n-th D1 batch: a selection that goes stale between planning and writing. */
function staleBeforeBatch(db:DB,n:number,change:()=>void){let batches=0;const batch=db.batch.bind(db);db.batch=(async(statements:any)=>{if(++batches===n)change();return batch(statements);}) as typeof db.batch;}

test('R1-A a shared source extracted for story A links its existing claims to story B, idempotently, without re-extraction',async()=>{
 const db=database();try{
  previewSources(db);
  const {a,b,feed}=sharedStories(db,TWO_CLAIMS);
  const first=await runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'});
  assert.equal(first.run!.extractedClaimCount,2);assert.equal(linksFor(db,a),2);assert.equal(linksFor(db,b),0);
  const afterA=graph(db),runsAfterA=count(db,'SELECT COUNT(*) n FROM claim_extraction_runs');

  const planB=await planClusterClaimExtraction(db.asD1(),b);
  assert.deepEqual(planB.members.map(m=>[m.eligibility,m.existingClaimCount,m.linkedClaimCount]),[['link_pending',2,0]]);
  assert.equal(describeExtractionPlan(planB,true).state,'ready');
  const second=await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin',operatorEmail:'publisher@example.test',operatorRole:'publisher'});
  assert.equal(second.run!.storyLinksCreated,2);assert.equal(second.run!.newAssertionCount,0);assert.equal(second.items[0].outcome,'extracted');
  assert.equal(linksFor(db,b),2);assert.equal(linksFor(db,a),2);
  assert.deepEqual(graph(db),afterA,'no claim, assertion or stage is created, and no governance state is promoted');
  assert.equal(count(db,"SELECT COUNT(*) n FROM claim_extraction_run_effects WHERE run_id=? AND attempt_outcome='reused' AND story_claim_inserted=1",second.run!.runId),2,'the links are audited as reuse');
  assert.match(describeExtractionRun(second as any).message,/0 newly proposed, 2 new story links/);
  assert.equal(rows(db,'SELECT ingestion_status FROM feed_items WHERE id=?',feed)[0].ingestion_status,'raw');

  // Repeats for either story are no-ops: no run, no write.
  const changes=db.totalChanges();
  for(const story of [a,b]){const again=await runClusterClaimExtraction(db.asD1(),story,{trigger:'manual_admin'});assert.equal(again.run,null);assert.equal(again.plan.members[0].eligibility,'linked');}
  assert.equal(db.totalChanges(),changes);assert.equal(count(db,'SELECT COUNT(*) n FROM claim_extraction_runs'),runsAfterA+1);
  assert.equal(describeExtractionPlan(await planClusterClaimExtraction(db.asD1(),b),true).state,'linked','already-linked evidence is not reported as no claims found');
 }finally{db.close();}
});

test('R1-A a failed, partially written extraction is retried for the selected story: reused claims are linked and missing ones inserted',async()=>{
 const db=database();try{
  previewSources(db);
  const {a,b,feed}=sharedStories(db,TWO_CLAIMS);
  const item=db.sqlite.prepare('SELECT * FROM feed_items WHERE id=?').get(feed) as any;
  const [claim]=extractClaimsFromItem(item,'A','primary-vendor');
  // Story A's earlier run wrote one claim, then failed.
  await writeCanonicalClaim(db.asD1(),{feedItemId:feed,clusterId:a,sourceId:10,sourceUrl:item.url,sourceUrlHash:item.url_hash,title:item.title,content:item.content_excerpt,claimText:claim.claimText,claimClass:claim.claimClass,claimDomain:claim.claimDomain,materiality:'high',confidence:claim.confidenceScore,extractionMethod:'rule_based',extractionVersion:'rule-extraction-v1'});
  db.sqlite.prepare("INSERT INTO pipeline_stages (feed_item_id,stage,algorithm_version,status,result_summary) VALUES (?,'claim_extracted','rule-extraction-v1','failed','partial')").run(feed);
  assert.equal((await planClusterClaimExtraction(db.asD1(),b)).members[0].eligibility,'eligible','a failed stage is extracted again');

  const run=await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin'});
  assert.equal(run.items[0].outcome,'extracted');assert.equal(run.run!.newAssertionCount,1);assert.equal(run.run!.storyLinksCreated,2);
  assert.equal(linksFor(db,b),2,'the reused claim and the new claim both map to story B');assert.equal(linksFor(db,a),1,'story A is unchanged');
  assert.equal(count(db,'SELECT COUNT(*) n FROM claim_assertions'),2);
  assert.deepEqual(rows(db,"SELECT status FROM pipeline_stages WHERE feed_item_id=? AND stage='claim_extracted'",feed).map(r=>r.status),['completed'],'one stage row, now completed');
  assert.equal((await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin'})).run,null);
  assert.equal((await planClusterClaimExtraction(db.asD1(),a)).members[0].eligibility,'link_pending','story A can now link the claim its run did not');
 }finally{db.close();}
});

test('R1-A the queue writer keeps its behaviour: a reused assertion gets no new story link unless the selected-story path asks for it',async()=>{
 const db=database();try{
  previewSources(db);
  const {a,b,feed}=sharedStories(db);
  const item=db.sqlite.prepare('SELECT * FROM feed_items WHERE id=?').get(feed) as any;
  const [claim]=extractClaimsFromItem(item,'A','primary-vendor');
  const input={feedItemId:feed,clusterId:a,sourceId:10,sourceUrl:item.url,sourceUrlHash:item.url_hash,title:item.title,content:item.content_excerpt,claimText:claim.claimText,claimClass:claim.claimClass,claimDomain:claim.claimDomain,materiality:'high' as const,confidence:claim.confidenceScore,extractionMethod:'rule_based',extractionVersion:'rule-extraction-v1'};
  assert.equal((await writeCanonicalClaim(db.asD1(),input)).inserted,true);
  const reused=await writeCanonicalClaim(db.asD1(),{...input,clusterId:b});
  assert.equal(reused.inserted,false);assert.equal(reused.storyClaimInserted,null);assert.equal(linksFor(db,b),0);
  const selected=await writeCanonicalClaim(db.asD1(),{...input,clusterId:b,selectedStory:true});
  assert.equal(selected.storyClaimInserted,true);assert.equal(linksFor(db,b),1);
  assert.equal((await writeCanonicalClaim(db.asD1(),{...input,clusterId:b,selectedStory:true})).storyClaimInserted,false,'idempotent');
 }finally{db.close();}
});

test('R1-B a story withdrawn or superseded, or a membership removed, between planning and writing is refused atomically',async()=>{
 for(const change of ['withdrawn','superseded','unlinked'] as const){
  const goStale=(db:DB,story:number,feed:number)=>()=>{change==='unlinked'
   ?db.sqlite.prepare('DELETE FROM story_cluster_members WHERE cluster_id=? AND feed_item_id=?').run(story,feed)
   :db.sqlite.prepare('UPDATE story_clusters SET publication_status=? WHERE id=?').run(change,story);};

  // Extraction path: batch 1 is the run-membership ledger, batch 2 the guarded claim write.
  const db=database();try{
   previewSources(db);
   const {a,feed}=sharedStories(db);
   const before=graph(db);
   staleBeforeBatch(db,2,goStale(db,a,feed));
   await assert.rejects(()=>runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'}),(e:any)=>e.code==='selection_stale'&&e.status===409,change);
   assert.equal(linksFor(db,a),0,`${change}: no story mapping`);
   assert.deepEqual(graph(db),before,`${change}: no claim, assertion or extraction stage was written`);
   assert.equal(rows(db,'SELECT status FROM claim_extraction_runs')[0].status,'failed',`${change}: the run is recorded as failed, not completed`);
   // R2-B: the refused item is finalised as failed with nothing committed.
   assert.deepEqual({...rows(db,'SELECT outcome,failure_code,new_assertion_count,canonical_write_success_count FROM claim_extraction_run_items')[0]},{outcome:'failed',failure_code:'selection_stale',new_assertion_count:0,canonical_write_success_count:0});
   // R3: without verified accounting the message never claims zero writes.
   assert.match(describeExtractionError(409,'selection_stale'),/could not be verified: earlier changes may have been committed/);
   assert.doesNotMatch(describeExtractionError(409,'selection_stale'),/No claim, assertion or story link was changed/);
  }finally{db.close();}

  // Link-only path for story B after story A extracted the shared item:
  // batch 1 is the run-membership ledger, batch 2 the guarded link batch.
  const db2=database();try{
   previewSources(db2);
   const {a,b,feed}=sharedStories(db2);
   await runClusterClaimExtraction(db2.asD1(),a,{trigger:'manual_admin'});
   const before=graph(db2);
   staleBeforeBatch(db2,2,goStale(db2,b,feed));
   await assert.rejects(()=>runClusterClaimExtraction(db2.asD1(),b,{trigger:'manual_admin'}),(e:any)=>e.code==='selection_stale',`link ${change}`);
   assert.equal(linksFor(db2,b),0,`link ${change}: no orphan mapping`);assert.equal(linksFor(db2,a),1);
   assert.deepEqual(graph(db2),before);
  }finally{db2.close();}
 }
});

test('R1-B the signed route reports a stale selection as 409 selection_stale',async()=>{
 const db=database();try{
  previewSources(db);
  const {a,feed}=sharedStories(db);
  staleBeforeBatch(db,2,()=>{db.sqlite.prepare('DELETE FROM story_cluster_members WHERE cluster_id=? AND feed_item_id=?').run(a,feed);});
  const response=await call(db,'POST','/admin/extract-cluster-claims','publisher',JSON.stringify({clusterId:a}));
  assert.equal(response.status,409);assert.equal(((await response.json()) as any).error,'selection_stale');
 }finally{db.close();}
});

test('R1-C membership lookup reads at most 11 ids from the primary-key index and refuses large stories before loading content',async()=>{
 const db=database();try{
  previewSources(db);
  const story=(title:string)=>Number(db.sqlite.prepare("INSERT INTO story_clusters(title,publication_status,evidence_status) VALUES (?,'review','unverified')").run(title).lastInsertRowid);
  const addItems=(cluster:number,n:number,start:number)=>{
   const item=db.sqlite.prepare("INSERT INTO feed_items(id,source_id,url,url_hash,title,content_excerpt,ingestion_status) VALUES (?,7,?,?,?,?,'classified')");
   const member=db.sqlite.prepare('INSERT INTO story_cluster_members(cluster_id,feed_item_id,is_primary) VALUES (?,?,?)');
   db.sqlite.exec('BEGIN');for(let i=0;i<n;i++){item.run(start+i,`https://example.test/${start+i}`,`h-${start+i}`,`Item ${start+i}`,CLAIM_TEXT);member.run(cluster,start+i,i===n-1?1:0);}db.sqlite.exec('COMMIT');
  };
  const sizes=[1,10,11,1000,20000],clusters=new Map<number,number>();
  let next=1_000_000;for(const n of sizes){const c=story(`Size ${n}`);addItems(c,n,next);next+=n;clusters.set(n,c);}

  for(const n of sizes){
   const before=db.statementLog.length;
   const attempt=planClusterClaimExtraction(db.asD1(),clusters.get(n)!);
   if(n>CLUSTER_EXTRACTION_MEMBER_LIMIT)await assert.rejects(attempt,(e:any)=>e.code==='cluster_too_large');
   else assert.equal((await attempt).members.length,n);
   const statements=db.statementLog.slice(before);
   if(n>CLUSTER_EXTRACTION_MEMBER_LIMIT){
    assert.equal(statements.length,2,`size ${n}: only the story read and the bounded membership read`);
    assert.ok(!statements.some(s=>/FROM feed_items/.test(s.sql)),`size ${n}: no content loaded`);
   }
   for(const s of statements){
    const plan=db.sqlite.prepare('EXPLAIN QUERY PLAN '+s.sql).all(...Array(s.parameterCount).fill(1) as never[]).map((r:any)=>r.detail).join(' | ');
    assert.doesNotMatch(plan,/TEMP B-TREE/,`size ${n}: no sort before the limit: ${plan}`);
    assert.doesNotMatch(plan,/SCAN (scm|story_cluster_members|feed_items|fi)\b/,`size ${n}: no membership or content scan: ${plan}`);
   }
  }
  const membership=db.statementLog.find(s=>/FROM story_cluster_members WHERE cluster_id = \? LIMIT \?/.test(s.sql))!;
  assert.equal(membership.parameterCount,2,'cluster id and the 11-row limit are both bound');
  assert.ok(db.statementLog.filter(s=>/FROM story_cluster_members/.test(s.sql)&&!/scm\.cluster_id = \? AND scm\.feed_item_id = fi\.id/.test(s.sql)&&!/is_primary=1/.test(s.sql)).every(s=>/LIMIT \?/.test(s.sql)),'every membership listing is limited');
  assert.match(db.sqlite.prepare('EXPLAIN QUERY PLAN '+membership.sql).all(1,11).map((r:any)=>r.detail).join(' '),/SEARCH story_cluster_members USING COVERING INDEX/);
  // The accepted population is still ordered: primary first, then by id.
  const ten=await planClusterClaimExtraction(db.asD1(),clusters.get(10)!);
  const primaryId=Number((db.sqlite.prepare('SELECT feed_item_id n FROM story_cluster_members WHERE cluster_id=? AND is_primary=1').get(clusters.get(10)!) as any).n);
  assert.equal(ten.members[0].feedItemId,primaryId);
  const rest=ten.members.slice(1).map(m=>m.feedItemId);
  assert.deepEqual(rest,[...rest].sort((x,y)=>x-y));
 }finally{db.close();}
});

// ---------------------------------------------------------------------------
// EDITORIAL-05-R2: inactive canonical claims are never linked (R2-A), and a
// refusal mid-run is accounted for exactly (R2-B). `db.totalChanges()` mirrors
// D1's meta.changes (trigger writes included), the provider write accounting.
// ---------------------------------------------------------------------------
const tableCounts=(db:DB)=>({...rows(db,"SELECT (SELECT COUNT(*) FROM canonical_claims) claims,(SELECT COUNT(*) FROM claim_assertions) assertions,(SELECT COUNT(*) FROM story_claims) links,(SELECT COUNT(*) FROM claim_extraction_runs) runs,(SELECT COUNT(*) FROM claim_extraction_run_items) items,(SELECT COUNT(*) FROM claim_extraction_run_effects) effects,(SELECT COUNT(*) FROM pipeline_stages) stages")[0]});
const claimStates=(db:DB)=>rows(db,'SELECT current_state FROM canonical_claims ORDER BY id').map(r=>r.current_state);

test('R2-A a corrected, superseded or retired claim is never linked to another story, on completed or failed-stage reuse',async()=>{
 for(const state of ['retired','superseded','corrected']){
  const db=database();try{
   previewSources(db);
   const {a,b,feed}=sharedStories(db);
   await runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'});
   db.sqlite.prepare('UPDATE canonical_claims SET current_state=?').run(state);

   // Completed item: the plan reports the claim as no longer current; nothing runs or is written.
   const plan=await planClusterClaimExtraction(db.asD1(),b);
   assert.deepEqual(plan.members.map(m=>[m.eligibility,m.existingClaimCount,m.inactiveClaimCount]),[['no_current_claims',0,1]],state);
   assert.equal(describeExtractionPlan(plan,true).state,'no_current_claims');
   const changes=db.totalChanges();
   assert.equal((await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin'})).run,null);
   assert.equal(db.totalChanges(),changes,`${state}: no write`);

   // Failed stage: the item is extracted again, the reused claim's link is refused inside the write.
   db.sqlite.prepare("UPDATE pipeline_stages SET status='failed' WHERE feed_item_id=?").run(feed);
   const before=tableCounts(db);
   const retry=await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin'});
   assert.equal(linksFor(db,b),0,`${state}: not linked`);
   assert.deepEqual(claimStates(db),[state],`${state}: never reactivated or replaced`);
   assert.equal(retry.run!.storyLinksCreated,0);assert.equal(retry.run!.inactiveClaimsSkipped,1);assert.equal(retry.run!.newAssertionCount,0);
   const effect=rows(db,'SELECT attempt_outcome,story_claim_inserted,failure_code FROM claim_extraction_run_effects WHERE run_id=?',retry.run!.runId)[0];
   assert.deepEqual({...effect},{attempt_outcome:'reused',story_claim_inserted:0,failure_code:'claim_inactive'});
   const after=tableCounts(db);
   assert.deepEqual([after.claims-before.claims,after.assertions-before.assertions,after.links-before.links],[0,0,0],`${state}: no claim, assertion or link written`);
   assert.match(describeExtractionRun(retry as any).message,/1 not linked because it is corrected, superseded or retired/);
  }finally{db.close();}
 }
});

test('R2-A a claim retired between planning and the write is refused in the atomic link, on both paths',async()=>{
 // Link-only path: batch 1 is the run ledger, batch 2 the guarded links.
 {
  const db=database();try{
   previewSources(db);
   const {a,b}=sharedStories(db,TWO_CLAIMS);
   await runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'});
   assert.equal((await planClusterClaimExtraction(db.asD1(),b)).members[0].eligibility,'link_pending');
   const retiredId=rows(db,'SELECT id FROM canonical_claims ORDER BY id')[0].id;
   staleBeforeBatch(db,2,()=>{db.sqlite.prepare("UPDATE canonical_claims SET current_state='retired' WHERE id=?").run(retiredId);});
   const run=await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin'});
   assert.equal(run.run!.storyLinksCreated,1);assert.equal(run.run!.inactiveClaimsSkipped,1);
   assert.deepEqual(rows(db,'SELECT canonical_claim_id FROM story_claims WHERE story_cluster_id=?',b).map(r=>r.canonical_claim_id).includes(retiredId),false,'the retired claim is not linked');
   assert.equal(linksFor(db,b),1,'the current claim is linked');
   assert.equal(rows(db,'SELECT current_state FROM canonical_claims WHERE id=?',retiredId)[0].current_state,'retired');
  }finally{db.close();}
 }
 // Extraction path (failed-stage retry): batch 1 is the run ledger, batch 2 the writer's guarded reuse.
 {
  const db=database();try{
   previewSources(db);
   const {a,b,feed}=sharedStories(db);
   await runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'});
   db.sqlite.prepare("UPDATE pipeline_stages SET status='failed' WHERE feed_item_id=?").run(feed);
   assert.equal((await planClusterClaimExtraction(db.asD1(),b)).members[0].eligibility,'eligible');
   staleBeforeBatch(db,2,()=>{db.sqlite.prepare("UPDATE canonical_claims SET current_state='superseded'").run();});
   const run=await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin'});
   assert.equal(linksFor(db,b),0);assert.equal(run.run!.inactiveClaimsSkipped,1);assert.deepEqual(claimStates(db),['superseded']);
  }finally{db.close();}
 }
});

test('R2-A current claims (active, qualified, disputed) are reused across stories once, with no duplicate links',async()=>{
 for(const state of ['active','qualified','disputed']){
  const db=database();try{
   previewSources(db);
   const {a,b}=sharedStories(db,TWO_CLAIMS);
   await runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'});
   db.sqlite.prepare('UPDATE canonical_claims SET current_state=?').run(state);
   const first=await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin'});
   assert.equal(first.run!.storyLinksCreated,2,state);assert.equal(first.run!.inactiveClaimsSkipped,0);
   const counts=tableCounts(db),changes=db.totalChanges();
   assert.equal((await runClusterClaimExtraction(db.asD1(),b,{trigger:'manual_admin'})).run,null);
   assert.deepEqual(tableCounts(db),counts);assert.equal(db.totalChanges(),changes,`${state}: repeat writes nothing`);
   assert.equal(count(db,'SELECT COUNT(*) n FROM story_claims WHERE story_cluster_id=?',b),2);
  }finally{db.close();}
 }
});

test('R2-B a refusal after claim 1 committed and before claim 2 is accounted for exactly, and the UI says earlier changes committed',async()=>{
 const db=database();try{
  previewSources(db);
  const {a,feed}=sharedStories(db,TWO_CLAIMS);
  const before=tableCounts(db),changesBefore=db.totalChanges();
  // Batch 1: run ledger; batch 2: claim 1 (commits); batch 3: claim 2 (refused).
  staleBeforeBatch(db,3,()=>{db.sqlite.prepare('DELETE FROM story_cluster_members WHERE cluster_id=? AND feed_item_id=?').run(a,feed);});
  let refusal:any;try{await runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'});}catch(e){refusal=e;}
  assert.equal(refusal?.code,'selection_stale');
  const after=tableCounts(db);
  // Durable evidence writes: exactly claim 1's claim, assertion and link.
  assert.deepEqual([after.claims-before.claims,after.assertions-before.assertions,after.links-before.links],[1,1,1]);
  assert.deepEqual(rows(db,'SELECT attempt_outcome,assertion_inserted,story_claim_inserted,failure_code FROM claim_extraction_run_effects ORDER BY effect_ordinal').map(r=>({...r})),[
   {attempt_outcome:'inserted',assertion_inserted:1,story_claim_inserted:1,failure_code:null},
   {attempt_outcome:'failed',assertion_inserted:null,story_claim_inserted:null,failure_code:'selection_stale'},
  ]);
  assert.deepEqual({...rows(db,'SELECT outcome,extracted_claim_count,new_assertion_count,canonical_write_success_count,failure_code FROM claim_extraction_run_items')[0]},
   {outcome:'failed',extracted_claim_count:2,new_assertion_count:1,canonical_write_success_count:1,failure_code:'selection_stale'});
  assert.deepEqual({...rows(db,'SELECT status,selected_count,processed_count,failed_count,no_claim_count,extracted_claim_count,new_assertion_count,canonical_write_success_count FROM claim_extraction_runs')[0]},
   {status:'failed',selected_count:1,processed_count:1,failed_count:1,no_claim_count:0,extracted_claim_count:2,new_assertion_count:1,canonical_write_success_count:1});
  assert.deepEqual(rows(db,"SELECT status FROM pipeline_stages WHERE feed_item_id=?",feed).map(r=>r.status),['failed'],'never shown as completed');
  assert.deepEqual(refusal.committed,{status:'verified',runId:refusal.committed.runId,newAssertionCount:1,reusedClaimCount:0,storyLinksCreated:1,completedItemCount:0});
  const message=describeExtractionError(409,'selection_stale',refusal.committed);
  assert.match(message,/Earlier changes were committed before the refusal \(1 new assertion, 1 story link, 0 items completed\)/);
  assert.match(message,new RegExp(`Inspect extraction run ${refusal.committed.runId} in the extraction audit`));
  assert.doesNotMatch(message,/No claim, assertion or story link was changed/);
  console.log(JSON.stringify({case:'R2-B partial item',rowsChanged:db.totalChanges()-changesBefore,tables:{before,after},committed:refusal.committed}));

  // Inspection writes nothing; the persisted partial state reads as a retryable failed stage.
  const changes=db.totalChanges();
  db.sqlite.prepare('INSERT INTO story_cluster_members (cluster_id,feed_item_id,is_primary) VALUES (?,?,1)').run(a,feed);
  const restored=db.totalChanges();
  for(let i=0;i<2;i++){const plan=await planClusterClaimExtraction(db.asD1(),a);assert.deepEqual([plan.members[0].eligibility,plan.members[0].previousStage],['eligible','failed']);}
  assert.equal(db.totalChanges(),restored);assert.equal(restored-changes,1);

  // A separately authorised retry reuses claim 1 without duplicating it, and adds claim 2.
  const retry=await runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'});
  assert.equal(retry.run!.newAssertionCount,1);assert.equal(retry.run!.storyLinksCreated,1);assert.equal(retry.run!.runStatus,'completed');
  const final=tableCounts(db);
  assert.deepEqual([final.claims,final.assertions,final.links],[2,2,2]);
  assert.equal(count(db,'SELECT COUNT(*) n FROM (SELECT story_cluster_id,canonical_claim_id FROM story_claims GROUP BY 1,2 HAVING COUNT(*)>1)'),0);
  assert.deepEqual(rows(db,"SELECT status FROM pipeline_stages WHERE feed_item_id=?",feed).map(r=>r.status),['completed']);
 }finally{db.close();}
});

test('R2-B a refusal before any protected write, and after an earlier item completed, is reported exactly',async()=>{
 // Before the first protected write: nothing committed; the route says so.
 {
  const db=database();try{
   previewSources(db);
   const {a,feed}=sharedStories(db);
   const before=tableCounts(db);
   staleBeforeBatch(db,2,()=>{db.sqlite.prepare('DELETE FROM story_cluster_members WHERE cluster_id=? AND feed_item_id=?').run(a,feed);});
   const response=await call(db,'POST','/admin/extract-cluster-claims','publisher',JSON.stringify({clusterId:a}));
   assert.equal(response.status,409);
   const body=await response.json() as any;
   assert.deepEqual({...body.committed,runId:'x'},{status:'verified',runId:'x',newAssertionCount:0,reusedClaimCount:0,storyLinksCreated:0,completedItemCount:0});
   const after=tableCounts(db);
   assert.deepEqual([after.claims,after.assertions,after.links,after.stages],[before.claims,before.assertions,before.links,before.stages]);
   assert.match(describeExtractionError(409,body.error,body.committed),/No claim, assertion or story link was changed/);
  }finally{db.close();}
 }
 // After an earlier item completed: that item stays completed; the refused one is failed with nothing committed.
 {
  const db=database();try{
   previewSources(db);
   const {a,feed}=sharedStories(db);
   const second=Number(db.sqlite.prepare("INSERT INTO feed_items(source_id,url,url_hash,title,content_excerpt,ingestion_status) VALUES (10,'https://deepmind.google/discover/blog/second','second-fixture','Second fictional release',?,'raw')").run(CLAIM_TEXT.replace('Sentinel','Warden')).lastInsertRowid);
   db.sqlite.prepare('INSERT INTO story_cluster_members(cluster_id,feed_item_id,is_primary) VALUES (?,?,0)').run(a,second);
   // Batch 1: run ledger; batch 2: item 1's claim; batch 3: item 2's claim (refused).
   staleBeforeBatch(db,3,()=>{db.sqlite.prepare('DELETE FROM story_cluster_members WHERE cluster_id=? AND feed_item_id=?').run(a,second);});
   let refusal:any;try{await runClusterClaimExtraction(db.asD1(),a,{trigger:'manual_admin'});}catch(e){refusal=e;}
   assert.equal(refusal?.code,'selection_stale');
   assert.deepEqual(rows(db,'SELECT feed_item_id,outcome,new_assertion_count,failure_code FROM claim_extraction_run_items ORDER BY ordinal').map(r=>({...r})),[
    {feed_item_id:feed,outcome:'extracted',new_assertion_count:1,failure_code:null},
    {feed_item_id:second,outcome:'failed',new_assertion_count:0,failure_code:'selection_stale'},
   ]);
   assert.deepEqual({...rows(db,'SELECT status,processed_count,failed_count,new_assertion_count FROM claim_extraction_runs')[0]},{status:'failed',processed_count:2,failed_count:1,new_assertion_count:1});
   assert.deepEqual(rows(db,'SELECT feed_item_id,status FROM pipeline_stages ORDER BY feed_item_id').map(r=>[r.feed_item_id,r.status]),[[feed,'completed']],'the refused item has no stage: nothing of it committed');
   assert.deepEqual({...refusal.committed,runId:'x'},{status:'verified',runId:'x',newAssertionCount:1,reusedClaimCount:0,storyLinksCreated:1,completedItemCount:1});
   assert.match(describeExtractionError(409,'selection_stale',refusal.committed),/Earlier changes were committed before the refusal \(1 new assertion, 1 story link, 1 item completed\)/);
  }finally{db.close();}
 }
});

// ---------------------------------------------------------------------------
// EDITORIAL-05-R3: a failed accounting read is reported as unavailable, never
// as zero writes. Exercised through the signed Worker route, the parsed JSON
// response and the Review page's formatter.
// ---------------------------------------------------------------------------
/** Makes the committed-summary read (and only it) fail, as in Codex's reproduction. */
function failCommittedSummaryRead(db:DB){
 const prepare=db.prepare.bind(db);let failures=0;
 db.prepare=((sql:string)=>{const statement=prepare(sql);if(sql.includes('COALESCE(SUM(assertion_inserted = 1), 0) AS new_assertions'))statement.first=async()=>{failures++;throw new Error('D1_ERROR: transient committed-summary read failure');};return statement;}) as typeof db.prepare;
 return ()=>failures;
}

test('R3 a failed accounting read after a partial write reports unavailable accounting with the run id, never zero writes',async()=>{
 for(const readFails of [true,false]){
  const db=database();try{
   previewSources(db);
   const {a,feed}=sharedStories(db,TWO_CLAIMS);
   // Batch 1: run ledger; batch 2: claim 1 (commits); batch 3: claim 2 (refused).
   staleBeforeBatch(db,3,()=>{db.sqlite.prepare('DELETE FROM story_cluster_members WHERE cluster_id=? AND feed_item_id=?').run(a,feed);});
   const failures=readFails?failCommittedSummaryRead(db):()=>0;
   const response=await call(db,'POST','/admin/extract-cluster-claims','publisher',JSON.stringify({clusterId:a}));
   const body=JSON.parse(await response.text());
   const message=describeExtractionError(response.status,body.error,body.committed);

   // Existing 409 selection_stale semantics, and the durable partial state, are unchanged.
   assert.equal(response.status,409);assert.equal(body.error,'selection_stale');
   assert.deepEqual([count(db,'SELECT COUNT(*) n FROM canonical_claims'),count(db,'SELECT COUNT(*) n FROM claim_assertions'),linksFor(db,a)],[1,1,1],'claim 1 stays committed; claim 2 was never written');
   const runs=rows(db,'SELECT id,status FROM claim_extraction_runs');
   assert.equal(runs.length,1,'no automatic retry');assert.equal(runs[0].status,'failed');
   assert.equal(body.committed.runId,runs[0].id,'the run id survives in the response');
   assert.deepEqual({...rows(db,'SELECT outcome,new_assertion_count,failure_code FROM claim_extraction_run_items')[0]},{outcome:'failed',new_assertion_count:1,failure_code:'selection_stale'});

   if(readFails){
    assert.equal(failures(),1);
    assert.deepEqual(body.committed,{status:'unavailable',runId:runs[0].id},'accounting is explicitly unavailable, with no counts');
    assert.match(message,/could not be verified: earlier changes may have been committed before the refusal/);
    assert.match(message,new RegExp(`Inspect extraction run ${runs[0].id} in the extraction audit`));
    assert.doesNotMatch(message,/No claim, assertion or story link was changed/);
    assert.doesNotMatch(message,/\b0 new assertion/);
   }else{
    assert.deepEqual(body.committed,{status:'verified',runId:runs[0].id,newAssertionCount:1,reusedClaimCount:0,storyLinksCreated:1,completedItemCount:0});
    assert.match(message,/Earlier changes were committed before the refusal \(1 new assertion, 1 story link, 0 items completed\)/);
   }
  }finally{db.close();}
 }
 // Formatter contract: only verified accounting may state counts or zero.
 assert.match(describeExtractionError(409,'selection_stale',{status:'verified',runId:'r',newAssertionCount:0,reusedClaimCount:0,storyLinksCreated:0,completedItemCount:0}),/No claim, assertion or story link was changed \(verified in extraction run r\)/);
 for(const unknown of [undefined,{status:'unavailable',runId:'r'} as const,{runId:'r'} as any,{status:'verified'} as any]){
  const text=describeExtractionError(409,'selection_stale',unknown);
  assert.doesNotMatch(text,/No claim, assertion or story link was changed/,JSON.stringify(unknown));
  assert.match(text,/may have been committed/,JSON.stringify(unknown));
  assert.doesNotMatch(text,/undefined|NaN/,JSON.stringify(unknown));
 }
});
