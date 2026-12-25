import { canonical, digest, document, filePath, integer, LIMITS, object, revision, source, text } from './core.ts';
import type { Document, Source } from './core.ts';
import type { Transport } from './http.ts';
import { Store } from './store.ts';
import { IncompleteHeader, parseGGUF, validateRange } from './gguf.ts';
import type { Header } from './gguf.ts';

const json = (bytes: Uint8Array): any => JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
function iso(v: unknown): string {
  const s = text(v, 40); if (!Number.isFinite(Date.parse(s))) throw new Error('Invalid published date'); return s;
}
function asset(v: unknown): Record<string, any> {
  const a = object(v), url = new URL(text(a.browser_download_url, 2048));
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password) throw new Error('Invalid asset locator');
  const hash = a.digest ?? null;
  if (hash !== null && !/^sha256:[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid asset digest');
  return {id: integer(a.id), name: text(a.name, 512), size: integer(a.size), digest: hash, browser_download_url: url.href};
}
export async function acquireGithub(s0: Source, http: Transport): Promise<Document[]> {
  const s = source(s0); if (s.kind !== 'github') throw new Error('Wrong adapter');
  const base = `https://api.github.com/repos/${s.repo}`;
  const response = await http.get(`${base}/releases?per_page=${LIMITS.releases}`, {conditional: true});
  const list = json(response.bytes);
  if (!Array.isArray(list) || list.length > LIMITS.releases) throw new Error('Release listing cap exceeded');
  const docs: Document[] = [];
  for (const entry of list) {
    const r = object(entry); if (r.draft === true) continue;
    const id = integer(r.id), tag = text(r.tag_name, 128);
    if (/[\x00-\x20%?#]/.test(tag)) throw new Error('Invalid release tag');
    // target_commitish may be "main" or the release-creation base. Resolve the
    // TAG itself through the commits API (also peels annotated tags).
    const commitURL = `${base}/git/ref/tags/${encodeURIComponent(tag)}`;
    let commit = object(object(json((await http.get(commitURL, {conditional: true})).bytes)).object);
    for (let peel = 0; commit.type === 'tag' && peel < 3; peel++) {
      const tagURL = `${base}/git/tags/${revision(commit.sha)}`;
      commit = object(object(json((await http.get(tagURL, {conditional: true})).bytes)).object);
    }
    if (commit.type !== 'commit') throw new Error('Tag did not resolve to a commit within peel cap');
    const sha = revision(commit.sha);
    if (!Array.isArray(r.assets) || r.assets.length > 200 || typeof r.prerelease !== 'boolean') throw new Error('Invalid release metadata');
    const data = {id, tag_name: tag, commit_sha: sha, published_at: iso(r.published_at), prerelease: r.prerelease,
      name: r.name === null ? null : text(r.name, 1024), body: r.body === null ? '' : text(r.body || ' ', 262144),
      assets: r.assets.map(asset).sort((a,b) => a.id - b.id)};
    docs.push(await document(s, `${base}/releases/${id}`, sha, `release/${id}`, canonical(data)));
  }
  return docs;
}
function model(v: unknown, s: Source, expanded=false): Record<string, any> {
  const m = object(v); if (m.id !== s.repo) throw new Error('HF repository identity mismatch');
  const sha = revision(m.sha), card = object(m.cardData ?? {});
  const selectedCard: Record<string, any> = {};
  for (const k of ['license','license_name','license_link','base_model','base_model_relation','pipeline_tag','library_name','tags']) if (card[k] !== undefined) selectedCard[k] = card[k];
  const result: Record<string, any> = {id: s.repo, sha, cardData: selectedCard};
  for (const k of ['pipeline_tag','library_name']) if (m[k] !== undefined) result[k] = m[k];
  if(expanded)for(const k of ['createdAt','lastModified','tags','config','safetensors','author','disabled','gated'])if(m[k]!==undefined)result[k]=m[k];
  return result;
}
function tree(v: unknown): any[] {
  if (!Array.isArray(v) || v.length > 2000) throw new Error('Invalid/oversized HF tree');
  const seen = new Set<string>();
  return v.map(item => {
    const f = object(item), path = filePath(f.path);
    if (seen.has(path) || !['file','directory'].includes(f.type)) throw new Error('Invalid tree entry'); seen.add(path);
    const r: Record<string, any> = {path, type: f.type, size: integer(f.size ?? 0)};
    if (f.oid) r.oid = revision(f.oid);
    if (f.lfs) {
      const l = object(f.lfs); r.lfs = {oid: digest(l.oid), size: integer(l.size)};
      if (r.lfs.size !== r.size) throw new Error('LFS size mismatch');
    }
    return r;
  }).sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
export async function acquireHeader(s: Source, rev: string, f: any, http: Transport, store: Store): Promise<Document> {
  revision(rev); const path = filePath(f.path), fileHash = digest(f.lfs.oid), size = integer(f.size);
  if (!path.endsWith('.gguf') || size <= LIMITS.header) throw new Error('Only a header of a large GGUF may be fetched; full weights forbidden');
  const url = `https://huggingface.co/${s.repo}/resolve/${rev}/${path.split('/').map(encodeURIComponent).join('/')}`;
  let bytes: Buffer;
  let snapshot: {header: Header; header_sha256: string; file_size: number};
  const cache = store.get('SELECT * FROM header_cache WHERE file_sha256=?', fileHash);
  if (cache) {
    if (sha256Local(cache.header_json) !== cache.header_hash) throw new Error('Corrupt header cache');
    snapshot = JSON.parse(cache.header_json);
    if (snapshot.file_size !== size) throw new Error('File identity size mismatch');
  } else {
    bytes = Buffer.alloc(0); let target = 1_048_576;
    while (true) {
      const start = bytes.length, end = target - 1;
      const r = await http.get(url, {range: {start, end}, maxBytes: end - start + 1});
      validateRange(r, start, end, size);
      bytes = Buffer.concat([bytes, r.bytes]);
      try { parseGGUF(bytes, size); break; }
      catch (e) {
        if (!(e instanceof IncompleteHeader)) throw e;
        if (target === LIMITS.header) throw new Error('header_incomplete at 16 MiB; no partial facts');
        target = Math.min(target * 2, LIMITS.header);
      }
    }
    const parsed = parseGGUF(bytes, size);
    // Retain only parsed metadata/digests, never tokenizer arrays or templates.
    bytes = bytes.subarray(0, parsed.header_bytes);
    snapshot = {header:parsed,header_sha256:sha256Local(bytes),file_size:size};
    const snapshotJSON = canonical(snapshot);
    store.run('INSERT OR IGNORE INTO header_cache VALUES(?,?,?)', fileHash, snapshotJSON, sha256Local(snapshotJSON));
  }
  return document(s, url, rev, path, canonical(snapshot), 'gguf', fileHash);
}
import { sha256 as sha256Local } from './core.ts';
export async function acquireHF(s0: Source, http: Transport, store: Store,profile:{expanded?:boolean;headers?:boolean}={}): Promise<Document[]> {
  const s = source(s0); if (s.kind !== 'huggingface') throw new Error('Wrong adapter');
  const base = `https://huggingface.co/api/models/${s.repo}`;
  const head = model(json((await http.get(base, {conditional: true})).bytes), s,profile.expanded);
  const rev = head.sha, url = `${base}/revision/${rev}`;
  const pinned = model(json((await http.get(url, {conditional: true})).bytes), s,profile.expanded);
  if (pinned.sha !== rev) throw new Error('HF revision moved during acquisition');
  const treeURL = `${base}/tree/${rev}?recursive=true&expand=true`;
  let next: string | null = treeURL;
  const entries: any[] = [], visited = new Set<string>();
  for (let page=0; next && page<8; page++) {
    if(visited.has(next))throw new Error('HF tree pagination cycle');visited.add(next);
    const response=await http.get(next,{conditional:true});
    const part=json(response.bytes);if(!Array.isArray(part))throw new Error('Invalid tree page');entries.push(...part);
    const link=response.headers.get('link');
    next=link?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
    if(next) {
      const u=new URL(next);
      if(u.origin!=='https://huggingface.co' || u.pathname!==`${base.replace('https://huggingface.co','')}/tree/${rev}` || [...u.searchParams.keys()].some(k=>!['cursor','recursive','expand','limit'].includes(k)))throw new Error('HF pagination locator changed source or revision');
    }
  }
  if(next)throw new Error('HF tree page cap exceeded; no partial listing');
  const files = tree(entries);
  const docs = [await document(s, url, rev, 'model', canonical(pinned)), await document(s, treeURL, rev, 'tree', canonical(files))];
  if (files.some(f => f.path === 'config.json')) {
    const configURL = `https://huggingface.co/${s.repo}/resolve/${rev}/config.json`;
    const config = object(json((await http.get(configURL, {conditional: true})).bytes));
    docs.push(await document(s, configURL, rev, 'config.json', canonical(config)));
  }
  const ggufs = files.filter(f => f.type === 'file' && f.path.endsWith('.gguf') && f.lfs)
    .sort((a,b)=>Number(/Q4_K_M\.gguf$/i.test(b.path))-Number(/Q4_K_M\.gguf$/i.test(a.path)) || (a.path<b.path?-1:a.path>b.path?1:0));
  // Explicit, visible deferral rather than an unbounded repository scan.
  for (const f of (profile.headers===false?[]:ggufs.slice(0, LIMITS.files))) docs.push(await acquireHeader(s, rev, f, http, store));
  if (ggufs.length > LIMITS.files) store.run(`INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?,?,?,?)`, `${s.repo}:${rev}:remaining_headers`, `${s.kind}:${s.repo}`, rev, 'local-ingest-p0.1', 'deferred', null, `${ggufs.length - LIMITS.files} headers exceed per-source cap`);
  return docs;
}
