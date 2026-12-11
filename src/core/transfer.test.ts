import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { decodeChunk, encodeChunk, encodeControl, type Control } from './protocol';
import { TransferEngine, type Channel, type SendSource, type Sink } from './transfer';
import type { ItemMeta, TransferItem } from './types';

class FakeChannel implements Channel {
    peer: FakeChannel | null = null;
    open = true;
    limit = Infinity;
    private sends = 0;
    private msgCb: ((d: string | ArrayBuffer) => void) | null = null;

    onMessage(cb: (d: string | ArrayBuffer) => void): void {
        this.msgCb = cb;
    }
    onDrain(): void {}
    setLowThreshold(): void {}
    bufferedAmount(): number {
        return 0;
    }
    maxMessageSize(): number {
        return 256 * 1024;
    }
    send(data: string | ArrayBuffer): void {
        const bytes = typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength;
        if (bytes > this.maxMessageSize()) throw new TypeError('message too large');
        if (!this.open) return;
        this.sends += 1;
        if (this.sends > this.limit) {
            this.open = false;
            if (this.peer) this.peer.open = false;
            return;
        }
        const peer = this.peer;
        if (!peer || !peer.open) return;
        const copy = typeof data === 'string' ? data : data.slice(0);
        queueMicrotask(() => {
            if (peer.open) peer.deliver(copy);
        });
    }
    deliver(data: string | ArrayBuffer): void {
        this.msgCb?.(data);
    }
}

function pair(): [FakeChannel, FakeChannel] {
    const a = new FakeChannel();
    const b = new FakeChannel();
    a.peer = b;
    b.peer = a;
    return [a, b];
}

class MemorySink implements Sink {
    readonly data: Uint8Array;
    received = 0;
    constructor(size: number) {
        this.data = new Uint8Array(size);
    }
    discarded = false;
    async writeAt(offset: number, d: Uint8Array): Promise<void> {
        this.data.set(d, offset);
        this.received = Math.max(this.received, offset + d.byteLength);
    }
    async close(): Promise<void> {}
    async discard(): Promise<void> {
        this.discarded = true;
    }
}

function bufSource(buf: Uint8Array): SendSource {
    return {
        size: buf.byteLength,
        async slice(s, e) {
            return buf.subarray(s, e);
        },
    };
}

function metaOf(name: string, buf: Uint8Array): Omit<ItemMeta, 'i'> {
    return { id: name, name, size: buf.byteLength, mime: 'application/octet-stream', kind: 'file' };
}

function waitUntil(pred: () => boolean, ms = 4000): Promise<void> {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const tick = (): void => {
            if (pred()) return resolve();
            if (Date.now() - start > ms) return reject(new Error('timeout'));
            setTimeout(tick, 4);
        };
        tick();
    });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const equal = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

describe('TransferEngine', () => {
    it('transfers multiple files intact', async () => {
        const received = new Map<string, MemorySink>();
        const [ca, cb] = pair();
        const engA = new TransferEngine(async (m) => new MemorySink(m.size));
        const engB = new TransferEngine(async (m) => {
            const s = new MemorySink(m.size);
            received.set(m.name, s);
            return s;
        });
        engA.attachChannel(ca);
        engB.attachChannel(cb);

        const a = new Uint8Array(randomBytes(300 * 1024));
        const b = new Uint8Array(randomBytes(70 * 1024));
        engA.enqueue([
            { meta: metaOf('a.bin', a), source: bufSource(a) },
            { meta: metaOf('b.bin', b), source: bufSource(b) },
        ]);

        await waitUntil(() =>
            engA
                .getItems()
                .filter((i) => i.dir === 'send')
                .every((i) => i.status === 'done'),
        );
        expect(received.has('a.bin') && received.has('b.bin')).toBe(true);
        expect(equal(received.get('a.bin')!.data, a)).toBe(true);
        expect(equal(received.get('b.bin')!.data, b)).toBe(true);
        const recvB = engB.getItems().filter((i) => i.dir === 'recv');
        expect(recvB.every((i) => i.status === 'ready')).toBe(true);
    });

    it('delivers text instantly', async () => {
        const [ca, cb] = pair();
        const engA = new TransferEngine(async (m) => new MemorySink(m.size));
        const engB = new TransferEngine(async (m) => new MemorySink(m.size));
        engA.attachChannel(ca);
        engB.attachChannel(cb);

        engA.sendText('note.txt', 'hello sidedrop - привет');
        await waitUntil(() => engB.getItems().some((i) => i.dir === 'recv' && i.kind === 'text'));
        const text = engB.getItems().find((i) => i.kind === 'text');
        expect(text?.text).toBe('hello sidedrop - привет');
        expect(text?.status).toBe('completed');
    });

    it('resumes a dropped transfer from where it left off', async () => {
        const received = new Map<string, MemorySink>();
        const [ca, cb] = pair();
        ca.limit = 6; // deliver hello + batch + a few chunks to B, then drop the link
        const engA = new TransferEngine(async (m) => new MemorySink(m.size));
        const engB = new TransferEngine(async (m) => {
            const s = new MemorySink(m.size);
            received.set(m.name, s);
            return s;
        });
        engA.attachChannel(ca);
        engB.attachChannel(cb);

        const big = new Uint8Array(randomBytes(800 * 1024));
        engA.enqueue([{ meta: metaOf('big.bin', big), source: bufSource(big) }]);

        // Let the partial burst land, then confirm it is partial.
        await sleep(30);
        const before = engB.getItems().find((i) => i.dir === 'recv')?.transferred ?? 0;
        expect(before).toBeGreaterThan(0);
        expect(before).toBeLessThan(big.byteLength);

        // Simulate the network switch: drop, then re-attach a fresh channel and resume.
        engA.detachChannel();
        engB.detachChannel();
        const [ca2, cb2] = pair();
        engA.attachChannel(ca2);
        engB.attachChannel(cb2);

        await waitUntil(() => engA.getItems().some((i) => i.dir === 'send' && i.status === 'done'));
        expect(equal(received.get('big.bin')!.data, big)).toBe(true);
        expect(engB.getItems()).toHaveLength(1);
    });
});

/**
 * The engine driven from one side only: a scripted channel records everything
 * the engine sends and lets the test play the other browser message by message,
 * so each control message and each failure path can be checked on its own.
 */
