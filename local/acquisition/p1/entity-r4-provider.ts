import {canonical,sha256} from '../core.ts';
import {R4Ledger} from './entity-r4-ledger.ts';
import {timeGate} from './entity-r4-profile.ts';

export interface R4Provider {
 kind:'live'|'mock';
 preflight(reservationMicrousd:number,signal:AbortSignal):Promise<unknown>;
 complete(requestJson:string,signal:AbortSignal):Promise<string>;
 postflight(expectedUsd:number|null,signal:AbortSignal):Promise<unknown>;
 dispose():void;
}
export class R4HTTPError extends Error {constructor(readonly status:number){super('Provider HTTP failure');}}
export function auditedR4Fetch(ledger:R4Ledger,token:string,caseId:string,fetcher=globalThis.fetch,now=()=>new Date()):typeof fetch {
 return async(input,init)=>{
  ledger.verify();const {profile}=ledger.frozen(),approved=ledger.approvedAt(),lease=ledger.get('SELECT * FROM lease');
  const url=new URL(String(input)),method=init?.method??'GET';
  if(!approved||timeGate(profile,now(),approved)||lease?.token!==token||url.origin!=='https://api.deepseek.com'||url.username||url.password||url.port||url.search||url.hash||init?.redirect!=='error')throw new Error('R4 approved provider route/window/lease guard');
  if(method==='POST'){
   if(url.pathname!=='/v1/chat/completions'||typeof init?.body!=='string')throw new Error('Exact paid route/body required');
   ledger.httpPost(caseId,init.body,now());
  }else{
   if(method!=='GET'||!['/models','/user/balance'].includes(url.pathname)||init?.body)throw new Error('Read-only provider route required');
   const run=sha256(token),count=ledger.all('SELECT json FROM events').filter(e=>{const d=JSON.parse(e.json);return d.event==='provider_get'&&d.run===run&&d.case_id===caseId&&d.route===url.pathname;}).length;
   if(count>=(url.pathname==='/models'?1:2))throw new Error('Bounded preflight/postflight GET allowance');
   ledger.transaction(()=>ledger.event({event:'provider_get',run,case_id:caseId,route:url.pathname},now()));
  }
  // No headers, bearer token, request object or raw fetch exception is logged.
  return fetcher(input,init);
 };
}
export class R4DeepSeek implements R4Provider {
 readonly kind='live' as const;private key:string|null=null;private balanceBefore:number|null=null;
 constructor(private credential:()=>Promise<string>,private fetcher:typeof fetch,private now=()=>new Date()){}
 private async request(path:string,signal:AbortSignal,body?:string):Promise<{text:string;date:string|null}>{
  if(!this.key)throw new Error('Approved credential preflight required');
  const response=await this.fetcher(`https://api.deepseek.com${path}`,{method:body?'POST':'GET',redirect:'error',signal,
   headers:{Authorization:`Bearer ${this.key}`,'Content-Type':'application/json'},...(body?{body}:{})});
  if(!response.ok){await response.body?.cancel();throw new R4HTTPError(response.status);}
  if(Number(response.headers.get('content-length')??0)>65536){await response.body?.cancel();throw new Error('Response size cap');}
  const reader=response.body?.getReader(),parts:Uint8Array[]=[];let bytes=0;
  try{if(reader)while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>65536)throw new Error('Response size cap');parts.push(part.value);}}
  finally{await reader?.cancel().catch(()=>{});reader?.releaseLock();}
  const buffer=Buffer.concat(parts),text=new TextDecoder('utf-8',{fatal:true}).decode(buffer);
  if(!buffer.equals(Buffer.from(text,'utf8')))throw new Error('Response bytes cannot be preserved');
  return {text,date:response.headers.get('date')};
 }
 private checkDate(date:string|null):void {
  const n=Date.parse(date??'');if(!Number.isFinite(n)||Math.abs(n-this.now().getTime())>60000)throw new Error('Provider clock mismatch');
 }
 private balance(text:string):number {
  const data=JSON.parse(text),balance=Number(data.balance_infos?.find((b:any)=>b.currency==='USD')?.total_balance);
  if(data.is_available!==true||!Number.isFinite(balance)||balance<0)throw new Error('Usable account USD balance unavailable');return balance;
 }
 async preflight(reservationMicrousd:number,signal:AbortSignal):Promise<unknown>{
  this.key=await this.credential();if(!this.key||this.key.length>512)throw new Error('DPAPI credential unavailable');
  const models=await this.request('/models',signal);this.checkDate(models.date);
  if(!JSON.parse(models.text).data?.some((m:any)=>m.id==='deepseek-flash'))throw new Error('Approved model unavailable');
  const balance=await this.request('/user/balance',signal);this.checkDate(balance.date);this.balanceBefore=this.balance(balance.text);
  if(this.balanceBefore<(reservationMicrousd+2)/1e6)throw new Error('Provider balance below conservative request reservation');
  return {model:'deepseek-flash',provider_date:models.date,reservation_microusd:reservationMicrousd,account_balance_sufficient:true};
 }
 async complete(requestJson:string,signal:AbortSignal):Promise<string>{
  const r=JSON.parse(requestJson);
  if(canonical(r)!==requestJson||r.model!=='deepseek-flash'||r.thinking?.type!=='disabled'||r.max_tokens!==2000||r.stream!==false||r.response_format?.type!=='json_object'||
   Object.keys(r).sort().join(',')!=='max_tokens,messages,model,response_format,stream,thinking'||this.balanceBefore===null)throw new Error('Frozen non-thinking JSON request required');
  return (await this.request('/v1/chat/completions',signal,requestJson)).text;
 }
 async postflight(expectedUsd:number|null,signal:AbortSignal):Promise<unknown>{
  const result=await this.request('/user/balance',signal);this.checkDate(result.date);
  const after=this.balance(result.text);if(this.balanceBefore===null)throw new Error('Missing preflight balance');
  const drop=this.balanceBefore-after;
  if(expectedUsd===null||!Number.isFinite(expectedUsd)||drop<0||Math.abs(drop-expectedUsd)*1e6>10)throw new Error('Ambiguous shared-account debit; manual reconciliation required');
  return {observed_debit_usd:Number(drop.toFixed(9)),token_estimate_usd:expectedUsd,tolerance_microusd:10,
   provider_invoice_verified:false,shared_account_exclusivity:false};
 }
 dispose():void{this.key=null;this.balanceBefore=null;}
}
