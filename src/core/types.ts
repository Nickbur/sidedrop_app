export type Direction = 'send' | 'recv';
export type ItemKind = 'file' | 'text';

export type TransferStatus = 'queued' | 'active' | 'paused' | 'ready' | 'done' | 'completed' | 'failed' | 'canceled';

/** Metadata announced on the wire for one transferred item. */
export interface ItemMeta {
    i: number;
    id: string;
    name: string;
    size: number;
    mime: string;
    kind: ItemKind;
    relPath?: string;
}

/**
 * Why a transfer failed. Incoming: no room to store it, the sending device left for good, or some of its
 * bytes never arrived. Outgoing: the file could not be read.
 */
export type TransferFailure = 'storage' | 'sender-left' | 'incomplete' | 'read';

/** A row as tracked in the UI (either direction). */
export interface TransferItem extends ItemMeta {
    dir: Direction;
    status: TransferStatus;
    transferred: number;
    /** For a sent file: how much the receiver says it has. */
    confirmed?: number;
    speed: number;
    eta: number;
    error?: TransferFailure;
    text?: string;
}

export type ConnectionStatus = 'idle' | 'connecting' | 'waiting' | 'connected' | 'reconnecting' | 'closed' | 'error';

export interface IceServerConfig {
    urls: string | string[];
    username?: string;
    credential?: string;
}
