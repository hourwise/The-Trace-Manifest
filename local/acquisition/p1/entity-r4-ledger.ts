import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import {canonical,sha256,integer} from '../core.ts';
import {executionProfile,validateProfile,frozenExperiment,timeGate,R4_ID,R4_REFERENCE,R3_HASH,HISTORICAL_HASH} from './entity-r4-profile.ts';
import type {PriorBudget} from './entity-r4-profile.ts';

const schema=`
 PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
 CREATE TABLE meta(slot INTEGER PRIMARY KEY CHECK(slot=1),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE approval(slot INTEGER PRIMARY KEY CHECK(slot=1),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE jobs(position INTEGER UNIQUE NOT NULL CHECK(position BETWEEN 1 AND 6),case_id TEXT PRIMARY KEY,json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE lease(slot INTEGER PRIMARY KEY CHECK(slot=1),pid INTEGER NOT NULL,token TEXT NOT NULL);
 CREATE TABLE attempts(case_id TEXT PRIMARY KEY REFERENCES jobs(case_id),position INTEGER UNIQUE NOT NULL CHECK(position BETWEEN 1 AND 6),
  provider TEXT NOT NULL CHECK(provider IN ('live','mock')),owner_pid INTEGER NOT NULL,owner_token TEXT NOT NULL,started_at TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,reserved_microusd INTEGER NOT NULL CHECK(reserved_microusd=8000),
  charged_microusd INTEGER NOT NULL CHECK(charged_microusd BETWEEN 0 AND 8000),uncertain INTEGER NOT NULL CHECK(uncertain IN (0,1)),
  state TEXT NOT NULL CHECK(state IN ('reserved','completed','rejected','uncertain')),dispatched INTEGER NOT NULL CHECK(dispatched IN (0,1)),error_code TEXT);
 CREATE TABLE responses(case_id TEXT PRIMARY KEY REFERENCES attempts(case_id),body_text TEXT NOT NULL,sha256 TEXT NOT NULL,duration_ms INTEGER NOT NULL,recorded_at TEXT NOT NULL);
 CREATE TABLE evaluations(case_id TEXT PRIMARY KEY REFERENCES responses(case_id),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE events(seq INTEGER PRIMARY KEY,json TEXT NOT NULL,prev_sha256 TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TRIGGER attempt_no_delete BEFORE DELETE ON attempts BEGIN SELECT RAISE(ABORT,'Lifetime slot cannot be deleted'); END;
 CREATE TRIGGER attempt_terminal BEFORE UPDATE ON attempts WHEN OLD.state!='reserved' BEGIN SELECT RAISE(ABORT,'Terminal attempt immutable'); END;
 CREATE TRIGGER attempt_identity BEFORE UPDATE ON attempts WHEN NEW.case_id!=OLD.case_id OR NEW.position!=OLD.position OR NEW.provider!=OLD.provider OR NEW.owner_pid!=OLD.owner_pid OR NEW.owner_token!=OLD.owner_token OR NEW.started_at!=OLD.started_at OR NEW.request_sha256!=OLD.request_sha256 OR NEW.reserved_microusd!=OLD.reserved_microusd OR NEW.dispatched<OLD.dispatched BEGIN SELECT RAISE(ABORT,'Immutable attempt identity'); END;
 ${['meta','approval','jobs','responses','evaluations','events'].map(t=>`
 CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'Immutable evidence'); END;
 CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'Immutable evidence'); END;`).join('')}
`;
function shape(db:DatabaseSync):string{return canonical(db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all());}
let expectedSchema:string|null=null;
function schemaIdentity():string {
 if(expectedSchema===null){const db=new DatabaseSync(':memory:');try{db.exec(schema);expectedSchema=shape(db);}finally{db.close();}}
 return expectedSchema;
}
export class R4Ledger {
 readonly db:DatabaseSync;
 constructor(path:string,readOnly=false){
  if(path!==':memory:'&&(basename(path)!=='entity-r4-utility.sqlite'||process.platform==='win32'&&!/^D:[\\/]/i.test(path)))throw new Error('R4 requires its separate D: ledger');
  const existing=path!==':memory:'&&existsSync(path);
  this.db=new DatabaseSync(path,{readOnly});
  try{
   if(!existing&&!readOnly){this.db.exec(schema);if(path!==':memory:')this.db.exec('PRAGMA journal_mode=WAL');}
   else this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
   this.verifySchema();
  }catch(e){this.db.close();throw e;}
 }
 close():void{this.db.close();}
 all(sql:string,...args:any[]):any[]{return this.db.prepare(sql).all(...args);}
 get(sql:string,...args:any[]):any{return this.db.prepare(sql).get(...args);}
 transaction<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const value=fn();this.db.exec('COMMIT');return value;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 private verifySchema():void {
  if(shape(this.db)!==schemaIdentity()||this.get('PRAGMA quick_check').quick_check!=='ok'||this.all('PRAGMA foreign_key_check').length)throw new Error('R4 database/schema corrupt; do not repair or redispatch');
 }
 event(event:Record<string,unknown>,now:Date):void {
  const previous=this.get('SELECT * FROM events ORDER BY seq DESC LIMIT 1'),at=now.toISOString();
  if(previous&&at<JSON.parse(previous.json).at)throw new Error('Clock moved backwards');
  const json=canonical({...event,at}),prev=previous?.sha256??'0'.repeat(64),hash=sha256(canonical({prev,json}));
  this.db.prepare('INSERT INTO events(json,prev_sha256,sha256) VALUES(?,?,?)').run(json,prev,hash);
 }
 prepare(now:Date):string {
  this.verifySchema();const profile=executionProfile(),json=canonical(profile),hash=sha256(json),experiment=frozenExperiment();
  this.transaction(()=>{
   const prior=this.get('SELECT * FROM meta');if(prior){this.verify();return;}
   this.db.prepare('INSERT INTO meta VALUES(1,?,?)').run(json,hash);
   for(const [i,job]of experiment.jobs.entries())this.db.prepare('INSERT INTO jobs VALUES(?,?,?,?)').run(i+1,job.case_id,canonical(job),sha256(canonical(job)));
   this.event({event:'prepared',execution_sha256:hash,manifest_sha256:R3_HASH,paid_attempts:0},now);
  });return hash;
 }
 frozen():{profile:Record<string,any>;hash:string}{
  const row=this.get('SELECT * FROM meta');if(!row||sha256(row.json)!==row.sha256)throw new Error('Missing/corrupt R4 profile');
  const profile=JSON.parse(row.json);validateProfile(profile);return {profile,hash:row.sha256};
 }
 verify():void {
  this.verifySchema();const frozen=this.frozen(),jobs=this.all('SELECT * FROM jobs ORDER BY position'),expected=frozenExperiment().jobs;
  if(jobs.length!==6||jobs.some((j,i)=>j.position!==i+1||j.case_id!==expected[i].case_id||j.json!==canonical(expected[i])||sha256(j.json)!==j.sha256))throw new Error('R4 job/source/request corruption');
  let prev='0'.repeat(64),seq=0,last='';const events=this.all('SELECT * FROM events ORDER BY seq');
  for(const event of events){const data=JSON.parse(event.json);if(event.seq!==++seq||event.prev_sha256!==prev||event.sha256!==sha256(canonical({prev,json:event.json}))||typeof data.at!=='string'||data.at<last)throw new Error('R4 audit chain corrupt');prev=event.sha256;last=data.at;}
  const approval=this.get('SELECT * FROM approval');
  if(approval){const a=JSON.parse(approval.json);if(sha256(approval.json)!==approval.sha256||a.execution_sha256!==frozen.hash||a.manifest_sha256!==R3_HASH||a.reference!==R4_REFERENCE||a.campaign_id!==R4_ID||a.ceiling_microusd!==50000||a.maximum_attempts!==6||a.approved_at<frozen.profile.created_at||!Number.isFinite(Date.parse(a.approved_at)))throw new Error('R4 approval corrupt or unrelated');}
  const attempts=this.attempts();
  if(attempts.length>6||attempts.filter(a=>a.state==='reserved').length>1)throw new Error('Lifetime/concurrency violation');
  for(const [i,a]of attempts.entries()){
   const job=jobs[i];if(a.position!==i+1||a.case_id!==job.case_id||a.request_sha256!==JSON.parse(job.json).request_sha256||a.reserved_microusd!==8000||!approval)throw new Error('Attempt identity/approval corrupt');
   const reserveEvents=events.filter(e=>{const v=JSON.parse(e.json);return v.event==='reserved'&&v.case_id===a.case_id;});
   const dispatches=events.filter(e=>{const v=JSON.parse(e.json);return v.event==='http_post_started'&&v.case_id===a.case_id;});
   if(reserveEvents.length!==1||dispatches.length>1||dispatches.length&&!a.dispatched||a.state==='uncertain'&&(a.charged_microusd!==8000||!a.uncertain)||['completed','rejected'].includes(a.state)&&a.uncertain)throw new Error('Attempt/audit/accounting mismatch');
  }
  for(const r of this.all('SELECT * FROM responses'))if(sha256(r.body_text)!==r.sha256||Buffer.byteLength(r.body_text)>65536||!Number.isSafeInteger(r.duration_ms)||r.duration_ms<0)throw new Error('Response evidence corrupt');
  for(const r of this.all('SELECT * FROM evaluations'))if(sha256(r.json)!==r.sha256)throw new Error('Stored evaluation corrupt');
  for(const a of attempts){
   const response=this.get('SELECT * FROM responses WHERE case_id=?',a.case_id),evaluation=this.get('SELECT * FROM evaluations WHERE case_id=?',a.case_id);
   const settled=events.filter(e=>{const d=JSON.parse(e.json);return ['settled','recovered_uncertain'].includes(d.event)&&d.case_id===a.case_id;});
   if(a.state==='reserved'&&(a.charged_microusd!==8000||!a.uncertain)||a.state!=='reserved'&&settled.length!==1||
    ['completed','rejected'].includes(a.state)&&(!response||!evaluation)||response&&!a.dispatched)throw new Error('Incomplete/corrupt attempt lifecycle');
  }
 }
 approve(hash:string,manifestHash:string,reference:string,ceiling:number,now:Date):void {
  this.verify();const {profile,hash:expected}=this.frozen();
  if(hash!==expected||manifestHash!==R3_HASH||reference!==R4_REFERENCE||ceiling!==50000)throw new Error('Specific new R4 approval for this execution profile and USD0.05 required');
  if(timeGate(profile,now))throw new Error('Manual approval window or tariff expired');
  this.transaction(()=>{if(this.get('SELECT * FROM approval'))throw new Error('Existing approval immutable');
   const json=canonical({campaign_id:R4_ID,execution_sha256:hash,manifest_sha256:R3_HASH,reference,ceiling_microusd:50000,maximum_attempts:6,approved_at:now.toISOString()});
   this.db.prepare('INSERT INTO approval VALUES(1,?,?)').run(json,sha256(json));this.event({event:'owner_approved',execution_sha256:hash,reference},now);
  });
 }
 approvedAt():string|null{return this.get('SELECT json FROM approval')?JSON.parse(this.get('SELECT json FROM approval').json).approved_at:null;}
 attempts():any[]{return this.all('SELECT * FROM attempts ORDER BY position');}
 stopped():boolean{return this.attempts().some(a=>['rejected','uncertain'].includes(a.state));}
 acquire(now:Date):string {
  this.verify();const token=randomUUID();this.transaction(()=>{
   if(this.get('SELECT * FROM lease'))throw new Error('Campaign leased; inspect/recover instead of concurrent execution');
   this.db.prepare('INSERT INTO lease VALUES(1,?,?)').run(process.pid,token);this.event({event:'manual_run_started'},now);
  });return token;
 }
 release(token:string,now:Date):void {
  this.transaction(()=>{if(this.get('SELECT token FROM lease')?.token!==token)throw new Error('Run lease mismatch');this.db.prepare('DELETE FROM lease').run();this.event({event:'manual_run_finished'},now);});
 }
 reserve(caseId:string,token:string,kind:'live'|'mock',prior:PriorBudget,now:Date):void {
  this.transaction(()=>{
   this.verify();const {profile}=this.frozen(),approved=this.approvedAt();
   if(!approved||timeGate(profile,now,approved)||this.stopped()||this.get('SELECT token FROM lease')?.token!==token)throw new Error('Approval/window/lease or campaign stop prevents reservation');
   if(prior.ambiguous||prior.protected_sha256!==HISTORICAL_HASH||prior.day!==now.toISOString().slice(0,10))throw new Error('Prior accounting ambiguous or protection mismatch');
   const attempts=this.attempts(),job=this.all('SELECT * FROM jobs ORDER BY position')[attempts.length];
   if(!job||job.case_id!==caseId||attempts.some(a=>a.state==='reserved'||a.provider!==kind))throw new Error('Exactly one ordered lifetime attempt per case');
   const campaign=attempts.reduce((n,a)=>n+integer(a.charged_microusd),0);
   if(campaign+8000>50000||integer(prior.daily_microusd)+campaign+8000>50000||integer(prior.lifetime_microusd)+campaign+8000>250000)throw new Error('Aggregate campaign/daily/lifetime budget exhausted');
   this.db.prepare("INSERT INTO attempts VALUES(?,?,?,?,?,?,?,8000,8000,1,'reserved',0,NULL)").run(caseId,job.position,kind,process.pid,token,now.toISOString(),JSON.parse(job.json).request_sha256);
   this.event({event:'reserved',case_id:caseId,request_sha256:JSON.parse(job.json).request_sha256,reserved_microusd:8000,prior_snapshot_sha256:prior.snapshot_sha256},now);
  });
 }
 dispatch(caseId:string,token:string,now:Date):void {
  this.transaction(()=>{this.verify();const a=this.get('SELECT * FROM attempts WHERE case_id=?',caseId),{profile}=this.frozen();
   if(!a||a.state!=='reserved'||a.dispatched||a.owner_token!==token||timeGate(profile,now,this.approvedAt()??undefined))throw new Error('One approved dispatch intent only');
   this.db.prepare('UPDATE attempts SET dispatched=1 WHERE case_id=?').run(caseId);this.event({event:'dispatch_intent',case_id:caseId},now);
  });
 }
 httpPost(caseId:string,request:string,now:Date):void {
  this.transaction(()=>{this.verify();const a=this.get('SELECT * FROM attempts WHERE case_id=?',caseId),lease=this.get('SELECT * FROM lease'),{profile}=this.frozen();
   if(!a||a.provider!=='live'||a.state!=='reserved'||!a.dispatched||a.owner_token!==lease?.token||sha256(request)!==a.request_sha256||timeGate(profile,now,this.approvedAt()??undefined)||
    this.all('SELECT json FROM events').some(e=>{const v=JSON.parse(e.json);return v.event==='http_post_started'&&v.case_id===caseId;}))throw new Error('Reserved exact-wire single HTTP POST guard');
   this.event({event:'http_post_started',case_id:caseId,request_sha256:a.request_sha256},now);
  });
 }
 capture(caseId:string,text:string,duration:number,now:Date):void {
  if(Buffer.byteLength(text)>65536||!Number.isSafeInteger(duration)||duration<0)throw new Error('Response bound');
  this.transaction(()=>{
   const a=this.get('SELECT * FROM attempts WHERE case_id=?',caseId);if(a?.state!=='reserved'||!a.dispatched)throw new Error('No dispatched attempt');
   this.db.prepare('INSERT INTO responses VALUES(?,?,?,?,?)').run(caseId,text,sha256(text),duration,now.toISOString());
   this.event({event:'raw_response_captured',case_id:caseId,response_sha256:sha256(text),duration_ms:duration},now);
  });
 }
 evaluate(caseId:string,result:unknown,now:Date):void {
  this.transaction(()=>{const json=canonical(result);this.db.prepare('INSERT INTO evaluations VALUES(?,?,?)').run(caseId,json,sha256(json));this.event({event:'evaluated',case_id:caseId,evaluation_sha256:sha256(json)},now);});
 }
 finish(caseId:string,state:'completed'|'rejected'|'uncertain',charge:number,error:string|null,now:Date):void {
  this.transaction(()=>{
   const a=this.get('SELECT * FROM attempts WHERE case_id=?',caseId);if(a?.state!=='reserved')throw new Error('Terminal attempt cannot change');
   if(state==='uncertain'&&charge!==8000||state==='completed'&&!this.get('SELECT * FROM evaluations WHERE case_id=?',caseId))throw new Error('Settlement evidence missing');
   this.db.prepare('UPDATE attempts SET state=?,charged_microusd=?,uncertain=?,error_code=? WHERE case_id=?').run(state,integer(charge,8000),Number(state==='uncertain'),error,caseId);
   this.event({event:'settled',case_id:caseId,state,charged_microusd:charge,uncertain:state==='uncertain'},now);
  });
 }
 recover(now:Date,isAlive=(pid:number):boolean=>{try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}}):number {
  this.verify();const lease=this.get('SELECT * FROM lease');if(lease&&isAlive(lease.pid))throw new Error('Active owner cannot be recovered');
  let recovered=0;this.transaction(()=>{
   for(const a of this.attempts().filter(a=>a.state==='reserved')){
    if(isAlive(a.owner_pid))throw new Error('Active attempt cannot be recovered');
    this.db.prepare("UPDATE attempts SET state='uncertain',charged_microusd=8000,uncertain=1,error_code='interrupted_no_retry' WHERE case_id=?").run(a.case_id);
    this.event({event:'recovered_uncertain',case_id:a.case_id,no_retry:true},now);recovered++;
   }
   if(lease){this.db.prepare('DELETE FROM lease').run();this.event({event:'stale_lease_released'},now);}
  });return recovered;
 }
 status():Record<string,any>{
  this.verify();const attempts=this.attempts(),charge=attempts.reduce((n,a)=>n+a.charged_microusd,0);
  const lease=this.get('SELECT * FROM lease');
  return {profile:executionProfile().profile,campaign_id:R4_ID,execution_sha256:this.frozen().hash,manifest_sha256:R3_HASH,
   state:this.stopped()?'halted':attempts.length===6&&!attempts.some(a=>a.state==='reserved')?'completed_review_only':attempts.some(a=>a.state==='reserved')?'in_flight':this.approvedAt()?'approved':'approval_required',
   approved_at:this.approvedAt(),attempts_consumed:attempts.length,remaining_lifetime_slots:6-attempts.length,ledger_microusd:charge,ceiling_microusd:50000,
   uncertain_attempts:attempts.filter(a=>a.uncertain).length,http_paid_dispatches:this.all('SELECT json FROM events').filter(e=>JSON.parse(e.json).event==='http_post_started').length,
   run_lease:lease?{owner_pid:lease.pid,recovery_requires_owner_exit:true}:null,
   attempts:attempts.map(({owner_token,owner_pid,...a})=>a),canonical_admission:false};
 }
}
