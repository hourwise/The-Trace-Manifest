import { TRACE_CONSTITUTION, TRACE_POLICY_VERSION } from '../../src/ai/task-policy.ts';
import { validateModelAssignment } from '../../src/ai/model-router.ts';
import type { TraceAIConfig, TraceModelId } from '../../src/ai/provider.ts';
import type { ValidationResult } from '../../src/ai/schemas.ts';
import { canonical, digest, integer, object, PROMPT_VERSION, revision, sha256, source, text, verifySpan, VERSION } from './core.ts';
import type { Source } from './core.ts';
import { LABELS } from './extract.ts';
import type { Bullet, Label } from './extract.ts';
import { Store } from './store.ts';

export const MODEL = 'deepseek-flash';
export const LIVE_COST_TRIAL_ENABLED = false;
export const POLICY = Object.freeze({dailyMicrousd: 50_000, p0LifetimeMicrousd: 250_000,isoWeekMicrousd:2_750_000,
  requestMicrousd: 6_000, taskDailyCalls:30, inputTokens: 12_000, outputTokens: 2_000, timeoutMs: 25_000,
  verifiedAt: '2026-10-25T00:00:00Z', version: 'deepseek-20261025-p0-lifetime-r3'});
export const MAP_RELEASE_SCHEMA = Object.freeze({type: 'object', additionalProperties: false,
  required: ['label','span','entities'], properties: {
    label: {enum: LABELS}, span: {type:'object', additionalProperties:false,
      required:['start','end','quote'], properties:{start:{type:'integer'},end:{type:'integer'},quote:{type:'string'}}},
    entities: {type:'array', maxItems:10, items:{type:'string'}}}});
export interface Mapping {label: Label; span: Bullet; entities: string[]}
export interface MapInput {source: Source; source_revision: string; source_hash: string; body: string; bullet: Bullet; aliases: string[]}
export interface ModelRequest {model: string; thinking: {type: 'disabled'}; messages: {role: 'system'|'user'; content: string}[];
  max_tokens: number; response_format: {type:'json_object'}; stream: false}
export interface ProviderReply {model: string; choices: {message: {content: string; reasoning_content?: string; tool_calls?: unknown[]}; finish_reason: string}[];
  usage: {prompt_tokens: number; completion_tokens: number; prompt_cache_hit_tokens?: number; completion_tokens_details?: {reasoning_tokens?: number}}}
export interface MappingProvider { readonly kind: 'mock' | 'live'; complete(body: ModelRequest, signal: AbortSignal): Promise<unknown> }

