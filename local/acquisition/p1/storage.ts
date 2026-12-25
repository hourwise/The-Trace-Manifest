import { existsSync, mkdirSync, realpathSync, readdirSync, statfsSync, statSync, lstatSync } from 'node:fs';
import { dirname, join, resolve, win32 } from 'node:path';

export const DEFAULT_DATA_ROOT = 'D:\\TRACE\\local-acquisition';
export function validateDataRoot(input: string, platform = process.platform): string {
  if (!input || input.includes('\0')) throw new Error('TRACE_LOCAL_DATA_ROOT is required');
  if (platform !== 'win32') {
    if (!input.startsWith('/mnt/d/')) throw new Error('Linux storage must explicitly use the D: mount /mnt/d/');
    return resolve(input);
  }
  if (!/^D:[\\/]/i.test(input) || input.startsWith('\\\\')) throw new Error('TRACE storage must be an absolute D: path; no fallback');
  const target = win32.resolve(input);
  if (target.toLowerCase() === 'd:\\') throw new Error('Use a dedicated data folder, not the volume root');
  return target;
}
export class Storage {
  readonly root: string;
  readonly ceiling: number;
  readonly headroom: number;
  constructor(input = process.env.TRACE_LOCAL_DATA_ROOT ?? DEFAULT_DATA_ROOT,
    ceiling = Number(process.env.TRACE_LOCAL_STORAGE_MAX_BYTES ?? 4 * 1024 ** 3),
    headroom = Number(process.env.TRACE_LOCAL_MIN_FREE_BYTES ?? 8 * 1024 ** 3)) {
    this.root = validateDataRoot(input); this.ceiling = ceiling; this.headroom = headroom;
    if (![ceiling,headroom].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Invalid disk ceiling/headroom');
    let ancestor = this.root;
    while (!existsSync(ancestor)) ancestor = dirname(ancestor);
    this.checkRealPath(ancestor);
    mkdirSync(this.root,{recursive:true}); this.checkRealPath(this.root);
    for (const name of ['state','snapshots','packages','reports','logs','tmp','cache/huggingface','cache/models','cache/npm','backups']) {const path=this.path(name);mkdirSync(path,{recursive:true});this.checkRealPath(path);}
    Object.assign(process.env,this.environment());
  }
  private checkRealPath(path: string): void {
    const real = realpathSync.native(path);
    if (process.platform === 'win32' && !/^D:[\\/]/i.test(real)) throw new Error('Storage junction resolves outside D:');
  }
  path(relative: string): string {
    const path=resolve(this.root,relative);
    if (path===this.root || !path.toLowerCase().startsWith(this.root.toLowerCase()+'\\') && !path.startsWith(this.root+'/')) throw new Error('Storage path escapes root');
    let parent=existsSync(path)?path:dirname(path);while(!existsSync(parent))parent=dirname(parent);this.checkRealPath(parent);
    const realParent=realpathSync.native(parent),realRoot=realpathSync.native(this.root);
    if(realParent.toLowerCase()!==realRoot.toLowerCase()&&!realParent.toLowerCase().startsWith(realRoot.toLowerCase()+'\\')&&!realParent.startsWith(realRoot+'/'))throw new Error('Storage junction escapes configured root');
    return path;
  }
  environment(): NodeJS.ProcessEnv {
    const temp=this.path('tmp'),safe=(p:string):string=>this.path(p);
    return {TRACE_LOCAL_DATA_ROOT:this.root,TEMP:temp,TMP:temp,TMPDIR:temp,
      HF_HOME:safe('cache/huggingface'),HF_HUB_CACHE:safe('cache/huggingface/hub'),
      TRANSFORMERS_CACHE:safe('cache/huggingface/transformers'),XDG_CACHE_HOME:safe('cache'),
      TORCH_HOME:safe('cache/models/torch'),LLAMA_CACHE:safe('cache/models/llama'),npm_config_cache:safe('cache/npm')};
  }
  usage(): number {
    const walk=(dir:string):number=>readdirSync(dir,{withFileTypes:true}).reduce((n,e)=>{
      const p=join(dir,e.name);if(lstatSync(p).isSymbolicLink())throw new Error('Data root contains a symbolic link');
      return n+(e.isDirectory()?walk(p):statSync(p).size);
    },0);
    return walk(this.root);
  }
  check(expectedBytes=64*1024**2): {root:string;free_bytes:number;used_bytes:number;ceiling_bytes:number;headroom_bytes:number;expected_bytes:number} {
    if(!Number.isSafeInteger(expectedBytes)||expectedBytes<0)throw new Error('Invalid storage estimate');
    const fs=statfsSync(this.root),free=fs.bavail*fs.bsize,used=this.usage();
    if(free-expectedBytes<this.headroom || used+expectedBytes>this.ceiling)throw new Error('Storage ceiling or free-space headroom reached; stopped without deleting evidence');
    return {root:this.root,free_bytes:free,used_bytes:used,ceiling_bytes:this.ceiling,headroom_bytes:this.headroom,expected_bytes:expectedBytes};
  }
}
