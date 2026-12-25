import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { canonical, document, APPROVED } from '../core.ts';
import type { Document } from '../core.ts';
import { Store } from '../store.ts';
import type { MapInput } from '../model.ts';

// Every test module imports this before constructing network objects. An
// accidental real request fails locally, even on a machine with API keys.
globalThis.fetch = async () => { throw new Error('Internet disabled in fixture tests'); };
export const clock = (): Date => new Date('2026-10-25T22:00:00Z');
const testTemporaryRoot=process.env.TRACE_LOCAL_DATA_ROOT?join(process.env.TRACE_LOCAL_DATA_ROOT,'tmp','tests'):fileURLToPath(new URL('../.state/tests/',import.meta.url));
export const temporary = (): string => {mkdirSync(testTemporaryRoot,{recursive:true});return mkdtempSync(join(testTemporaryRoot,'trace-local-p0-'));};
export const memory = (): Store => new Store(':memory:');
export async function release(body='- feat: add CPU support\n- A curious new capability', suffix=''): Promise<Document> {
  return document(APPROVED[0], 'https://api.github.com/repos/ggml-org/llama.cpp/releases/1', 'a'.repeat(40), 'release/1',canonical({id:1,tag_name:'v1'+suffix,commit_sha:'a'.repeat(40),published_at:'2026-10-25T10:00:00Z',prerelease:false,name:'v1',body,assets:[]}));
}
export function input(quote='A curious new capability'): MapInput {
  return {source:APPROVED[0],source_revision:'a'.repeat(40),source_hash:'b'.repeat(64),body:quote,bullet:{start:0,end:quote.length,quote},aliases:['CPU','llama.cpp']};
}
export function recorded(): Document[] {
  return JSON.parse(readFileSync(new URL('../fixtures/recorded.json',import.meta.url),'utf8')).documents;
}
export function gguf(entries: {key:string;value:string|number}[] = [{key:'general.architecture',value:'qwen35'},{key:'general.file_type',value:15},{key:'qwen35.context_length',value:262144}]): Buffer {
  const u32=(n:number):Buffer=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
  const u64=(n:number):Buffer=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
  const str=(s:string):Buffer=>Buffer.concat([u64(Buffer.byteLength(s)),Buffer.from(s)]);
  const parts=[Buffer.from('GGUF'),u32(3),u64(1),u64(entries.length)];
  for(const e of entries)parts.push(str(e.key),u32(typeof e.value==='string'?8:4),typeof e.value==='string'?str(e.value):u32(e.value));
  parts.push(str('weight'),u32(2),u64(32),u64(32),u32(12),u64(0));
  const b=Buffer.concat(parts);return Buffer.concat([b,Buffer.alloc((32-b.length%32)%32)]);
}