class ScriptedChannel implements Channel {
    readonly sent: Array<string | ArrayBuffer> = [];
    buffered = 0;
    max = 256 * 1024;
    threshold = 0;
    private msgCb: ((d: string | ArrayBuffer) => void) | null = null;
    private drainCb: (() => void) | null = null;

    send(data: string | ArrayBuffer): void {
        this.sent.push(data);
    }
    bufferedAmount(): number {
        return this.buffered;
    }
    maxMessageSize(): number {
        return this.max;
    }
    onMessage(cb: (d: string | ArrayBuffer) => void): void {
        this.msgCb = cb;
    }
    onDrain(cb: () => void): void {
        this.drainCb = cb;
    }
    setLowThreshold(bytes: number): void {
        this.threshold = bytes;
    }

    deliver(data: string | ArrayBuffer): void {
        this.msgCb?.(data);
    }
    control(msg: Control): void {
        this.deliver(encodeControl(msg));
    }
    drain(): void {
        this.drainCb?.();
    }
    controls(): Control[] {
        return this.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Control);
    }
    frames(): Array<{ index: number; offset: number; length: number }> {
        return this.sent
            .filter((d): d is ArrayBuffer => typeof d !== 'string')
            .map((d) => decodeChunk(d)!)
            .map((f) => ({ index: f.index, offset: f.offset, length: f.payload.byteLength }));
    }
}

/** A source whose reads stay pending until the test releases them, like a slow disk. */
function gatedSource(size: number): { source: SendSource; reads: Array<[number, number]>; release: () => void } {
    const reads: Array<[number, number]> = [];
    let pending: Array<() => void> = [];
    return {
        reads,
        source: {
            size,
            slice(s, e) {
                reads.push([s, e]);
                return new Promise((resolve) => pending.push(() => resolve(new Uint8Array(e - s))));
            },
        },
        release() {
            const now = pending;
            pending = [];
            for (const resolve of now) resolve();
        },
    };
}

const fileMeta = (id: string, size: number): Omit<ItemMeta, 'i'> => ({
    id,
    name: `${id}.bin`,
    size,
    mime: 'application/octet-stream',
    kind: 'file',
});

const zeros = (size: number): SendSource => bufSource(new Uint8Array(size));
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const sendItem = (engine: TransferEngine, id: string): TransferItem | undefined =>
    engine.getItems().find((it) => it.id === id && it.dir === 'send');
const recvItem = (engine: TransferEngine, id: string): TransferItem | undefined =>
    engine.getItems().find((it) => it.id === id && it.dir === 'recv');

function memorySinks(): {
    factory: (m: ItemMeta) => Promise<MemorySink & { closed: boolean }>;
    sinks: Map<string, MemorySink & { closed: boolean }>;
} {
    const sinks = new Map<string, MemorySink & { closed: boolean }>();
    return {
        sinks,
        factory: async (m) => {
            const sink = Object.assign(new MemorySink(m.size), { closed: false });
            sink.close = async () => {
                sink.closed = true;
            };
            sinks.set(m.id, sink);
            return sink;
        },
    };
}

/** Attaches a channel and lets the other browser introduce itself, as a real one does before anything else. */
async function connect(engine: TransferEngine, ch: ScriptedChannel, from = 'other-device'): Promise<void> {
    engine.attachChannel(ch);
    const own = ch.controls()[0] as Extract<Control, { t: 'hello' }>;
    ch.control({ t: 'hello', v: 1, session: from, peer: own.session });
    await settle();
}

describe('TransferEngine: attaching a channel', () => {
    it('introduces itself and asks to be told when the buffer drains to 1 MiB', () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        engine.attachChannel(ch);
        expect(ch.controls()).toEqual([{ t: 'hello', v: 1, session: expect.any(String) }]);
        expect(ch.threshold).toBe(1024 * 1024);
    });

    it('sends nothing about files until the other side has introduced itself', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        engine.attachChannel(ch);

        engine.enqueue([{ meta: fileMeta('a', 10), source: zeros(10) }]);
        await settle();

        expect(ch.sent).toHaveLength(1);
    });

    it('queues files offered before the other device is connected', () => {
        const engine = new TransferEngine(memorySinks().factory);
        const added: string[] = [];
        engine.emitter.on('added', (it) => added.push(`${it.id}:${it.status}`));

        engine.enqueue([
            { meta: fileMeta('a', 10), source: zeros(10) },
            { meta: fileMeta('empty', 0), source: zeros(0) },
        ]);

        expect(added).toEqual(['a:queued', 'empty:active']);
        expect(engine.getItems().map((it) => it.i)).toEqual([0, 1]);
    });

    it('announces new files and streams them in chunks capped by the message size', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        ch.max = 20 * 1024;
        await connect(engine, ch);

        engine.enqueue([{ meta: fileMeta('a', 50 * 1024), source: zeros(50 * 1024) }]);
        await settle();

        const chunk = 20 * 1024 - 12;
        expect(ch.controls().slice(1, 2)).toEqual([{ t: 'batch', items: [{ ...fileMeta('a', 50 * 1024), i: 0 }] }]);
        expect(ch.frames()).toEqual([
            { index: 0, offset: 0, length: chunk },
            { index: 0, offset: chunk, length: chunk },
            { index: 0, offset: 2 * chunk, length: 50 * 1024 - 2 * chunk },
        ]);
        expect(ch.controls().at(-1)).toEqual({ t: 'eof', i: 0 });
        expect(sendItem(engine, 'a')).toMatchObject({ status: 'active', transferred: 50 * 1024 });
    });

    it('never uses chunks smaller than 16 KiB or larger than 64 KiB', async () => {
        for (const [max, expected] of [
            [1000, 16 * 1024],
            [1024 * 1024, 64 * 1024],
        ] as const) {
            const engine = new TransferEngine(memorySinks().factory);
            const ch = new ScriptedChannel();
            ch.max = max;
            await connect(engine, ch);
            engine.enqueue([{ meta: fileMeta('a', 100 * 1024), source: zeros(100 * 1024) }]);
            await settle();
            expect(ch.frames()[0]?.length).toBe(expected);
        }
    });
});

