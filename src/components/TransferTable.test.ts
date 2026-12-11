import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { flushPromises } from '@vue/test-utils';
import TransferTable from './TransferTable.vue';
import { i18n } from '../i18n';
import { useSessionStore } from '../stores/session';
import { FakeSession } from '../test/session-fake';
import { stubClipboard } from '../test/fakes';
import { item } from '../test/fixtures';
import { button, hasButton, render } from '../test/render';
import type { TransferFailure, TransferItem, TransferStatus } from '../core/types';

/**
 * The transfer list: every file and text going either way, with progress, live
 * speed and ETA, its status, and the one action that makes sense for it (save,
 * copy or cancel). The header offers "Save all" and "Clear finished" only when
 * they would do something.
 */

vi.mock('../core/session', () => import('../test/session-fake'));

const t = i18n.global.t;

beforeEach(() => {
    FakeSession.instances = [];
});

async function table(items: TransferItem[]) {
    const rendered = await render(TransferTable);
    useSessionStore().hostNew();
    const session = FakeSession.last();
    session.setItems(items);
    await nextTick();
    return { ...rendered, session };
}

const MB = 1024 * 1024;

/** A table whose one active transfer has been running for a second, so that it has a speed to show. */
async function running(overrides: Partial<TransferItem>, afterOneSecond: number) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    const file = item({ ...overrides, status: 'active', transferred: 0 });
    const rendered = await table([file]);
    rendered.session.replaceItems([{ ...file, transferred: afterOneSecond }]);
    vi.advanceTimersByTime(1000);
    await nextTick();
    return rendered;
}

const cells = (row: { findAll: (s: string) => Array<{ text: () => string }> }): string[] =>
    row.findAll('td').map((td) => td.text());

