/**
 * Pull a JSON object out of model output. Accepts a bare object, a fenced
 * code block, or prose with an object somewhere in it (the last balanced one wins).
 */
export function extractJsonObject(text) {
    const trimmed = text.trim();
    const direct = tryParse(trimmed);
    if (isObject(direct))
        return direct;
    for (const match of [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].reverse()) {
        const parsed = tryParse((match[1] ?? '').trim());
        if (isObject(parsed))
            return parsed;
    }
    for (let end = trimmed.lastIndexOf('}'); end >= 0; end = trimmed.lastIndexOf('}', end - 1)) {
        let depth = 0;
        let inString = false;
        for (let i = end; i >= 0; i--) {
            const ch = trimmed[i];
            if (ch === '"' && trimmed[i - 1] !== '\\')
                inString = !inString;
            if (inString)
                continue;
            if (ch === '}')
                depth++;
            else if (ch === '{') {
                depth--;
                if (depth === 0) {
                    const parsed = tryParse(trimmed.slice(i, end + 1));
                    if (isObject(parsed))
                        return parsed;
                    break;
                }
            }
        }
    }
    return undefined;
}
function tryParse(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
