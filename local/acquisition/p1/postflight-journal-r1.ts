// Diagnostic evidence only. This schema has no financial or dispatch tables.
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import {canonical,sha256} from '../core.ts';

export const DIAGNOSTIC_VERSION='trace-postflight-diagnostics-r1.1';
export const STAGES=['session','baseline','usage_evidence','transport','http_status','body','json','clock','balance_schema','precision','reconciliation','completion'] as const;
export const CATEGORIES=['none','transport_failure','transport_timeout','transport_aborted','http_status_rejected','body_limit','invalid_utf8','invalid_json',
 'clock_missing','clock_skew','schema_invalid','account_unavailable','unsupported_precision','missing_baseline','missing_usage','inconsistent_usage',
 'invalid_response_identity','invalid_evidence_timing','accounting_evidence_failure','diagnostic_persistence_failure','consistent_token_estimate','insufficient_precision','account_movement_exceeds_reservation',
 'debit_not_observed_yet','additional_consumption_or_mismatch','debit_below_estimate','rounding_boundary_indeterminate','interrupted_evidence_capture'] as const;
export type Stage=typeof STAGES[number];
export type Category=typeof CATEGORIES[number];
export type Phase='preflight'|'postflight'|'recovery';
export function safeDetails(value:Record<string,unknown>):void {
 const integerKeys=['http_status','body_bytes','clock_skew_ms','precision_digits','elapsed_ms','input_tokens','output_tokens','cache_hit_tokens'];
 const decimalKeys=['delta_pico_usd','expected_pico_usd','before_quantum_pico_usd','after_quantum_pico_usd','tolerance_pico_usd'];
 for(const [key,v]of Object.entries(value)){
  if(integerKeys.includes(key)){if(typeof v!=='number'||!Number.isSafeInteger(v)||Math.abs(v)>86400000)throw new Error('Unsafe diagnostic integer');}
  else if(decimalKeys.includes(key)){if(typeof v!=='string'||!/^[-]?\d{1,14}$/.test(v))throw new Error('Unsafe diagnostic decimal');}
  else if(key==='response_sha256'){if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))throw new Error('Unsafe diagnostic identity');}
  else if(key==='expected_within_display_precision'){if(v!==null&&typeof v!=='boolean')throw new Error('Unsafe diagnostic precision flag');}
  else if(key==='accounting_check_passed'){if(typeof v!=='boolean')throw new Error('Unsafe diagnostic flag');}
  else if(key==='delta_bound'){if(!['within_reservation','above_reservation','below_negative_reservation'].includes(v as string))throw new Error('Unsafe delta bound');}
  else throw new Error('Unknown diagnostic field; raw errors, balances and headers are prohibited');
 }
}
function safeOutcome(outcome:Record<string,any>):void {
 const keys=['policy','accounting_check_passed','evidence_status','category','failure_stage','relative_evidence','expected_within_display_precision'];
 if(Object.keys(outcome).some(k=>!keys.includes(k))||outcome.policy!=='trace-postflight-accounting-r1.1'||typeof outcome.accounting_check_passed!=='boolean'||
  !['consistent','insufficient','conflicting','unavailable'].includes(outcome.evidence_status)||!CATEGORIES.includes(outcome.category)||
  outcome.failure_stage!==null&&!STAGES.includes(outcome.failure_stage)||outcome.expected_within_display_precision!==undefined&&outcome.expected_within_display_precision!==null&&typeof outcome.expected_within_display_precision!=='boolean')throw new Error('Unsafe diagnostic outcome');
 if(outcome.accounting_check_passed&&(outcome.evidence_status!=='consistent'||outcome.category!=='consistent_token_estimate'||outcome.failure_stage!==null||outcome.relative_evidence===null)||
  !outcome.accounting_check_passed&&outcome.evidence_status==='consistent')throw new Error('Inconsistent diagnostic outcome');
 if(outcome.relative_evidence!==null){
  const {schema,delta_pico_usd,...details}=outcome.relative_evidence;
  if(schema!=='trace-relative-balance-evidence-r1'||delta_pico_usd!==null&&typeof delta_pico_usd!=='string')throw new Error('Unsafe relative evidence');
  safeDetails({...details,...(delta_pico_usd===null?{}:{delta_pico_usd})});
 }
}
const schema=`
 PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE operations(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,request_sha256 TEXT NOT NULL,owner_pid INTEGER NOT NULL,created_at TEXT NOT NULL);
 CREATE TABLE records(seq INTEGER PRIMARY KEY,operation_id TEXT NOT NULL REFERENCES operations(id),json TEXT NOT NULL,prev_sha256 TEXT NOT NULL,sha256 TEXT NOT NULL);
 CREATE TABLE outcomes(operation_id TEXT PRIMARY KEY REFERENCES operations(id),json TEXT NOT NULL,sha256 TEXT NOT NULL);
 ${['operations','records','outcomes'].map(t=>`CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'Append-only diagnostic evidence'); END;
 CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'Append-only diagnostic evidence'); END;`).join('\n')}
`;
const shape=(db:DatabaseSync)=>canonical(db.prepare("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all());
let expectedShape:string|undefined;
export class DiagnosticJournal {
 readonly db:DatabaseSync;
 private inTransaction=false;
 constructor(path:string,readOnly=false){
  if(path!==':memory:'&&(basename(path)!=='postflight-diagnostics.sqlite'||process.platform==='win32'&&!/^D:[\\/]/i.test(path)))throw new Error('Diagnostics require a separate D: journal');
  const exists=path!==':memory:'&&existsSync(path);this.db=new DatabaseSync(path,{readOnly});
  try{
   if(!exists&&!readOnly){this.db.exec(schema);if(path!==':memory:')this.db.exec('PRAGMA journal_mode=WAL');}
   if(!expectedShape){const memory=new DatabaseSync(':memory:');try{memory.exec(schema);expectedShape=shape(memory);}finally{memory.close();}}
   this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');this.verify();
  }catch(e){this.db.close();throw e;}
 }
 close():void{this.db.close();}
 transaction<T>(fn:()=>T):T{
  if(this.inTransaction)throw new Error('Nested diagnostic transaction');this.db.exec('BEGIN IMMEDIATE');this.inTransaction=true;
  try{const value=fn();this.db.exec('COMMIT');return value;}catch(e){this.db.exec('ROLLBACK');throw e;}finally{this.inTransaction=false;}
 }
 verify():void {
  if(shape(this.db)!==expectedShape||(this.db.prepare('PRAGMA quick_check').get() as any).quick_check!=='ok'||this.db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Diagnostic journal/schema corrupt');
  let previous='0'.repeat(64),seq=0,last='';
  for(const r of this.db.prepare('SELECT * FROM records ORDER BY seq').all() as any[]){
   const v=JSON.parse(r.json);if(r.seq!==++seq||r.prev_sha256!==previous||sha256(canonical({previous,json:r.json}))!==r.sha256||v.at<last||!Number.isFinite(Date.parse(v.at))||
    Object.keys(v).sort().join(',')!=='at,category,details,phase,result,schema,stage'||!['preflight','postflight','recovery'].includes(v.phase)||!['started','passed','failed','interrupted'].includes(v.result)||
    v.schema!==DIAGNOSTIC_VERSION||!STAGES.includes(v.stage)||!CATEGORIES.includes(v.category))throw new Error('Diagnostic audit corrupt');
   safeDetails(v.details);previous=r.sha256;last=v.at;
  }
  for(const r of this.db.prepare('SELECT * FROM outcomes').all() as any[]){
   if(sha256(r.json)!==r.sha256)throw new Error('Diagnostic outcome corrupt');
   const {schema,reservation_action,retained_reservation_microusd,historical_financial_entries_changed,continuation_authorised,provider_invoice_verified,...outcome}=JSON.parse(r.json);
   if(schema!==DIAGNOSTIC_VERSION||reservation_action!=='retain_full'||retained_reservation_microusd!==8000||historical_financial_entries_changed!==0||continuation_authorised!==false||provider_invoice_verified!==false)throw new Error('Diagnostic financial boundary corrupt');
   safeOutcome(outcome);
  }
 }
 start(caseId:string,requestHash:string,now:Date):string {
  if(!/^[a-z][a-z0-9-]{0,80}$/.test(caseId)||!/^[a-f0-9]{64}$/.test(requestHash))throw new Error('Invalid local diagnostic context');
  const id=randomUUID();this.transaction(()=>{this.db.prepare('INSERT INTO operations VALUES(?,?,?,?,?)').run(id,caseId,requestHash,process.pid,now.toISOString());this.record(id,'preflight','session','started','none',{},now);});return id;
 }
 record(id:string,phase:Phase,stage:Stage,result:'started'|'passed'|'failed'|'interrupted',category:Category,details:Record<string,unknown>,now:Date):void {
  if(!this.inTransaction){this.transaction(()=>this.record(id,phase,stage,result,category,details,now));return;}
  if(this.outcome(id))throw new Error('Diagnostic session already terminal');
  if(!STAGES.includes(stage)||!CATEGORIES.includes(category)||!['preflight','postflight','recovery'].includes(phase)||!['started','passed','failed','interrupted'].includes(result))throw new Error('Unsafe diagnostic category');
  safeDetails(details);const prior=this.db.prepare('SELECT * FROM records ORDER BY seq DESC LIMIT 1').get() as any,at=now.toISOString();
  if(prior&&at<JSON.parse(prior.json).at)throw new Error('Diagnostic clock moved backwards');
  const json=canonical({schema:DIAGNOSTIC_VERSION,phase,stage,result,category,details,at}),previous=prior?.sha256??'0'.repeat(64);
  this.db.prepare('INSERT INTO records(operation_id,json,prev_sha256,sha256) VALUES(?,?,?,?)').run(id,json,previous,sha256(canonical({previous,json})));
 }
 finish(id:string,outcome:Record<string,any>,now:Date,phase:Phase='postflight'):Record<string,any>{
  outcome={policy:'trace-postflight-accounting-r1.1',relative_evidence:null,...outcome};safeOutcome(outcome);
  this.transaction(()=>{
   this.record(id,phase,'completion',outcome.accounting_check_passed?'passed':'failed',outcome.category,{},now);
   const json=canonical({...outcome,schema:DIAGNOSTIC_VERSION,reservation_action:'retain_full',retained_reservation_microusd:8000,
    historical_financial_entries_changed:0,continuation_authorised:false,provider_invoice_verified:false});
   this.db.prepare('INSERT INTO outcomes VALUES(?,?,?)').run(id,json,sha256(json));
  });return this.outcome(id)!;
 }
 outcome(id:string):Record<string,any>|null {const row=this.db.prepare('SELECT * FROM outcomes WHERE operation_id=?').get(id) as any;return row?JSON.parse(row.json):null;}
 records(id:string):any[]{return (this.db.prepare('SELECT json FROM records WHERE operation_id=? ORDER BY seq').all(id) as any[]).map(r=>JSON.parse(r.json));}
 recover(now:Date,isAlive=(pid:number):boolean=>{try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}}):number {
  this.verify();let n=0;
  for(const op of this.db.prepare('SELECT * FROM operations WHERE id NOT IN (SELECT operation_id FROM outcomes)').all() as any[]){
   if(isAlive(op.owner_pid))throw new Error('Refuse recovery of an active diagnostic process');
   const last=this.records(op.id).at(-1);
   this.record(op.id,'recovery',last?.stage??'session','interrupted','interrupted_evidence_capture',{},now);
   this.finish(op.id,{accounting_check_passed:false,evidence_status:'unavailable',category:'interrupted_evidence_capture',failure_stage:last?.stage??'session'},now,'recovery');n++;
  }return n;
 }
}