describe('TransferTable: rows', () => {
    it('shows nothing until there is a transfer', async () => {
        const { wrapper } = await table([]);
        expect(wrapper.find('.transfers').exists()).toBe(false);
    });

    it('shows direction, name, size, progress, speed, ETA and status for an active transfer', async () => {
        const { wrapper } = await running({ dir: 'send', name: 'video.mp4', size: 2 * MB }, MB);

        expect(wrapper.find('h2').text()).toBe(t('table.title'));
        expect(wrapper.findAll('thead th').map((th) => th.text())).toEqual(
            ['dir', 'name', 'size', 'progress', 'speed', 'eta', 'status', 'actions'].map((key) => t(`table.${key}`)),
        );
        const row = wrapper.find('tbody tr');
        expect(cells(row)).toEqual([
            '',
            'video.mp4',
            '2.0 MB',
            '50%',
            '1.0 MB/s',
            '1s',
            t('status.active'),
            t('table.cancel'),
        ]);
        expect(row.find('.dir-icon').attributes()).toMatchObject({
            title: t('table.sending'),
            'aria-label': t('table.sending'),
        });
        expect(row.find('.dir-icon .tabler-icon-arrow-up').exists()).toBe(true);
        expect(row.find('.bar-fill').attributes('style')).toContain('width: 50%');
        expect(row.find('.bar-head').attributes('style')).toContain('left: 50%');
    });

    it('shows dashes instead of speed and ETA once a transfer is not moving', async () => {
        const { wrapper } = await table([item({ status: 'ready', transferred: 1024, speed: 999, eta: 1 })]);
        const row = wrapper.find('tbody tr');
        expect(cells(row).slice(1, 6)).toEqual(['photo.jpg', '1.0 kB', '100%', '-', '-']);
        expect(row.find('.dir-icon').attributes('title')).toBe(t('table.receiving'));
        expect(row.find('.dir-icon .tabler-icon-arrow-down').exists()).toBe(true);
        expect(row.find('.bar-head').exists()).toBe(false);
    });

    it('shows a finished empty file as complete, not at 0%', async () => {
        const { wrapper } = await table([item({ size: 0, status: 'ready' })]);
        expect(wrapper.find('.pct').text()).toBe('100%');
    });

    it('names each value for the stacked layout of a narrower window', async () => {
        const { wrapper } = await table([item()]);
        expect(wrapper.findAll('td[data-label]').map((td) => td.attributes('data-label'))).toEqual([
            t('table.size'),
            t('table.speed'),
            t('table.eta'),
        ]);
    });

    it.each<[TransferStatus, boolean]>([
        ['active', false],
        ['paused', false],
        ['queued', true],
        ['ready', true],
        ['done', true],
        ['completed', true],
        ['failed', true],
        ['canceled', true],
    ])('marks the speed and time left of a %s row as idle: %s', async (status, idle) => {
        const { wrapper } = await table([item({ status })]);

        // The stacked layout drops idle cells; the wide one keeps them, with their dashes.
        expect(['td.speed', 'td.eta'].map((cell) => wrapper.find(cell).classes('idle'))).toEqual([idle, idle]);
        expect(wrapper.findAll('tbody td')).toHaveLength(8);
    });

    it('shows the folder path under the name, and the content of a text', async () => {
        const { wrapper } = await table([
            item({ id: 'a', name: 'a.jpg', relPath: 'album/a.jpg' }),
            item({ id: 'b', name: 'b.jpg', relPath: 'b.jpg' }),
            item({ id: 't', kind: 'text', name: 'text.txt', text: 'see you at 5', status: 'completed' }),
        ]);
        const [a, b, text] = wrapper.findAll('tbody tr');
        expect(a!.find('.fname').attributes('title')).toBe('album/a.jpg');
        expect(a!.find('.preview').text()).toBe('album/a.jpg');
        expect(b!.find('.fname').attributes('title')).toBe('b.jpg');
        expect(b!.find('.preview').exists()).toBe(false);
        expect(text!.find('.preview').text()).toBe('see you at 5');
        expect(text!.find('.preview').attributes('title')).toBe('see you at 5');
    });

    it.each<[TransferStatus, string]>([
        ['queued', 'dot'],
        ['active', 'dot dot--accent'],
        ['paused', 'dot dot--warn'],
        ['ready', 'dot dot--ok'],
        ['done', 'dot dot--ok'],
        ['completed', 'dot dot--ok'],
        ['failed', 'dot dot--danger'],
        ['canceled', 'dot'],
    ])('labels a %s transfer with its dot', async (status, dot) => {
        const { wrapper } = await table([item({ status })]);
        const state = wrapper.find('td.status .state');
        expect(state.text()).toBe(t(`status.${status}`));
        expect(state.find('.dot').classes().join(' ')).toBe(dot);
    });

    it('says a delivered file was sent, since only the other device can save it', async () => {
        const { wrapper } = await table([item({ dir: 'send', status: 'done' })]);
        expect(wrapper.find('td.status').text()).toBe(t('status.sent'));
    });

    it.each<[TransferFailure, string]>([
        ['storage', 'status.failedHint'],
        ['sender-left', 'status.failedSenderLeft'],
        ['incomplete', 'status.failedIncomplete'],
        ['read', 'status.failedRead'],
    ])('says on a row that failed with %s what happened and what to do', async (error, key) => {
        const { wrapper } = await table([item({ status: 'failed', error }), item({ id: 'b', status: 'active' })]);
        const [failed, active] = wrapper.findAll('tbody tr');
        expect(failed!.find('.hint').text()).toBe(t(key));
        expect(active!.find('.hint').exists()).toBe(false);
    });

    it('drops the hint once the failed file is canceled by the other side', async () => {
        const { wrapper } = await table([item({ status: 'canceled', error: 'storage' })]);
        expect(wrapper.find('.hint').exists()).toBe(false);
    });

    it('writes sizes, speed and time left the Russian way in the Russian interface', async () => {
        i18n.global.locale.value = 'ru';
        const { wrapper } = await running({ size: 144 * MB }, 1.5 * MB);

        const row = cells(wrapper.find('tbody tr')).map((text) => text.replace(/\s/g, ' '));
        expect([row[2], row[4], row[5]]).toEqual(['144,0 МБ', '1,5 МБ/c', '1 мин 35 с']);
    });
});