describe('TransferEngine: flow control', () => {
    it('stops sending while the channel buffer is over 8 MiB and resumes on drain', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        ch.buffered = 9 * 1024 * 1024;
        await connect(engine, ch);
        engine.enqueue([{ meta: fileMeta('a', 1024), source: zeros(1024) }]);
        await settle();
        expect(ch.frames()).toEqual([]);

        ch.buffered = 0;
        ch.drain();
        await settle();
        expect(ch.frames()).toEqual([{ index: 0, offset: 0, length: 1024 }]);
    });

    it('pauses everything unfinished when the channel goes away, even mid-wait', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        ch.buffered = 9 * 1024 * 1024;
        await connect(engine, ch);
        engine.enqueue([{ meta: fileMeta('a', 1024), source: zeros(1024) }]);
        ch.control({ t: 'batch', items: [{ ...fileMeta('in', 10), i: 0 }] });
        await settle();

        engine.detachChannel();
        await settle();

        expect(sendItem(engine, 'a')?.status).toBe('paused');
        expect(recvItem(engine, 'in')?.status).toBe('paused');
        expect(ch.frames()).toEqual([]);
    });

    it('moves on to a new channel while waiting for the old one to drain', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const stuck = new ScriptedChannel();
        await connect(engine, stuck);
        stuck.buffered = 9 * 1024 * 1024;
        engine.enqueue([{ meta: fileMeta('a', 10), source: zeros(10) }]);
        await settle();

        const rebuilt = new ScriptedChannel();
        await connect(engine, rebuilt);

        expect(rebuilt.frames()).toEqual([{ index: 0, offset: 0, length: 10 }]);
    });

    it('fails the row of a file that cannot be read, tells the receiver and sends the rest', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);

        engine.enqueue([
            { meta: fileMeta('a', 10), source: { size: 10, slice: () => Promise.reject(new Error('NotReadable')) } },
            { meta: fileMeta('b', 10), source: zeros(10) },
        ]);
        await settle();
        // The receiver answers the cancel with its own: the row keeps saying what went wrong.
        ch.control({ t: 'cancel-recv', i: 0 });
        await settle();

        expect(sendItem(engine, 'a')).toMatchObject({ status: 'failed', error: 'read' });
        expect(ch.controls()).toContainEqual({ t: 'cancel-send', i: 0 });
        expect(ch.frames()).toEqual([{ index: 1, offset: 0, length: 10 }]);
    });

    it('leaves a file canceled when its read fails afterwards', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        await connect(engine, new ScriptedChannel());
        let refuse = (): void => undefined;
        const source: SendSource = {
            size: 10,
            slice: () => new Promise((_resolve, reject) => (refuse = () => reject(new Error('NotReadable')))),
        };
        engine.enqueue([{ meta: fileMeta('a', 10), source }]);
        await settle();

        engine.cancel('a');
        refuse();
        await settle();

        expect(sendItem(engine, 'a')?.status).toBe('canceled');
        expect(sendItem(engine, 'a')?.error).toBeUndefined();
    });

    it('keeps a file waiting for the next link when the channel refuses a chunk', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const closing = new ScriptedChannel();
        await connect(engine, closing);
        closing.send = () => {
            throw new Error('InvalidStateError');
        };

        engine.enqueue([{ meta: fileMeta('a', 10), source: zeros(10) }]);
        await settle();
        engine.detachChannel();
        const next = new ScriptedChannel();
        await connect(engine, next);

        expect(next.frames()).toEqual([{ index: 0, offset: 0, length: 10 }]);
        expect(sendItem(engine, 'a')?.error).toBeUndefined();
    });

    it('does not trip over a closing channel when it has something to tell the other side', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        engine.enqueue([{ meta: fileMeta('a', 10), source: gatedSource(10).source }]);
        ch.send = () => {
            throw new Error('InvalidStateError');
        };

        expect(() => engine.cancel('a')).not.toThrow();
        expect(sendItem(engine, 'a')?.status).toBe('canceled');
    });
});

