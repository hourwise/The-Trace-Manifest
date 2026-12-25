import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {temporary} from './helpers.ts';
import {canonical,sha256} from '../core.ts';
import {DiagnosticJournal,safeDetails} from '../p1/postflight-journal-r1.ts';
import {DiagnosedAccountingSession,decimalAmount,parseBalance,expectedPico,relativeEvidence,reconcile,replayDiagnostic} from '../p1/postflight-r1.ts';
import type {BalanceReceipt,BalanceTransport,ResponseEvidence} from '../p1/postflight-r1.ts';
import {frozenExperiment,executionProfile} from '../p1/entity-r4-profile.ts';
import {continuationProposal,EXPECTED_R4_STATE,EXPECTED_APPROVAL,RESPONSE_HASH} from '../p1/entity-r4-r1.ts';
import {accountingFixtures,syntheticReceipt,runAccountingFixtures} from '../p1/entity-r4-r1-fixtures.ts';

const job=frozenExperiment().jobs[0],usage={input_tokens:2619,output_tokens:225,cache_hit_tokens:0,total_tokens:2844};
const clock=()=>new Date('2026-10-25T21:20:00.000Z');
const evidence=():ResponseEvidence=>({response_sha256:RESPONSE_HASH,received_at:clock().toISOString(),usage,tariff_mode:'r4-sunday-off-peak'});
const receipt=(balance:string)=>syntheticReceipt(balance,clock);
const setup=(path=':memory:',deadline=25000)=>{const journal=new DiagnosticJournal(path),session=new DiagnosedAccountingSession(journal,job.case_id,job.request_sha256,clock,deadline);return {journal,session};};
const allData=(j:DiagnosticJournal)=>canonical({operations:j.db.prepare('SELECT * FROM operations').all(),records:j.db.prepare('SELECT * FROM records').all(),outcomes:j.db.prepare('SELECT * FROM outcomes').all()});

test('exact decimal arithmetic preserves precision and computes the genuine token estimate without float coercion',()=>{
 assert.equal(decimalAmount('1.000000000').amount,1000000000000n);assert.equal(decimalAmount('1.00').quantum,10000000000n);
 assert.equal(expectedPico(usage,'r4-sunday-off-peak'),527850000n);assert.equal(expectedPico(usage,'peak'),1055700000n);
 for(const value of [null,undefined,0,1.23,'','NaN','Infinity',' 1.0','1e-6','-1','1.0000000000'])assert.throws(()=>decimalAmount(value));
 for(const patch of [{total_tokens:1},{cache_hit_tokens:3000},{input_tokens:-1},{output_tokens:2001}])assert.throws(()=>expectedPico({...usage,...patch},'peak'));
});

test('precise sub-cent reconciliation succeeds without changing any financial reservation or authorising calls',async()=>{
 const {journal,session}=setup();assert.equal(await session.captureBefore(async()=>receipt('1.000000000')),true);
 const result=await session.postflight(evidence(),async()=>receipt('0.999472150'));
 assert.equal(result.accounting_check_passed,true);assert.equal(result.category,'consistent_token_estimate');assert.equal(result.provider_invoice_verified,false);
 assert.equal(result.reservation_action,'retain_full');assert.equal(result.retained_reservation_microusd,8000);
 assert.equal(result.historical_financial_entries_changed,0);assert.equal(result.continuation_authorised,false);
 assert.equal(replayDiagnostic(journal,session.id).accounting_check_passed,true);journal.close();
});

test('six-decimal rounding of a debit below one cent is supported within the unchanged tolerance',()=>{
 const e=relativeEvidence(decimalAmount('1.000000'),decimalAmount('0.999472'),expectedPico(usage,'r4-sunday-off-peak'),RESPONSE_HASH);
 assert.equal(e.delta_pico_usd,'528000000');assert.equal(e.tolerance_pico_usd,'10000000');assert.equal(reconcile(e).accounting_check_passed,true);
});

