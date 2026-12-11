import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { flushPromises } from '@vue/test-utils';
import PairingPanel from './PairingPanel.vue';
import QrCanvas from './QrCanvas.vue';
import { i18n } from '../i18n';
import { useSessionStore } from '../stores/session';
import { FakeSession } from '../test/session-fake';
import { stubClipboard } from '../test/fakes';
import { button, render } from '../test/render';

/**
 * The pairing panel shown while waiting: a QR code, the room link and the
 * short code to copy, and a field to join someone else's code instead. Copy
 * feedback must not lie, and a typed code must reach the store trimmed.
 */

vi.mock('../core/session', () => import('../test/session-fake'));
vi.mock('qrcode', () => ({ default: { toCanvas: vi.fn() } }));

const t = i18n.global.t;
const LINK = 'http://localhost:3000/r/r-1';

beforeEach(() => {
    FakeSession.instances = [];
});

async function hosting(state: { link?: string | null; code?: string | null } = {}) {
    const rendered = await render(PairingPanel);
    useSessionStore().hostNew();
    FakeSession.last().setState({ status: 'waiting', link: LINK, code: 'K7Q2XM', ...state });
    await nextTick();
    return rendered;
}

const copyButtons = (wrapper: Awaited<ReturnType<typeof hosting>>['wrapper']) =>
    wrapper.findAll('.copy-row button[type="button"]');

describe('PairingPanel: what it shows', () => {
    it('shows the room link, its QR code and the code split for reading aloud', async () => {
        const { wrapper } = await hosting();

        expect(wrapper.find('h2').text()).toBe(t('pair.title'));
        expect(wrapper.find('input[readonly]').element).toHaveProperty('value', LINK);
        expect(wrapper.findComponent(QrCanvas).props('value')).toBe(LINK);
        expect(wrapper.find('.code').text()).toBe('K7Q-2XM');
    });

    it('shows a short code as it is', async () => {
        const { wrapper } = await hosting({ code: 'AB' });
        expect(wrapper.find('.code').text()).toBe('AB');
    });

    it('holds the place of the QR code, link and code until the room exists, and still takes a code', async () => {
        const { wrapper } = await hosting({ link: null, code: null });

        expect(wrapper.findComponent(QrCanvas).exists()).toBe(false);
        expect(wrapper.find('.placeholder--qr').exists()).toBe(true);
        expect(wrapper.findAll('.placeholder--field')).toHaveLength(2);
        expect(wrapper.find('input[readonly]').exists()).toBe(false);
        expect(wrapper.findAll('button').map((b) => b.text())).toEqual([t('pair.join')]);
        expect(wrapper.find('form input').attributes('placeholder')).toBe(t('pair.enterPlaceholder'));
    });

    it('names the QR code for screen readers', async () => {
        const { wrapper } = await hosting();
        expect(wrapper.find('canvas').attributes()).toMatchObject({ role: 'img', 'aria-label': t('pair.scan') });
    });
});

describe('PairingPanel: copying', () => {
    it('copies the link and says so on that button', async () => {
        const writeText = stubClipboard();
        const { wrapper } = await hosting();

        await button(wrapper, t('pair.copyLink')).trigger('click');
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith(LINK);
        expect(copyButtons(wrapper).map((b) => b.text())).toEqual([t('pair.copied'), t('pair.copyCode')]);
    });

    it('copies the raw code, without the dash it is shown with', async () => {
        const writeText = stubClipboard();
        const { wrapper } = await hosting();

        await button(wrapper, t('pair.copyCode')).trigger('click');
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith('K7Q2XM');
        expect(copyButtons(wrapper).map((b) => b.text())).toEqual([t('pair.copyLink'), t('pair.copied')]);
    });

    it('says to copy by hand when the clipboard is blocked', async () => {
        stubClipboard('blocked');
        const { wrapper } = await hosting();
        expect(wrapper.find('[role="alert"]').exists()).toBe(false);

        await button(wrapper, t('pair.copyLink')).trigger('click');
        await flushPromises();

        expect(wrapper.find('[role="alert"]').text()).toBe(t('pair.copyFailed'));
        expect(copyButtons(wrapper)[0]!.text()).toBe(t('pair.copyLink'));
    });

    it('copies no code while a link has none', async () => {
        const writeText = stubClipboard();
        const { wrapper } = await hosting({ code: null });
        await button(wrapper, t('pair.copyCode')).trigger('click');
        expect(writeText).not.toHaveBeenCalled();
    });
});

describe('PairingPanel: joining by code', () => {
    it('joins the typed code, trimmed', async () => {
        const { wrapper } = await hosting();
        await wrapper.find('form input').setValue('  ab12cd ');
        await wrapper.find('form').trigger('submit');

        expect(FakeSession.instances).toHaveLength(2);
        expect(FakeSession.last().start).toHaveBeenCalledWith({ mode: 'join', code: 'ab12cd' });
        expect(FakeSession.instances[0]?.dispose).toHaveBeenCalled();
    });

    it('cannot join with an empty code', async () => {
        const { wrapper } = await hosting();
        expect(button(wrapper, t('pair.join')).attributes('disabled')).toBeDefined();

        await wrapper.find('form input').setValue('   ');
        await wrapper.find('form').trigger('submit');

        expect(button(wrapper, t('pair.join')).attributes('disabled')).toBeDefined();
        expect(FakeSession.instances).toHaveLength(1);
    });
});
