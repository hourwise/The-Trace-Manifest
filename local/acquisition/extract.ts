import { candidate, canonical, integer, object, RELEASE_LABELS, text, verifyCandidate } from './core.ts';
import type { Candidate, Document, Json } from './core.ts';
import type { Header } from './gguf.ts';

export const LABELS = RELEASE_LABELS;
export type Label = typeof LABELS[number];
export interface Bullet {start: number; end: number; quote: string}
export function releaseBullets(body: string, stripLlamaTemplate=false): Bullet[] {
  const templateStart=stripLlamaTemplate?body.search(/\n\*\*Website:\*\*/):-1;
  const text=templateStart<0?body:body.slice(0,templateStart);
  const contributors=text.search(/^##? New Contributors\s*$/m);
  const changes=contributors<0?text:text.slice(0,contributors);
  return [...changes.matchAll(/^\s*[-*]\s+([^\r\n]+)$/gm)].map(m => {
    const quote = m[1], start = m.index! + m[0].indexOf(quote);
    return {start, end: start + quote.length, quote};
  }).filter(b => !/^\[?download|^sha256|^\|/i.test(b.quote) && !/https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//.test(b.quote));
}
export function labelBullet(quote: string): Label | null {
  if (/\bbreaking\b|^remove[sd]?\b/i.test(quote)) return 'breaking';
  if (/\bdeprecat/i.test(quote)) return 'deprecates';
  if (/\bfix(?:es|ed)?\b|\bregress(?:ion)?\b|\brevert\b/i.test(quote)) return 'fixes';
  if (/\badd(?:s|ed)?\b|\bsupport(?:s|ed)?\b|^feat(?:\([^)]*\))?:/i.test(quote)) return 'adds_support';
  if (/^docs(?:\([^)]*\))?:/i.test(quote)) return 'documentation';
  return null;
}
export function extract(doc: Document): {candidates: Candidate[]; unmatched: Bullet[]; matched: number; total: number} {
  const input = JSON.parse(doc.body), records: Candidate[] = [], unmatched: Bullet[] = [];
  let matched = 0, total = 0;
  const add = (type: string, field: string, value: Json, pointer: string): void => { records.push(candidate(doc, type, field, value, {kind: 'json_pointer', pointer})); };
  if (doc.media === 'gguf') {
    const v = object(input), header = object(v.header) as unknown as Header;
    integer(v.file_size); integer(header.header_bytes, 16777216);
    for (const f of header.facts) records.push(candidate(doc, 'artefact_header', f.key, f.value, {kind: 'binary_span', start: f.start, end: f.end}));
    // Tensor descriptions and array digests are parsed, never executed. They
    // remain source snapshots; no inference about RAM/speed/compatibility.
  } else if (doc.path.startsWith('release/')) {
    const r = object(input);
    for (const k of ['id','tag_name','commit_sha','published_at','prerelease','name']) if (r[k] !== null && r[k] !== undefined) add('runtime_release', k, r[k], `/${k}`);
    for (const [i,a] of (r.assets as any[]).entries()) for (const k of ['id','name','size','digest','browser_download_url']) if (a[k] !== null) add('release_asset', k, a[k], `/assets/${i}/${k}`);
    const body = r.body as string;
    for (const b of releaseBullets(body,doc.source_id==='github:ggml-org/llama.cpp')) {
      total++; const label = labelBullet(b.quote);
      if (!label) { unmatched.push(b); continue; }
      matched++;
      records.push(candidate(doc, 'release_change', 'change', {label, quote: b.quote}, {kind: 'text_span', pointer: '/body', ...b}));
    }
  } else if (doc.path === 'model') {
    const m = object(input);
    for (const k of ['id','sha','pipeline_tag','library_name']) if (m[k] !== undefined && m[k] !== null) add('model_release', k, m[k], `/${k}`);
    const card = object(m.cardData ?? {});
    for (const k of ['license','license_name','license_link','base_model','base_model_relation','pipeline_tag','library_name','tags']) if (card[k] !== undefined && card[k] !== null) add('model_card_metadata', k, card[k], `/cardData/${k}`);
  } else if (doc.path === 'tree') {
    if (!Array.isArray(input)) throw new Error('Invalid tree');
    for (const [i,f] of input.entries()) {
      if (f.type !== 'file') continue;
      for (const k of ['path','size','oid']) if (f[k] !== undefined) add('artefact_file', k, f[k], `/${i}/${k}`);
      if (f.lfs) for (const k of ['oid','size']) add('artefact_file', `lfs.${k}`, f.lfs[k], `/${i}/lfs/${k}`);
    }
  } else if (doc.path === 'config.json') {
    const config = object(input);
    const fields = ['model_type','architectures','hidden_size','num_hidden_layers','num_attention_heads','num_key_value_heads','max_position_embeddings','torch_dtype','vocab_size','head_dim','full_attention_interval'];
    for (const k of fields) if (config[k] !== undefined && config[k] !== null) add('model_config', k, config[k], `/${k}`);
    for (const parent of ['text_config','vision_config']) if (config[parent]) for (const k of fields) if (config[parent][k] !== undefined && config[parent][k] !== null) add('model_config', `${parent}.${k}`, config[parent][k], `/${parent}/${k}`);
  } else throw new Error('Unknown document extraction task');
  records.sort((a,b) => a.candidate_id < b.candidate_id ? -1 : a.candidate_id > b.candidate_id ? 1 : 0);
  records.forEach(c => verifyCandidate(c, doc));
  return {candidates: records, unmatched, matched, total};
}
export const extractionBytes = (records: Candidate[]): string => records.map(canonical).join('\n') + (records.length ? '\n' : '');
