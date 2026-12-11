import { Emitter } from './emitter';
import {
    CHUNK_HEADER_BYTES,
    DEFAULT_CHUNK_SIZE,
    MIN_CHUNK_SIZE,
    PROTOCOL_VERSION,
    decodeChunk,
    encodeChunk,
    encodeControl,
    parseControl,
    takeFitting,
    wireBytes,
    type Control,
} from './protocol';
import type { ItemMeta, TransferFailure, TransferItem } from './types';
import { safeFileName, safeRelPath } from './safePath';

/** Abstract bidirectional channel: a real RTCDataChannel adapter or a test fake. */
export interface Channel {
    send(data: string | ArrayBuffer): void;
    bufferedAmount(): number;
    maxMessageSize(): number;
    onMessage(cb: (data: string | ArrayBuffer) => void): void;
    onDrain(cb: () => void): void;
    setLowThreshold(bytes: number): void;
}

/** A readable byte source for sending (a File, or a buffer in tests). */
export interface SendSource {
    size: number;
    slice(start: number, end: number): Promise<Uint8Array>;
}

/** A destination for received bytes (OPFS, memory, or a test buffer). */
export interface Sink {
    writeAt(offset: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
    close(): Promise<void>;
    /** Give up on the file: nothing of it stays stored. Never rejects. */
    discard(): Promise<void>;
}

export type SinkFactory = (meta: ItemMeta) => Promise<Sink>;

export interface EngineEvents extends Record<string, unknown> {
    change: void;
    added: TransferItem;
    done: TransferItem;
}

interface SendState {
    meta: ItemMeta;
    item: TransferItem;
    source: SendSource;
    sent: number;
    acked: number;
    eofSent: boolean;
    done: boolean;
    canceled: boolean;
}

interface RecvState {
    meta: ItemMeta;
    item: TransferItem;
    sink: Sink | null;
    phase: 'receiving' | 'complete' | 'canceled' | 'failed';
    received: number;
    lastAck: number;
    /** Reads back a text that arrived in chunks; null for a file. */
    readText: (() => string) | null;
}

const HIGH_WATER = 8 * 1024 * 1024;
const LOW_WATER = 1 * 1024 * 1024;
const ACK_INTERVAL = 256 * 1024;

export class TransferEngine {
    readonly emitter = new Emitter<EngineEvents>();

    /** Lets the other side tell whether it still talks to the engine that holds the unfinished items. */
    private readonly session = randomId();
    private peerSession: string | undefined;

    private channel: Channel | null = null;
    /** The other side has introduced itself on this channel. Nothing about items is sent before that. */
    private ready = false;
    private gen = 0;
    private pumping = false;
    private drainResolvers: Array<() => void> = [];

    private readonly sendByIndex = new Map<number, SendState>();
    private readonly recvByIndex = new Map<number, RecvState>();
    private readonly order: TransferItem[] = [];
    private sendCounter = 0;
    /** Items the other side has not been told about yet. */
    private announce: ItemMeta[] = [];

    private queue: Promise<void> = Promise.resolve();
    private changeScheduled = false;

    constructor(private readonly sinkFactory: SinkFactory) {}

    // Whether this is the same peer as before is known only once its hello arrives, and resuming waits for that.
    attachChannel(channel: Channel): void {
        this.channel = channel;
        this.ready = false;
        this.gen += 1;
        // A rebuilt link can replace a channel that was never reported lost: stop waiting for it to drain.
        this.resolveDrains();
        channel.onMessage((data) => this.enqueueMessage(data));
        channel.onDrain(() => this.resolveDrains());
        channel.setLowThreshold(LOW_WATER);
        channel.send(encodeControl({ t: 'hello', v: PROTOCOL_VERSION, session: this.session, peer: this.peerSession }));
        this.scheduleChange();
    }

    detachChannel(): void {
        this.channel = null;
        this.ready = false;
        this.gen += 1;
        this.announce = [];
        this.resolveDrains();
        for (const s of this.sendByIndex.values()) {
            if (!s.done && !s.canceled) s.item.status = 'paused';
        }
        for (const r of this.recvByIndex.values()) {
            if (r.phase === 'receiving') r.item.status = 'paused';
        }
        this.scheduleChange();
    }

