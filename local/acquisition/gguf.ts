import { digest, integer, LIMITS, sha256 } from './core.ts';

export class IncompleteHeader extends Error {}
export interface HeaderFact { key: string; value: string | number | boolean; start: number; end: number }
export interface Header { version: number; tensor_count: number; metadata_count: number;
  header_bytes: number; facts: HeaderFact[]; arrays: {key: string; count: number; hash: string}[];
  tensors: {name: string; shape: number[]; ggml_type: number; offset: number}[] }

/** GGUF v2/v3 little endian; all reads and allocations checked first. No tensor data is read. */
export function parseGGUF(bytes: Uint8Array, fileSize = Number.MAX_SAFE_INTEGER): Header {
  if (bytes.length > LIMITS.header) throw new Error('Oversized GGUF header');
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  const need = (n: number): void => {
    integer(n, LIMITS.header);
    if (p + n > LIMITS.header) throw new Error('GGUF header cap exceeded');
    if (p + n > b.length) throw new IncompleteHeader('header_incomplete');
  };
  const u32 = (): number => { need(4); const n = b.readUInt32LE(p); p += 4; return n; };
  const u64 = (): number => {
    need(8); const n = b.readBigUInt64LE(p); p += 8;
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Unsafe GGUF integer');
    return Number(n);
  };
  const str = (retain = true): string => {
    const n = u64(); integer(n, 1_048_576); need(n);
    const s = retain ? new TextDecoder('utf-8', {fatal: true}).decode(b.subarray(p, p + n)) : '';
    p += n; return s;
  };
  const width: Record<number, number> = {0:1,1:1,2:2,3:2,4:4,5:4,6:4,7:1,10:8,11:8,12:8};
  const scalar = (type: number): string | number | boolean => {
    if (type === 8) return str();
    const n = width[type]; if (!n) throw new Error('Unknown GGUF value type');
    need(n); let v: number | string | boolean;
    switch(type) {
      case 0: v = b.readUInt8(p); break;
      case 1: v = b.readInt8(p); break;
      case 2: v = b.readUInt16LE(p); break;
      case 3: v = b.readInt16LE(p); break;
      case 4: v = b.readUInt32LE(p); break;
      case 5: v = b.readInt32LE(p); break;
      case 6: v = b.readFloatLE(p); break;
      case 7: if (b[p] > 1) throw new Error('Invalid GGUF boolean'); v = b[p] === 1; break;
      case 10: { const x = b.readBigUInt64LE(p); v = x <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(x) : x.toString(); break; }
      case 11: { const x = b.readBigInt64LE(p); v = x <= BigInt(Number.MAX_SAFE_INTEGER) && x >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(x) : x.toString(); break; }
      default: v = b.readDoubleLE(p);
    }
    p += n;
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('Nonfinite GGUF value');
    return v;
  };
  need(4); if (b.toString('ascii', 0, 4) !== 'GGUF') throw new Error('Invalid GGUF magic'); p = 4;
  const version = u32(); if (version !== 2 && version !== 3) throw new Error('Unsupported GGUF version/endian');
  const tensor_count = u64(), metadata_count = u64();
  integer(tensor_count, 100_000); integer(metadata_count, 4096);
  const facts: HeaderFact[] = [], arrays: Header['arrays'] = [], tensors: Header['tensors'] = [];
  const keys = new Set<string>();
  for (let i = 0; i < metadata_count; i++) {
    const start = p, key = str();
    if (!key || key.length > 1024 || keys.has(key)) throw new Error('Invalid/duplicate GGUF key');
    keys.add(key);
    const t = u32();
    if (t === 9) {
      const subtype = u32(), count = u64(); integer(count, 2 ** 24);
      const from = p;
      if (subtype === 8) { for (let j = 0; j < count; j++) str(false); }
      else {
        if (!width[subtype]) throw new Error('Unknown/nested GGUF array type');
        const length = width[subtype] * count; need(length); p += length;
      }
      arrays.push({key, count, hash: sha256(b.subarray(from, p))});
    } else if (key.includes('chat_template')) {
      if (t !== 8) throw new Error('Invalid chat template type');
      const from = p; str(false);
      // No executable template material is retained in parsed fields.
      arrays.push({key, count: p - from - 8, hash: sha256(b.subarray(from + 8, p))});
    } else {
      const value = scalar(t);
      if (key.startsWith('general.') || /\.(context_length|block_count|embedding_length|feed_forward_length|attention\.|expert_|full_attention_interval|ssm\.)/.test(key)) facts.push({key, value, start, end: p});
    }
  }
  const names = new Set<string>();
  for (let i = 0; i < tensor_count; i++) {
    const name = str(); if (names.has(name)) throw new Error('Duplicate tensor'); names.add(name);
    const dims = u32(); if (dims < 1 || dims > 4) throw new Error('Invalid tensor rank');
    const shape: number[] = [];
    for (let j = 0; j < dims; j++) { const n = u64(); if (!n) throw new Error('Zero tensor dimension'); shape.push(n); }
    const ggml_type = u32(); integer(ggml_type, 1024); const offset = u64();
    if (offset >= fileSize) throw new Error('Tensor offset outside file');
    tensors.push({name, shape, ggml_type, offset});
  }
  const alignment = facts.find(f => f.key === 'general.alignment')?.value ?? 32;
  if (typeof alignment !== 'number' || alignment < 1 || alignment > 4096 || !Number.isInteger(Math.log2(alignment))) throw new Error('Invalid GGUF alignment');
  const header_bytes = Math.ceil(p / alignment) * alignment;
  need(header_bytes - p);
  if (header_bytes > fileSize || tensors.some(t => t.offset % alignment !== 0 || header_bytes + t.offset >= fileSize)) throw new Error('Invalid tensor alignment or extent');
  return {version, tensor_count, metadata_count, header_bytes, facts, arrays, tensors};
}

export function validateRange(response: {status: number; headers: Headers; bytes: Uint8Array}, start: number, end: number, size: number): void {
  if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${start}-${end}/${size}` || response.bytes.length !== end - start + 1) throw new Error('Range ignored or mismatched; full downloads forbidden');
  if (response.headers.get('content-encoding') && response.headers.get('content-encoding') !== 'identity') throw new Error('Encoded range forbidden');
}
export function headerCacheKey(v: string): string { return digest(v); }
