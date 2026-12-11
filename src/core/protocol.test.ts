import { describe, expect, it } from 'vitest';
import {
    CHUNK_HEADER_BYTES,
    decodeChunk,
    encodeChunk,
    encodeControl,
    parseControl,
    takeFitting,
    wireBytes,
} from './protocol';

describe('chunk frame codec', () => {
    it('round-trips index, offset and payload', () => {
        const payload = new Uint8Array([1, 2, 3, 250, 0, 99]);
        const buf = encodeChunk(42, 1024 * 1024 * 1024 + 7, payload);
        const frame = decodeChunk(buf);
        expect(frame).not.toBeNull();
        expect(frame!.index).toBe(42);
        expect(frame!.offset).toBe(1024 * 1024 * 1024 + 7);
        expect([...frame!.payload]).toEqual([...payload]);
    });

    it('carries an item number past what two bytes can hold', () => {
        for (const index of [65_535, 65_536, 70_000, 0xffffff]) {
            expect(decodeChunk(encodeChunk(index, 0, new Uint8Array(1)))?.index).toBe(index);
        }
    });

    it('copies the payload (independent of the source buffer)', () => {
        const payload = new Uint8Array([9, 9, 9]);
        const buf = encodeChunk(0, 0, payload);
        const frame = decodeChunk(buf)!;
        new Uint8Array(buf, CHUNK_HEADER_BYTES).fill(0); // mutate original after decode
        expect([...frame.payload]).toEqual([9, 9, 9]);
    });

    it('rejects too-short or wrong-type buffers', () => {
        expect(decodeChunk(new ArrayBuffer(4))).toBeNull();
        const bad = new ArrayBuffer(CHUNK_HEADER_BYTES + 1);
        new DataView(bad).setUint8(0, 0x99);
        expect(decodeChunk(bad)).toBeNull();
    });
});

describe('control message codec', () => {
    it('round-trips a batch', () => {
        const msg = encodeControl({
            t: 'batch',
            items: [{ i: 0, id: 'x', name: 'a.txt', size: 10, mime: 'text/plain', kind: 'file' }],
        });
        const parsed = parseControl(msg);
        expect(parsed?.t).toBe('batch');
    });

    it('rejects non-JSON and unknown types', () => {
        expect(parseControl('not json')).toBeNull();
        expect(parseControl(JSON.stringify({ t: 'evil' }))).toBeNull();
        expect(parseControl(JSON.stringify({ nope: 1 }))).toBeNull();
        expect(parseControl('null')).toBeNull();
        expect(parseControl('42')).toBeNull();
        expect(parseControl(JSON.stringify({ t: 7 }))).toBeNull();
    });
});

describe('splitting a list over several messages', () => {
    const envelope = { t: 'resume', items: [] } as const;
    const size = (items: unknown[]): number => wireBytes(JSON.stringify({ ...envelope, items }));

    it('takes only as many entries as fit, measured in UTF-8 bytes', () => {
        const queue = Array.from({ length: 10 }, () => ({ name: 'я'.repeat(20) }));
        const budget = 200;

        const part = takeFitting(queue, { ...envelope, items: [] }, budget);

        expect(part.length).toBeGreaterThan(1);
        expect(size(part)).toBeLessThanOrEqual(budget);
        expect(size([...part, queue[0]])).toBeGreaterThan(budget);
        expect(queue).toHaveLength(10 - part.length);
    });

    it('always takes one, so a long entry cannot stall the list', () => {
        const queue = ['x'.repeat(500)];

        expect(takeFitting(queue, { ...envelope, items: [] }, 100)).toHaveLength(1);
        expect(queue).toEqual([]);
    });
});
