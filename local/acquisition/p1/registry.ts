import {readFileSync} from 'node:fs';
import {APPROVED,canonical,sha256,source,sourceId} from '../core.ts';
import type {Source} from '../core.ts';
export interface RegistrySource {
  source_id:string;kind:Source['kind'];repo:string;category:string;publisher:string;
  purpose:string;retention:string;approval:'approved-p0'|'pending-review';enabled:boolean;
  mechanisms:string[];official_url:string;reviewed_at:string;
}
export interface Registry {schema_version:'trace-source-registry-v1';version:string;sources:RegistrySource[]}
export function validateRegistry(value:unknown):Registry {
  const r=value as Registry;
  if(!r || r.schema_version!=='trace-source-registry-v1' || typeof r.version!=='string' || !Array.isArray(r.sources)||r.sources.length>100)throw new Error('Invalid versioned source registry');
  const ids=new Set<string>();
  if(Object.keys(r).sort().join(',')!=='schema_version,sources,version')throw new Error('Unknown registry fields');
  for(const entry of r.sources) {
    if(Object.keys(entry).sort().join(',')!=='approval,category,enabled,kind,mechanisms,official_url,publisher,purpose,repo,retention,reviewed_at,source_id'||typeof entry.enabled!=='boolean')throw new Error('Unknown source fields or invalid enabled flag');
    if(ids.has(entry.source_id) || entry.source_id!==`${entry.kind}:${entry.repo}`)throw new Error('Duplicate or inconsistent registry identity');ids.add(entry.source_id);
    if(!entry.purpose||!entry.retention||!entry.publisher||!entry.reviewed_at||!entry.category||!Array.isArray(entry.mechanisms))throw new Error('Registry policy fields required');
    const u=new URL(entry.official_url);if(u.protocol!=='https:'||u.username||u.password)throw new Error('Invalid official source URL');
    if(entry.official_url!==`${entry.kind==='github'?'https://github.com':'https://huggingface.co'}/${entry.repo}`||!/^\d{4}-\d{2}-\d{2}$/.test(entry.reviewed_at))throw new Error('Official locator or review date mismatch');
    if(entry.enabled) {
      source({kind:entry.kind,repo:entry.repo});
      if(entry.approval!=='approved-p0')throw new Error('Source needs explicit route review before enabling');
    }
  }
  for(const s of APPROVED)if(!ids.has(sourceId(s)))throw new Error('P0 source permissions must be preserved');
  return r;
}
export function loadRegistry():Registry {return validateRegistry(JSON.parse(readFileSync(new URL('./registry.json',import.meta.url),'utf8')));}
export const registryHash=(r:Registry):string=>sha256(canonical(r));
export function approvedSource(r:Registry,id:string):Source {
  const entry=r.sources.find(s=>s.source_id===id);if(!entry?.enabled||entry.approval!=='approved-p0')throw new Error('Source is not enabled and approved');
  return source({kind:entry.kind,repo:entry.repo});
}
