<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconArrowDown, IconArrowUp } from '@tabler/icons-vue';
import { useSessionStore } from '../stores/session';
import { useCopyFeedback } from './useCopyFeedback';
import { formatBytes, formatEta, formatSpeed, percent } from '../core/format';
import type { TransferFailure, TransferItem, TransferStatus } from '../core/types';

const { t, locale } = useI18n();
const store = useSessionStore();
const { copied, failed: copyFailed, copy } = useCopyFeedback();

const STATUS_DOT: Record<TransferStatus, string> = {
    queued: '',
    active: 'dot--accent',
    paused: 'dot--warn',
    ready: 'dot--ok',
    done: 'dot--ok',
    completed: 'dot--ok',
    failed: 'dot--danger',
    canceled: '',
};

// What happened to a failed file and what to do about it.
const FAILURE_HINT: Record<TransferFailure, string> = {
    storage: 'status.failedHint',
    'sender-left': 'status.failedSenderLeft',
    incomplete: 'status.failedIncomplete',
    read: 'status.failedRead',
};

const saveFailed = ref(false);

// For something this device sent, "done" means it arrived, not that anyone saved it.
function statusLabel(item: TransferItem): string {
    return item.dir === 'send' && item.status === 'done' ? t('status.sent') : t(`status.${item.status}`);
}

function inTransit(item: TransferItem): boolean {
    return item.status === 'active' || item.status === 'queued' || item.status === 'paused';
}

// Speed and time left mean something only for a file under way, or one waiting to be under way again.
function hasPace(item: TransferItem): boolean {
    return item.status === 'active' || item.status === 'paused';
}

// A finished item is complete even when it has no bytes (an empty file would read 0% for ever).
function progressOf(item: TransferItem): number {
    const finished = item.status === 'ready' || item.status === 'done' || item.status === 'completed';
    return finished ? 100 : percent(item.transferred, item.size);
}

async function attemptSave(save: () => Promise<void>): Promise<void> {
    saveFailed.value = false;
    try {
        await save();
    } catch (error) {
        // Closing the save dialog is a choice, not a failure.
        if ((error as Error).name !== 'AbortError') saveFailed.value = true;
    }
}
</script>

<template>
    <section
        v-if="store.items.length > 0"
        class="transfers"
    >
        <div class="head">
            <h2>{{ t('table.title') }}</h2>
            <div class="head-actions">
                <button
                    v-if="store.readyToSave.length > 1"
                    class="btn btn--primary btn--sm"
                    type="button"
                    @click="attemptSave(() => store.saveAllReady())"
                >
                    {{ t('table.saveAll') }}
                </button>
                <button
                    v-if="store.hasFinished"
                    class="btn btn--sm"
                    type="button"
                    @click="store.clearFinished()"
                >
                    {{ t('table.clearDone') }}
                </button>
            </div>
        </div>

        <p
            v-if="saveFailed"
            class="problem"
            role="alert"
        >
            {{ t('save.failed') }}
        </p>
        <p
            v-if="copyFailed"
            class="problem"
            role="alert"
        >
            {{ t('text.copyFailed') }}
        </p>

        <div class="table-wrap panel">
            <table class="table">
                <thead>
                    <tr>
                        <th class="dir">
                            <span class="sr-only">{{ t('table.dir') }}</span>
                        </th>
                        <th class="name">{{ t('table.name') }}</th>
                        <th class="size">{{ t('table.size') }}</th>
                        <th class="prog">{{ t('table.progress') }}</th>
                        <th class="speed">{{ t('table.speed') }}</th>
                        <th class="eta">{{ t('table.eta') }}</th>
                        <th class="status">{{ t('table.status') }}</th>
                        <th class="act">
                            <span class="sr-only">{{ t('table.actions') }}</span>
                        </th>
                    </tr>
                </thead>
                <tbody>
                    <tr
                        v-for="item in store.items"
                        :key="item.id"
                    >
                        <td class="dir">
                            <span
                                class="dir-icon"
                                role="img"
                                :title="item.dir === 'send' ? t('table.sending') : t('table.receiving')"
                                :aria-label="item.dir === 'send' ? t('table.sending') : t('table.receiving')"
                            >
                                <IconArrowUp
                                    v-if="item.dir === 'send'"
                                    :size="18"
                                    stroke="1.75"
                                />
                                <IconArrowDown
                                    v-else
                                    :size="18"
                                    stroke="1.75"
                                />
                            </span>
                        </td>
                        <td class="name">
                            <span
                                class="fname"
                                :title="item.relPath || item.name"
                                >{{ item.name }}</span
                            >
                            <span
                                v-if="item.kind === 'text' && item.text"
                                class="preview muted"
                                :title="item.text"
                                >{{ item.text }}</span
                            >
                            <span
                                v-else-if="item.relPath && item.relPath !== item.name"
                                class="preview muted"
                                :title="item.relPath"
                                >{{ item.relPath }}</span
                            >
                            <span
                                v-if="item.status === 'failed' && item.error"
                                class="problem hint"
                                >{{ t(FAILURE_HINT[item.error]) }}</span
                            >
                        </td>
                        <td
                            class="size"
                            :data-label="t('table.size')"
                        >
                            {{ formatBytes(item.size, locale) }}
                        </td>
                        <td class="prog">
                            <div class="progress">
                                <div class="bar">
                                    <div
                                        class="bar-fill"
                                        :style="{ width: progressOf(item) + '%' }"
                                    ></div>
                                    <span
                                        v-if="inTransit(item)"
                                        class="dot dot--accent bar-head"
                                        :style="{ left: progressOf(item) + '%' }"
                                    ></span>
                                </div>
                                <span class="pct">{{ progressOf(item) }}%</span>
                            </div>
                        </td>
                        <td
                            class="speed"
                            :class="{ idle: !hasPace(item) }"
                            :data-label="t('table.speed')"
                        >
                            {{ item.status === 'active' ? formatSpeed(item.speed, locale) : '-' }}
                        </td>
                        <td
                            class="eta"
                            :class="{ idle: !hasPace(item) }"
                            :data-label="t('table.eta')"
                        >
                            {{ item.status === 'active' ? formatEta(item.eta, locale) : '-' }}
                        </td>
                        <td class="status">
                            <span class="state">
                                <span
                                    class="dot"
                                    :class="STATUS_DOT[item.status]"
                                ></span>
                                {{ statusLabel(item) }}
                            </span>
                        </td>
                        <td class="act">
                            <button
                                v-if="item.dir === 'recv' && item.status === 'ready'"
                                class="btn btn--primary btn--sm"
                                type="button"
                                @click="attemptSave(() => store.save(item.id))"
                            >
                                {{ t('table.save') }}
                            </button>
                            <template v-else-if="item.kind === 'text' && item.dir === 'recv'">
                                <button
                                    class="btn btn--sm"
                                    type="button"
                                    @click="copy(item.id, item.text ?? '')"
                                >
                                    {{ copied === item.id ? t('text.copied') : t('text.copy') }}
                                </button>
                                <!-- Received text saves as its .txt too, not only copies. -->
                                <button
                                    class="btn btn--primary btn--sm"
                                    type="button"
                                    @click="attemptSave(() => store.save(item.id))"
                                >
                                    {{ t('table.save') }}
                                </button>
                            </template>
                            <button
                                v-else-if="inTransit(item)"
                                class="btn btn--danger btn--sm"
                                type="button"
                                @click="store.cancel(item.id)"
                            >
                                {{ t('table.cancel') }}
                            </button>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </section>
