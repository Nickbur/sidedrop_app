import { describe, expect, it } from 'vitest';
import { createRateTracker } from './rate';
import { item } from '../test/fixtures';
import type { TransferItem } from './types';

/**
 * The figures under "Speed" and "Time left". The clock is handed in, so each test states exactly when
 * the list was looked at and how many bytes had moved by then.
 */

const MB = 1024 * 1024;

function meter(base: Partial<TransferItem> = {}) {
    const tracker = createRateTracker();
    return {
        tracker,
        at(ms: number, patch: Partial<TransferItem>): TransferItem {
            return tracker.annotate([item({ size: 100 * MB, ...base, ...patch })], ms)[0]!;
        },
    };
}

describe('rate tracker: receiving', () => {
    it('has no speed or time left until a second of transfer has been seen', () => {
        const m = meter();

        expect(m.at(0, { transferred: 0 })).toMatchObject({ speed: 0, eta: Infinity });
        expect(m.at(500, { transferred: MB })).toMatchObject({ speed: 0, eta: Infinity });
        expect(m.at(1000, { transferred: 2 * MB })).toMatchObject({ speed: 2 * MB, eta: 49 });
    });

    it('moves towards each new sample instead of jumping to it', () => {
        const m = meter();
        m.at(0, { transferred: 0 });
        m.at(1000, { transferred: 10 * MB });

        const next = m.at(2000, { transferred: 30 * MB });

        expect(next.speed).toBe(10 * MB + 0.4 * (20 * MB - 10 * MB));
        expect(next.eta).toBeCloseTo((70 * MB) / next.speed);
    });

    it('holds the figure between samples while the time left keeps up with the bytes', () => {
        const m = meter();
        m.at(0, { transferred: 0 });
        m.at(1000, { transferred: 10 * MB });

        const between = m.at(1400, { transferred: 20 * MB });

        expect(between).toMatchObject({ speed: 10 * MB, eta: 8 });
    });

    it('does not count the wait for the first bytes against the speed', () => {
        const m = meter();
        m.at(0, { transferred: 0 });
        m.at(60_000, { transferred: 0 });

        expect(m.at(61_000, { transferred: 4 * MB }).speed).toBe(4 * MB);
    });

    it('holds the figure through the gaps of a slow link and measures over the whole gap', () => {
        const m = meter();
        m.at(0, { transferred: 0 });
        m.at(1000, { transferred: 1000 });

        for (let ms = 1500; ms <= 4000; ms += 500) expect(m.at(ms, { transferred: 1000 }).speed).toBe(1000);

        // 5000 bytes over the five seconds since the last sample, not over the last half second.
        expect(m.at(6000, { transferred: 6000 }).speed).toBe(1000);
    });

    it('shows nothing after ten seconds without a byte, and picks up again', () => {
        const m = meter();
        m.at(0, { transferred: 0 });
        m.at(1000, { transferred: 1000 });

        expect(m.at(10_999, { transferred: 1000 }).speed).toBe(1000);
        expect(m.at(11_000, { transferred: 1000 })).toMatchObject({ speed: 0, eta: Infinity });
        expect(m.at(21_000, { transferred: 21_000 }).speed).toBeGreaterThan(0);
    });

    it.each(['paused', 'queued', 'ready', 'canceled'] as const)(
        'shows nothing for a %s file and starts afresh when it moves again',
        (status) => {
            const m = meter();
            m.at(0, { transferred: 0 });
            m.at(1000, { transferred: 10 * MB });

            expect(m.at(1500, { transferred: 10 * MB, status })).toMatchObject({ speed: 0, eta: Infinity });
            expect(m.at(9000, { transferred: 11 * MB })).toMatchObject({ speed: 0, eta: Infinity });
        },
    );

    it('forgets everything when cleared', () => {
        const m = meter();
        m.at(0, { transferred: 0 });
        m.at(1000, { transferred: MB });

        m.tracker.clear();

        expect(m.at(1100, { transferred: 2 * MB }).speed).toBe(0);
    });
});

describe('rate tracker: sending', () => {
    it('measures what the receiver confirmed, not what was handed to the channel', () => {
        const m = meter({ dir: 'send' });
        m.at(0, { transferred: 8 * MB, confirmed: 0 });

        const next = m.at(1000, { transferred: 16 * MB, confirmed: 2 * MB });

        expect(next).toMatchObject({ speed: 2 * MB, eta: 49 });
    });

    it('measures what was sent while there is no confirmation yet', () => {
        const m = meter({ dir: 'send' });
        m.at(0, { transferred: 0 });

        expect(m.at(1000, { transferred: 5 * MB }).speed).toBe(5 * MB);
    });

    it('keeps its figure when the first confirmation sets the count back', () => {
        const m = meter({ dir: 'send' });
        m.at(0, { transferred: 0 });
        m.at(1000, { transferred: 8 * MB });

        const confirmed = m.at(2000, { transferred: 12 * MB, confirmed: MB });
        expect(confirmed.speed).toBe(8 * MB);

        expect(m.at(3000, { transferred: 14 * MB, confirmed: 9 * MB }).speed).toBe(8 * MB);
    });
});