describe('TransferEngine: receiving', () => {
    it('creates a sink per announced file, acknowledges progress and marks it ready', async () => {
        const { factory, sinks } = memorySinks();
        const engine = new TransferEngine(factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        const done: string[] = [];
        engine.emitter.on('done', (it) => done.push(it.id));

        const size = 300 * 1024;
        ch.control({ t: 'batch', items: [{ ...fileMeta('a', size), i: 4 }] });
        ch.control({ t: 'batch', items: [{ ...fileMeta('a', size), i: 4 }] });
        for (let offset = 0; offset < size; offset += 64 * 1024) {
            ch.deliver(encodeChunk(4, offset, new Uint8Array(Math.min(64 * 1024, size - offset)).fill(7)));
        }
        ch.control({ t: 'eof', i: 4 });
        await settle();

        expect(engine.getItems()).toHaveLength(1);
        expect(recvItem(engine, 'a')).toMatchObject({ status: 'ready', transferred: size, i: 4 });
        expect(sinks.get('a')?.data.every((b) => b === 7)).toBe(true);
        expect(sinks.get('a')?.closed).toBe(true);
        expect(ch.controls().slice(1)).toEqual([
            { t: 'ack', i: 4, recv: 256 * 1024 },
            { t: 'ack', i: 4, recv: size },
            { t: 'got', i: 4 },
        ]);
        expect(done).toEqual(['a']);
    });

    it('marks an empty file ready at once without a sink', async () => {
        const { factory, sinks } = memorySinks();
        const engine = new TransferEngine(factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);

        ch.control({ t: 'batch', items: [{ ...fileMeta('empty', 0), i: 0 }] });
        await settle();

        expect(recvItem(engine, 'empty')?.status).toBe('ready');
        expect(sinks.size).toBe(0);
        expect(ch.controls().at(-1)).toEqual({ t: 'got', i: 0 });
    });

    it('cleans a path the peer names, so it cannot climb out of the folder (zip-slip)', async () => {
        const { factory, sinks } = memorySinks();
        const engine = new TransferEngine(factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);

        ch.control({
            t: 'batch',
            items: [{ ...fileMeta('../../x.sh', 10), i: 0, relPath: '../../home/.ssh\\..\\authorized_keys' }],
        });
        await settle();

        const item = engine.getItems().find((it) => it.dir === 'recv');
        expect(item).toMatchObject({ name: '.._.._x.sh.bin', relPath: 'home/.ssh/authorized_keys' });
        expect([...sinks.keys()]).toHaveLength(1);
    });

    it('marks a file failed when no sink can be created for it', async () => {
        const engine = new TransferEngine(() => Promise.reject(new Error('QuotaExceededError')));
        const ch = new ScriptedChannel();
        await connect(engine, ch);

        ch.control({
            t: 'batch',
            items: [
                { ...fileMeta('a', 10), i: 0 },
                { ...fileMeta('b', 10), i: 1 },
            ],
        });
        ch.deliver(encodeChunk(0, 0, new Uint8Array(10)));
        await settle();

        expect(recvItem(engine, 'a')).toMatchObject({ status: 'failed', error: 'storage', transferred: 0 });
        expect(recvItem(engine, 'b')).toMatchObject({ status: 'failed', error: 'storage' });
    });

    it('fails a file whose chunk cannot be stored, tells the sender and takes the next one', async () => {
        const engine = new TransferEngine(async (m) => ({
            writeAt: async () => {
                if (m.id === 'a') throw new Error('QuotaExceededError');
            },
            close: async () => undefined,
            discard: async () => undefined,
        }));
        const ch = new ScriptedChannel();
        await connect(engine, ch);

        ch.control({
            t: 'batch',
            items: [
                { ...fileMeta('a', 20), i: 0 },
                { ...fileMeta('b', 20), i: 1 },
            ],
        });
        ch.deliver(encodeChunk(0, 0, new Uint8Array(10)));
        ch.deliver(encodeChunk(1, 0, new Uint8Array(20)));
        await settle();

        expect(recvItem(engine, 'a')).toMatchObject({ status: 'failed', error: 'storage' });
        expect(ch.controls()).toContainEqual({ t: 'cancel-recv', i: 0 });
        expect(recvItem(engine, 'b')?.status).toBe('ready');
    });

    it('leaves a file canceled when the write it cut off fails', async () => {
        let refuse = (): void => undefined;
        const engine = new TransferEngine(async () => ({
            writeAt: () => new Promise<void>((_resolve, reject) => (refuse = () => reject(new Error('aborted')))),
            close: async () => undefined,
            discard: async () => undefined,
        }));
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('a', 4), i: 0 }] });
        ch.deliver(encodeChunk(0, 0, new Uint8Array(4)));
        await settle();

        engine.cancel('a');
        refuse();
        await settle();

        expect(recvItem(engine, 'a')?.status).toBe('canceled');
    });

    it('drops a message the other side got wrong and goes on with the next', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);

        ch.deliver('{"t":"batch"}');
        ch.control({ t: 'text', id: 't', name: 'text.txt', content: 'still here' });
        await settle();

        expect(engine.getItems().map((it) => it.text)).toEqual(['still here']);
    });

    it('ignores chunks for unknown files, garbage frames and unknown control messages', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);

        ch.deliver(encodeChunk(9, 0, new Uint8Array(4)));
        ch.deliver(new ArrayBuffer(3));
        ch.deliver('{"t":"party"}');
        ch.control({ t: 'ack', i: 9, recv: 10 });
        ch.control({ t: 'got', i: 9 });
        ch.control({ t: 'cancel-send', i: 9 });
        ch.control({ t: 'cancel-recv', i: 9 });
        await settle();

        expect(engine.getItems()).toEqual([]);
        expect(ch.sent).toHaveLength(1);
    });

    it('keeps received text as a completed item with its content', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);

        ch.control({ t: 'text', id: 't1', name: 'text.txt', content: 'héllo' });
        ch.control({ t: 'text', id: 't2', name: 'text.txt', content: 'again' });
        await settle();

        const texts = engine.getItems();
        expect(texts.map((t) => [t.id, t.status, t.size, t.text, t.dir])).toEqual([
            ['t1', 'completed', 6, 'héllo', 'recv'],
            ['t2', 'completed', 5, 'again', 'recv'],
        ]);
        expect(new Set(texts.map((t) => t.i)).size).toBe(2);
        expect(texts.every((t) => t.i < 0)).toBe(true);
    });
});

describe('TransferEngine: completion', () => {
    it('marks a sent file delivered when the receiver confirms it, once', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        const done: string[] = [];
        engine.emitter.on('done', (it) => done.push(it.id));
        engine.enqueue([{ meta: fileMeta('a', 10), source: zeros(10) }]);
        await settle();

        ch.control({ t: 'got', i: 0 });
        ch.control({ t: 'got', i: 0 });
        await settle();

        expect(sendItem(engine, 'a')).toMatchObject({ status: 'done', transferred: 10 });
        expect(done).toEqual(['a']);
    });

    it('marks a zero-byte file delivered once the receiver confirms it', async () => {
        const [ca, cb] = pair();
        const sender = new TransferEngine(memorySinks().factory);
        const receiver = new TransferEngine(memorySinks().factory);
        sender.attachChannel(ca);
        receiver.attachChannel(cb);
        const done: string[] = [];
        sender.emitter.on('done', (it) => done.push(it.id));

        sender.enqueue([{ meta: fileMeta('empty', 0), source: zeros(0) }]);
        await waitUntil(() => recvItem(receiver, 'empty')?.status === 'ready');
        await settle();

        expect(sendItem(sender, 'empty')?.status).toBe('done');
        expect(done).toEqual(['empty']);
    });

    it('sends text instantly and records it as done', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        const done: string[] = [];
        engine.emitter.on('done', (it) => done.push(it.name));

        engine.sendText('text.txt', 'hi');

        const sent = ch.controls().at(-1) as Extract<Control, { t: 'text' }>;
        expect(sent).toMatchObject({ t: 'text', name: 'text.txt', content: 'hi' });
        expect(engine.getItems()[0]).toMatchObject({ id: sent.id, dir: 'send', status: 'done', text: 'hi' });
        expect(done).toEqual(['text.txt']);
    });

    it('falls back to a random id where crypto.randomUUID is missing', () => {
        vi.stubGlobal('crypto', {});
        const engine = new TransferEngine(memorySinks().factory);
        engine.sendText('a.txt', 'a');
        engine.sendText('b.txt', 'b');
        const [a, b] = engine.getItems();
        expect(a?.id).toMatch(/^[a-z0-9]+$/);
        expect(a?.id).not.toBe(b?.id);
    });
});