</template>

<style scoped>
.transfers {
    margin-top: 32px;
}
.head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 12px;
}
.head h2 {
    font-size: 18px;
}
.head-actions {
    display: flex;
    gap: 8px;
}
.table-wrap {
    overflow-x: auto;
}
.table {
    width: 100%;
    border-collapse: collapse;
    font-size: 14px;
}
.table th {
    padding: 8px;
    background: var(--surface-sunk);
    text-align: left;
    font-size: 13px;
    font-weight: 500;
    color: var(--text-muted);
    white-space: nowrap;
}
.table td {
    padding: 10px 8px;
    border-top: 1px solid var(--border);
    vertical-align: middle;
}
.dir {
    width: 40px;
}
.dir-icon {
    display: inline-flex;
    color: var(--accent);
}
/*
 * The name column takes what the others leave. max-width lets its text truncate inside a table and is also
 * the least it keeps while the other columns, which do not wrap, take their room.
 */
.name {
    width: 100%;
    max-width: 160px;
}
.fname,
.preview {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.fname {
    font-weight: 500;
}
.preview {
    font-size: 13px;
}
.hint {
    display: block;
    margin: 4px 0 0;
}
.size,
.speed,
.eta {
    white-space: nowrap;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}
.progress {
    display: flex;
    align-items: center;
    gap: 8px;
}
.bar {
    position: relative;
    width: 56px;
    height: 4px;
    border-radius: var(--radius-small);
    background: var(--surface-sunk);
}
.bar-fill {
    height: 100%;
    border-radius: var(--radius-small);
    background: var(--accent);
    transition: width var(--dur);
}
.bar-head {
    position: absolute;
    top: -2px;
    margin-left: -4px;
    transition: left var(--dur);
}
.pct {
    min-width: 4ch;
    font-size: 13px;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
}
/* A status such as "Ready to save" stays on one line; the name column gives up the width. */
.status {
    white-space: nowrap;
}
.state {
    display: inline-flex;
    align-items: center;
    gap: 8px;
}
.act {
    text-align: right;
    white-space: nowrap;
}
.act .btn + .btn {
    margin-left: 8px;
}

/*
 * The columns need almost the whole 1040px container when the labels are Russian, so a narrower window turns
 * each row into a block with the same data; the header stays for screen readers.
 */
@media (max-width: 1079px) {
    .table,
    .table tbody {
        display: block;
    }
    .table thead {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
    }
    .table tr {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 16px;
        padding: 12px;
    }
    .table tr + tr {
        border-top: 1px solid var(--border);
    }
    .table td {
        display: block;
        padding: 0;
        border: 0;
    }
    .table td.dir {
        width: auto;
    }
    .table td.name {
        flex: 1;
        width: auto;
        max-width: none;
        min-width: 0;
    }
    .table td.prog,
    .table td.status,
    .table td.act {
        flex-basis: 100%;
    }
    .table td.act {
        white-space: normal;
    }
    /* A wide table keeps the dashes to hold its columns; a block would spend a whole line on them. */
    .table td.idle,
    .table td.act:empty {
        display: none;
    }
    .bar {
        flex: 1;
    }
    .size::before,
    .speed::before,
    .eta::before {
        content: attr(data-label) ': ';
        color: var(--text-muted);
    }
}
</style>
