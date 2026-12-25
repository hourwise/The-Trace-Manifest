import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { clock, input, memory } from './helpers.ts';
import { SQLiteD1 } from '../../../tests/sqlite-d1.ts';
import { DurableAIGovernance } from '../../../src/ai/durable-governance.ts';
import { LocalAIGovernance, MockProvider, requestBody } from '../model.ts';

// The existing SQLiteD1 test emulator initializes an in-memory DB from checked
// in schemas. This test has no Cloudflare binding, credentials, CLI or network.
process.chdir(fileURLToPath(new URL('../../../',import.meta.url)));
interface Harness {
  start():Promise<boolean>; settle(uncertain:boolean):Promise<void>;
  charged():number; attempts():number; close():void;
}
function local():Harness {
  const s=memory(),ai=new LocalAIGovernance(s,clock),i=input();let id='';
  return {
    start:async()=>{const r=ai.begin(i,'mock');id=r.id;return r.status==='owned';},
    settle:async uncertain=>{if(uncertain)ai.fail(id);else ai.settle(id,await new MockProvider().complete(requestBody(i),new AbortController().signal),i);},
    charged:()=>s.get('SELECT charged_microusd n FROM ai_requests').n,
    attempts:()=>s.get('SELECT attempt_count n FROM ai_requests').n,close:()=>s.close(),
  };
}
function workerEmulator():Harness {
  const d=new SQLiteD1(),ai=new DurableAIGovernance(d.asD1());let reservation='';
  const config={dailyBudgetMicrousd:50000,monthlyBudgetMicrousd:250000,taskDailyBudgetMicrousd:50000,maxRequestMicrousd:6000,dailyQuestionsPerVisitor:1};
  return {
    start:async()=>{
      const begin=await ai.begin({requestId:'contract-request',idempotencyKeyHash:'contract-idem',visitorHash:null,questionHash:null,taskType:'editorial',evidenceIds:[]});
      if(begin.status!=='owned')return false;
      await ai.validate('contract-request');
      const reserved=await ai.reserve('contract-request','editorial',6000,config);assert.ok(reserved);reservation=reserved.reservationId;
      return ai.startProvider('contract-request','deepseek','deepseek-v4-flash');
    },
    settle:async uncertain=>{
      const usage={inputTokens:uncertain?null:500,outputTokens:uncertain?null:80,cachedTokens:uncertain?null:0,actualMicrousd:uncertain?null:123,
        costBasis:uncertain?'unknown' as const:'provider_usage' as const,billingUncertain:uncertain,latencyMs:1,providerStatus:uncertain?null:200,validationStatus:uncertain?'failed':'valid'};
      if(uncertain)await ai.settleFailure('contract-request',reservation,'deepseek','deepseek-v4-flash',6000,usage,'uncertain');
      else await ai.settleSuccess('contract-request',reservation,'deepseek','deepseek-v4-flash',6000,usage,{ok:true});
    },
    charged:()=>Number((d.sqlite.prepare('SELECT CASE WHEN state=\'settled\' THEN actual_microusd ELSE reserved_microusd END n FROM ai_budget_reservations').get() as any).n),
    attempts:()=>Number((d.sqlite.prepare('SELECT attempt_count n FROM ai_requests').get() as any).n),close:()=>d.close(),
  };
}
for(const [name,factory] of [['local SQLite',local],['existing durable gateway on in-memory D1 emulator',workerEmulator]] as const) {
  test(`${name}: shared lifecycle contract reserves before attempt, idempotency prevents resending, actual usage releases remainder`,async()=>{
    const h=factory();try{assert.equal(await h.start(),true);assert.equal(h.charged(),6000);assert.equal(await h.start(),false);assert.equal(h.attempts(),1);await h.settle(false);assert.equal(h.charged(),123);assert.equal(await h.start(),false);assert.equal(h.attempts(),1);}finally{h.close();}
  });
  test(`${name}: shared lifecycle contract retains full reservation on uncertain billing`,async()=>{
    const h=factory();try{assert.equal(await h.start(),true);await h.settle(true);assert.equal(h.charged(),6000);assert.equal(await h.start(),false);assert.equal(h.attempts(),1);}finally{h.close();}
  });
}
