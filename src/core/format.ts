const UNITS = ['kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'petabyte'];

const formatters = new Map<string, Intl.NumberFormat>();

// A formatter is costly to build and the table asks for one per cell at every refresh.
function formatter(locale: string, unit: string, unitDisplay: 'short' | 'narrow', digits: number): Intl.NumberFormat {
    const key = `${locale} ${unit} ${unitDisplay} ${digits}`;
    let found = formatters.get(key);
    if (!found) {
        found = new Intl.NumberFormat(locale, {
            style: 'unit',
            unit,
            unitDisplay,
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
        });
        formatters.set(key, found);
    }
    return found;
}

// The narrow form of a byte is the one that reads "B" (the short one is "512 byte"), and some languages write
// it against the number, unlike "4.0 MB".
function withSpace(parts: Intl.NumberFormatPart[]): string {
    return parts
        .map((part, i) => (part.type === 'unit' && parts[i - 1]?.type !== 'literal' ? ` ${part.value}` : part.value))
        .join('');
}

/** A size in 1024 steps, in the reader's language. `suffix` turns it into a rate ("-per-second"). */
function formatSize(n: number, locale: string, digits: number, suffix: string): string {
    if (n < 1024) return withSpace(formatter(locale, `byte${suffix}`, 'narrow', 0).formatToParts(Math.round(n)));
    let value = n / 1024;
    let i = 0;
    while (value >= 1024 && i < UNITS.length - 1) {
        value /= 1024;
        i += 1;
    }
    return formatter(locale, `${UNITS[i]}${suffix}`, 'short', digits).format(value);
}

export function formatBytes(n: number, locale: string, digits = 1): string {
    if (!Number.isFinite(n) || n < 0) return '-';
    return formatSize(n, locale, digits, '');
}

export function formatSpeed(bytesPerSecond: number, locale: string): string {
    if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '-';
    return formatSize(bytesPerSecond, locale, 1, '-per-second');
}

export function formatEta(seconds: number, locale: string): string {
    if (!Number.isFinite(seconds) || seconds < 0) return '-';
    const part = (value: number, unit: string): string => formatter(locale, unit, 'narrow', 0).format(value);
    const s = Math.round(seconds);
    if (s < 60) return part(s, 'second');
    const m = Math.floor(s / 60);
    if (m < 60) return `${part(m, 'minute')} ${part(s % 60, 'second')}`;
    return `${part(Math.floor(m / 60), 'hour')} ${part(m % 60, 'minute')}`;
}

export function percent(transferred: number, size: number): number {
    if (size <= 0) return transferred > 0 ? 100 : 0;
    return Math.min(100, Math.floor((transferred / size) * 100));
}
