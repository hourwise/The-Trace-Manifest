import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gguf, memory, clock } from './helpers.ts';
import { allowURL, SafeHttp } from '../http.ts';
import { parseGGUF, IncompleteHeader, validateRange } from '../gguf.ts';
import { acquireGithub, acquireHeader, acquireHF } from '../adapters.ts';
import { APPROVED, canonical, LIMITS, sha256, filePath, document } from '../core.ts';
import type { HttpResult, Transport } from '../http.ts';

const releaseURL='https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=3';
const result=(value:unknown,headers:Record<string,string>={}):HttpResult=>({status:200,bytes:Buffer.from(canonical(value)),headers:new Headers(headers),unchanged:false});

test('URL guard blocks Cloudflare, loopback, credentials, ports, arbitrary repos, weights and non-HTTPS',()=>{
  for(const url of ['https://trace.example/admin/ingest','https://127.0.0.1/','http://api.github.com/repos/ggml-org/llama.cpp/releases','https://api.github.com.evil.test/repos/ggml-org/llama.cpp/releases','https://user:password@api.github.com/repos/ggml-org/llama.cpp/releases','https://api.github.com:444/repos/ggml-org/llama.cpp/releases','https://api.github.com/repos/evil/repo/releases','https://huggingface.co/Qwen/Qwen3.5-9B/resolve/'+ 'a'.repeat(40)+'/model.safetensors'])assert.throws(()=>allowURL(url));
  assert.equal(allowURL(releaseURL).hostname,'api.github.com');
  assert.throws(()=>allowURL('https://us.aws.cdn.hf.co/object',true,false));
  assert.equal(allowURL('https://us.aws.cdn.hf.co/object',true,true).hostname,'us.aws.cdn.hf.co');
  for(const p of ['../secret','/secret','a/../b','a\\b','a%2fb'])assert.throws(()=>filePath(p));
});
test('ETag and Last-Modified conditional caching reuse exact stored bytes',async()=>{
  const s=memory();let n=0;
  const http=new SafeHttp(s,async(_url,init)=>{
    const h=new Headers(init.headers);n++;
    if(n===1)return new Response('[]',{headers:{etag:'"v1"'}});
    assert.equal(h.get('if-none-match'),'"v1"');return new Response(null,{status:304});
  });
  const a=await http.get(releaseURL,{conditional:true}),b=await http.get(releaseURL,{conditional:true});
  assert.equal(sha256(a.bytes),sha256(b.bytes));assert.equal(b.unchanged,true);s.close();
});
test('304 without cache and corrupt cache fail closed',async()=>{
  const s=memory(),http=new SafeHttp(s,async()=>new Response(null,{status:304}));
  await assert.rejects(()=>http.get(releaseURL,{conditional:true}),/304/);
  s.run('INSERT INTO http_cache(url,etag,modified,body,content_hash) VALUES(?,?,?,?,?)',releaseURL,'v',null,Buffer.from('[]'),'0'.repeat(64));
  await assert.rejects(()=>http.get(releaseURL,{conditional:true}),/304/);s.close();
});
test('304 retains pagination Link and Last-Modified, so subsequent tree runs cannot silently truncate',async()=>{
  const s=memory();let n=0;const url=`https://huggingface.co/api/models/Qwen/Qwen3.5-9B/tree/${'a'.repeat(40)}?recursive=true&expand=true`;
  const link=`<${url}&cursor=next>; rel="next"`;
  const http=new SafeHttp(s,async(_u,init)=>{n++;if(n===1)return new Response('[]',{headers:{link,'last-modified':'Sun, 25 Oct 2026 10:00:00 GMT'}});assert.equal(new Headers(init.headers).get('if-modified-since'),'Sun, 25 Oct 2026 10:00:00 GMT');return new Response(null,{status:304});});
  await http.get(url,{conditional:true});const cached=await http.get(url,{conditional:true});assert.equal(cached.headers.get('link'),link);s.close();
});
test('oversized Content-Length and streaming bodies are rejected before JSON parsing',async()=>{
  const a=memory(),b=memory();
  await assert.rejects(()=>new SafeHttp(a,async()=>new Response('[]',{headers:{'content-length':String(LIMITS.metadata+1)}})).get(releaseURL),/Oversized/);
  await assert.rejects(()=>new SafeHttp(b,async()=>new Response('x'.repeat(20))).get(releaseURL,{maxBytes:10}),/Stream byte/);
  await assert.rejects(()=>document(APPROVED[0],releaseURL,'a'.repeat(40),'model','x'.repeat(LIMITS.metadata+1)),/Oversized/);a.close();b.close();
});
test('rate limits survive transport restarts and retries are never automatic',async()=>{
  const s=memory();let calls=0;
  const fetcher=async()=>{calls++;return new Response(null,{status:429});};
  for(let i=0;i<50;i++)await assert.rejects(()=>new SafeHttp(s,fetcher,()=>clock().getTime()).get(releaseURL),/429/);
  await assert.rejects(()=>new SafeHttp(s,fetcher,()=>clock().getTime()).get(releaseURL),/budget/);
  assert.equal(calls,50);s.close();
});
test('outbound source requests have a timeout signal and concurrency is one',async()=>{
  const s=memory();let finish!:(r:Response)=>void;
  const http=new SafeHttp(s,async(_u,init)=>{assert.ok(init.signal);assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');return new Promise<Response>(r=>{finish=r;});});
  const first=http.get(releaseURL);await assert.rejects(()=>http.get(releaseURL),/concurrency/);finish(new Response('[]'));await first;s.close();
});
test('source timeout aborts once and defers without retries',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const s=memory();let calls=0;
  const http=new SafeHttp(s,async(_u,init)=>{calls++;return new Promise((_resolve,reject)=>init.signal!.addEventListener('abort',()=>reject(new Error('aborted'))));});
  const pending=assert.rejects(()=>http.get(releaseURL),/timed out/);t.mock.timers.tick(LIMITS.timeoutMs);await pending;assert.equal(calls,1);s.close();
});
test('range redirects are checked before sending; auth is never sent to a CDN',async()=>{
  const s=memory(),urls:string[]=[],headers:Headers[]=[];
  const url=`https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/${'a'.repeat(40)}/model.gguf`;
  const http=new SafeHttp(s,async(u,init)=>{urls.push(u);headers.push(new Headers(init.headers));return urls.length===1?new Response(null,{status:302,headers:{location:'https://us.aws.cdn.hf.co/object?signature=private'}}):new Response('abc',{status:206,headers:{'content-range':'bytes 0-2/100'}});},Date.now,'never-leak');
  await http.get(url,{range:{start:0,end:2},maxBytes:3});assert.equal(headers[1].get('authorization'),null);assert.equal(headers[1].get('range'),'bytes=0-2');
  let n=0;const bad=new SafeHttp(s,async()=>{n++;return new Response(null,{status:302,headers:{location:'https://evil.test/weights'}});});
  await assert.rejects(()=>bad.get(url,{range:{start:0,end:2}}));assert.equal(n,1);s.close();
});
test('ignored, mismatched or compressed ranges never become a weight download',()=>{
  for(const r of [{status:200,headers:new Headers(),bytes:Buffer.from('abc')},{status:206,headers:new Headers({'content-range':'bytes 1-3/100'}),bytes:Buffer.from('abc')},{status:206,headers:new Headers({'content-range':'bytes 0-2/100','content-encoding':'gzip'}),bytes:Buffer.from('abc')}])assert.throws(()=>validateRange(r,0,2,100));
});
test('GGUF parser extracts file-specific architecture/quantisation and hashes templates',()=>{
  const h=parseGGUF(gguf([{key:'general.architecture',value:'qwen35'},{key:'general.file_type',value:15},{key:'tokenizer.chat_template',value:'UNTRUSTED_EXECUTE_ME'}]),100_000_000);
  assert.equal(h.facts[0].value,'qwen35');assert.equal(h.facts[1].value,15);assert.equal(h.tensors.length,1);
  assert.ok(!canonical(h).includes('UNTRUSTED_EXECUTE_ME'));assert.equal(h.arrays[0].hash,sha256('UNTRUSTED_EXECUTE_ME'));
});
test('malformed GGUF magic, counts, strings, types, dimensions and truncation fail boundedly',()=>{
  const b=gguf();assert.throws(()=>parseGGUF(b.subarray(0,10)),IncompleteHeader);
  const badMagic=Buffer.from(b);badMagic[0]=0;assert.throws(()=>parseGGUF(badMagic));
  const count=Buffer.from(b);count.writeBigUInt64LE(100001n,8);assert.throws(()=>parseGGUF(count));
  const str=Buffer.from(b);str.writeBigUInt64LE(1048577n,24);assert.throws(()=>parseGGUF(str));
  const type=Buffer.from(b);const typeAt=24+8+Buffer.byteLength('general.architecture');type.writeUInt32LE(999,typeAt);assert.throws(()=>parseGGUF(type));
  assert.throws(()=>parseGGUF(Buffer.alloc(LIMITS.header+1)));
  for(let n=0;n<250;n++){const random=Buffer.alloc(n,n%255);assert.throws(()=>parseGGUF(random));}
});
test('header fetch doubles non-overlapping ranges, caps total at 16 MiB, caches by file SHA',async()=>{
  const s=memory(),head=gguf(),calls:{start:number;end:number}[]=[];
  const http:Transport={get:async(_url,opts)=>{const range=opts!.range!;calls.push(range);const bytes=Buffer.alloc(range.end-range.start+1);head.copy(bytes);return{status:206,headers:new Headers({'content-range':`bytes ${range.start}-${range.end}/100000000`}),bytes,unchanged:false};}};
  const file={path:'model.gguf',size:100000000,lfs:{oid:'c'.repeat(64)}};
  const a=await acquireHeader(APPROVED[5],'a'.repeat(40),file,http,s);await acquireHeader(APPROVED[5],'b'.repeat(40),file,http,s);
  assert.equal(calls.length,1);assert.equal(calls[0].end,1048575);assert.ok(!a.body.includes('header_base64'));s.close();
});
test('GitHub tag resolves annotated tag rather than branch target_commitish; counters are not actionable',async()=>{
  const data={id:1,tag_name:'v1',target_commitish:'main',published_at:'2026-10-25T10:00:00Z',prerelease:false,draft:false,name:'v1',body:'- fix: CPU',assets:[]};
  let requests=0;
  const http:Transport={get:async url=>{requests++;if(url.includes('/releases?'))return result([data]);if(url.includes('/git/ref/'))return result({object:{type:'tag',sha:'b'.repeat(40)}});return result({object:{type:'commit',sha:'a'.repeat(40)}});}};
  const [a]=await acquireGithub(APPROVED[0],http);assert.equal(a.revision,'a'.repeat(40));assert.equal(requests,3);
  (data as any).download_count=1000;const [b]=await acquireGithub(APPROVED[0],http);assert.equal(a.content_hash,b.content_hash);
});
test('HF pagination cannot switch repository/revision or silently drop continuation pages',async()=>{
  const s=memory(),repo=APPROVED[6],rev='a'.repeat(40);
  const http:Transport={get:async url=>url.includes('/tree/')?result([],{link:`<https://evil.test/tree>; rel="next"`}):result({id:repo.repo,sha:rev,cardData:{}})};
  await assert.rejects(()=>acquireHF(repo,http,s),/pagination/);s.close();
});
test('an incomplete GGUF consumes only non-overlapping bounded ranges and emits no partial facts',async()=>{
  const s=memory(),ranges:{start:number;end:number}[]=[];
  const u32=(n:number):Buffer=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
  const u64=(n:number):Buffer=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
  const key=Buffer.from('tokenizer.ggml.tokens');
  const prefix=Buffer.concat([Buffer.from('GGUF'),u32(3),u64(0),u64(1),u64(key.length),key,u32(9),u32(8),u64(20)]);
  const http:Transport={get:async(_u,opts)=>{const r=opts!.range!;ranges.push(r);const b=Buffer.alloc(r.end-r.start+1);
    const place=(offset:number,value:Buffer):void=>{const from=Math.max(r.start,offset),to=Math.min(r.end+1,offset+value.length);if(to>from)value.copy(b,from-r.start,from-offset,to-offset);};
    place(0,prefix);for(let i=0;i<20;i++)place(prefix.length+i*(1048576+8),u64(1048576));
    return{status:206,bytes:b,headers:new Headers({'content-range':`bytes ${r.start}-${r.end}/100000000`}),unchanged:false};}};
  await assert.rejects(()=>acquireHeader(APPROVED[5],'a'.repeat(40),{path:'bad.gguf',size:100000000,lfs:{oid:'d'.repeat(64)}},http,s));
  assert.equal(s.get('SELECT count(*) n FROM header_cache').n,0);assert.equal(ranges.reduce((n,r)=>n+r.end-r.start+1,0),LIMITS.header);assert.equal(ranges.length,5);
  for(let i=1;i<ranges.length;i++)assert.equal(ranges[i].start,ranges[i-1].end+1);s.close();
});
test('runtime imports contain no Worker runners, routes, deployment clients or env-secret access',()=>{
  for(const f of ['core.ts','store.ts','http.ts','gguf.ts','adapters.ts','extract.ts','model.ts','pipeline.ts','packages.ts','cli.ts']){
    const content=readFileSync(new URL('../'+f,import.meta.url),'utf8');
    for(const forbidden of ['workers/ingestion','wrangler','TRACE_INTERNAL_SERVICE_SECRET','process.env','/admin/ingest','/admin/cluster','/admin/extract-claims'])assert.ok(!content.includes(forbidden),`${f}: ${forbidden}`);
  }
  const config=readFileSync(new URL('../../../wrangler.worker.toml',import.meta.url),'utf8');
  for(const match of config.matchAll(/crons\s*=\s*([^\r\n]+)/g))assert.equal(match[1].trim(),'[]');
});
