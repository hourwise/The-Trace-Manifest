import { LIMITS, APPROVED, sha256 } from './core.ts';
import { Store } from './store.ts';

export interface HttpResult { status: number; headers: Headers; bytes: Uint8Array; unchanged: boolean }
export interface Transport { get(url: string, options?: {conditional?: boolean; range?: {start: number; end: number}; maxBytes?: number}): Promise<HttpResult> }
export type Fetch = (input: string, init: RequestInit) => Promise<Response>;
const CDN_HOSTS = new Set(['cdn-lfs.huggingface.co', 'cdn-lfs-us-1.huggingface.co', 'cdn-lfs-eu-1.huggingface.co', 'cas-bridge.xethub.hf.co', 'us.aws.cdn.hf.co']);

export function allowURL(input: string, range = false, redirected = false): URL {
  const u = new URL(input);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash || /%2e|%2f|%5c/i.test(u.pathname)) throw new Error('Outbound URL rejected');
  if (redirected && range && CDN_HOSTS.has(u.hostname)) return u;
  let allowed = false;
  for (const s of APPROVED) {
    if (s.kind === 'github' && u.hostname === 'api.github.com') {
      const prefix = `/repos/${s.repo}/`;
      const suffix = u.pathname.startsWith(prefix) ? u.pathname.slice(prefix.length) : '';
      allowed ||= /^releases(?:\/[0-9]+)?$/.test(suffix) || /^git\/ref\/tags\/[^/]+$/.test(suffix) || /^git\/tags\/[a-f0-9]{40}$/.test(suffix);
    }
    if (s.kind === 'huggingface' && u.hostname === 'huggingface.co') {
      const prefix = `/api/models/${s.repo}`;
      allowed ||= u.pathname === prefix || new RegExp(`^${escapeRE(prefix)}/revision/[a-f0-9]{40}$`).test(u.pathname)
        || new RegExp(`^${escapeRE(prefix)}/tree/[a-f0-9]{40}$`).test(u.pathname);
      // Only bounded GGUF ranges and config JSON may use resolve. No safetensors/weights.
      const resolve = new RegExp(`^/${escapeRE(s.repo)}/resolve/[a-f0-9]{40}/([^?#]+)$`).exec(u.pathname);
      if (resolve) allowed ||= range ? resolve[1].endsWith('.gguf') : resolve[1] === 'config.json';
      if (redirected && !range) allowed ||= new RegExp(`^/api/resolve-cache/models/${escapeRE(s.repo)}/[a-f0-9]{40}/config\\.json$`).test(u.pathname);
    }
  }
  if (!allowed) throw new Error('Host or endpoint outside acquisition allow-list');
  return u;
}
function escapeRE(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Single request at a time, zero automatic retries, durable rate accounting. */
export class SafeHttp implements Transport {
  requests = 0; receivedBytes = 0; private active = false;
  constructor(private store: Store, private fetcher: Fetch = globalThis.fetch,
    private now: () => number = Date.now, private githubToken?: string) {}
  async get(input: string, options: {conditional?: boolean; range?: {start: number; end: number}; maxBytes?: number} = {}): Promise<HttpResult> {
    if (this.active) throw new Error('Acquisition concurrency cap is one');
    this.active = true;
    try { return await this.request(input, options); } finally { this.active = false; }
  }
  private async request(input: string, options: {conditional?: boolean; range?: {start: number; end: number}; maxBytes?: number}): Promise<HttpResult> {
    const cached = options.conditional ? this.store.get('SELECT * FROM http_cache WHERE url=?', input) : null;
    let url = input;
    const range = options.range;
    if (range && (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start || range.end >= LIMITS.header)) throw new Error('Invalid header range');
    const max = Math.min(options.maxBytes ?? LIMITS.metadata, range ? range.end - range.start + 1 : LIMITS.metadata);
    if (!Number.isInteger(max) || max < 1 || max > LIMITS.header) throw new Error('Invalid byte cap');
    for (let hop = 0; hop <= 3; hop++) {
      const u = allowURL(url, !!range, hop > 0);
      const now = this.now();
      this.store.transaction(() => {
        const gh = u.hostname === 'api.github.com', interval = gh ? 3_600_000 : 300_000, cap = gh ? 50 : 100;
        const used = this.store.get('SELECT count(*) AS n FROM http_usage WHERE host=? AND started_ms>?', u.hostname, now - interval).n;
        if (used >= cap || this.requests >= LIMITS.requests || this.receivedBytes >= LIMITS.bytes) throw new Error('Request/rate/byte budget exhausted; deferred without retry');
        this.store.run('INSERT INTO http_usage(host,started_ms) VALUES(?,?)', u.hostname, now);
      });
      this.requests++;
      const headers = new Headers({'User-Agent': 'TRACE-local-ingest-p0', 'Accept': 'application/json', 'Accept-Encoding': 'identity'});
      if (range) { headers.set('Range', `bytes=${range.start}-${range.end}`); headers.set('Accept', 'application/octet-stream'); }
      if (cached && hop === 0) {
        if (cached.etag) headers.set('If-None-Match', cached.etag);
        else if (cached.modified) headers.set('If-Modified-Since', cached.modified);
      }
      if (u.hostname === 'api.github.com') {
        headers.set('X-GitHub-Api-Version', '2022-11-28');
        if (this.githubToken) headers.set('Authorization', `Bearer ${this.githubToken}`);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), LIMITS.timeoutMs);
      try {
        const r = await this.fetcher(url, {method: 'GET', headers, redirect: 'manual', signal: controller.signal});
        if ([301,302,303,307,308].includes(r.status)) {
          await r.body?.cancel();
          if ((!range && !(u.hostname === 'huggingface.co' && /\/(?:resolve|resolve-cache)\//.test(u.pathname) && u.pathname.endsWith('/config.json'))) || hop === 3 || !r.headers.get('location')) throw new Error('Redirect refused');
          url = new URL(r.headers.get('location')!, url).href;
          // Re-validate before sending; no auth is forwarded to a CDN.
          const target=allowURL(url, !!range, true);
          const original=new URL(input);
          if(range) {
            if(!CDN_HOSTS.has(target.hostname) && !(target.origin===original.origin && target.pathname===original.pathname))throw new Error('Redirect refused');
          } else {
            const match=/^\/([^/]+\/[^/]+)\/resolve\/([a-f0-9]{40})\/config\.json$/.exec(original.pathname);
            if(!match || target.origin!=='https://huggingface.co' || target.pathname!==`/api/resolve-cache/models/${match[1]}/${match[2]}/config.json`)throw new Error('Redirect refused');
          }
          continue;
        }
        if (r.status === 304) {
          await r.body?.cancel();
          if (!cached || sha256(cached.body) !== cached.content_hash) throw new Error('304 without intact cache');
          const merged=new Headers(JSON.parse(cached.headers_json));
          r.headers.forEach((value,key)=>merged.set(key,value));
          return {status: 200, headers: merged, bytes: new Uint8Array(cached.body), unchanged: true};
        }
        if ((range && r.status !== 206) || (!range && r.status !== 200)) {
          await r.body?.cancel(); throw new Error(`Source HTTP ${r.status}; deferred without retry`);
        }
        const length = r.headers.get('content-length');
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > max)) { await r.body?.cancel(); throw new Error('Oversized metadata/range'); }
        // P0 refuses incomplete listings rather than silently claiming complete metadata.
        const chunks: Uint8Array[] = []; let size = 0;
        const reader = r.body?.getReader();
        try {
          if (reader) while (true) {
            const chunk = await reader.read(); if (chunk.done) break;
            size += chunk.value.length; this.receivedBytes += chunk.value.length;
            if (size > max || this.receivedBytes > LIMITS.bytes) { controller.abort(); throw new Error('Stream byte cap exceeded'); }
            chunks.push(chunk.value);
          }
        } finally { if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); } }
        const bytes = Buffer.concat(chunks, size);
        this.store.run('UPDATE http_usage SET bytes=? WHERE id=(SELECT max(id) FROM http_usage WHERE host=?)', size, u.hostname);
        if (options.conditional) this.store.run(`INSERT INTO http_cache VALUES(?,?,?,?,?,?) ON CONFLICT(url) DO UPDATE SET etag=excluded.etag,modified=excluded.modified,body=excluded.body,content_hash=excluded.content_hash,headers_json=excluded.headers_json`, input, r.headers.get('etag'), r.headers.get('last-modified'), bytes, sha256(bytes),JSON.stringify(Object.fromEntries(['link','etag','last-modified'].flatMap(k=>r.headers.has(k)?[[k,r.headers.get(k)!]]:[]))));
        return {status: r.status, headers: r.headers, bytes, unchanged: false};
      } catch (e) {
        // Do not log arbitrary response bodies, signed CDN URLs or credentials.
        if (e instanceof Error && /^(Source HTTP|Oversized|Stream byte|Listing pagination|304 without|Redirect refused|Host or endpoint|Outbound URL)/.test(e.message)) throw e;
        throw new Error('Source transport unavailable or timed out; deferred without retry');
      } finally { clearTimeout(timer); }
    }
    throw new Error('Redirect cap exceeded');
  }
}