    enqueue(entries: Array<{ meta: Omit<ItemMeta, 'i'>; source: SendSource; text?: string }>): void {
        for (const entry of entries) {
            const i = this.sendCounter;
            this.sendCounter += 1;
            const meta: ItemMeta = { ...entry.meta, i };
            const item: TransferItem = {
                ...meta,
                dir: 'send',
                // An empty file has no bytes to pump but still waits for the receiver's 'got'.
                status: meta.size === 0 ? 'active' : 'queued',
                transferred: 0,
                // Speed is measured on what arrived, not on what filled the channel's buffer.
                confirmed: 0,
                speed: 0,
                eta: Infinity,
                ...(entry.text !== undefined ? { text: entry.text } : {}),
            };
            this.sendByIndex.set(i, {
                meta,
                item,
                source: entry.source,
                sent: 0,
                acked: 0,
                eofSent: false,
                done: false,
                canceled: false,
            });
            this.order.push(item);
            // Without a ready channel the item is announced when the other side introduces itself.
            if (this.ready) this.announce.push(meta);
            this.emitter.emit('added', item);
        }
        this.scheduleChange();
        void this.pump();
    }

    sendText(name: string, content: string): void {
        const bytes = new TextEncoder().encode(content);
        const id = randomId();
        const message = encodeControl({ t: 'text', id, name, content });
        const meta = { id, name, size: bytes.length, mime: 'text/plain', kind: 'text' as const };

        if (this.channel && this.ready && wireBytes(message) <= controlBudget(this.channel)) {
            this.channel.send(message);
            const item: TransferItem = {
                ...meta,
                i: this.sendCounter,
                dir: 'send',
                status: 'done',
                transferred: bytes.length,
                speed: 0,
                eta: 0,
                text: content,
            };
            this.sendCounter += 1;
            this.order.push(item);
            this.emitter.emit('added', item);
            this.emitter.emit('done', item);
            this.scheduleChange();
            return;
        }
        // Too long for one message, or nobody to send it to yet: it travels in chunks like a file, and the
        // row is done only when the other side confirms it has all of it.
        const source: SendSource = { size: bytes.length, slice: async (start, end) => bytes.subarray(start, end) };
        this.enqueue([{ meta, source, text: content }]);
    }

    private chunkSize(channel: Channel): number {
        const usable = Math.max(MIN_CHUNK_SIZE, channel.maxMessageSize() - CHUNK_HEADER_BYTES);
        return Math.min(DEFAULT_CHUNK_SIZE, usable);
    }

    private nextActiveSend(): SendState | null {
        for (const s of this.sendByIndex.values()) {
            if (s.done || s.canceled) continue;
            if (s.sent < s.meta.size) return s;
        }
        return null;
    }

    private async pump(): Promise<void> {
        if (this.pumping) return;
        this.pumping = true;
        const gen = this.gen;
        try {
            while (this.channel && this.ready && gen === this.gen) {
                const channel = this.channel;
                if (channel.bufferedAmount() > HIGH_WATER) {
                    await this.waitDrain(gen);
                    continue;
                }
                // The other side must know an item before its first chunk arrives.
                if (this.announce.length > 0) {
                    const items = takeFitting(this.announce, { t: 'batch', items: [] }, controlBudget(channel));
                    channel.send(encodeControl({ t: 'batch', items }));
                    continue;
                }
                const s = this.nextActiveSend();
                if (!s) break;
                const start = s.sent;
                const end = Math.min(s.meta.size, start + this.chunkSize(channel));
                let data: Uint8Array;
                try {
                    data = await s.source.slice(start, end);
                } catch {
                    // Changed, moved or locked since it was picked. The files behind it still go.
                    if (!s.canceled) this.failSend(s);
                    continue;
                }
                if (gen !== this.gen || this.channel !== channel) break;
                // Canceled (by either side) while the chunk was being read: send nothing more of it.
                if (s.canceled) continue;
                channel.send(encodeChunk(s.meta.i, start, data));
                s.sent = end;
                s.item.status = 'active';
                s.item.transferred = s.sent;
                if (s.sent >= s.meta.size && !s.eofSent) {
                    channel.send(encodeControl({ t: 'eof', i: s.meta.i }));
                    s.eofSent = true;
                }
                this.scheduleChange();
            }
        } catch {
            // A channel refuses a message only while it is closing. The link is rebuilt and the handshake
            // sends again whatever the other side has not confirmed.
        } finally {
            this.pumping = false;
            // A new channel may have become ready while this loop was still waiting on the old one.
            if (gen !== this.gen) void this.pump();
        }
    }

