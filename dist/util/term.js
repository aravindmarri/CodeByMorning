/** Terminal styling with graceful fallback when colour or Unicode is unavailable. */
export function detectStyle(stream = process.stdout, env = process.env) {
    const forced = env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0';
    const disabled = env.NO_COLOR !== undefined || env.TERM === 'dumb' || env.CBM_NO_COLOR !== undefined;
    const color = !disabled && (forced || Boolean(stream.isTTY));
    const unicode = env.CBM_ASCII === undefined && (process.platform !== 'win32' || Boolean(env.WT_SESSION) || env.TERM_PROGRAM !== undefined || Boolean(env.TERM));
    return { color, unicode };
}
const CODES = {
    bold: 1,
    dim: 2,
    red: 31,
    green: 32,
    yellow: 33,
    blue: 34,
    magenta: 35,
    cyan: 36,
    gray: 90,
};
export class Painter {
    style;
    constructor(style) {
        this.style = style;
    }
    paint(text, ...tones) {
        if (!this.style.color || tones.length === 0)
            return text;
        return `\u001b[${tones.map((t) => CODES[t]).join(';')}m${text}\u001b[0m`;
    }
    /** Semantic colours used everywhere: green verified, amber attention, red failed, cyan info. */
    ok(text) {
        return this.paint(text, 'green');
    }
    warn(text) {
        return this.paint(text, 'yellow');
    }
    bad(text) {
        return this.paint(text, 'red');
    }
    info(text) {
        return this.paint(text, 'cyan');
    }
    dim(text) {
        return this.paint(text, 'gray');
    }
    bold(text) {
        return this.paint(text, 'bold');
    }
    get sym() {
        return this.style.unicode
            ? { ok: '✓', warn: '!', bad: '✗', dot: '•', arrow: '→', line: '─', pending: '○', sun: '☀' }
            : { ok: '+', warn: '!', bad: 'x', dot: '*', arrow: '->', line: '-', pending: 'o', sun: '*' };
    }
    rule(width = 60) {
        return this.dim(this.sym.line.repeat(width));
    }
}
export function stripAnsi(text) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are control characters by definition.
    return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
}
export function pad(text, width) {
    const visible = stripAnsi(text).length;
    return visible >= width ? text : text + ' '.repeat(width - visible);
}