describe('TransferEngine: cancelling', () => {
    it('stops sending a file the sender cancels and tells the receiver', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        ch.buffered = 9 * 1024 * 1024;
        await connect(engine, ch);
        engine.enqueue([{ meta: fileMeta('a', 10), source: zeros(10) }]);
        await settle();

        engine.cancel('a');
        engine.cancel('a');
        ch.buffered = 0;
        ch.drain();
        await settle();

        expect(sendItem(engine, 'a')?.status).toBe('canceled');
        expect(ch.controls().filter((c) => c.t === 'cancel-send')).toEqual([{ t: 'cancel-send', i: 0 }]);
        expect(ch.frames()).toEqual([]);
    });

    it('keeps a file canceled while its next chunk is still being read', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        const gated = gatedSource(100 * 1024);
        engine.enqueue([{ meta: fileMeta('a', 100 * 1024), source: gated.source }]);
        await settle();
        expect(gated.reads).toEqual([[0, 64 * 1024]]);

        engine.cancel('a');
        gated.release();
        await settle();

        expect(sendItem(engine, 'a')?.status).toBe('canceled');
        expect(ch.frames()).toEqual([]);
    });

    it('stops sending when the receiver cancels', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        const gated = gatedSource(100 * 1024);
        engine.enqueue([{ meta: fileMeta('a', 100 * 1024), source: gated.source }]);
        await settle();

        ch.control({ t: 'cancel-recv', i: 0 });
        await settle();
        gated.release();
        await settle();

        expect(sendItem(engine, 'a')?.status).toBe('canceled');
        expect(ch.frames()).toEqual([]);
    });

    it('drops a file the receiver cancels, closes its sink and tells the sender', async () => {
        const { factory, sinks } = memorySinks();
        const engine = new TransferEngine(factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('a', 100), i: 2 }] });
        await settle();

        engine.cancel('a');
        ch.deliver(encodeChunk(2, 0, new Uint8Array(100)));
        await settle();

        expect(recvItem(engine, 'a')).toMatchObject({ status: 'canceled', transferred: 0 });
        expect(sinks.get('a')?.discarded).toBe(true);
        expect(ch.controls().at(-1)).toEqual({ t: 'cancel-recv', i: 2 });
    });

    it('drops an incoming file the sender cancels', async () => {
        const { factory, sinks } = memorySinks();
        const engine = new TransferEngine(factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('a', 100), i: 0 }] });
        ch.control({ t: 'cancel-send', i: 0 });
        await settle();

        expect(recvItem(engine, 'a')?.status).toBe('canceled');
        expect(sinks.get('a')?.discarded).toBe(true);
    });

    it('does nothing for finished, unknown or sink-less items', async () => {
        const engine = new TransferEngine(async () => {
            throw new Error('no sink');
        });
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('failed', 10), i: 0 }] });
        ch.control({ t: 'text', id: 'txt', name: 'text.txt', content: 'x' });
        await settle();
        const before = ch.sent.length;

        engine.cancel('nope');
        engine.cancel('txt');
        ch.control({ t: 'cancel-send', i: 0 });
        await settle();
        engine.cancel('failed');

        expect(recvItem(engine, 'failed')?.status).toBe('canceled');
        expect(ch.sent.length).toBe(before);
    });
});

describe('TransferEngine: resuming after a reconnect', () => {
    it('restarts each unfinished send from the last acknowledged byte', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const first = new ScriptedChannel();
        await connect(engine, first);
        engine.enqueue([
            { meta: fileMeta('a', 200 * 1024), source: zeros(200 * 1024) },
            { meta: fileMeta('b', 10), source: zeros(10) },
            { meta: fileMeta('c', 10), source: zeros(10) },
        ]);
        await settle();
        first.control({ t: 'ack', i: 0, recv: 64 * 1024 });
        first.control({ t: 'ack', i: 0, recv: 10 });
        first.control({ t: 'got', i: 1 });
        await settle();
        engine.cancel('c');
        engine.detachChannel();

        const second = new ScriptedChannel();
        await connect(engine, second);

        // The cancel is repeated, since it may have been made while there was no channel to carry it.
        expect(second.controls().slice(1, 3)).toEqual([
            { t: 'cancel-send', i: 2 },
            { t: 'batch', items: [{ ...fileMeta('a', 200 * 1024), i: 0 }] },
        ]);
        expect(second.frames()[0]).toEqual({ index: 0, offset: 64 * 1024, length: 64 * 1024 });
        expect(second.controls().at(-1)).toEqual({ t: 'eof', i: 0 });
        expect(sendItem(engine, 'a')?.status).toBe('active');
    });

    it('tells the sender how much of each unfinished file it already has', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const first = new ScriptedChannel();
        await connect(engine, first);
        first.control({
            t: 'batch',
            items: [
                { ...fileMeta('part', 100), i: 0 },
                { ...fileMeta('full', 10), i: 1 },
                { ...fileMeta('dropped', 10), i: 2 },
            ],
        });
        first.deliver(encodeChunk(0, 0, new Uint8Array(40)));
        first.deliver(encodeChunk(1, 0, new Uint8Array(10)));
        first.control({ t: 'cancel-send', i: 2 });
        await settle();
        engine.detachChannel();

        const second = new ScriptedChannel();
        await connect(engine, second);

        expect(second.controls()).toEqual([
            { t: 'hello', v: 1, session: expect.any(String), peer: 'other-device' },
            { t: 'resume', items: [{ i: 0, have: 40 }] },
        ]);
        expect(recvItem(engine, 'part')?.status).toBe('active');
        expect(recvItem(engine, 'full')?.status).toBe('ready');
    });

    it('sends nothing extra on a resume with nothing pending', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        await connect(engine, new ScriptedChannel());
        engine.detachChannel();

        const again = new ScriptedChannel();
        await connect(engine, again);

        expect(again.controls().map((c) => c.t)).toEqual(['hello']);
    });

    it("skips ahead to what the receiver reports it has, never past the file's end", async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        ch.buffered = 9 * 1024 * 1024;
        await connect(engine, ch);
        engine.enqueue([
            { meta: fileMeta('a', 100 * 1024), source: zeros(100 * 1024) },
            { meta: fileMeta('b', 10), source: zeros(10) },
            { meta: fileMeta('c', 10), source: zeros(10) },
        ]);
        engine.cancel('c');
        ch.control({ t: 'got', i: 1 });
        await settle();

        ch.buffered = 0;
        ch.control({
            t: 'resume',
            items: [
                { i: 0, have: 70 * 1024 },
                { i: 1, have: 5 },
                { i: 2, have: 5 },
                { i: 7, have: 5 },
            ],
        });
        ch.drain();
        await settle();
        expect(ch.frames()).toEqual([{ index: 0, offset: 70 * 1024, length: 30 * 1024 }]);

        ch.control({ t: 'resume', items: [{ i: 0, have: 999 * 1024 }] });
        await settle();
        expect(sendItem(engine, 'a')?.transferred).toBe(100 * 1024);
    });
});

