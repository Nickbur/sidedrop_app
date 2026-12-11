import { Emitter } from './emitter';
import { SignalingClient, type Intent } from './signaling';
import { Peer, type PeerRole, type PeerSignal } from './peer';
import { TransferEngine, randomId, type SendSource } from './transfer';
import { createSinkStore, type ReceivedFile, type SinkStore } from './opfs';
import { saveAll, saveReceived, saveText } from './save';
import { signalingWsUrl, roomLink } from '../api';
import type { ConnectionStatus, IceServerConfig, TransferItem } from './types';
import type { Dropped } from './fileTree';

export type { Intent };

export interface SessionState {
    status: ConnectionStatus;
    roomId: string | null;
    code: string | null;
    link: string | null;
    role: PeerRole | null;
    peerConnected: boolean;
    sinkMode: 'opfs' | 'memory';
    errorCode: string | null;
}

export interface SessionEvents extends Record<string, unknown> {
    state: SessionState;
    items: void;
}

type IncomingSignal = PeerSignal | { kind: 'rebuild' };

const RECOVER_DELAY = 1200;
// The relay credentials the server mints live for an hour; renew them with time to spare.
const ICE_MAX_AGE = 45 * 60 * 1000;

function fileSource(file: File): SendSource {
    return {
        size: file.size,
        async slice(start, end) {
            return new Uint8Array(await file.slice(start, end).arrayBuffer());
        },
    };
}

export class Session {
    readonly emitter = new Emitter<SessionEvents>();
    readonly engine: TransferEngine;

    private readonly sinkStore: SinkStore;
    private signaling: SignalingClient | null = null;
    private peer: Peer | null = null;
    private iceServers: IceServerConfig[] = [];
    private iceReceivedAt = 0;
    private epoch = 0;
    /** Counts link set-ups; one that waited for ICE servers gives way to anything newer. */
    private attempt = 0;
    private signals: Promise<void> = Promise.resolve();
    private recoverTimer: ReturnType<typeof setTimeout> | null = null;

    private status: ConnectionStatus = 'idle';
    private role: PeerRole | null = null;
    private roomId: string | null = null;
    private code: string | null = null;
    private peerPresent = false;
    private peerConnected = false;
    private errorCode: string | null = null;

    constructor() {
        this.sinkStore = createSinkStore();
        this.engine = new TransferEngine(this.sinkStore.factory);
        this.engine.emitter.on('change', () => this.emitter.emit('items', undefined as void));
        this.engine.emitter.on('added', () => this.emitter.emit('items', undefined as void));
        this.engine.emitter.on('done', () => this.emitter.emit('items', undefined as void));
    }

    start(intent: Intent): void {
        this.status = 'connecting';
        const signaling = new SignalingClient(signalingWsUrl());
        this.signaling = signaling;
        const e = signaling.emitter;
        e.on('created', (d) => this.onRoom('host', d));
        e.on('joined', (d) => this.onRoom(d.role, d));
        e.on('peer-joined', () => this.onPeerJoined());
        e.on('peer-left', () => this.onPeerLeft());
        // One at a time: ICE candidates must not overtake an offer that is waiting for fresh ICE servers.
        // Only that wait is queued: a connection closed mid-negotiation may leave its promises unsettled.
        e.on('signal', (data) => {
            this.signals = this.signals.then(() => this.onSignal(data));
        });
        e.on('reconnected', () => this.onReconnected());
        e.on('error', ({ code }) => this.onError(code));
        e.on('status', (s) => {
            if (s === 'reconnecting' && this.status !== 'error') this.status = 'reconnecting';
        });
        if (intent.mode === 'create') signaling.create();
        else signaling.join({ room: intent.room, code: intent.code });
    }

    private onRoom(
        role: PeerRole,
        d: { roomId: string; code: string; iceServers: IceServerConfig[]; peerPresent?: boolean },
    ): void {
        this.setIceServers(d.iceServers);
        const firstTime = this.roomId === null;
        // Offer numbering belongs to whoever hosts, so it starts over when the slots changed hands.
        if (this.role !== null && this.role !== role) this.epoch = 0;
        this.role = role;
        this.roomId = d.roomId;
        this.code = d.code;
        this.errorCode = null;
        const present = 'peerPresent' in d ? Boolean(d.peerPresent) : this.peerPresent;
        this.peerPresent = present;

        if (firstTime) {
            this.status = present ? 'connecting' : 'waiting';
        } else if (!present) {
            // The other device left while this socket was away, and the notice of it was lost with it.
            this.onPeerLeft();
            return;
        }
        // A re-join after a socket blip is answered like any join ("peer present"): a P2P link that
        // still works is left alone, and a dead one recovers through its own connection state.
        if (present && !this.peerConnected) {
            this.rebuild();
        } else if (present && this.status === 'reconnecting') {
            // Only the signaling socket blinked; the P2P link kept working, so the session is connected again.
            this.status = 'connected';
        }
        this.emitState();
    }

