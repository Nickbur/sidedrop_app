import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import HomeView from './HomeView.vue';
import DropZone from '../components/DropZone.vue';
import PairingPanel from '../components/PairingPanel.vue';
import TransferTable from '../components/TransferTable.vue';
import LandingStrip from '../components/LandingStrip.vue';
import { i18n } from '../i18n';
import { FakeSession } from '../test/session-fake';
import { item } from '../test/fixtures';
import { button, hasButton, render } from '../test/render';
import type { SessionState } from '../core/session';

/**
 * The one screen: opening `/` hosts a new room, opening a shared `/r/<room>`
 * link joins it. The status line says where the pairing stands, the main card
 * swaps between pairing, dropping and an error, a memory-only browser gets a
 * warning about very large files, and a file dropped beside the zone must not
 * replace the page.
 */

vi.mock('../core/session', () => import('../test/session-fake'));
vi.mock('qrcode', () => ({ default: { toCanvas: vi.fn() } }));

const t = i18n.global.t;

beforeEach(() => {
    FakeSession.instances = [];
});

async function home(path = '/') {
    const rendered = await render(HomeView, path);
    const session = FakeSession.last();
    const report = async (patch: Partial<SessionState>): Promise<void> => {
        session.setState(patch);
        await nextTick();
    };
    return { ...rendered, session, report };
}

describe('HomeView: opening the page', () => {
    it('hosts a new room at the root', async () => {
        const { session, wrapper } = await home('/');
        expect(session.start).toHaveBeenCalledWith({ mode: 'create' });
        expect(wrapper.find('.tagline').text()).toBe(t('tagline'));
        expect(wrapper.findComponent(TransferTable).exists()).toBe(true);
        expect(wrapper.findComponent(LandingStrip).exists()).toBe(true);
    });

    it('joins the room of a shared link', async () => {
        const { session } = await home('/r/r-42');
        expect(session.start).toHaveBeenCalledWith({ mode: 'join', room: 'r-42' });
    });
});

describe('HomeView: status line', () => {
    it.each<[SessionState['status'], string, string]>([
        ['idle', 'conn.connecting', 'dot dot--accent dot--pulse'],
        ['connecting', 'conn.connecting', 'dot dot--accent dot--pulse'],
        ['waiting', 'conn.waiting', 'dot'],
        ['connected', 'conn.connected', 'dot dot--ok'],
        ['reconnecting', 'conn.reconnecting', 'dot dot--warn'],
        ['closed', 'conn.closed', 'dot'],
    ])('reads "%s" as the matching message and dot, pulsing only while connecting', async (status, key, dot) => {
        const { wrapper, report } = await home();
        await report({ status });
        expect(wrapper.find('.status').text()).toBe(t(key));
        expect(wrapper.find('.status .dot').classes().join(' ')).toBe(dot);
    });

    it.each<SessionState['status']>(['connected', 'reconnecting'])(
        'says the other device left when a %s room goes back to waiting, until the next connection',
        async (before) => {
            const { wrapper, report } = await home();
            await report({ status: before });
            await report({ status: 'waiting' });
            expect(wrapper.find('.status').text()).toBe(t('conn.peerLeft'));

            await report({ status: 'connecting' });
            expect(wrapper.find('.status').text()).toBe(t('conn.connecting'));
            await report({ status: 'waiting' });
            expect(wrapper.find('.status').text()).toBe(t('conn.waiting'));
        },
    );

    it('shows the encrypted label only while connected', async () => {
        const { wrapper, report } = await home();
        await report({ status: 'waiting' });
        expect(wrapper.find('.status-bar .secure').exists()).toBe(false);
        await report({ status: 'connected', peerConnected: true });
        expect(wrapper.find('.status-bar .secure').text()).toBe(t('conn.secure'));
        expect(wrapper.find('.status-bar .secure .tabler-icon-lock').exists()).toBe(true);
    });
});

describe('HomeView: main card', () => {
    it('shows the pairing panel until the other device connects, then the drop zone', async () => {
        const { wrapper, report } = await home();
        await report({ status: 'waiting' });
        expect(wrapper.findComponent(PairingPanel).exists()).toBe(true);
        expect(wrapper.findComponent(DropZone).exists()).toBe(false);

        await report({ status: 'connected', peerConnected: true });
        expect(wrapper.findComponent(DropZone).exists()).toBe(true);
        expect(wrapper.findComponent(PairingPanel).exists()).toBe(false);
    });

    it.each([
        ['room-full', 'conn.roomFull'],
        ['room-not-found', 'conn.notFound'],
        ['peer-failed', 'conn.peerFailed'],
        ['rate-limited', 'conn.rateLimited'],
        ['server-error', 'conn.error'],
    ])('explains a %s error and offers a new room', async (errorCode, key) => {
        const { wrapper, report } = await home('/r/r-42');
        await report({ status: 'error', errorCode });

        expect(wrapper.find('.status').text()).toBe(t(key));
        expect(wrapper.find('.status .dot').classes()).toContain('dot--danger');
        expect(wrapper.find('.error-box').text()).toBe(t(key));
        expect(wrapper.findComponent(PairingPanel).exists()).toBe(false);

        await button(wrapper, t('pair.newRoom')).trigger('click');
        expect(FakeSession.last().start).toHaveBeenCalledWith({ mode: 'create' });
        await nextTick();
        expect(hasButton(wrapper, t('pair.newRoom'))).toBe(false);
    });

    it('warns about large files only when the browser keeps them in memory', async () => {
        const { wrapper, report } = await home();
        expect(wrapper.find('.warn-note').exists()).toBe(false);
        await report({ sinkMode: 'memory' });
        expect(wrapper.find('.warn-note').text()).toBe(t('save.memoryWarn'));
        expect(wrapper.find('.warn-note .tabler-icon-alert-triangle').exists()).toBe(true);
    });

    it('lists transfers under the card', async () => {
        const { wrapper, session } = await home();
        session.setItems([item({ name: 'holiday.mov' })]);
        await nextTick();
        expect(wrapper.find('.transfers').text()).toContain('holiday.mov');
    });
});

describe('HomeView: files dropped beside the drop zone', () => {
    /** Whether the page stopped the browser's own handling (opening the file in place of the app). */
    function stopped(type: 'dragover' | 'drop', target: Element, types: string[] | null): boolean {
        const event = new Event(type, { bubbles: true, cancelable: true });
        if (types) Object.defineProperty(event, 'dataTransfer', { value: { types } });
        target.dispatchEvent(event);
        return event.defaultPrevented;
    }

    it.each(['dragover', 'drop'] as const)(
        'keeps the page on a %s anywhere, before a device connects',
        async (type) => {
            await home();
            expect(stopped(type, document.body, ['Files'])).toBe(true);
            expect(stopped(type, document.body, ['text/uri-list'])).toBe(true);
            expect(stopped(type, document.body, null)).toBe(true);
        },
    );

    it('lets dragged text land in a field, but not a dragged file', async () => {
        const { wrapper } = await home();
        const field = wrapper.find('input').element;
        const area = document.body.appendChild(document.createElement('textarea'));

        expect(stopped('drop', field, ['text/plain'])).toBe(false);
        expect(stopped('drop', area, ['text/plain'])).toBe(false);
        expect(stopped('drop', field, ['Files'])).toBe(true);
    });

    it('stops guarding once the page is gone', async () => {
        const { wrapper } = await home();
        wrapper.unmount();
        expect(stopped('dragover', document.body, ['Files'])).toBe(false);
        expect(stopped('drop', document.body, ['Files'])).toBe(false);
    });
});
