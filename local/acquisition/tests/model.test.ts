import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, input, memory, temporary } from './helpers.ts';
import { join } from 'node:path';
import { Store } from '../store.ts';
import { canonical } from '../core.ts';
import { DeepSeekClient, inWindow, LocalAIGovernance, MockProvider, MODEL, POLICY, ProviderHTTPError, requestBody, utcWeekStart, validateMapping } from '../model.ts';
import type { MappingProvider, ModelRequest, ProviderReply } from '../model.ts';

const reply=async(i= input()):Promise<ProviderReply>=>new MockProvider().complete(requestBody(i),new AbortController().signal);

test('UTC window wraps midnight, ignores local timezone, and enforces timeout plus 60 second margin',()=>{
  for(const date of ['2026-10-25T22:00:00Z','2026-10-25T23:59:59Z','2026-10-26T00:00:00Z','2026-10-26T00:43:34Z'])assert.equal(inWindow(new Date(date)),true,date);
  for(const date of ['2026-10-25T21:59:59Z','2026-10-26T00:43:35Z','2026-10-26T00:45:00Z','2026-10-26T01:00:00Z','2026-10-26T06:30:00Z','2026-10-25T12:00:00Z','invalid'])assert.equal(inWindow(new Date(date)),false,date);
});
test('exact span, enum, unknown fields, supplied aliases and governance injection are validated',()=>{
  const i=input('CPU gains a new capability'), valid={label:'adds_support',span:i.bullet,entities:['CPU']};
  assert.equal(validateMapping(valid,i).valid,true);
  for(const v of [{...valid,span:{...i.bullet,quote:'CPU has a new capability'}},{...valid,label:'supported'},{...valid,entities:['NVIDIA']},{...valid,admission_state:'admitted'},{...valid,span:{...i.bullet,start:-1}},{...valid,entities:['gains']}])assert.equal(validateMapping(v,i).valid,false);
});
test('provider shape fixes model, thinking disabled, bounded tokens, no tools and no fallback',()=>{
  const r=requestBody(input());assert.equal(r.model,MODEL);assert.deepEqual(r.thinking,{type:'disabled'});assert.equal(r.max_tokens,2000);
  assert.equal(Object.hasOwn(r,'tools'),false);assert.equal(Object.hasOwn(r,'tool_choice'),false);
});
test('no credential retrieval or network call can occur while live trial is disabled',async()=>{
  let credentials=0,calls=0;
  const client=new DeepSeekClient(async()=>{credentials++;return 'DO-NOT-READ';},async()=>{calls++;throw new Error('network disabled');});
  await assert.rejects(()=>client.complete(requestBody(input()),new AbortController().signal),/STOP-BURN/);assert.equal(credentials,0);assert.equal(calls,0);
});
test('thinking request guard also rejects tools, aliases and higher output caps',async()=>{
  for(const change of [{thinking:{type:'enabled'}},{model:'deepseek-chat'},{tools:[]},{max_tokens:5000}]){
    const r={...requestBody(input()),...change} as ModelRequest;
    await assert.rejects(()=>new MockProvider().complete(r,new AbortController().signal),/guard/);
  }
});
test('durable reservation is recorded before the sole provider attempt and actual usage settles it',async()=>{
  const s=memory(),i=input(),ai=new LocalAIGovernance(s,clock);let calls=0;
  const provider:MappingProvider={kind:'mock',complete:async body=>{
    calls++;const row=s.get('SELECT * FROM ai_requests');assert.equal(row.state,'model_in_progress');assert.equal(row.attempt_count,1);assert.equal(row.charged_microusd,6000);
    return new MockProvider().complete(body,new AbortController().signal);
  }};
  assert.ok(await ai.map(i,provider));assert.ok(await ai.map(i,provider));assert.equal(calls,1);
  const row=s.get('SELECT * FROM ai_requests');assert.equal(row.state,'completed');assert.equal(row.charged_microusd,123);assert.equal(row.billing_uncertain,0);s.close();
});
test('unparseable JSON conservatively retains the full reservation and is never regenerated',async()=>{
  const s=memory(),ai=new LocalAIGovernance(s,clock),i=input();let calls=0;
  const provider:MappingProvider={kind:'mock',complete:async()=>{calls++;const r=await reply(i);r.choices[0].message.content='{broken';return r;}};
  assert.equal(await ai.map(i,provider),null);assert.equal(await ai.map(i,provider),null);assert.equal(calls,1);
  const row=s.get('SELECT * FROM ai_requests');assert.equal(row.state,'uncertain');assert.equal(row.charged_microusd,6000);s.close();
});
test('paraphrased spans and invented model fields are dropped',async()=>{
  const s=memory(),ai=new LocalAIGovernance(s,clock),i=input();
  const r=await reply(i);r.choices[0].message.content=canonical({label:'adds_support',span:{...i.bullet,quote:'A new interesting capability'},entities:[]});
  assert.equal(await ai.map(i,{kind:'mock',complete:async()=>r}),null);assert.equal(s.get('SELECT state FROM ai_requests').state,'failed');s.close();
});
test('thinking content and nonzero reasoning tokens settle usage then open durable circuit',async()=>{
  for(const mode of ['content','tokens']){
    const s=memory(),ai=new LocalAIGovernance(s,clock),i=input(),r=await reply(i);
    if(mode==='content')r.choices[0].message.reasoning_content='hidden';else r.usage.completion_tokens_details={reasoning_tokens:1};
    assert.equal(await ai.map(i,{kind:'mock',complete:async()=>r}),null);assert.equal(s.setting('ai_circuit'),'thinking_mode');
    const mock=new MockProvider();assert.equal(await ai.map(input('Another bullet'),mock),null);assert.equal(mock.calls,0);
    assert.equal(s.get('SELECT charged_microusd FROM ai_requests').charged_microusd,123);s.close();
  }
});
test('uncertain billing conservatively charges full reservation and never retries or falls back',async()=>{
  const s=memory(),ai=new LocalAIGovernance(s,clock),i=input();let calls=0;
  const provider:MappingProvider={kind:'mock',complete:async()=>{calls++;throw new Error('Provider failed after possibly billing');}};
  await ai.map(i,provider);await ai.map(i,provider);await ai.map(input('another'),provider);
  assert.equal(calls,1);const row=s.get('SELECT * FROM ai_requests');assert.equal(row.charged_microusd,6000);assert.equal(row.billing_uncertain,1);assert.equal(s.setting('ai_circuit'),'uncertain_billing');s.close();
});
test('a provider ignoring cancellation still times out once and conservatively charges the reservation',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const s=memory(),ai=new LocalAIGovernance(s,clock);let calls=0;
  const pending=ai.map(input(),{kind:'mock',complete:async()=>{calls++;return new Promise(()=>{});}});
  t.mock.timers.tick(POLICY.timeoutMs);assert.equal(await pending,null);assert.equal(calls,1);
  assert.equal(s.get('SELECT charged_microusd FROM ai_requests').charged_microusd,6000);assert.equal(s.setting('ai_circuit'),'uncertain_billing');s.close();
});
test('known pre-generation 400/401/402/429 settle at zero; 5xx remain billing-uncertain, with no retry',async()=>{
  for(const status of [400,401,402,429,500,503]) {
    const s=memory(),ai=new LocalAIGovernance(s,clock);let calls=0;
    await ai.map(input(),{kind:'mock',complete:async()=>{calls++;throw new ProviderHTTPError(status);}});
    const row=s.get('SELECT * FROM ai_requests');assert.equal(calls,1);assert.equal(row.charged_microusd,status<500?0:6000);assert.equal(row.billing_uncertain,status<500?0:1);assert.ok(s.setting('ai_circuit'));s.close();
  }
});
test('invalid/missing or excessive provider usage retains reservation and trips circuit',async()=>{
  for(const usage of [undefined,{prompt_tokens:NaN,completion_tokens:1},{prompt_tokens:12001,completion_tokens:1},{prompt_tokens:1,completion_tokens:2001},{prompt_tokens:500,completion_tokens:1,prompt_cache_hit_tokens:501}]){
    const s=memory(),ai=new LocalAIGovernance(s,clock),r=await reply();(r as any).usage=usage;
    assert.equal(await ai.map(input(),{kind:'mock',complete:async()=>r}),null);
    assert.equal(s.get('SELECT charged_microusd FROM ai_requests').charged_microusd,6000);assert.equal(s.setting('ai_circuit'),'uncertain_billing');s.close();
  }
});
test('daily $0.05 and P0 lifetime $0.25 caps include reservations and persist through later weeks',async()=>{
  const s=memory();let day=25;
  const ai=new LocalAIGovernance(s,()=>new Date(`2026-10-${day}T22:00:00Z`));
  let starts=0;
  for(day=25;day<=30;day++)for(let n=0;n<20;n++){
    const i=input(`bullet day ${day} n ${n}`),begin=ai.begin(i,'mock');
    if(begin.status==='owned') {starts++;const r=await reply(i);r.usage={prompt_tokens:12000,completion_tokens:2000};ai.settle(begin.id,r,i);}
    else assert.ok(['budget_exhausted','p0_lifetime_budget_exhausted'].includes(begin.status));
    const daily=s.get('SELECT coalesce(sum(charged_microusd),0) n FROM ai_requests WHERE day=?',`2026-10-${day}`).n;
    assert.ok(daily<=50000);assert.ok(s.get('SELECT coalesce(sum(charged_microusd),0) n FROM ai_requests').n<=250000);
  }
  assert.ok(starts>30);assert.equal(s.get('SELECT sum(charged_microusd) n FROM ai_requests').n,246000);
  assert.equal(new LocalAIGovernance(s,()=>new Date('2026-11-02T22:00:00Z')).begin(input('new week'),'mock').status,'p0_lifetime_budget_exhausted');s.close();
});
test('UTC ISO weeks start Monday and never release outstanding reservations at rollover',()=>{
  assert.equal(utcWeekStart(new Date('2026-10-25T23:59:00Z')),'2026-10-19');assert.equal(utcWeekStart(new Date('2026-10-26T00:00:00Z')),'2026-10-26');
  const s=memory();assert.equal(new LocalAIGovernance(s,clock).begin(input(),'mock').status,'owned');
  assert.equal(new LocalAIGovernance(s,()=>new Date('2026-10-26T00:00:00Z')).begin(input('next week'),'mock').status,'one_request_in_flight');
  const row=s.get('SELECT * FROM ai_requests');assert.equal(row.week,'2026-10-19');assert.equal(row.charged_microusd,6000);s.close();
});
test('stored model response replay revalidates schema and spans without making another request',async()=>{
  const s=memory(),ai=new LocalAIGovernance(s,clock),i=input(),provider=new MockProvider();
  const a=await ai.map(i,provider),b=await ai.map(i,provider);assert.equal(canonical(a),canonical(b));assert.equal(provider.calls,1);
  const row=s.get('SELECT * FROM ai_requests');assert.ok(row.response_hash);assert.ok(row.response_json);assert.ok(row.prompt_version);
  s.run('UPDATE ai_requests SET response_json=? WHERE request_id=?','{}',row.request_id);
  assert.equal(await ai.map(i,provider),null);assert.equal(provider.calls,1);assert.equal(s.setting('ai_circuit'),'stored_response_invalid');s.close();
});
test('per-task daily call ceiling halts very cheap requests',async()=>{
  const s=memory(),ai=new LocalAIGovernance(s,clock);
  for(let n=0;n<30;n++){const i=input(`bullet ${n}`),r=await reply(i);r.usage={prompt_tokens:1,completion_tokens:1};assert.ok(await ai.map(i,{kind:'mock',complete:async()=>r}));}
  assert.equal(ai.begin(input('extra'),'mock').status,'task_daily_call_cap');s.close();
});
test('window and stale price guards defer without charging and can resume when a window opens',async()=>{
  const s=memory(),i=input();let date=new Date('2026-10-25T21:59:00Z');const ai=new LocalAIGovernance(s,()=>date),p=new MockProvider();
  assert.equal(await ai.map(i,p),null);assert.equal(p.calls,0);assert.equal(s.get('SELECT count(*) n FROM ai_requests').n,0);
  date=clock();assert.ok(await ai.map(i,p));assert.equal(p.calls,1);
  date=new Date('2026-11-25T22:00:00Z');assert.equal(ai.begin(input('stale price'),'mock').status,'price_table_stale');s.close();
});
test('interrupted-run recovery survives database reopen, charges full reservation and resumes no duplicate request',async()=>{
  const path=join(temporary(),'catalogue.sqlite'),i=input();let s=new Store(path);
  const begin=new LocalAIGovernance(s,clock).begin(i,'mock');assert.equal(begin.status,'owned');s.close();
  s=new Store(path);assert.equal(s.recoverAI(),1);assert.equal(s.recoverAI(),0);
  const p=new MockProvider();assert.equal(await new LocalAIGovernance(s,clock).map(i,p),null);assert.equal(p.calls,0);
  const row=s.get('SELECT * FROM ai_requests');assert.equal(row.state,'uncertain');assert.equal(row.charged_microusd,6000);assert.equal(row.attempt_count,1);assert.equal(row.billing_uncertain,1);s.close();
});
test('a second connection cannot reserve concurrently with an in-flight provider request',()=>{
  const path=join(temporary(),'catalogue.sqlite'),a=new Store(path),b=new Store(path);
  const one=new LocalAIGovernance(a,clock).begin(input(),'mock');assert.equal(one.status,'owned');
  const two=new LocalAIGovernance(b,clock).begin(input('different'),'mock');assert.equal(two.status,'one_request_in_flight');
  assert.equal(b.get('SELECT count(*) n FROM ai_requests').n,1);a.close();b.close();
});