test('coarse balance precision is insufficient evidence, not proof of wrong billing; original fixed comparison can reject it',()=>{
 const e=relativeEvidence(decimalAmount('1.00'),decimalAmount('1.00'),527850000n,RESPONSE_HASH),r=reconcile(e);
 assert.equal(Math.abs((Number('1.00')-Number('1.00'))-0.00052785)*1e6>10,true);
 assert.equal(r.category,'insufficient_precision');assert.equal(r.expected_within_display_precision,true);assert.equal(r.accounting_check_passed,false);
 assert.equal(reconcile(relativeEvidence(decimalAmount('1.00'),decimalAmount('0.99'),527850000n,RESPONSE_HASH)).evidence_status,'insufficient');
});

test('unrelated small spending and a large movement are distinguished without persisting account totals',()=>{
 const extra=reconcile(relativeEvidence(decimalAmount('1.000000000'),decimalAmount('0.998472150'),527850000n,RESPONSE_HASH));
 assert.equal(extra.category,'additional_consumption_or_mismatch');assert.equal(extra.evidence_status,'conflicting');assert.equal(extra.accounting_check_passed,false);
 const large=relativeEvidence(decimalAmount('10.000000000'),decimalAmount('8.000000000'),527850000n,RESPONSE_HASH);
 assert.equal(large.delta_pico_usd,null);assert.equal(large.delta_bound,'above_reservation');assert.equal(reconcile(large).accounting_check_passed,false);
});

test('unreported debit and a credit remain inconclusive instead of inventing free inference or exclusive spending',()=>{
 assert.equal(reconcile(relativeEvidence(decimalAmount('1.000000000'),decimalAmount('1.000000000'),527850000n,RESPONSE_HASH)).category,'debit_not_observed_yet');
 assert.equal(reconcile(relativeEvidence(decimalAmount('1.000000000'),decimalAmount('1.001000000'),527850000n,RESPONSE_HASH)).category,'debit_below_estimate');
});

test('rounding intervals cannot widen ten-micro-USD tolerance or turn an uncertain boundary into a pass',()=>{
 const e=relativeEvidence(decimalAmount('1.000000'),decimalAmount('0.999463'),527850000n,RESPONSE_HASH),r=reconcile(e);
 assert.equal(r.accounting_check_passed,false);assert.equal(r.category,'rounding_boundary_indeterminate');
 assert.throws(()=>reconcile({...e,tolerance_pico_usd:'20000000' as any}));
 assert.throws(()=>reconcile({...e,before_quantum_pico_usd:'arbitrary'}));
});

test('missing, duplicate, invalid or inconsistent balance fields fail strict schema validation',()=>{
 const valid={is_available:true,balance_infos:[{currency:'USD',total_balance:'1.000000'}]};
 assert.equal(parseBalance(valid).amount,1000000000000n);
 for(const v of [null,{}, {...valid,is_available:'true'}, {...valid,balance_infos:[]}, {...valid,balance_infos:[...valid.balance_infos,...valid.balance_infos]},
  {...valid,balance_infos:[{currency:'CNY',total_balance:'1.0'}]}, {...valid,balance_infos:[{currency:'USD',total_balance:null}]},
  {...valid,balance_infos:[{currency:'USD',total_balance:'1.000000',granted_balance:'0.100000',topped_up_balance:'0.100000'}]}])assert.throws(()=>parseBalance(v));
});

test('transport and HTTP failures identify stages while stripping raw exceptions, headers and body content',async()=>{
 for(const variant of ['transport','status']){
  const {journal,session}=setup();await session.captureBefore(async()=>receipt('1.000000000'));
  const transport:BalanceTransport=variant==='transport'?async()=>{throw new Error('Bearer synthetic-private-key; account 98765.4321');}:async()=>({...receipt('0.999472150'),status:503});
  const r=await session.postflight(evidence(),transport);
  assert.equal(r.failure_stage,variant==='transport'?'transport':'http_status');assert.equal(r.category,variant==='transport'?'transport_failure':'http_status_rejected');
  const data=allData(journal);assert.ok(!data.includes('synthetic-private-key'));assert.ok(!data.includes('98765.4321'));assert.equal(r.retained_reservation_microusd,8000);journal.close();
 }
});

