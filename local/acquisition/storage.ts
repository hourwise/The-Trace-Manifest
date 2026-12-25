import { mkdirSync } from 'node:fs';
import { DEFAULT_DATA_ROOT, dataPath, validateDataRoot } from './paths.ts';

/**
 * Portable storage entry point for the new P0/triage/importer runtime.
 * Legacy p1/storage.ts is intentionally unchanged because its bytes are part
 * of the frozen R4 executor identity.
 */
export class LocalStorage {
  readonly root: string;

  constructor(input = process.env.TRACE_LOCAL_DATA_ROOT ?? DEFAULT_DATA_ROOT) {
    this.root = validateDataRoot(input);
    for (const directory of ['state', 'snapshots', 'packages', 'reports', 'logs', 'tmp', 'cache/huggingface', 'cache/models', 'cache/npm', 'backups']) {
      mkdirSync(this.path(directory), { recursive: true });
    }
  }

  path(...parts: string[]): string { return dataPath(this.root, ...parts); }

  environment(): NodeJS.ProcessEnv {
    const temp = this.path('tmp');
    const safe = (path: string): string => this.path(path);
    return {
      TRACE_LOCAL_DATA_ROOT: this.root, TEMP: temp, TMP: temp, TMPDIR: temp,
      HF_HOME: safe('cache/huggingface'), HF_HUB_CACHE: safe('cache/huggingface/hub'),
      TRANSFORMERS_CACHE: safe('cache/huggingface/transformers'), XDG_CACHE_HOME: safe('cache'),
      TORCH_HOME: safe('cache/models/torch'), LLAMA_CACHE: safe('cache/models/llama'), npm_config_cache: safe('cache/npm'),
    };
  }
}

export { LocalStorage as Storage };
export { DEFAULT_DATA_ROOT, dataPath, validateDataRoot } from './paths.ts';