describe('TransferEngine: the transfer list', () => {
    it('marks received items saved, and leaves sent ones and unknown ids alone', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('in', 0), i: 0 }] });
        engine.sendText('text.txt', 'x');
        await settle();
        const outId = engine.getItems().find((it) => it.dir === 'send')!.id;

        engine.markSaved('in');
        engine.markSaved(outId);
        engine.markSaved('nope');

        expect(recvItem(engine, 'in')?.status).toBe('done');
        expect(sendItem(engine, outId)?.status).toBe('done');
    });

    it('clears finished, canceled and failed items and keeps the rest', async () => {
        const engine = new TransferEngine(async (m) => {
            if (m.id === 'bad') throw new Error('no sink');
            return new MemorySink(m.size);
        });
        const ch = new ScriptedChannel();
        ch.buffered = 9 * 1024 * 1024;
        await connect(engine, ch);
        engine.enqueue([
            { meta: fileMeta('sending', 10), source: zeros(10) },
            { meta: fileMeta('stopped', 10), source: zeros(10) },
        ]);
        engine.cancel('stopped');
        ch.control({
            t: 'batch',
            items: [
                { ...fileMeta('ready', 0), i: 0 },
                { ...fileMeta('bad', 10), i: 1 },
                { ...fileMeta('saved', 0), i: 2 },
            ],
        });
        ch.control({ t: 'text', id: 'note', name: 'text.txt', content: 'x' });
        await settle();
        engine.markSaved('saved');

        engine.clearFinished();
        ch.control({ t: 'cancel-recv', i: 1 });
        await settle();

        expect(engine.getItems().map((it) => it.id)).toEqual(['sending', 'ready']);
        expect(sendItem(engine, 'sending')?.status).toBe('queued');
    });

    it('hands out copies, so callers cannot change the engine state', () => {
        const engine = new TransferEngine(memorySinks().factory);
        engine.enqueue([{ meta: fileMeta('a', 10), source: zeros(10) }]);
        const [copy] = engine.getItems();
        copy!.status = 'done';
        expect(engine.getItems()[0]?.status).toBe('queued');
    });

    it('coalesces changes into one notification per tick', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        let changes = 0;
        engine.emitter.on('change', () => (changes += 1));

        engine.enqueue([{ meta: fileMeta('a', 10), source: zeros(10) }]);
        engine.enqueue([{ meta: fileMeta('b', 10), source: zeros(10) }]);
        engine.clearFinished();
        await settle();
        expect(changes).toBe(1);

        engine.clearFinished();
        await settle();
        expect(changes).toBe(2);
    });

    it('goes quiet after dispose', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        const seen = vi.fn();
        engine.emitter.on('change', seen);
        engine.emitter.on('added', seen);

        engine.dispose();
        engine.enqueue([{ meta: fileMeta('a', 10), source: zeros(10) }]);
        await settle();

        expect(seen).not.toHaveBeenCalled();
        expect(ch.frames()).toEqual([]);
        expect(sendItem(engine, 'a')?.status).toBe('queued');
    });
});

/** Two browsers on one channel pair, each keeping what it receives. */
function device(): { engine: TransferEngine; sinks: Map<string, MemorySink> } {
    const { factory, sinks } = memorySinks();
    return { engine: new TransferEngine(factory), sinks };
}

function link(a: TransferEngine, b: TransferEngine, limit = Infinity): void {
    const [ca, cb] = pair();
    ca.limit = limit;
    a.attachChannel(ca);
    b.attachChannel(cb);
}

/** Reads one chunk per tick, so the receiver's acknowledgements get back before the link drops. */
function slowSource(buf: Uint8Array): SendSource {
    return { size: buf.byteLength, slice: (s, e) => sleep(1).then(() => buf.subarray(s, e)) };
}

describe('TransferEngine: another device takes the place of the one that left', () => {
    it('sends an unfinished file to the new device from its first byte', async () => {
        const sender = device();
        const gone = device();
        link(sender.engine, gone.engine, 8);
        const big = new Uint8Array(randomBytes(900 * 1024));
        sender.engine.enqueue([{ meta: metaOf('big.bin', big), source: slowSource(big) }]);
        await sleep(80);
        // The sender holds an acknowledged offset from the old device, which means nothing to the new one.
        expect(gone.engine.getItems()[0]?.transferred).toBeGreaterThan(256 * 1024);

        sender.engine.detachChannel();
        const fresh = device();
        link(sender.engine, fresh.engine);

        await waitUntil(() => sender.engine.getItems()[0]?.status === 'done');
        expect(equal(fresh.sinks.get('big.bin')!.data, big)).toBe(true);
    });

    it('accepts the new device files instead of taking them for the old ones with the same number', async () => {
        const receiver = device();
        const gone = device();
        link(gone.engine, receiver.engine, 4);
        const half = new Uint8Array(randomBytes(900 * 1024));
        gone.engine.enqueue([{ meta: metaOf('old.bin', half), source: bufSource(half) }]);
        await sleep(30);

        receiver.engine.detachChannel();
        const fresh = device();
        link(fresh.engine, receiver.engine);
        const next = new Uint8Array(randomBytes(50 * 1024));
        fresh.engine.enqueue([{ meta: metaOf('new.bin', next), source: bufSource(next) }]);

        await waitUntil(() => fresh.engine.getItems()[0]?.status === 'done');
        expect(receiver.engine.getItems().map((it) => [it.name, it.status])).toEqual([
            ['old.bin', 'failed'],
            ['new.bin', 'ready'],
        ]);
        expect(receiver.engine.getItems()[0]?.error).toBe('sender-left');
        expect(receiver.sinks.get('old.bin')?.discarded).toBe(true);
        expect(equal(receiver.sinks.get('new.bin')!.data, next)).toBe(true);
    });

    it('treats a device that forgot this one as new, even when it kept its own session', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const first = new ScriptedChannel();
        await connect(engine, first);
        first.control({ t: 'batch', items: [{ ...fileMeta('a', 100), i: 0 }] });
        await settle();
        engine.detachChannel();

        const second = new ScriptedChannel();
        engine.attachChannel(second);
        second.control({ t: 'hello', v: 1, session: 'other-device' });
        await settle();

        expect(recvItem(engine, 'a')?.status).toBe('failed');
        expect(second.controls().map((c) => c.t)).toEqual(['hello']);
    });
});