test('response parsing, byte limits, clock and unsupported precision have separate diagnostic outcomes',async()=>{
 const mutations:[string,string,(r:BalanceReceipt)=>BalanceReceipt][]=[
  ['body_limit','body',r=>({...r,body:Buffer.alloc(65537)})],['invalid_utf8','body',r=>({...r,body:new Uint8Array([255])})],
  ['invalid_json','json',r=>({...r,body:Buffer.from('synthetic-key-is-not-valid-json')})],['clock_missing','clock',r=>({...r,date:null})],
  ['clock_skew','clock',r=>({...r,date:'Sun, 25 Oct 2026 00:00:00 GMT'})],
  ['unsupported_precision','precision',()=>receipt('0.9994721500')],
  ['schema_invalid','balance_schema',r=>({...r,body:Buffer.from(JSON.stringify({is_available:true,balance_infos:[{currency:'USD',total_balance:''}]}))})],
 ];
 for(const [category,stage,mutate]of mutations){const {journal,session}=setup();await session.captureBefore(async()=>receipt('1.000000000'));
  const r=await session.postflight(evidence(),async()=>mutate(receipt('0.999472150')));assert.equal(r.category,category);assert.equal(r.failure_stage,stage);
  assert.ok(!allData(journal).includes('synthetic-key-is-not-valid-json'));journal.close();}
});

test('successful diagnostics persist relative evidence and precision but no absolute account balances',async()=>{
 const {journal,session}=setup();await session.captureBefore(async()=>receipt('121234.123456789'));
 const r=await session.postflight(evidence(),async()=>receipt('121234.122928939'));
 assert.equal(r.accounting_check_passed,true);const data=allData(journal);
 assert.ok(!data.includes('121234'));assert.ok(!data.includes('total_balance'));assert.ok(!data.includes('granted_balance'));
 assert.ok(data.includes('527850000'));journal.close();
});

test('diagnostic persistence failure is distinguished from provider billing and cannot report successful reconciliation',async()=>{
 const {journal,session}=setup();await session.captureBefore(async()=>receipt('1.000000000'));
 const original=journal.record.bind(journal);let failed=false;
 journal.record=((...args:Parameters<DiagnosticJournal['record']>)=>{
  if(!failed&&args[2]==='reconciliation'){failed=true;throw new Error('synthetic private transport-like text');}
  original(...args);
 }) as DiagnosticJournal['record'];
 const result=await session.postflight(evidence(),async()=>receipt('0.999472150'));
 assert.equal(result.category,'diagnostic_persistence_failure');assert.equal(result.failure_stage,'reconciliation');assert.equal(result.accounting_check_passed,false);
 assert.ok(!allData(journal).includes('private transport-like'));journal.close();
 const receiptFailure=setup();await receiptFailure.session.captureBefore(async()=>receipt('1.000000000'));
 const finish=receiptFailure.journal.finish.bind(receiptFailure.journal);let first=true;
 receiptFailure.journal.finish=((...args:Parameters<DiagnosticJournal['finish']>)=>{if(first){first=false;throw new Error('synthetic write failure');}return finish(...args);}) as DiagnosticJournal['finish'];
 const receiptResult=await receiptFailure.session.postflight(evidence(),async()=>receipt('0.999472150'));
 assert.equal(receiptResult.category,'diagnostic_persistence_failure');assert.equal(receiptResult.failure_stage,'completion');receiptFailure.journal.close();
 const other=setup();await other.session.captureBefore(async()=>receipt('1.000000000'));
 other.journal.record=(()=>{throw new Error('synthetic-secret');}) as DiagnosticJournal['record'];
 await assert.rejects(other.session.postflight(evidence(),async()=>receipt('0.999472150')),e=>(e as any).category==='diagnostic_persistence_failure'&&!String(e).includes('synthetic-secret'));
 assert.equal(other.journal.outcome(other.session.id),null);other.journal.close();
});

