import {readFileSync} from 'node:fs';
import {frozenExperiment} from './entity-r4-profile.ts';
import {DiagnosedAccountingSession,replayDiagnostic} from './postflight-r1.ts';
import type {BalanceReceipt} from './postflight-r1.ts';
import {DiagnosticJournal} from './postflight-journal-r1.ts';
import {RESPONSE_HASH} from './entity-r4-r1.ts';

export function accountingFixtures():Record<string,any>{
 return JSON.parse(readFileSync(new URL('../fixtures/entity-r4-r1/accounting-cases.json',import.meta.url),'utf8'));
}
export function syntheticReceipt(balance:string,now=()=>new Date()):BalanceReceipt {
 return {status:200,date:now().toUTCString(),body:Buffer.from(JSON.stringify({is_available:true,balance_infos:[{currency:'USD',total_balance:balance}]}))};
}
export async function runAccountingFixtures(journal:DiagnosticJournal):Promise<Record<string,any>>{
 const fixture=accountingFixtures(),job=frozenExperiment().jobs[0],results=[];
 for(const c of fixture.cases){
  const session=new DiagnosedAccountingSession(journal,job.case_id,job.request_sha256),baseline=await session.captureBefore(async()=>syntheticReceipt(c.before));
  if(!baseline)throw new Error('Synthetic baseline failed');
  const outcome=await session.postflight({response_sha256:RESPONSE_HASH,received_at:new Date().toISOString(),usage:fixture.usage,tariff_mode:'r4-sunday-off-peak'},async()=>syntheticReceipt(c.after));
  if(outcome.category!==c.category||outcome.accounting_check_passed!==c.passed)throw new Error('Synthetic diagnostic fixture mismatch');
  const replay=replayDiagnostic(journal,session.id);
  results.push({fixture_id:c.id,operation_id:session.id,provider:'mock',category:outcome.category,accounting_check_passed:outcome.accounting_check_passed,
   reservation_action:outcome.reservation_action,replay_category:replay.category});
 }
 return {fixture_schema:fixture.fixture_schema,actual_account_balances:false,provider:'mock',provider_calls:0,credential_access:false,results};
}
