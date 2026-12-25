import { isAbsolute, relative, resolve, win32 } from 'node:path';

/** The single default for databases, snapshots, packages, reports and caches. */
export const DEFAULT_DATA_ROOT = '/mnt/trace-data/local-acquisition';

/**
 * Resolve an operator-supplied data root without silently falling back to a
 * Windows volume.  The legacy D:-only rule remains available on Windows, but
 * Linux accepts ordinary absolute POSIX paths (including /mnt/trace-data).
 */
export function validateDataRoot(
  input = process.env.TRACE_LOCAL_DATA_ROOT ?? DEFAULT_DATA_ROOT,
  platform = process.platform,
): string {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) {
    throw new Error('TRACE_LOCAL_DATA_ROOT must be a non-empty absolute path');
  }
  if (platform === 'win32') {
    if (!/^D:[\\/]/i.test(input) || input.startsWith('\\\\')) {
      throw new Error('Windows TRACE storage must use an absolute D: path');
    }
    const target = win32.resolve(input);
    if (target.toLowerCase() === 'd:\\') throw new Error('Use a dedicated data folder, not the volume root');
    return target;
  }
  if (!isAbsolute(input) || /^[a-z]:[\\/]/i.test(input) || input.includes('\\')) {
    throw new Error('Linux TRACE storage must use an absolute POSIX path');
  }
  return resolve(input);
}

export function resolveDataRoot(input?: string): string {
  return validateDataRoot(input);
}

/** Join a relative artifact name below root and reject root escapes. */
export function dataPath(root: string, ...parts: string[]): string {
  if (parts.some((part) => !part || part.includes('\0') || isAbsolute(part))) {
    throw new Error('Invalid relative data path');
  }
  const target = resolve(root, ...parts);
  const base = resolve(root);
  const fromRoot = relative(base, target);
  if (!fromRoot || fromRoot === '..' || fromRoot.startsWith('../') || fromRoot.startsWith('..\\') || isAbsolute(fromRoot)) {
    throw new Error('Data path escapes TRACE_LOCAL_DATA_ROOT');
  }
  return target;
}