test('missing baseline, missing/inconsistent usage and wrong response/timing evidence stop before a balance request',async()=>{
 const missing=setup();let calls=0;const t=async()=>{calls++;return receipt('1.0');};
 assert.equal((await missing.session.postflight(evidence(),t)).category,'missing_baseline');assert.equal(calls,0);missing.journal.close();
 for(const [patch,category]of [[{usage:null},'missing_usage'],[{usage:{...usage,total_tokens:1}},'inconsistent_usage'],
  [{response_sha256:'not-a-hash'},'invalid_response_identity'],[{received_at:'2026-10-26T00:00:00Z'},'invalid_evidence_timing']] as const){
  const {journal,session}=setup();await session.captureBefore(async()=>receipt('1.000000000'));calls=0;
  const r=await session.postflight({...evidence(),...patch} as ResponseEvidence,t);assert.equal(r.category,category);assert.equal(calls,0);journal.close();
 }
});

test('a failed or duplicate preflight capture cannot be replaced with an after-the-fact baseline',async()=>{
 const {journal,session}=setup();await session.captureBefore(async()=>({...receipt('1.0'),status:401}));let calls=0;
 await assert.rejects(session.captureBefore(async()=>{calls++;return receipt('1.0');}));
 const r=await session.postflight(evidence(),async()=>{calls++;return receipt('1.0');});assert.equal(calls,0);assert.equal(r.category,'http_status_rejected');journal.close();
});

test('postflight timeout or abort performs one transport attempt and never retries',async()=>{
 const {journal,session}=setup(':memory:',5);await session.captureBefore(async()=>receipt('1.000000000'));let calls=0;
 const r=await session.postflight(evidence(),async()=>{calls++;return new Promise<BalanceReceipt>(()=>{});});
 assert.equal(r.category,'transport_timeout');assert.equal(calls,1);assert.equal(r.retained_reservation_microusd,8000);journal.close();
 const other=setup();await other.session.captureBefore(async()=>receipt('1.000000000'));const controller=new AbortController();controller.abort();calls=0;
 const aborted=await other.session.postflight(evidence(),async()=>{calls++;return receipt('0.999472150');},controller.signal);
 assert.equal(aborted.category,'transport_aborted');assert.equal(calls,0);other.journal.close();
});

test('interruption during postflight is durable, cannot recover an active owner, and cannot later overwrite the terminal record',async()=>{
 const {journal,session}=setup();await session.captureBefore(async()=>receipt('1.000000000'));
 let enter!:()=>void,resolve!:((r:BalanceReceipt)=>void);const entered=new Promise<void>(r=>{enter=r;});
 const pending=session.postflight(evidence(),async()=>{enter();return new Promise<BalanceReceipt>(r=>{resolve=r;});});await entered;
 assert.throws(()=>journal.recover(clock(),()=>true),/active/);assert.equal(journal.recover(clock(),()=>false),1);
 const before=allData(journal);resolve(receipt('0.999472150'));const r=await pending;
 assert.equal(r.category,'interrupted_evidence_capture');assert.equal(r.retained_reservation_microusd,8000);assert.equal(allData(journal),before);
 assert.ok(journal.records(session.id).some(r=>r.phase==='recovery'));journal.close();
});

test('persistent diagnostic replay is deterministic and performs no transport or credential retrieval',async()=>{
 const path=join(temporary(),'postflight-diagnostics.sqlite'),{journal,session}=setup(path);await session.captureBefore(async()=>receipt('1.000000000'));
 await session.postflight(evidence(),async()=>receipt('0.999472150'));const before=canonical(replayDiagnostic(journal,session.id));journal.close();
 const readOnly=new DiagnosticJournal(path,true);assert.equal(canonical(replayDiagnostic(readOnly,session.id)),before);assert.equal(replayDiagnostic(readOnly,session.id).redispatch,false);
 assert.throws(()=>readOnly.db.prepare('DELETE FROM outcomes').run());readOnly.close();
});

