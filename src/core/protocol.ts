import type { ItemMeta } from './types';

/**
 * The data-channel wire protocol. Two message shapes ride the same
 * RTCDataChannel: JSON control strings, and binary chunk frames. The signaling
 * server never sees any of this: it is end-to-end between the two browsers.
 */

export const PROTOCOL_VERSION = 1;

/**
 * Binary chunk frame: [u8 type][u16 index, low bits][u8 index, high bits][f64 offset][...payload].
 * The item index is 24 bits wide, so one session can send more than 65 535 items.
 */
export const FRAME_CHUNK = 0x01;
export const CHUNK_HEADER_BYTES = 12;

/** Default payload size per chunk; clamped at runtime to the channel's maxMessageSize. */
export const DEFAULT_CHUNK_SIZE = 64 * 1024;
export const MIN_CHUNK_SIZE = 16 * 1024;

export interface ChunkFrame {
    index: number;
    offset: number;
    payload: Uint8Array<ArrayBuffer>;
}

export function encodeChunk(index: number, offset: number, payload: Uint8Array): ArrayBuffer {
    const buf = new ArrayBuffer(CHUNK_HEADER_BYTES + payload.byteLength);
    const view = new DataView(buf);
    view.setUint8(0, FRAME_CHUNK);
    view.setUint16(1, index & 0xffff, false);
    view.setUint8(3, index >>> 16);
    view.setFloat64(4, offset, false);
    new Uint8Array(buf, CHUNK_HEADER_BYTES).set(payload);
    return buf;
}

/** Decode a chunk frame, copying the payload so it is safe to keep past this tick. */
export function decodeChunk(buf: ArrayBuffer): ChunkFrame | null {
    if (buf.byteLength < CHUNK_HEADER_BYTES) return null;
    const view = new DataView(buf);
    if (view.getUint8(0) !== FRAME_CHUNK) return null;
    const index = view.getUint16(1, false) + view.getUint8(3) * 0x10000;
    const offset = view.getFloat64(4, false);
    const payload = new Uint8Array(buf.slice(CHUNK_HEADER_BYTES));
    return { index, offset, payload };
}

/** JSON control messages exchanged over the same channel. */
export type Control =
    // `session` names the sender's transfer engine; `peer` is the one it last heard from.
    | { t: 'hello'; v: number; session?: string; peer?: string }
    | { t: 'batch'; items: ItemMeta[] }
    | { t: 'text'; id: string; name: string; content: string }
    | { t: 'eof'; i: number }
    | { t: 'cancel-send'; i: number }
    | { t: 'ack'; i: number; recv: number }
    | { t: 'got'; i: number }
    | { t: 'resume'; items: Array<{ i: number; have: number }> }
    | { t: 'cancel-recv'; i: number };

const CONTROL_TYPES = new Set(['hello', 'batch', 'text', 'eof', 'cancel-send', 'ack', 'got', 'resume', 'cancel-recv']);

export function encodeControl(msg: Control): string {
    return JSON.stringify(msg);
}

const encoder = new TextEncoder();

/** The size a message has on the data channel: its UTF-8 bytes, not its string length. */
export function wireBytes(message: string): number {
    return encoder.encode(message).length;
}

/**
 * A data channel refuses a message above its size limit, so a long list travels as several messages.
 * Removes and returns the leading entries that still fit `budget` bytes inside `envelope` (the message
 * with an empty list), always at least one.
 */
export function takeFitting<T>(queue: T[], envelope: Control, budget: number): T[] {
    let bytes = wireBytes(encodeControl(envelope));
    let count = 0;
    for (const entry of queue) {
        // One byte more for the comma between entries.
        bytes += wireBytes(JSON.stringify(entry)) + 1;
        if (count > 0 && bytes > budget) break;
        count += 1;
    }
    return queue.splice(0, count);
}

export function parseControl(raw: string): Control | null {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof value !== 'object' || value === null) return null;
    const t = (value as { t?: unknown }).t;
    if (typeof t !== 'string' || !CONTROL_TYPES.has(t)) return null;
    return value as Control;
}