    private waitDrain(gen: number): Promise<void> {
        return new Promise((resolve) => {
            if (gen !== this.gen) {
                resolve();
                return;
            }
            this.drainResolvers.push(resolve);
        });
    }

    private resolveDrains(): void {
        const resolvers = this.drainResolvers;
        this.drainResolvers = [];
        for (const resolve of resolvers) resolve();
    }

    private enqueueMessage(data: string | ArrayBuffer): void {
        this.queue = this.queue
            .then(() => this.process(data))
            .catch(() => {
                // A message the other side got wrong is dropped; the ones behind it still count.
            });
    }

    private async process(data: string | ArrayBuffer): Promise<void> {
        if (typeof data === 'string') {
            const msg = parseControl(data);
            if (msg) await this.handleControl(msg);
            return;
        }
        const frame = decodeChunk(data);
        if (frame) await this.handleChunk(frame.index, frame.offset, frame.payload);
    }

    private async handleControl(msg: Control): Promise<void> {
        switch (msg.t) {
            case 'hello':
                this.onHello(msg.session, msg.peer);
                return;
            case 'batch':
                for (const meta of msg.items) await this.ensureRecv(meta);
                return;
            case 'text':
                this.addRecvText(msg.id, msg.name, msg.content);
                return;
            case 'eof':
                return;
            case 'ack': {
                const s = this.sendByIndex.get(msg.i);
                if (s) this.confirm(s, msg.recv);
                return;
            }
            case 'got': {
                const s = this.sendByIndex.get(msg.i);
                if (s && !s.done) {
                    s.done = true;
                    s.item.status = 'done';
                    s.item.transferred = s.meta.size;
                    this.emitter.emit('done', s.item);
                    this.scheduleChange();
                }
                return;
            }
            case 'resume': {
                for (const { i, have } of msg.items) {
                    const s = this.sendByIndex.get(i);
                    if (s && !s.done && !s.canceled) {
                        s.sent = Math.min(s.meta.size, Math.max(s.sent, have));
                        this.confirm(s, have);
                        s.eofSent = false;
                        s.item.status = 'active';
                        s.item.transferred = s.sent;
                    }
                }
                this.scheduleChange();
                void this.pump();
                return;
            }
            case 'cancel-send': {
                const r = this.recvByIndex.get(msg.i);
                if (r && (r.phase === 'receiving' || r.phase === 'failed')) this.dropRecv(r);
                return;
            }
            case 'cancel-recv': {
                const s = this.sendByIndex.get(msg.i);
                if (s && !s.done && !s.canceled) this.dropSend(s);
                return;
            }
        }
    }

    private onHello(session: string | undefined, knows: string | undefined): void {
        // Resume only when each side still remembers the other. A reload, a new room or another device gives
        // a different session, and an offset acknowledged by the old one means nothing to the new one.
        const returning = session !== undefined && session === this.peerSession && knows === this.session;
        this.peerSession = session;
        if (!returning) this.forgetPeer();
        this.ready = true;
        this.resume(returning);
    }

    private forgetPeer(): void {
        for (const s of this.sendByIndex.values()) {
            s.sent = 0;
            s.acked = 0;
            if (!s.done) s.item.confirmed = 0;
        }
        for (const r of this.recvByIndex.values()) {
            if (r.phase === 'receiving') this.fail(r, 'sender-left');
        }
        // The new peer numbers its items from zero again; finished rows stay in the list and can be saved.
        this.recvByIndex.clear();
    }

    private resume(returning: boolean): void {
        this.announce = [];
        for (const s of this.sendByIndex.values()) {
            if (s.canceled) {
                // The cancel may have happened while there was no channel to say so.
                if (returning) this.sendControl({ t: 'cancel-send', i: s.meta.i });
                continue;
            }
            if (s.done) continue;
            s.sent = Math.min(s.sent, s.acked);
            s.eofSent = false;
            s.item.status = s.sent > 0 || s.meta.size === 0 ? 'active' : 'queued';
            s.item.transferred = s.sent;
            this.announce.push(s.meta);
        }
        const have: Array<{ i: number; have: number }> = [];
        for (const r of this.recvByIndex.values()) {
            if (r.phase !== 'receiving') continue;
            r.item.status = r.received > 0 ? 'active' : 'queued';
            have.push({ i: r.meta.i, have: r.received });
        }
        while (this.channel && have.length > 0) {
            const items = takeFitting(have, { t: 'resume', items: [] }, controlBudget(this.channel));
            this.sendControl({ t: 'resume', items });
        }
        this.scheduleChange();
        void this.pump();
    }

