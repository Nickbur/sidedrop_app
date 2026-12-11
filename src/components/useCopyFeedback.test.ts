import { describe, expect, it, vi } from 'vitest';
import { useCopyFeedback } from './useCopyFeedback';
import { stubClipboard } from '../test/fakes';

/** Copying must not claim success it didn't have, and "Copied" belongs to the button pressed last. */

describe('useCopyFeedback', () => {
    it('names the button that copied, then clears the name after a moment', async () => {
        vi.useFakeTimers();
        const writeText = stubClipboard();
        const { copied, failed, copy } = useCopyFeedback();

        await copy('link', 'https://sidedrop.test/r/r-1');

        expect(writeText).toHaveBeenCalledWith('https://sidedrop.test/r/r-1');
        expect(copied.value).toBe('link');
        expect(failed.value).toBe(false);
        await vi.advanceTimersByTimeAsync(1600);
        expect(copied.value).toBeNull();
    });

    it('gives a second copy its full moment, from the same button or another', async () => {
        vi.useFakeTimers();
        stubClipboard();
        const { copied, copy } = useCopyFeedback();

        await copy('code', 'K7Q2XM');
        await vi.advanceTimersByTimeAsync(1000);
        await copy('code', 'K7Q2XM');
        await vi.advanceTimersByTimeAsync(1000);

        expect(copied.value).toBe('code');
    });

    it('reports a blocked clipboard until a copy works', async () => {
        const { copied, failed, copy } = useCopyFeedback();
        stubClipboard('blocked');

        await copy('link', 'x');
        expect(failed.value).toBe(true);
        expect(copied.value).toBeNull();

        stubClipboard();
        await copy('link', 'x');
        expect(failed.value).toBe(false);
        expect(copied.value).toBe('link');
    });
});