    private onPeerJoined(): void {
        this.peerPresent = true;
        if (this.status === 'waiting') this.status = 'connecting';
        // A host that just joined, perhaps a different page, numbers its offers from the start.
        if (this.role === 'host') void this.hostNegotiate();
        else this.epoch = 0;
        this.emitState();
    }

    private onPeerLeft(): void {
        this.peerPresent = false;
        this.peerConnected = false;
        this.clearRecover();
        this.attempt += 1;
        if (this.role === 'guest') this.epoch = 0;
        this.teardownPeer();
        this.engine.detachChannel();
        this.status = 'waiting';
        this.emitState();
    }

    private onReconnected(): void {
        if (!this.peerConnected && this.peerPresent) this.rebuild();
    }

    /** The host offers a new link; the guest asks for one. */
    private rebuild(): void {
        if (this.role === 'host') {
            void this.hostNegotiate();
            return;
        }
        // Whatever the host offers from now on is new, however it is numbered.
        this.epoch = 0;
        this.signaling?.sendSignal({ kind: 'rebuild' });
    }

    private onError(code: string): void {
        this.errorCode = code;
        // Refusing one request for coming too fast leaves a working link working.
        if (code !== 'rate-limited' || !this.peerConnected) this.status = 'error';
        this.emitState();
    }

    private setIceServers(servers: IceServerConfig[]): void {
        this.iceServers = servers;
        this.iceReceivedAt = Date.now();
    }

    private iceIsStale(): boolean {
        return Date.now() - this.iceReceivedAt > ICE_MAX_AGE;
    }

    private async refreshIceServers(): Promise<void> {
        const servers = await this.signaling?.requestIce();
        if (servers) this.setIceServers(servers);
    }

    private async hostNegotiate(): Promise<void> {
        const attempt = ++this.attempt;
        // Awaited only when needed, so that a link with fresh servers is set up at once.
        if (this.iceIsStale()) await this.refreshIceServers();
        if (attempt !== this.attempt) return;
        this.epoch += 1;
        this.teardownPeer();
        const peer = this.createPeer('host');
        if (!peer) return;
        this.peer = peer;
        if (this.status !== 'connected') this.status = 'connecting';
        void peer.start();
    }

    private async onSignal(data: unknown): Promise<void> {
        const signal = asIncoming(data);
        if (!signal) return;
        if (signal.kind === 'rebuild') {
            // Not awaited: the signals queued behind this one must not wait for the new link.
            if (this.role === 'host') void this.hostNegotiate();
            return;
        }
        if (signal.kind === 'offer') {
            if (this.role !== 'guest') return;
            if (signal.epoch < this.epoch) return;
            this.epoch = signal.epoch;
            const attempt = ++this.attempt;
            if (this.iceIsStale()) await this.refreshIceServers();
            if (attempt !== this.attempt) return;
            this.teardownPeer();
            const peer = this.createPeer('guest');
            if (!peer) return;
            this.peer = peer;
            if (this.status !== 'connected') this.status = 'connecting';
            void peer.handleSignal(signal);
            return;
        }
        if (this.peer && signal.epoch === this.peer.epoch) {
            void this.peer.handleSignal(signal);
        }
    }

    /** A new Peer, or the error state when the browser refuses to set one up (otherwise "Connecting..." never ends). */
    private createPeer(role: PeerRole): Peer | null {
        try {
            return new Peer(role, this.epoch, this.iceServers, this.peerCallbacks());
        } catch {
            this.onError('peer-failed');
            return null;
        }
    }

    private peerCallbacks() {
        return {
            onSignal: (s: PeerSignal) => this.signaling?.sendSignal(s),
            onChannel: (channel: Parameters<TransferEngine['attachChannel']>[0]) => {
                this.engine.attachChannel(channel);
                this.onConnected();
            },
            onState: (state: RTCPeerConnectionState) => {
                if (state === 'connected') {
                    this.onConnected();
                } else if (state === 'failed' || state === 'closed') {
                    this.onConnectionLost();
                } else if (state === 'disconnected') {
                    this.scheduleRecover();
                }
            },
        };
    }