    private confirm(s: SendState, have: number): void {
        s.acked = Math.max(s.acked, have);
        s.item.confirmed = s.acked;
    }

    private async ensureRecv(announced: ItemMeta): Promise<void> {
        const known = this.recvByIndex.get(announced.i);
        if (known) {
            // Announced again after a reconnect: the sender may have missed how this one ended.
            if (known.phase === 'complete') this.sendControl({ t: 'got', i: announced.i });
            else if (known.phase !== 'receiving') this.sendControl({ t: 'cancel-recv', i: announced.i });
            return;
        }
        // The peer names its files: the name and path are made safe here, once, before anything stores,
        // shows, writes or zips them (no climbing out of the receiver's folder, no control characters).
        const meta: ItemMeta = {
            ...announced,
            name: safeFileName(announced.name),
            ...(announced.relPath !== undefined ? { relPath: safeRelPath(announced.relPath) } : {}),
        };
        const item: TransferItem = {
            ...meta,
            // A long text is a file until it is whole, so that it shows progress and can be canceled.
            kind: 'file',
            dir: 'recv',
            // The sender takes one file at a time, so an announced one waits until its first bytes arrive.
            status: 'queued',
            transferred: 0,
            speed: 0,
            eta: Infinity,
        };
        const state: RecvState = {
            meta,
            item,
            sink: null,
            phase: 'receiving',
            received: 0,
            lastAck: 0,
            readText: null,
        };
        this.recvByIndex.set(meta.i, state);
        this.order.push(item);
        this.emitter.emit('added', item);
        try {
            if (meta.kind === 'text') {
                const buffer = textBuffer(meta.size);
                state.sink = buffer;
                state.readText = buffer.read;
            } else if (meta.size > 0) {
                const sink = await this.sinkFactory(meta);
                // The user may have canceled while the sink was being opened.
                if (isReceiving(state)) state.sink = sink;
                else await sink.discard();
            }
        } catch {
            this.fail(state, 'storage');
            return;
        }
        if (meta.size === 0) await this.complete(state);
        this.scheduleChange();
    }

    private addRecvText(id: string, name: string, content: string): void {
        const i = -1 - this.order.length; // synthetic index, never collides with sender indices
        const size = new TextEncoder().encode(content).length;
        const item: TransferItem = {
            i,
            id,
            // Peer-named, like a file: the name it saves under stays one plain name.
            name: safeFileName(name),
            size,
            mime: 'text/plain',
            kind: 'text',
            dir: 'recv',
            status: 'completed',
            transferred: size,
            speed: 0,
            eta: 0,
            text: content,
        };
        this.order.push(item);
        this.emitter.emit('added', item);
        this.emitter.emit('done', item);
        this.scheduleChange();
    }

    private async handleChunk(index: number, offset: number, payload: Uint8Array<ArrayBuffer>): Promise<void> {
        const r = this.recvByIndex.get(index);
        if (!r || !isReceiving(r) || !r.sink) return;
        // The channel is ordered, so a hole means bytes went missing: such a file must never read as complete.
        if (offset > r.received) {
            this.fail(r, 'incomplete');
            return;
        }
        try {
            await r.sink.writeAt(offset, payload);
        } catch {
            // A cancel releases the sink under a pending write; only a file still wanted has failed.
            if (isReceiving(r)) this.fail(r, 'storage');
            return;
        }
        // Canceled while the chunk was being written.
        if (!isReceiving(r)) return;
        r.received = Math.max(r.received, offset + payload.byteLength);
        r.item.transferred = r.received;
        r.item.status = 'active';
        if (r.received - r.lastAck >= ACK_INTERVAL) {
            r.lastAck = r.received;
            this.sendControl({ t: 'ack', i: index, recv: r.received });
        }
        if (r.received >= r.meta.size) await this.complete(r);
        this.scheduleChange();
    }

