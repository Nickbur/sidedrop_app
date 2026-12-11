import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import { createRateTracker } from '../core/rate';
import { Session, type Intent, type SessionState } from '../core/session';
import type { Dropped } from '../core/fileTree';
import type { TransferItem } from '../core/types';

const EMPTY: SessionState = {
    status: 'idle',
    roomId: null,
    code: null,
    link: null,
    role: null,
    peerConnected: false,
    sinkMode: 'opfs',
    errorCode: null,
};

// The engine reports every chunk; redrawing a few times a second is enough to read.
const REFRESH_MS = 200;
// Often enough to take each one-second speed sample, and to see a stall, which reports nothing.
const TICK_MS = 500;

export const useSessionStore = defineStore('session', () => {
    const state = reactive<SessionState>({ ...EMPTY });
    const items = ref<TransferItem[]>([]);

    let session: Session | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let pause: ReturnType<typeof setTimeout> | null = null;
    let missed = false;
    const rates = createRateTracker();

    // Speed and time left are added to every list taken from the session, whatever asked for it.
    function refresh(): void {
        if (session) items.value = rates.annotate(session.getItems(), performance.now());
    }

    /** The first change shows at once; those that follow within the pause are shown together after it. */
    function onItems(): void {
        if (pause) {
            missed = true;
            return;
        }
        refresh();
        pause = setTimeout(() => {
            pause = null;
            if (!missed) return;
            missed = false;
            onItems();
        }, REFRESH_MS);
    }

    function wire(s: Session): void {
        s.emitter.on('state', (st) => Object.assign(state, st));
        s.emitter.on('items', onItems);
        timer ??= setInterval(() => {
            if (items.value.some((it) => it.status === 'active')) refresh();
        }, TICK_MS);
    }

    function fresh(): Session {
        session?.dispose();
        rates.clear();
        if (pause) clearTimeout(pause);
        pause = null;
        missed = false;
        Object.assign(state, EMPTY);
        items.value = [];
        session = new Session();
        wire(session);
        Object.assign(state, session.snapshot());
        return session;
    }

    function begin(intent: Intent): void {
        fresh().start(intent);
    }

    function hostNew(): void {
        begin({ mode: 'create' });
    }
    function joinRoom(room: string): void {
        begin({ mode: 'join', room });
    }
    function joinCode(code: string): void {
        begin({ mode: 'join', code });
    }

    function sendFiles(dropped: Dropped[]): void {
        session?.sendFiles(dropped);
    }
    function sendText(content: string): void {
        session?.sendText(content);
    }
    function save(id: string): Promise<void> {
        return session ? session.save(id) : Promise.resolve();
    }
    function saveAllReady(): Promise<void> {
        return session ? session.saveAllReady() : Promise.resolve();
    }
    function cancel(id: string): void {
        session?.cancel(id);
    }
    function clearFinished(): void {
        session?.clearFinished();
        refresh();
    }

    const canSend = computed(() => state.peerConnected);
    const readyToSave = computed(() =>
        items.value.filter((it) => it.dir === 'recv' && it.status === 'ready' && it.kind === 'file'),
    );
    const hasFinished = computed(() =>
        items.value.some((it) => ['done', 'completed', 'canceled', 'failed'].includes(it.status)),
    );

    return {
        state,
        items,
        canSend,
        readyToSave,
        hasFinished,
        hostNew,
        joinRoom,
        joinCode,
        sendFiles,
        sendText,
        save,
        saveAllReady,
        cancel,
        clearFinished,
    };
});
