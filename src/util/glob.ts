import { toPosix } from './fs.js';

const cache = new Map<string, RegExp>();

/**
 * Minimal glob support: `**` crosses directories, `*` stays inside one path
 * segment, `?` matches one character. A pattern without a slash matches the
 * file name at any depth (like .gitignore). A trailing slash matches a directory.
 */
export function globToRegExp(pattern: string): RegExp {
  const cached = cache.get(pattern);
  if (cached) return cached;
  let glob = toPosix(pattern.trim()).replace(/^\.\//, '');
  if (glob.endsWith('/')) glob += '**';
  if (!glob.includes('/')) glob = `**/${glob}`;
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] as string;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 2;
        } else {
          source += '.*';
          i += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  const compiled = new RegExp(`^${source}$`, process.platform === 'win32' ? 'i' : '');
  cache.set(pattern, compiled);
  return compiled;
}

export function matchesAny(file: string, patterns: readonly string[]): string | undefined {
  const normalized = toPosix(file).replace(/^\.\//, '');
  return patterns.find((p) => globToRegExp(p).test(normalized));
}