export function inWindow(now: Date): boolean {
  const ms = now.getTime(); if (!Number.isFinite(ms)) return false;
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const close = new Date(now); close.setUTCHours(0,45,0,0);
  if (minutes >= 22 * 60) close.setUTCDate(close.getUTCDate() + 1);
  if (!(minutes >= 22 * 60 || minutes < 45)) return false;
  return ms + POLICY.timeoutMs + 60_000 < close.getTime();
}
export function validateMapping(value: unknown, input: MapInput): ValidationResult {
  try {
    const v = object(value);
    if (Object.keys(v).sort().join(',') !== 'entities,label,span' || !LABELS.includes(v.label)) throw new Error('Invalid mapping schema');
    const span = object(v.span);
    if (Object.keys(span).sort().join(',') !== 'end,quote,start') throw new Error('Invalid span schema');
    verifySpan(input.body, span as Bullet);
    if (canonical(span) !== canonical(input.bullet)) throw new Error('Mapping must quote the entire supplied bullet');
    if (!Array.isArray(v.entities) || v.entities.length > 10 || v.entities.some(e => typeof e !== 'string' || !input.aliases.includes(e) || !span.quote.includes(e))) throw new Error('Entity must be an exact source span and supplied alias');
    return {valid: true, errors: []};
  } catch { return {valid: false, errors: ['Mapping schema or exact source span invalid']}; }
}
export function requestBody(input: MapInput): ModelRequest {
  source(input.source); revision(input.source_revision);digest(input.source_hash);verifySpan(input.body, input.bullet);
  if (input.body.length > 262144 || input.aliases.length > 10 || input.aliases.some(a => typeof a !== 'string' || a.length > 100)) throw new Error('Mapping input cap exceeded');
  // Existing guard is pure but TraceModelId predates the P0 alias. This narrow
  // local bridge exercises its deprecated-alias/allow-list rules without
  // changing Worker config or claiming this task is an admitted-evidence task.
  const config = {modelAllowlist: [MODEL], publicModel: MODEL, editorialModel: MODEL} as unknown as TraceAIConfig;
  if (!validateModelAssignment(MODEL as TraceModelId, 'internal', config).valid) throw new Error('Model assignment rejected');
  const system = `${TRACE_CONSTITUTION.slice(1).join('\n')}\nMap only the supplied public release bullet to this JSON schema. Labels are suggestions for review. Do not fetch, call tools, or set governance state. Return JSON only.\n${canonical(MAP_RELEASE_SCHEMA)}`;
  const user = canonical({task:'map_release_change', bullet:input.bullet, aliases:input.aliases});
  const result: ModelRequest = {model:MODEL, thinking:{type:'disabled'}, max_tokens: POLICY.outputTokens,
    messages:[{role:'system',content:system},{role:'user',content:user}], response_format:{type:'json_object'}, stream:false};
  // UTF-8 bytes are a conservative upper token bound for the bounded text;
  // include fixed overhead for the chat envelope, rather than char/4 estimates.
  if (Buffer.byteLength(canonical(result)) + 256 > POLICY.inputTokens) throw new Error('Input token reservation cap exceeded');
  return result;
}
function assertRequest(r: ModelRequest): void {
  if (r.model !== MODEL || r.thinking?.type !== 'disabled' || r.max_tokens !== POLICY.outputTokens || r.stream !== false || Object.keys(r).sort().join(',') !== 'max_tokens,messages,model,response_format,stream,thinking') throw new Error('Thinking/model/tools request guard');
}
export class ProviderHTTPError extends Error {
  constructor(readonly status:number){super(`DeepSeek HTTP ${status}`);}
}
export class DeepSeekClient implements MappingProvider {
  readonly kind = 'live' as const;
  // Preparation only. Enabling requires a separately approved live trial and
  // price/model/clock/balance preflight; no env key is read by this prototype.
  constructor(private credential: () => Promise<string>, private fetcher = globalThis.fetch) {}
  async complete(body: ModelRequest, signal: AbortSignal): Promise<unknown> {
    assertRequest(body);
    if (!LIVE_COST_TRIAL_ENABLED) throw new Error('STOP-BURN: live inference trial has not been approved');
    const response = await this.fetcher('https://api.deepseek.com/v1/chat/completions', {
      method:'POST', headers:{Authorization:`Bearer ${await this.credential()}`, 'Content-Type':'application/json'},
      body:canonical(body), redirect:'error', signal});
    if (!response.ok) { await response.body?.cancel(); throw new ProviderHTTPError(response.status); }
    const reader = response.body!.getReader(); const chunks: Uint8Array[] = []; let n = 0;
    try { while (true) { const x = await reader.read(); if(x.done) break; n += x.value.length; if(n > 65536) throw new Error('Provider response cap'); chunks.push(x.value); } }
    finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
}
export class MockProvider implements MappingProvider {
  readonly kind = 'mock' as const; calls = 0;
  constructor(private label: Label = 'adds_support') {}
  async complete(body: ModelRequest, signal: AbortSignal): Promise<ProviderReply> {
    assertRequest(body); signal.throwIfAborted(); this.calls++;
    const input = JSON.parse(body.messages[1].content);
    return {model:MODEL, choices:[{finish_reason:'stop',message:{content:canonical({label:this.label,span:input.bullet,entities:[]})}}],
      usage:{prompt_tokens:500,completion_tokens:80,prompt_cache_hit_tokens:0}};
  }
}
export class LocalAIGovernance {
  constructor(private store: Store, private now: () => Date = () => new Date()) {}
  /** begin→reserve→startProvider is one atomic transaction; no free reservation gap. */
  begin(input: MapInput, providerKind: 'mock'|'live'): {id: string; status: string; result?: Mapping} {
    const body = requestBody(input), now = this.now();
    const id = modelRequestKey(input,providerKind);
    return this.store.transaction(() => {
      const existing = this.store.get('SELECT * FROM ai_requests WHERE request_id=?', id);
      if (existing) {
        if(existing.state==='completed') {
          try {
            if(!existing.response_json || sha256(existing.response_json)!==existing.response_hash)throw new Error('Stored response hash');
            const response=JSON.parse(existing.response_json),result=JSON.parse(response.choices[0].message.content);
            if(!validateMapping(result,input).valid || canonical(result)!==existing.result_json)throw new Error('Stored response validation');
            return {id,status:'completed',result:result as Mapping};
          } catch {this.store.set('ai_circuit','stored_response_invalid');return {id,status:'stored_response_invalid'};}
        }
        return {id,status:existing.state};
      }
      const reason = !inWindow(now) ? 'outside_utc_window' : this.store.setting('ai_circuit');
      if (reason) return this.defer(id, input, now, reason);
      const age = now.getTime() - Date.parse(POLICY.verifiedAt);
      if (age < 0 || age > 30 * 86400000) return this.defer(id,input,now,'price_table_stale');
      if (providerKind === 'live' && !LIVE_COST_TRIAL_ENABLED) return this.defer(id,input,now,'live_trial_disabled');
      const day = now.toISOString().slice(0,10);
      const week=utcWeekStart(now);
      const lastStart=this.store.get('SELECT max(started_ms) AS n FROM ai_requests').n;
      if(lastStart!==null && now.getTime()<lastStart)return this.defer(id,input,now,'clock_moved_backwards');
      if(this.store.get('SELECT count(*) AS n FROM ai_requests WHERE day=? AND attempt_count=1',day).n>=POLICY.taskDailyCalls)return this.defer(id,input,now,'task_daily_call_cap');
      const lifetime=this.store.get('SELECT coalesce(sum(charged_microusd),0) AS n FROM ai_requests').n;
      if(lifetime+POLICY.requestMicrousd>POLICY.p0LifetimeMicrousd)return this.defer(id,input,now,'p0_lifetime_budget_exhausted');
      const daily = this.store.get('SELECT coalesce(sum(charged_microusd),0) AS n FROM ai_requests WHERE day=?',day).n;
      const weekly = this.store.get('SELECT coalesce(sum(charged_microusd),0) AS n FROM ai_requests WHERE week=?',week).n;
      if (daily + POLICY.requestMicrousd > POLICY.dailyMicrousd || weekly + POLICY.requestMicrousd > POLICY.isoWeekMicrousd) return this.defer(id,input,now,'budget_exhausted');
      if (this.store.get("SELECT request_id FROM ai_requests WHERE state='model_in_progress'")) return this.defer(id,input,now,'one_request_in_flight');
      this.store.run(`INSERT INTO ai_requests(request_id,task_type,input_hash,state,day,week,started_ms,attempt_count,reserved_microusd,charged_microusd,prompt_version) VALUES(?,'map_release_change',?,'model_in_progress',?,?,?,1,?,?,?)`, id,sha256(canonical(input)),day,week,now.getTime(),POLICY.requestMicrousd,POLICY.requestMicrousd,PROMPT_VERSION);
      return {id,status:'owned'};
    });
  }
  private defer(id: string, input: MapInput, now: Date, reason: string): {id: string; status: string} {
    this.store.run(`INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?) ON CONFLICT(identity) DO UPDATE SET state=excluded.state,error=excluded.error`, id, `${input.source.kind}:${input.source.repo}`,sha256(canonical(input)),VERSION,'model_pending',null,reason);
    return {id,status:reason};
  }
  settle(id: string, reply: unknown, input: MapInput): Mapping | null {
    let usage: Record<string,any> | null = null, result: Mapping | null = null, error: string | null = null, circuit: string | null = null;
    let charge: number = POLICY.requestMicrousd, uncertain = 1,responseJSON:string|null=null;
    try {
      responseJSON=canonical(reply);if(Buffer.byteLength(responseJSON)>65536){responseJSON=null;throw new Error('Provider response cap');}
      const r = object(reply); usage = object(r.usage);
      const tokens = integer(usage.prompt_tokens, POLICY.inputTokens), output = integer(usage.completion_tokens, POLICY.outputTokens);
      const hit = integer(usage.prompt_cache_hit_tokens ?? 0,tokens);
      // All model starts are in the conservative off-peak window. Prices are
      // pinned USD per million; arithmetic here is integer micro-USD rounded up.
      charge = Math.ceil((tokens-hit)*0.15 + hit*0.003 + output*0.60);
      uncertain = 0;
      if (r.model !== MODEL || !Array.isArray(r.choices) || r.choices.length !== 1) throw new Error('provider_shape');
      const choice = object(r.choices[0]), message = object(choice.message);
      if (Object.hasOwn(message,'reasoning_content') || (usage.completion_tokens_details?.reasoning_tokens ?? 0) !== 0) { circuit='thinking_mode'; throw new Error('thinking_mode'); }
      if (message.tool_calls || message.function_call || choice.finish_reason !== 'stop') throw new Error('tools_or_truncation');
      let parsed:unknown;
      try{parsed=JSON.parse(text(message.content,32768));}catch{uncertain=1;throw new Error('unparseable_response');}
      if (!validateMapping(parsed,input).valid) throw new Error('span_or_schema');
      result = parsed as Mapping;
    } catch { error = circuit ?? 'invalid_model_output'; }
    this.store.transaction(() => {
      const row = this.store.get("SELECT * FROM ai_requests WHERE request_id=? AND state='model_in_progress'",id);
      if (!row) throw new Error('Invalid settlement transition');
      if (uncertain) { charge = row.reserved_microusd; circuit = 'uncertain_billing'; }
      if (charge > row.reserved_microusd) { charge = Math.max(charge,row.reserved_microusd); circuit='usage_exceeds_reservation'; result=null; }
      this.store.run(`UPDATE ai_requests SET state=?, charged_microusd=?,billing_uncertain=?,result_json=?,usage_json=?,error=?,response_json=?,response_hash=? WHERE request_id=?`, result ? 'completed' : uncertain ? 'uncertain' : 'failed', charge,uncertain,result ? canonical(result) : null,usage ? canonical(usage) : null,error,responseJSON,responseJSON?sha256(responseJSON):null,id);
      if (circuit) this.store.set('ai_circuit',circuit);
      this.store.run(`UPDATE checkpoints SET state=?,error=? WHERE identity=?`,result ? 'model_done' : 'deferred', error,id);
    });
    return result;
  }
  fail(id: string, status?:number): void {
    this.store.transaction(() => {
      if(status!==undefined && [400,401,402,429].includes(status)) {
        this.store.run(`UPDATE ai_requests SET state='failed',charged_microusd=0,billing_uncertain=0,error=? WHERE request_id=? AND state='model_in_progress'`,`provider_http_${status}`,id);
        this.store.set('ai_circuit',status===402?'balance_unavailable':`provider_http_${status}`);return;
      }
      this.store.run(`UPDATE ai_requests SET state='uncertain',billing_uncertain=1,error='provider_failure_or_timeout' WHERE request_id=? AND state='model_in_progress'`,id);
      this.store.set('ai_circuit','uncertain_billing');
    });
  }
  async map(input: MapInput, provider: MappingProvider): Promise<Mapping | null> {
    let begin:ReturnType<LocalAIGovernance['begin']>;
    try { requestBody(input); }
    catch {
      this.store.run(`INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?,?,?,?)`,sha256(canonical(input)),`${input.source.kind}:${input.source.repo}`,sha256(canonical(input)),VERSION,'deferred',null,'model_input_invalid_or_oversized');
      return null;
    }
    begin = this.begin(input,provider.kind);
    if (begin.result) return begin.result;
    if (begin.status !== 'owned') return null;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    try {
      // Promise.race enforces timeout even if a mock/provider ignores the signal.
      const deadline = new Promise<never>((_,reject) => { timeout = setTimeout(() => {controller.abort();reject(new Error('provider_timeout'));}, POLICY.timeoutMs); });
      const reply = await Promise.race([provider.complete(requestBody(input),controller.signal), deadline]);
      return this.settle(begin.id,reply,input);
    } catch(e) { this.fail(begin.id,e instanceof ProviderHTTPError?e.status:undefined); return null; }
    finally { clearTimeout(timeout!); }
  }
}
export function utcWeekStart(date:Date):string {
  const monday=new Date(date);monday.setUTCHours(0,0,0,0);monday.setUTCDate(monday.getUTCDate()-(monday.getUTCDay()+6)%7);return monday.toISOString().slice(0,10);
}
export function modelRequestKey(input:MapInput,providerKind:'mock'|'live'):string {
  return sha256(canonical({input,task:'map_release_change',prompt_version:PROMPT_VERSION,model:MODEL,providerKind,policy:POLICY.version,body:requestBody(input)}));
}
export function usageReceipt(store: Store): unknown {
  return {policy_version:TRACE_POLICY_VERSION, local_policy:POLICY.version, model:MODEL, live_trial_enabled:LIVE_COST_TRIAL_ENABLED,
    simulated_costs_only:true,p0_lifetime_cap_microusd:POLICY.p0LifetimeMicrousd,utc_daily_cap_microusd:POLICY.dailyMicrousd,utc_iso_week_allocation_microusd:POLICY.isoWeekMicrousd,
    requests:store.all('SELECT request_id,task_type,state,day,week,prompt_version,response_hash,attempt_count,reserved_microusd,charged_microusd,billing_uncertain,usage_json FROM ai_requests ORDER BY request_id').map(r => ({...r,usage_json:r.usage_json ? JSON.parse(r.usage_json) : null})),
    circuit:store.setting('ai_circuit') ?? null};
}
