import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useSessionStore } from './session';
import { FakeSession } from '../test/session-fake';
import { item, sessionState, textFile } from '../test/fixtures';
import type { TransferItem, TransferStatus } from '../core/types';

/**
 * The store is what every screen reads: the connection state, the transfer
 * list, and the live speed / ETA it estimates every 300 ms. Starting a new room
 * must throw the old one away completely, so these tests swap the real session
 * for a fake one and drive it from the outside.
 */

vi.mock('../core/session', () => import('../test/session-fake'));

beforeEach(() => {
    FakeSession.instances = [];
    setActivePinia(createPinia());
});

describe('session store: starting', () => {
    it('starts idle with nothing to show, and ignores actions before a room exists', async () => {
        const store = useSessionStore();
        expect(store.state).toEqual(sessionState());
        expect(store.items).toEqual([]);
        expect(store.canSend).toBe(false);

        store.sendFiles([]);
        store.sendText('x');
        store.cancel('x');
        store.clearFinished();
        await expect(store.save('x')).resolves.toBeUndefined();
        await expect(store.saveAllReady()).resolves.toBeUndefined();
        expect(FakeSession.instances).toEqual([]);
    });

    it('hosts a new room, joins by link, or joins by code', () => {
        const store = useSessionStore();
        store.hostNew();
        store.joinRoom('r-1');
        store.joinCode('K7Q2XM');

        expect(FakeSession.instances.map((s) => s.start.mock.calls[0]?.[0])).toEqual([
            { mode: 'create' },
            { mode: 'join', room: 'r-1' },
            { mode: 'join', code: 'K7Q2XM' },
        ]);
    });

    it('throws the previous room away completely when starting another', () => {
        const store = useSessionStore();
        store.hostNew();
        const first = FakeSession.last();
        first.setState({ status: 'connected', roomId: 'r-1', peerConnected: true, sinkMode: 'memory' });
        first.setItems([item({ id: 'old' })]);

        store.joinCode('K7Q2XM');

        expect(first.dispose).toHaveBeenCalledTimes(1);
        expect(store.state).toEqual(sessionState());
        expect(store.items).toEqual([]);
    });

    it('takes the sink mode the new session reports before it connects', () => {
        const store = useSessionStore();
        vi.spyOn(FakeSession.prototype, 'snapshot').mockReturnValue(sessionState({ sinkMode: 'memory' }));
        store.hostNew();
        expect(store.state.sinkMode).toBe('memory');
    });
});

describe('session store: following the session', () => {
    it('mirrors connection state and the transfer list as the session reports them', () => {
        const store = useSessionStore();
        store.hostNew();
        const session = FakeSession.last();

        session.setState({ status: 'connected', roomId: 'r-1', code: 'K7Q2XM', peerConnected: true });
        session.setItems([item({ id: 'a' })]);

        expect(store.state).toMatchObject({ status: 'connected', roomId: 'r-1', code: 'K7Q2XM' });
        expect(store.canSend).toBe(true);
        expect(store.items.map((it) => it.id)).toEqual(['a']);
    });

    it('lists only received, ready files as ready to save', () => {
        const store = useSessionStore();
        store.hostNew();
        FakeSession.last().setItems([
            item({ id: 'ready', status: 'ready' }),
            item({ id: 'sending', dir: 'send', status: 'ready' }),
            item({ id: 'text', kind: 'text', status: 'ready' }),
            item({ id: 'busy', status: 'active' }),
        ]);
        expect(store.readyToSave.map((it) => it.id)).toEqual(['ready']);
    });

    it.each(['done', 'completed', 'canceled', 'failed'] as const)('counts a %s item as finished', (status) => {
        vi.useFakeTimers();
        const store = useSessionStore();
        store.hostNew();
        FakeSession.last().setItems([item({ status: 'active' })]);
        expect(store.hasFinished).toBe(false);
        vi.advanceTimersByTime(200);
        FakeSession.last().setItems([item({ status: 'active' }), item({ id: 'b', status })]);
        expect(store.hasFinished).toBe(true);
    });
});

