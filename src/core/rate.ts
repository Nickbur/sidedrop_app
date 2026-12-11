import type { TransferItem } from './types';

// A sample about a second long, and each new one only nudging the estimate, keeps the figure readable.
const SAMPLE_MS = 1000;
const NEWEST_WEIGHT = 0.4;
// Confirmations come in steps, further apart than a sample on a slow link: only a long silence is a stall.
const STALL_MS = 10_000;

/** Where the current sample started, and the estimate so far (0 until the first sample). */
interface Meter {
    bytes: number;
    at: number;
    speed: number;
}

/** What counts as done: for a sent file, what the receiver confirmed, since the rest may still be in a buffer. */
function movedBytes(item: TransferItem): number {
    return item.dir === 'send' ? (item.confirmed ?? item.transferred) : item.transferred;
}

/**
 * Smoothed speed and time left per item. The caller passes the clock, so the figures depend only on what
 * it shows and when.
 */
export function createRateTracker() {
    const meters = new Map<string, Meter>();

    function speedOf(id: string, bytes: number, now: number): number {
        const meter = meters.get(id);
        // The first look, or a count that went back (a resume): there is nothing to compare with yet.
        if (!meter || bytes < meter.bytes) {
            meters.set(id, { bytes, at: now, speed: meter?.speed ?? 0 });
            return meter?.speed ?? 0;
        }
        const elapsed = now - meter.at;
        if (bytes === meter.bytes) {
            // Nothing has moved yet: the wait for the first bytes is not transfer time.
            if (meter.speed === 0) meter.at = now;
            // The sample stays open, so the next bytes are measured over the whole wait for them.
            return elapsed < STALL_MS ? meter.speed : 0;
        }
        if (elapsed < SAMPLE_MS) return meter.speed;
        const sample = ((bytes - meter.bytes) * 1000) / elapsed;
        const speed = meter.speed > 0 ? meter.speed + NEWEST_WEIGHT * (sample - meter.speed) : sample;
        meters.set(id, { bytes, at: now, speed });
        return speed;
    }

    return {
        /** Writes `speed` and `eta` into the items, which must be the caller's own copies. */
        annotate(items: TransferItem[], now: number): TransferItem[] {
            for (const item of items) {
                if (item.status !== 'active') {
                    meters.delete(item.id);
                    item.speed = 0;
                    item.eta = Infinity;
                    continue;
                }
                const bytes = movedBytes(item);
                item.speed = speedOf(item.id, bytes, now);
                item.eta = item.speed > 0 ? Math.max(0, item.size - bytes) / item.speed : Infinity;
            }
            return items;
        },
        clear(): void {
            meters.clear();
        },
    };
}