describe('TransferEngine: a transfer never reads as complete when it is not', () => {
    it('fails a file with a hole in it and tells the sender', async () => {
        const { factory, sinks } = memorySinks();
        const engine = new TransferEngine(factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('a', 100), i: 0 }] });

        ch.deliver(encodeChunk(0, 40, new Uint8Array(60)));
        await settle();

        expect(recvItem(engine, 'a')).toMatchObject({ status: 'failed', error: 'incomplete' });
        expect(sinks.get('a')?.discarded).toBe(true);
        expect(ch.controls().at(-1)).toEqual({ t: 'cancel-recv', i: 0 });
    });

    it('fails a file that cannot be committed when it is closed', async () => {
        const engine = new TransferEngine(async () => ({
            writeAt: async () => undefined,
            close: () => Promise.reject(new Error('QuotaExceededError')),
            discard: async () => undefined,
        }));
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({
            t: 'batch',
            items: [
                { ...fileMeta('a', 4), i: 0 },
                { ...fileMeta('b', 4), i: 1 },
            ],
        });
        ch.deliver(encodeChunk(0, 0, new Uint8Array(4)));
        ch.deliver(encodeChunk(1, 0, new Uint8Array(4)));
        await settle();

        expect(engine.getItems().map((it) => [it.status, it.error])).toEqual([
            ['failed', 'storage'],
            ['failed', 'storage'],
        ]);
        expect(ch.controls().some((c) => c.t === 'got')).toBe(false);
    });

    it('keeps a file canceled when the cancel lands while a chunk is being written', async () => {
        let written = (): void => undefined;
        const engine = new TransferEngine(async () => ({
            writeAt: () => new Promise<void>((resolve) => (written = resolve)),
            close: async () => undefined,
            discard: async () => undefined,
        }));
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('a', 4), i: 0 }] });
        ch.deliver(encodeChunk(0, 0, new Uint8Array(4)));
        await settle();

        engine.cancel('a');
        written();
        await settle();

        expect(recvItem(engine, 'a')?.status).toBe('canceled');
    });

    it('releases a sink that opens after the file was canceled', async () => {
        let open = (): void => undefined;
        const discard = vi.fn(async () => undefined);
        const sink = { writeAt: async () => undefined, close: async () => undefined, discard };
        const engine = new TransferEngine(() => new Promise((resolve) => (open = () => resolve(sink))));
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('a', 4), i: 0 }] });
        await settle();

        engine.cancel('a');
        open();
        await settle();

        expect(discard).toHaveBeenCalledOnce();
        expect(recvItem(engine, 'a')?.status).toBe('canceled');
    });
});

describe('TransferEngine: messages lost with a dropped channel', () => {
    it('confirms again a file that arrived but whose confirmation was lost', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const batch: Control = { t: 'batch', items: [{ ...fileMeta('a', 0), i: 0 }] };
        const failed: Control = { t: 'batch', items: [{ ...fileMeta('b', 4), i: 1 }] };
        const first = new ScriptedChannel();
        await connect(engine, first);
        first.control(batch);
        first.control(failed);
        first.deliver(encodeChunk(1, 2, new Uint8Array(2)));
        await settle();
        engine.clearFinished();
        engine.detachChannel();

        const again = new ScriptedChannel();
        await connect(engine, again);
        again.control(batch);
        again.control(failed);
        await settle();

        expect(again.controls().slice(1)).toEqual([
            { t: 'got', i: 0 },
            { t: 'cancel-recv', i: 1 },
        ]);
        // No second row for either: the one cleared off the list stays off it.
        expect(engine.getItems().map((it) => it.id)).toEqual(['a']);
    });

    it('does not repeat anything for a file that is still arriving', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        const batch: Control = { t: 'batch', items: [{ ...fileMeta('a', 10), i: 0 }] };

        ch.control(batch);
        ch.control(batch);
        await settle();

        expect(ch.sent).toHaveLength(1);
    });

    it('carries a cancel made with no channel over to the other side', async () => {
        const sender = device();
        const receiver = device();
        link(sender.engine, receiver.engine, 4);
        const big = new Uint8Array(randomBytes(900 * 1024));
        sender.engine.enqueue([{ meta: metaOf('big.bin', big), source: bufSource(big) }]);
        await sleep(30);

        sender.engine.detachChannel();
        receiver.engine.detachChannel();
        sender.engine.cancel('big.bin');
        link(sender.engine, receiver.engine);

        await waitUntil(() => receiver.engine.getItems()[0]?.status === 'canceled');
    });

    it('stops a send the receiver canceled with no channel', async () => {
        const sender = device();
        const receiver = device();
        link(sender.engine, receiver.engine, 4);
        const big = new Uint8Array(randomBytes(900 * 1024));
        sender.engine.enqueue([{ meta: metaOf('big.bin', big), source: bufSource(big) }]);
        await sleep(30);

        sender.engine.detachChannel();
        receiver.engine.detachChannel();
        receiver.engine.cancel('big.bin');
        link(sender.engine, receiver.engine);

        await waitUntil(() => sender.engine.getItems()[0]?.status === 'canceled');
    });

    it('carries on from the new channel when a file read from the old one is still pending', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        await connect(engine, new ScriptedChannel());
        const gated = gatedSource(10);
        engine.enqueue([{ meta: fileMeta('a', 10), source: gated.source }]);
        await settle();
        engine.detachChannel();
        const again = new ScriptedChannel();
        await connect(engine, again);

        gated.release();
        await settle();
        gated.release();
        await settle();

        expect(again.frames()).toEqual([{ index: 0, offset: 0, length: 10 }]);
    });
});