    private async complete(r: RecvState): Promise<void> {
        r.phase = 'complete';
        try {
            await r.sink?.close();
        } catch {
            // OPFS commits the file on close, which is where a full disk shows up.
            this.fail(r, 'storage');
            return;
        }
        if (r.readText) {
            r.item.kind = 'text';
            r.item.text = r.readText();
            r.item.status = 'completed';
        } else {
            r.item.status = 'ready';
        }
        this.sendControl({ t: 'ack', i: r.meta.i, recv: r.received });
        this.sendControl({ t: 'got', i: r.meta.i });
        this.emitter.emit('done', r.item);
    }

    private fail(r: RecvState, reason: TransferFailure): void {
        r.phase = 'failed';
        r.item.status = 'failed';
        r.item.error = reason;
        this.release(r);
        // Without this the sender would wait for a confirmation that never comes.
        this.sendControl({ t: 'cancel-recv', i: r.meta.i });
        this.scheduleChange();
    }

    private failSend(s: SendState): void {
        this.dropSend(s);
        s.item.status = 'failed';
        s.item.error = 'read';
        this.sendControl({ t: 'cancel-send', i: s.meta.i });
    }

    private dropRecv(r: RecvState): void {
        r.phase = 'canceled';
        r.item.status = 'canceled';
        this.release(r);
        this.scheduleChange();
    }

    private dropSend(s: SendState): void {
        s.canceled = true;
        s.item.status = 'canceled';
        this.announce = this.announce.filter((meta) => meta.i !== s.meta.i);
        this.scheduleChange();
    }

    private release(r: RecvState): void {
        void r.sink?.discard();
        r.sink = null;
    }

    private sendControl(msg: Control): void {
        if (!this.ready) return;
        try {
            this.channel?.send(encodeControl(msg));
        } catch {
            // The channel is closing. Cancels and confirmations are repeated after the next handshake.
        }
    }

    cancel(id: string): void {
        for (const s of this.sendByIndex.values()) {
            if (s.item.id === id && !s.done && !s.canceled) {
                this.dropSend(s);
                this.sendControl({ t: 'cancel-send', i: s.meta.i });
                return;
            }
        }
        for (const r of this.recvByIndex.values()) {
            if (r.item.id === id && (r.phase === 'receiving' || r.phase === 'failed')) {
                this.dropRecv(r);
                this.sendControl({ t: 'cancel-recv', i: r.meta.i });
                return;
            }
        }
    }

    markSaved(id: string): void {
        const item = this.order.find((it) => it.id === id);
        if (item && item.dir === 'recv') {
            item.status = 'done';
            this.scheduleChange();
        }
    }

    getItems(): TransferItem[] {
        return this.order.map((it) => ({ ...it }));
    }

    /** Takes finished rows off the list. What the two sides know about each item stays, for a reconnect. */
    clearFinished(): void {
        for (let idx = this.order.length - 1; idx >= 0; idx -= 1) {
            const status = this.order[idx]?.status;
            if (status === 'done' || status === 'completed' || status === 'canceled' || status === 'failed') {
                this.order.splice(idx, 1);
            }
        }
        this.scheduleChange();
    }

    private scheduleChange(): void {
        if (this.changeScheduled) return;
        this.changeScheduled = true;
        queueMicrotask(() => {
            this.changeScheduled = false;
            this.emitter.emit('change', undefined as void);
        });
    }

    dispose(): void {
        this.detachChannel();
        this.emitter.clear();
    }
}

/** The largest control message to put on a channel: its own limit, and never more than one chunk. */
function controlBudget(channel: Channel): number {
    return Math.min(DEFAULT_CHUNK_SIZE, channel.maxMessageSize());
}

// A function, because TypeScript keeps a property narrowed across an await, where a cancel can change it.
function isReceiving(r: RecvState): boolean {
    return r.phase === 'receiving';
}

/** Where a long text lands: memory, since it becomes a row on screen and never a stored file. */
function textBuffer(size: number): Sink & { read: () => string } {
    const bytes = new Uint8Array(size);
    return {
        async writeAt(offset, data) {
            bytes.set(data, offset);
        },
        async close() {},
        async discard() {},
        read: () => new TextDecoder().decode(bytes),
    };
}

// crypto.randomUUID exists only in secure contexts, and a dev server opened over a LAN address is plain http.
export function randomId(): string {
    if ('randomUUID' in crypto) return crypto.randomUUID();
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
