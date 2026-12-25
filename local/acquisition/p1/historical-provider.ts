import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {win32} from 'node:path';
import {Storage} from './storage.ts';
import {canonical} from '../core.ts';
import {MODEL,ProviderHTTPError} from '../model.ts';
import type {ModelRequest} from '../model.ts';
import type {HistoricalProvider} from './campaign.ts';
export function credentialChildEnvironment(environment:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv {
  const systemRoot=Object.entries(environment).find(([key])=>key.toLowerCase()==='systemroot')?.[1];
  if(!systemRoot||!/^\w:[\\/]/.test(systemRoot)||!/[A-Za-z]/.test(systemRoot[0]))throw new Error('Native Windows PowerShell runtime unavailable');
  // The desktop may prepend bundled PowerShell 7 modules. Windows PowerShell
  // 5.1 must load its own security module for Get-Acl/DPAPI conversion. Scope
  // this to the private child; never change global policy or the parent env.
  const child:NodeJS.ProcessEnv=Object.fromEntries(Object.entries(environment).filter(([key])=>key.toLowerCase()!=='psmodulepath'));
  child.PSModulePath=win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','Modules');return child;
}
export function secureCredential(storage:Storage):()=>Promise<string> {
  return async()=>{
    // Plaintext travels only over this private child pipe and is never logged,
    // exported as an environment variable or persisted. Provisioning is manual.
    const file=storage.path('state/deepseek.dpapi');
    let value:string;
    try{value=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('./credential.ps1',import.meta.url)),'-Action','Read','-Path',file,'-InternalPipe'],{encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,env:credentialChildEnvironment()}).trim();}
    catch{throw new Error('Local DPAPI credential unavailable; use the operator provisioning command');}
    if(!value||value.length>512)throw new Error('Local credential unavailable');return value;
  };
}
export class HistoricalDeepSeek implements HistoricalProvider {
  readonly kind='live' as const;private key:string|null=null;private before=0;
  constructor(private credential:()=>Promise<string>,private fetcher=globalThis.fetch,private now:()=>Date=()=>new Date()){}
  private async json(path:string,method='GET',body?:unknown,signal?:AbortSignal):Promise<{data:any;date:string|null}> {
    if(!this.key)throw new Error('Approved preflight required');
    if(!['/models','/user/balance','/v1/chat/completions'].includes(path))throw new Error('Provider route blocked');
    const timeout=AbortSignal.timeout(25000);
    const r=await this.fetcher('https://api.deepseek.com'+path,{method,headers:{Authorization:`Bearer ${this.key}`,'Content-Type':'application/json'},redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout,...(body?{body:canonical(body)}:{})});
    if(!r.ok){await r.body?.cancel();throw new ProviderHTTPError(r.status);}
    const chunks:Uint8Array[]=[];let n=0;const reader=r.body?.getReader();
    try{if(reader)while(true){const part=await reader.read();if(part.done)break;n+=part.value.length;if(n>65536)throw new Error('Provider response cap');chunks.push(part.value);}}
    finally{await reader?.cancel().catch(()=>{});reader?.releaseLock();}
    return {data:JSON.parse(Buffer.concat(chunks).toString('utf8')),date:r.headers.get('date')};
  }
  private balance(data:any):number {
    const balance=Number(data.balance_infos?.find((b:any)=>b.currency==='USD')?.total_balance);
    if(!data.is_available||!Number.isFinite(balance)||balance<0)throw new Error('Usable USD account balance unavailable');return balance;
  }
  async preflight():Promise<void> {
    this.key=await this.credential();
    const models=await this.json('/models');
    const providerTime=Date.parse(models.date??'');
    if(!models.data.data?.some((m:any)=>m.id===MODEL)||!Number.isFinite(providerTime)||Math.abs(providerTime-this.now().getTime())>60000)throw new Error('Provider model or clock preflight failed');
    this.before=this.balance((await this.json('/user/balance')).data);
  }
  async inspectReadOnly():Promise<{model:string;available:boolean;balance_usd:number;checked_at:string;http_requests:2;inference_requests:0}> {
    // Separate from activation: this method permits only the two GET checks.
    // Always discard the in-memory key before returning to the caller.
    try{await this.preflight();return {model:MODEL,available:true,balance_usd:this.before,checked_at:this.now().toISOString(),http_requests:2,inference_requests:0};}
    finally{this.key=null;}
  }
  async complete(body:ModelRequest,signal:AbortSignal):Promise<unknown> {
    if(!this.key)throw new Error('Approved preflight required');
    if(body.model!==MODEL||body.thinking?.type!=='disabled'||body.max_tokens!==2000||body.stream!==false||body.response_format?.type!=='json_object'||Object.keys(body).sort().join(',')!=='max_tokens,messages,model,response_format,stream,thinking')throw new Error('Paid provider request guard');
    if(this.before<0.018)throw new Error('Insufficient balance for the maximum three-request reservation');
    return (await this.json('/v1/chat/completions','POST',body,signal)).data;
  }
  async postflight(localChargeMicrousd:number):Promise<void> {
    const after=this.balance((await this.json('/user/balance')).data),local=localChargeMicrousd/1e6;
    // Existing Worker may share the account. This is anomaly detection, not
    // an account-wide prevention guarantee or proof of exclusive local spend.
    if(this.before-after-local>0.50+Math.max(0.05,local*0.2))throw new Error('Shared-account balance mismatch; owner reconciliation required');
    this.key=null;
  }
}
