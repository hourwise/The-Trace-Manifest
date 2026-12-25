import {SafeHttp} from '../http.ts';
import type {Transport,HttpResult,Fetch} from '../http.ts';
import {Store} from '../store.ts';
import {Storage} from './storage.ts';
export class OperationalHttp implements Transport {
  readonly inner:SafeHttp;
  constructor(private store:Store,private workload:'daily'|'backfill',private storage:Storage,
    private maxRequests=20,private maxBytes=8*1024**2,fetcher:Fetch=globalThis.fetch,private now:()=>number=Date.now) {
    if(maxRequests<1||maxRequests>120||maxBytes<1||maxBytes>64*1024**2)throw new Error('Invalid operational transport budget');
    this.inner=new SafeHttp(store,fetcher,now);
  }
  get requests():number{return this.inner.requests;}
  get bytes():number{return this.inner.receivedBytes;}
  async get(url:string,opts:Parameters<Transport['get']>[1]={}):Promise<HttpResult> {
    this.storage.check(16*1024**2);
    const used=this.store.get('SELECT count(*) n FROM p1_workload_usage WHERE workload=? AND started_ms>?',this.workload,this.now()-3600000).n;
    const cap=this.workload==='daily'?40:10;
    // Reserve all possible redirect hops, and account each actual request in
    // finally, including failures. A process-wide storage lock serializes runs.
    if(used+4>cap || this.requests+4>this.maxRequests)throw new Error('Workload quota deferred; daily and archive allocations are separate');
    const remaining=this.maxBytes-this.bytes;
    if(remaining<1 || opts?.range && opts.range.end-opts.range.start+1>remaining)throw new Error('Workload byte budget exhausted');
    const before=this.requests;
    try{return await this.inner.get(url,{...opts,maxBytes:Math.min(opts?.maxBytes??1048576,remaining)});}
    finally{for(let n=before;n<this.requests;n++)this.store.run('INSERT INTO p1_workload_usage(workload,started_ms) VALUES(?,?)',this.workload,this.now());}
  }
}