describe('TransferTable: row actions', () => {
    it('saves a received file that is ready', async () => {
        const { wrapper, session } = await table([item({ id: 'in-1', status: 'ready' })]);
        await button(wrapper, t('table.save')).trigger('click');
        expect(session.save).toHaveBeenCalledWith('in-1');
    });

    it('copies received text and says so', async () => {
        const writeText = stubClipboard();
        const { wrapper } = await table([item({ kind: 'text', text: 'hello', status: 'completed' })]);

        await button(wrapper, t('text.copy')).trigger('click');
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith('hello');
        expect(hasButton(wrapper, t('text.copied'))).toBe(true);
    });

    it('says to save the text as a file when the clipboard is blocked', async () => {
        stubClipboard('blocked');
        const { wrapper } = await table([item({ kind: 'text', text: 'hello', status: 'completed' })]);

        await button(wrapper, t('text.copy')).trigger('click');
        await flushPromises();

        expect(wrapper.find('[role="alert"]').text()).toBe(t('text.copyFailed'));
        expect(hasButton(wrapper, t('text.copied'))).toBe(false);
    });

    it('saves received text as a file too, not only copies it', async () => {
        const { wrapper, session } = await table([
            item({ id: 't-1', kind: 'text', text: 'hello', status: 'completed' }),
        ]);
        await button(wrapper, t('table.save')).trigger('click');
        expect(session.save).toHaveBeenCalledWith('t-1');
        expect(button(wrapper, t('text.copy')).exists()).toBe(true);
    });

    it('copies an empty string for a text without content', async () => {
        const writeText = stubClipboard();
        const { wrapper } = await table([item({ kind: 'text', text: undefined, status: 'completed' })]);
        await button(wrapper, t('text.copy')).trigger('click');
        expect(writeText).toHaveBeenCalledWith('');
    });

    it.each<TransferStatus>(['active', 'queued', 'paused'])('cancels a %s transfer', async (status) => {
        const { wrapper, session } = await table([item({ id: 'x', dir: 'send', status })]);
        await button(wrapper, t('table.cancel')).trigger('click');
        expect(session.cancel).toHaveBeenCalledWith('x');
    });

    it.each<TransferStatus>(['done', 'completed', 'failed', 'canceled'])(
        'offers nothing for a %s file',
        async (status) => {
            const { wrapper } = await table([item({ dir: 'send', status })]);
            expect(wrapper.findAll('td.act button')).toHaveLength(0);
        },
    );
});

describe('TransferTable: header actions', () => {
    it('offers "Save all" only for two or more ready files', async () => {
        const one = await table([item({ id: 'a', status: 'ready' })]);
        expect(hasButton(one.wrapper, t('table.saveAll'))).toBe(false);

        const two = await table([item({ id: 'a', status: 'ready' }), item({ id: 'b', status: 'ready' })]);
        await button(two.wrapper, t('table.saveAll')).trigger('click');
        expect(two.session.saveAllReady).toHaveBeenCalledTimes(1);
    });

    it('offers "Clear finished" only once something has finished', async () => {
        const busy = await table([item({ status: 'active' })]);
        expect(hasButton(busy.wrapper, t('table.clearDone'))).toBe(false);

        const done = await table([item({ status: 'active' }), item({ id: 'b', status: 'done' })]);
        await button(done.wrapper, t('table.clearDone')).trigger('click');
        expect(done.session.clearFinished).toHaveBeenCalledTimes(1);
    });
});

describe('TransferTable: a save that fails', () => {
    const ready = () => [item({ id: 'a', status: 'ready' }), item({ id: 'b', status: 'ready' })];

    it('says what to do, and clears that on the next attempt', async () => {
        const { wrapper, session } = await table(ready());
        session.save.mockRejectedValueOnce(new DOMException('disk full', 'QuotaExceededError'));

        await button(wrapper, t('table.save')).trigger('click');
        await flushPromises();
        expect(wrapper.find('[role="alert"]').text()).toBe(t('save.failed'));

        await button(wrapper, t('table.save')).trigger('click');
        await flushPromises();
        expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    });

    it('reports a failed "Save all" the same way', async () => {
        const { wrapper, session } = await table(ready());
        session.saveAllReady.mockRejectedValueOnce(new Error('zip failed'));

        await button(wrapper, t('table.saveAll')).trigger('click');
        await flushPromises();

        expect(wrapper.find('[role="alert"]').text()).toBe(t('save.failed'));
    });

    it('stays quiet when the user closes the save dialog', async () => {
        const { wrapper, session } = await table(ready());
        session.save.mockRejectedValueOnce(new DOMException('closed', 'AbortError'));

        await button(wrapper, t('table.save')).trigger('click');
        await flushPromises();

        expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    });
});