describe('TransferEngine: lists and texts bigger than one message', () => {
    const encoded = (ch: ScriptedChannel): number[] =>
        ch.sent.filter((d): d is string => typeof d === 'string').map((d) => Buffer.byteLength(d));

    it('announces a large folder in several messages that each fit the channel', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        ch.max = 16 * 1024;
        await connect(engine, ch);

        engine.enqueue(
            Array.from({ length: 600 }, (_, n) => ({
                meta: { ...fileMeta(`f${n}`, 0), relPath: `Фотографии/Отпуск на море/кадр-${n}.jpg` },
                source: zeros(0),
            })),
        );
        await settle();

        const batches = ch.controls().filter((c) => c.t === 'batch');
        expect(batches.length).toBeGreaterThan(1);
        expect(batches.flatMap((b) => b.items.map((it) => it.i))).toEqual(Array.from({ length: 600 }, (_, n) => n));
        expect(Math.max(...encoded(ch))).toBeLessThanOrEqual(16 * 1024);
    });

    it('reports what it already has of a large folder in several messages', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const first = new ScriptedChannel();
        await connect(engine, first);
        first.control({ t: 'batch', items: Array.from({ length: 300 }, (_, i) => ({ ...fileMeta(`f${i}`, 5), i })) });
        await settle();
        engine.detachChannel();

        const again = new ScriptedChannel();
        again.max = 1024;
        await connect(engine, again);

        const resumes = again.controls().filter((c) => c.t === 'resume');
        expect(resumes.length).toBeGreaterThan(1);
        expect(resumes.flatMap((r) => r.items)).toHaveLength(300);
        expect(Math.max(...encoded(again))).toBeLessThanOrEqual(1024);
    });

    it('leaves a file canceled before it was announced out of the announcement', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        ch.buffered = 9 * 1024 * 1024;
        await connect(engine, ch);
        engine.enqueue([
            { meta: fileMeta('a', 10), source: zeros(10) },
            { meta: fileMeta('b', 10), source: zeros(10) },
        ]);

        engine.cancel('a');
        ch.buffered = 0;
        ch.drain();
        await settle();

        const batches = ch.controls().filter((c) => c.t === 'batch');
        expect(batches.flatMap((b) => b.items.map((it) => it.id))).toEqual(['b']);
    });

    it('sends a long text in chunks, and calls it sent only once the other side has all of it', async () => {
        const sender = device();
        const receiver = device();
        link(sender.engine, receiver.engine);
        await sleep(10);
        const content = 'Привет, sidedrop. '.repeat(20_000);
        const seen: Array<[string, string]> = [];
        receiver.engine.emitter.on('added', (it) => seen.push([it.kind, it.status]));

        sender.engine.sendText('text.txt', content);
        expect(sender.engine.getItems()[0]?.status).not.toBe('done');

        await waitUntil(() => sender.engine.getItems()[0]?.status === 'done');
        // A file while it is arriving (progress, cancel), a text once it is whole (preview, copy).
        expect(seen).toEqual([['file', 'queued']]);
        expect(receiver.engine.getItems()[0]).toMatchObject({ kind: 'text', status: 'completed', text: content });
        expect(receiver.sinks.size).toBe(0);
    });

    it('holds a short text until there is somebody to send it to', async () => {
        const sender = device();
        const receiver = device();

        sender.engine.sendText('text.txt', 'wait for me');
        expect(sender.engine.getItems()[0]?.status).toBe('queued');
        link(sender.engine, receiver.engine);

        await waitUntil(() => sender.engine.getItems()[0]?.status === 'done');
        expect(receiver.engine.getItems()[0]).toMatchObject({ kind: 'text', text: 'wait for me' });
    });

    it('adds no row for a text the channel refuses', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.send = () => {
            throw new Error('InvalidStateError');
        };

        expect(() => engine.sendText('text.txt', 'x')).toThrow('InvalidStateError');
        expect(engine.getItems()).toEqual([]);
    });
});

describe('TransferEngine: what the receiver has confirmed', () => {
    it('is recorded on the sent file and starts over for a new device', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const first = new ScriptedChannel();
        await connect(engine, first);
        engine.enqueue([{ meta: fileMeta('a', 600 * 1024), source: zeros(600 * 1024) }]);
        await settle();
        expect(sendItem(engine, 'a')?.confirmed).toBe(0);

        first.control({ t: 'ack', i: 0, recv: 256 * 1024 });
        first.control({ t: 'resume', items: [{ i: 0, have: 300 * 1024 }] });
        await settle();
        expect(sendItem(engine, 'a')?.confirmed).toBe(300 * 1024);

        engine.detachChannel();
        const other = new ScriptedChannel();
        other.buffered = 9 * 1024 * 1024;
        await connect(engine, other, 'a-third-device');
        expect(sendItem(engine, 'a')?.confirmed).toBe(0);
    });
});

describe('TransferEngine: an incoming file waiting its turn', () => {
    const two: Control = {
        t: 'batch',
        items: [
            { ...fileMeta('a', 100), i: 0 },
            { ...fileMeta('b', 100), i: 1 },
        ],
    };
    const statuses = (engine: TransferEngine): string[] => engine.getItems().map((it) => it.status);

    async function announced(): Promise<{ engine: TransferEngine; ch: ScriptedChannel }> {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control(two);
        await settle();
        return { engine, ch };
    }

    it('is queued until its first bytes arrive', async () => {
        const { engine, ch } = await announced();
        expect(statuses(engine)).toEqual(['queued', 'queued']);

        ch.deliver(encodeChunk(0, 0, new Uint8Array(40)));
        await settle();

        expect(statuses(engine)).toEqual(['active', 'queued']);
    });

    it('is queued again after a reconnect, while the one under way carries on', async () => {
        const { engine, ch } = await announced();
        ch.deliver(encodeChunk(0, 0, new Uint8Array(40)));
        await settle();

        engine.detachChannel();
        expect(statuses(engine)).toEqual(['paused', 'paused']);
        const again = new ScriptedChannel();
        await connect(engine, again);

        expect(statuses(engine)).toEqual(['active', 'queued']);
    });

    it('can be canceled before anything of it arrives', async () => {
        const { engine, ch } = await announced();

        engine.cancel('b');
        ch.deliver(encodeChunk(1, 0, new Uint8Array(100)));
        await settle();

        expect(statuses(engine)).toEqual(['queued', 'canceled']);
        expect(ch.controls().at(-1)).toEqual({ t: 'cancel-recv', i: 1 });
    });

    it('holds a long text queued too, and turns it into a text once it is whole', async () => {
        const engine = new TransferEngine(memorySinks().factory);
        const ch = new ScriptedChannel();
        await connect(engine, ch);
        ch.control({ t: 'batch', items: [{ ...fileMeta('t', 4), i: 0, kind: 'text' }] });
        await settle();
        expect(engine.getItems()[0]).toMatchObject({ status: 'queued', kind: 'file' });

        ch.deliver(encodeChunk(0, 0, new TextEncoder().encode('note')));
        await settle();

        expect(engine.getItems()[0]).toMatchObject({ status: 'completed', kind: 'text', text: 'note' });
    });
});