test('sanitised allowlist and immutable journal reject arbitrary text, account fields and corrupt schema',()=>{
 for(const detail of [{error:'Bearer synthetic-secret'},{total_balance:'99.00'},{expected_pico_usd:'secret'},{response_sha256:'not-a-hash'},{delta_bound:'sensitive-text'}])assert.throws(()=>safeDetails(detail));
 const {journal,session}=setup();assert.throws(()=>journal.record(session.id,'postflight','transport','failed','transport_failure',{raw_error:'secret'},clock()));
 assert.throws(()=>journal.finish(session.id,{accounting_check_passed:false,evidence_status:'unavailable',category:'transport_failure',failure_stage:'transport',raw_error:'secret'},clock()));
 journal.db.exec('DROP TRIGGER records_no_update');assert.throws(()=>journal.verify(),/schema corrupt/);journal.close();
});

test('all synthetic precision cases replay and are explicitly separated from actual historical balances',async()=>{
 const journal=new DiagnosticJournal(':memory:'),result=await runAccountingFixtures(journal);
 assert.equal(result.provider,'mock');assert.equal(result.actual_account_balances,false);assert.equal(result.provider_calls,0);
 assert.equal(result.results.length,accountingFixtures().cases.length);assert.ok(result.results.every((r:any)=>r.reservation_action==='retain_full'));journal.close();
});

test('continuation proposal inherits one consumed slot and liability, selects only five unchanged requests and cannot authorise resume',()=>{
 const original=frozenExperiment(),proof={r4_logical_state_sha256:EXPECTED_R4_STATE,response_sha256:RESPONSE_HASH,approval_sha256:EXPECTED_APPROVAL,
  established_root_cause:'UNKNOWN',execution_sha256:'7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0',remaining_cases:original.jobs.slice(1)};
 const p=continuationProposal(proof);assert.equal(p.jobs.length,5);assert.equal(p.maximum_parent_lifetime_attempts,6);assert.equal(p.maximum_additional_attempts,5);
 assert.equal(p.existing_uncertain_liability_microusd,8000);assert.equal(p.maximum_additional_reserved_microusd,40000);assert.equal(p.maximum_combined_campaign_reservations_microusd,48000);
 assert.equal(p.combined_known_local_charges_and_maximum_reservations_microusd,48689);assert.equal(p.original_campaign_ceiling_microusd,50000);
 assert.equal(p.activation_enabled,false);assert.equal(p.approval,null);assert.equal(p.old_approval_allows_resume,false);assert.equal(p.execution_window.from_utc,null);
 assert.ok(!p.jobs.some((j:any)=>j.case_id===original.jobs[0].case_id));
 assert.throws(()=>continuationProposal({...proof,remaining_cases:original.jobs.slice(0,5)}));assert.throws(()=>continuationProposal({...proof,r4_logical_state_sha256:'0'.repeat(64)}));
});

test('frozen executor code identity, approval profile and genuine response remain unchanged',()=>{
 const profile=executionProfile();assert.equal(profile.execution_code_sha256,'17e018cc4ef1fec31878f5f6f8bdc2af2e7cdc1c41f76bc17e243dda2d9d7668');
 assert.equal(sha256(canonical(profile)),'7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0');
 const genuine=JSON.parse(readFileSync(new URL('../fixtures/entity-r4/recorded-live-response.json',import.meta.url),'utf8'));
 assert.equal(sha256(genuine.raw_response_text),RESPONSE_HASH);assert.equal(genuine.billing.retained_reservation_microusd,8000);assert.equal(genuine.billing.state,'uncertain');
});

test('R4-R1 CLI has no activation, credential or paid-dispatch command',()=>{
 const tsx=createRequire(import.meta.url).resolve('tsx/cli'),cli=fileURLToPath(new URL('../p1/entity-r4-r1-cli.ts',import.meta.url));
 for(const args of [['run'],['activate'],['proposal','--approve-usd005']])assert.throws(()=>execFileSync(process.execPath,[tsx,cli,...args],{env:process.env,stdio:'pipe',windowsHide:true}),e=>String((e as any).stderr).includes('failed closed'));
 for(const f of ['postflight-r1.ts','postflight-journal-r1.ts','entity-r4-r1-cli.ts']){
  const text=readFileSync(new URL(`../p1/${f}`,import.meta.url),'utf8');assert.doesNotMatch(text,/secureCredential|HistoricalDeepSeek|credential\.ps1/);
 }
});
