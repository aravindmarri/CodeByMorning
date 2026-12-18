import { toPosix } from './fs.js';
const cache = new Map();
/** Windows and macOS file systems ignore case by default, so `.ENV` and `.env` are the same file there. */
export function caseInsensitive(platform = process.platform) {
    return platform === 'win32' || platform === 'darwin';
}
/**
 * Minimal glob support: `**` crosses directories, `*` stays inside one path
 * segment, `?` matches one character. A pattern without a slash matches the
 * file name at any depth (like .gitignore). A trailing slash matches a directory.
 */
export function globToRegExp(pattern, platform = process.platform) {
    const ignoreCase = caseInsensitive(platform);
    const key = `${ignoreCase ? 'i' : 's'}:${pattern}`;
    const cached = cache.get(key);
    if (cached)
        return cached;
    let glob = toPosix(pattern.trim()).replace(/^\.\//, '');
    if (glob.endsWith('/'))
        glob += '**';
    if (!glob.includes('/'))
        glob = `**/${glob}`;
    let source = '';
    for (let i = 0; i < glob.length; i++) {
        const ch = glob[i];
        if (ch === '*') {
            if (glob[i + 1] === '*') {
                if (glob[i + 2] === '/') {
                    source += '(?:.*/)?';
                    i += 2;
                }
                else {
                    source += '.*';
                    i += 1;
                }
            }
            else {
                source += '[^/]*';
            }
        }
        else if (ch === '?') {
            source += '[^/]';
        }
        else {
            source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    const compiled = new RegExp(`^${source}$`, ignoreCase ? 'i' : '');
    cache.set(key, compiled);
    return compiled;
}
export function matchesAny(file, patterns, platform = process.platform) {
    const normalized = toPosix(file).replace(/^\.\//, '');
    return patterns.find((p) => globToRegExp(p, platform).test(normalized));
}