describe('session store: actions', () => {
    it('passes every transfer action on to the current session', async () => {
        const store = useSessionStore();
        store.hostNew();
        const session = FakeSession.last();
        const dropped = [{ file: textFile('a.txt'), relPath: 'a.txt' }];

        store.sendFiles(dropped);
        store.sendText('hello');
        store.cancel('a');
        await store.save('b');
        await store.saveAllReady();

        expect(session.sendFiles).toHaveBeenCalledWith(dropped);
        expect(session.sendText).toHaveBeenCalledWith('hello');
        expect(session.cancel).toHaveBeenCalledWith('a');
        expect(session.save).toHaveBeenCalledWith('b');
        expect(session.saveAllReady).toHaveBeenCalledTimes(1);
    });

    it('re-reads the list right after clearing finished items', () => {
        const store = useSessionStore();
        store.hostNew();
        const session = FakeSession.last();
        session.setItems([item({ id: 'a', status: 'done' }), item({ id: 'b' })]);
        session.clearFinished.mockImplementation(() => session.replaceItems([item({ id: 'b' })]));

        store.clearFinished();

        expect(store.items.map((it) => it.id)).toEqual(['b']);
    });
});

describe('session store: speed and ETA', () => {
    const MB = 1024 * 1024;

    /** A store with one session, on fake timers whose clock is also `performance.now`. */
    function started(): { store: ReturnType<typeof useSessionStore>; session: FakeSession } {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
        const store = useSessionStore();
        store.hostNew();
        return { store, session: FakeSession.last() };
    }

    const file = (transferred: number, status: TransferStatus = 'active'): TransferItem =>
        item({ id: 'a', size: 100 * MB, transferred, status });

    it('shows speed and time left while a transfer runs', () => {
        const { store, session } = started();
        session.setItems([file(0)]);

        for (let step = 1; step <= 4; step += 1) {
            session.replaceItems([file(step * MB)]);
            vi.advanceTimersByTime(500);
        }

        expect(store.items[0]?.speed).toBe(2 * MB);
        expect(store.items[0]?.eta).toBe(48);
    });

    it('keeps the figures when the session reports a change between two samples', () => {
        const { store, session } = started();
        session.setItems([file(0)]);
        for (let step = 1; step <= 4; step += 1) {
            session.replaceItems([file(step * MB)]);
            vi.advanceTimersByTime(500);
        }

        // Every chunk is reported, and each report brings fresh copies with no figures on them.
        session.setItems([file(5 * MB)]);
        vi.advanceTimersByTime(200);

        expect(store.items[0]).toMatchObject({ transferred: 5 * MB, speed: 2 * MB, eta: 47.5 });
    });

    it('sees a stall that the session never reports', () => {
        const { store, session } = started();
        session.setItems([file(0)]);
        session.replaceItems([file(2 * MB)]);
        vi.advanceTimersByTime(1000);
        expect(store.items[0]?.speed).toBe(2 * MB);

        vi.advanceTimersByTime(10_000);

        expect(store.items[0]).toMatchObject({ speed: 0, eta: Infinity });
    });

    it('shows nothing for a paused transfer and measures anew when it resumes', () => {
        const { store, session } = started();
        session.setItems([file(0)]);
        session.replaceItems([file(2 * MB)]);
        vi.advanceTimersByTime(1000);

        session.setItems([file(2 * MB, 'paused')]);
        vi.advanceTimersByTime(200);
        expect(store.items[0]).toMatchObject({ speed: 0, eta: Infinity });

        session.setItems([file(2 * MB)]);
        vi.advanceTimersByTime(200);
        expect(store.items[0]?.speed).toBe(0);
    });

    it('redraws at once for a first change and gathers the ones that follow it closely', () => {
        const { store, session } = started();
        const names = (): string[] => store.items.map((it) => it.id);

        session.setItems([item({ id: 'a', status: 'ready' })]);
        expect(names()).toEqual(['a']);
        session.setItems([item({ id: 'b', status: 'ready' })]);
        session.setItems([item({ id: 'c', status: 'ready' })]);
        expect(names()).toEqual(['a']);

        vi.advanceTimersByTime(200);
        expect(names()).toEqual(['c']);

        vi.advanceTimersByTime(400);
        session.setItems([item({ id: 'd', status: 'ready' })]);
        expect(names()).toEqual(['d']);
    });

    it('drops a change still waiting to be shown when another room is started', () => {
        const { store, session } = started();
        session.setItems([item({ id: 'a' })]);
        session.setItems([item({ id: 'b' })]);

        store.hostNew();
        vi.advanceTimersByTime(500);

        expect(store.items).toEqual([]);
    });
});
