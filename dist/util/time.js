import { UserError } from './errors.js';
/** Parse "90m", "6h", "1h30m", "45s" or a bare number of minutes. Returns milliseconds. */
export function parseDuration(text) {
    const trimmed = text.trim().toLowerCase();
    if (/^\d+(\.\d+)?$/.test(trimmed))
        return Math.round(Number(trimmed) * 60_000);
    const pattern = /(\d+(?:\.\d+)?)\s*(h|m|s)/g;
    let total = 0;
    let consumed = '';
    for (const match of trimmed.matchAll(pattern)) {
        const value = Number(match[1]);
        const unit = match[2];
        total += unit === 'h' ? value * 3_600_000 : unit === 'm' ? value * 60_000 : value * 1000;
        consumed += match[0];
    }
    if (total <= 0 || consumed.replace(/\s/g, '') !== trimmed.replace(/\s/g, '')) {
        throw new UserError(`Cannot read "${text}" as a duration. Use forms like 90m, 6h or 1h30m.`);
    }
    return Math.round(total);
}
/**
 * Parse a deadline. Accepts "07:00" or "7am" (the next time the local clock
 * shows that time) or a full ISO timestamp.
 */
export function parseUntil(text, now = new Date()) {
    const trimmed = text.trim().toLowerCase();
    const clock = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(trimmed);
    if (clock) {
        let hours = Number(clock[1]);
        const minutes = clock[2] ? Number(clock[2]) : 0;
        const meridiem = clock[3];
        if (meridiem === 'pm' && hours < 12)
            hours += 12;
        if (meridiem === 'am' && hours === 12)
            hours = 0;
        if (hours > 23 || minutes > 59)
            throw new UserError(`"${text}" is not a valid time of day.`);
        const target = new Date(now);
        target.setHours(hours, minutes, 0, 0);
        if (target.getTime() <= now.getTime())
            target.setDate(target.getDate() + 1);
        return target;
    }
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) {
        throw new UserError(`Cannot read "${text}" as a deadline. Use 07:00, 7am or an ISO timestamp.`);
    }
    if (parsed.getTime() <= now.getTime())
        throw new UserError(`The deadline "${text}" is already in the past.`);
    return parsed;
}
export function formatDuration(ms) {
    if (ms < 1000)
        return `${Math.max(0, Math.round(ms))}ms`;
    const totalSeconds = Math.round(ms / 1000);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    if (h > 0)
        return `${h}h ${String(m).padStart(2, '0')}m`;
    if (m > 0)
        return `${m}m ${String(s).padStart(2, '0')}s`;
    return `${s}s`;
}
export function formatClock(iso) {
    if (!iso)
        return '-';
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function nowIso() {
    return new Date().toISOString();
}
