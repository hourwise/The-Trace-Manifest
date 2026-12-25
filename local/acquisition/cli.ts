import { existsSync, mkdirSync, openSync, closeSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, sha256, source, VERSION } from './core.ts';
import type { Document } from './core.ts';
import { SafeHttp } from './http.ts';
import { MockProvider } from './model.ts';
import { materialize, verifyPackage } from './packages.ts';
import { run } from './pipeline.ts';
import { Store } from './store.ts';
import { acquireGithub, acquireHF } from './adapters.ts';
import { dataPath, validateDataRoot } from './paths.ts';

const root = fileURLToPath(new URL('.',import.meta.url));
async function main(): Promise<void> {
  const [command,...args] = process.argv.slice(2);
  if (command === 'triage') {
    const { triageMain } = await import('./triage.ts');
    await triageMain(args);
    return;
  }
  const flags = new Map<string,string>();
  for (let i=0;i<args.length;i++) {
    const arg=args[i]; if(!['--state','--out','--at','--fixtures','--mock-model','--package','--github-only','--huggingface-only','--reextract'].includes(arg) || flags.has(arg)) throw new Error('Unknown or repeated CLI option');
    if(['--mock-model','--github-only','--huggingface-only','--reextract'].includes(arg)) flags.set(arg,'true');
    else { if(!args[i+1] || args[i+1].startsWith('--'))throw new Error('Missing option value');flags.set(arg,args[++i]); }
  }
  if(command === 'verify') { console.log(canonical(verifyPackage(resolve(flags.get('--package') ?? '')))); return; }
  if(!['fixtures','acquire','record-fixtures','rebuild','status'].includes(command)) throw new Error('Commands: fixtures, acquire, record-fixtures, rebuild, verify, status. See README.md.');
  if(command !== 'fixtures' && (flags.has('--at') || flags.has('--mock-model'))) throw new Error('Clock override and mock provider are fixture-only');
  const dataRoot = validateDataRoot();
  const state = resolve(flags.get('--state') ?? dataPath(dataRoot,'state'));
  const out = resolve(flags.get('--out') ?? dataPath(dataRoot,'packages','p0'));
  mkdirSync(state,{recursive:true});
  const lock=join(state,'runner.lock');
  if(existsSync(lock)) {
    const pid = Number(readFileSync(lock,'utf8'));
    if(!Number.isSafeInteger(pid) || pid<=0) throw new Error('Invalid runner lock; inspect manually');
    let dead=false;
    try { process.kill(pid,0); } catch(e) { dead=(e as NodeJS.ErrnoException).code==='ESRCH'; }
    if(!dead)throw new Error('Another runner owns this state directory');
    unlinkSync(lock);
  }
  const handle=openSync(lock,'wx');writeFileSync(handle,String(process.pid));closeSync(handle);
  const store=new Store(join(state,'catalogue.sqlite'));
  try {
    store.recoverAI();
    if(command==='status') {console.log(canonical({version:VERSION,sources:store.all('SELECT * FROM sources ORDER BY source_id'),checkpoints:store.all('SELECT state,count(*) AS count FROM checkpoints GROUP BY state'),packages:store.all('SELECT package_id,payload_hash,state FROM packages ORDER BY package_id')}));return;}
    if(command==='rebuild') {console.log(materialize(store,flags.get('--package') ?? '',out));return;}
    const sources = (JSON.parse(readFileSync(join(root,'sources.json'),'utf8')) as unknown[]).map(source);
    if(command==='record-fixtures') {
      const http=new SafeHttp(store), docs: Document[]=[];
      for(const s of sources.filter(s=>(!flags.has('--github-only') || s.kind==='github') && (!flags.has('--huggingface-only') || s.kind==='huggingface'))) docs.push(...await(s.kind==='github'?acquireGithub(s,http):acquireHF(s,http,store)));
      const target=resolve(flags.get('--fixtures') ?? join(root,'fixtures','recorded.json'));
      writeFileSync(target,canonical({fixture_kind:'recorded_public_primary_sources',recorded_at:new Date().toISOString(),documents:docs})+'\n');
      console.log(canonical({fixture:target,documents:docs.length,requests:http.requests,bytes:http.receivedBytes}));return;
    }
    const time = flags.get('--at') ?? '2026-10-25T22:00:00Z';
    const fixture = command==='fixtures' ? JSON.parse(readFileSync(resolve(flags.get('--fixtures') ?? join(root,'fixtures','recorded.json')),'utf8')) : null;
    if(fixture && !Array.isArray(fixture.documents))throw new Error('Invalid fixture envelope');
    const now=command==='fixtures'?()=>new Date(time):()=>new Date();
    if(!Number.isFinite(now().getTime()))throw new Error('Invalid fixture clock');
    // Fixture mode instantiates no network transport and never reads credentials.
    const result=await run(store,out,now,fixture ? {fixtures:fixture.documents,fixtureIdentity:{sha256:sha256(canonical(fixture)),recorded_at:fixture.recorded_at??null,fixture_kind:fixture.fixture_kind??'operator_supplied'},provider:flags.has('--mock-model')?new MockProvider():undefined,reextract:flags.has('--reextract')} : {sources,http:new SafeHttp(store),reextract:flags.has('--reextract')});
    console.log(canonical(result));
    if(result.failed_sources || result.failed_documents)process.exitCode=2;
  } finally {store.close();unlinkSync(lock);}
}
main().catch(e=>{console.error(e instanceof Error?e.message:'Local acquisition failed');process.exitCode=1;});
