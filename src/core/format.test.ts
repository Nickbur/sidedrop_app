import { describe, expect, it } from 'vitest';
import { formatBytes, formatEta, formatSpeed, percent } from './format';

// Intl separates a number from its unit with a non-breaking space in some locales; the tests read it as a space.
const plain = (text: string): string => text.replace(/\s/g, ' ');
const bytes = (n: number, locale: string, digits?: number): string => plain(formatBytes(n, locale, digits));
const speed = (n: number, locale: string): string => plain(formatSpeed(n, locale));
const eta = (n: number, locale: string): string => plain(formatEta(n, locale));

describe('formatBytes', () => {
    it.each([
        [0, '0 B', '0 Б'],
        [29, '29 B', '29 Б'],
        [512, '512 B', '512 Б'],
        [1024, '1.0 kB', '1,0 кБ'],
        [1536, '1.5 kB', '1,5 кБ'],
        [1024 * 1024, '1.0 MB', '1,0 МБ'],
        [3.5 * 1024 ** 3, '3.5 GB', '3,5 ГБ'],
        [2 * 1024 ** 4, '2.0 TB', '2,0 ТБ'],
    ])("writes %d bytes in the reader's language", (n, english, russian) => {
        expect([bytes(n, 'en'), bytes(n, 'ru')]).toEqual([english, russian]);
    });

    it('stops at petabytes and honours the requested precision', () => {
        expect(bytes(2 * 1024 ** 5, 'en')).toBe('2.0 PB');
        expect(bytes(3 * 1024 ** 6, 'en')).toBe('3,072.0 PB');
        expect(bytes(1536, 'ru', 2)).toBe('1,50 кБ');
    });

    it('shows a dash for a negative or non-numeric size', () => {
        expect(bytes(-1, 'en')).toBe('-');
        expect(bytes(NaN, 'ru')).toBe('-');
    });
});

describe('formatSpeed', () => {
    it('writes a rate per second', () => {
        expect([speed(2048, 'en'), speed(2048, 'ru')]).toEqual(['2.0 kB/s', '2,0 кБ/c']);
        expect(speed(5.5 * 1024 * 1024, 'en')).toBe('5.5 MB/s');
        expect([speed(300, 'en'), speed(300, 'ru')]).toEqual(['300 B/s', '300 Б/c']);
    });

    it('shows a dash when nothing moves', () => {
        expect(speed(0, 'en')).toBe('-');
        expect(speed(Infinity, 'ru')).toBe('-');
    });
});

describe('formatEta', () => {
    it.each([
        [45, '45s', '45 с'],
        [59.6, '1m 0s', '1 мин 0 с'],
        [90, '1m 30s', '1 мин 30 с'],
        [3700, '1h 1m', '1 ч 1 мин'],
    ])('counts %d seconds in seconds, minutes or hours', (seconds, english, russian) => {
        expect([eta(seconds, 'en'), eta(seconds, 'ru')]).toEqual([english, russian]);
    });

    it('shows a dash for an unknown time left', () => {
        expect(eta(Infinity, 'en')).toBe('-');
        expect(eta(-1, 'ru')).toBe('-');
    });
});

describe('percent', () => {
    it('rounds down to whole percents and never passes 100', () => {
        expect(percent(0, 100)).toBe(0);
        expect(percent(50, 100)).toBe(50);
        expect(percent(100, 100)).toBe(100);
        expect(percent(999, 100)).toBe(100);
        expect(percent(5, 0)).toBe(100);
        expect(percent(0, 0)).toBe(0);
        expect(percent(999, 1000)).toBe(99);
    });
});