    private onConnected(): void {
        this.clearRecover();
        this.peerConnected = true;
        this.status = 'connected';
        this.errorCode = null;
        this.emitState();
    }

    private onConnectionLost(): void {
        if (!this.peerPresent) return;
        this.peerConnected = false;
        this.engine.detachChannel();
        this.status = 'reconnecting';
        this.emitState();
        this.scheduleRecover();
    }

    private scheduleRecover(): void {
        if (this.recoverTimer) return;
        this.recoverTimer = setTimeout(() => {
            this.recoverTimer = null;
            if (this.peerConnected || !this.peerPresent) return;
            this.rebuild();
        }, RECOVER_DELAY);
    }

    private clearRecover(): void {
        if (this.recoverTimer) {
            clearTimeout(this.recoverTimer);
            this.recoverTimer = null;
        }
    }

    private teardownPeer(): void {
        this.peer?.close();
        this.peer = null;
    }

    sendFiles(dropped: Dropped[]): void {
        const entries = dropped.map((d) => ({
            meta: {
                id: randomId(),
                name: d.file.name,
                size: d.file.size,
                mime: d.file.type || 'application/octet-stream',
                kind: 'file' as const,
                relPath: d.relPath,
            },
            source: fileSource(d.file),
        }));
        this.engine.enqueue(entries);
    }

    sendText(content: string): void {
        this.engine.sendText('text.txt', content);
    }

    async save(id: string): Promise<void> {
        const item = this.engine.getItems().find((it) => it.id === id);
        if (item?.kind === 'text' && item.text !== undefined) {
            await saveText(item.name, item.text);
            this.engine.markSaved(id);
            return;
        }
        const file = item ? this.receivedFile(item) : undefined;
        if (!file) return;
        await saveReceived(file);
        this.engine.markSaved(id);
    }

    async saveAllReady(): Promise<void> {
        const ready = this.engine
            .getItems()
            .filter((it) => it.dir === 'recv' && it.status === 'ready' && it.kind === 'file');
        const files: ReceivedFile[] = [];
        for (const it of ready) {
            const f = this.receivedFile(it);
            if (f) files.push(f);
        }
        if (files.length === 0) return;
        await saveAll(files, (id) => this.engine.markSaved(id));
    }

    /**
     * The received file behind a row: its stored copy. An empty file arrives ready without one
     * (there is nothing to store), so it gets an empty Blob of its type and saves like any other.
     */
    private receivedFile(item: TransferItem): ReceivedFile | undefined {
        const stored = this.sinkStore.get(item.id);
        if (stored) return stored;
        if (item.kind !== 'file' || item.size !== 0) return undefined;
        return {
            id: item.id,
            name: item.name,
            relPath: item.relPath ?? item.name,
            mime: item.mime,
            size: 0,
            getBlob: async () => new Blob([], { type: item.mime }),
            cleanup: async () => {},
        };
    }

    cancel(id: string): void {
        this.engine.cancel(id);
    }

    clearFinished(): void {
        this.engine.clearFinished();
    }

    getItems(): TransferItem[] {
        return this.engine.getItems();
    }

    private emitState(): void {
        this.emitter.emit('state', this.snapshot());
    }

    snapshot(): SessionState {
        return {
            status: this.status,
            roomId: this.roomId,
            code: this.code,
            link: this.roomId ? roomLink(this.roomId) : null,
            role: this.role,
            peerConnected: this.peerConnected,
            sinkMode: this.sinkStore.mode,
            errorCode: this.errorCode,
        };
    }

    dispose(): void {
        this.attempt += 1;
        this.clearRecover();
        this.teardownPeer();
        this.signaling?.close();
        this.signaling = null;
        this.engine.dispose();
        void this.sinkStore.dispose();
        this.emitter.clear();
    }
}

function asIncoming(data: unknown): IncomingSignal | null {
    if (typeof data !== 'object' || data === null) return null;
    const kind = (data as { kind?: unknown }).kind;
    if (kind === 'offer' || kind === 'answer' || kind === 'ice' || kind === 'rebuild') {
        return data as IncomingSignal;
    }
    return null;
}
