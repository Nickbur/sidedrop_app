<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { IconAlertTriangle, IconLock } from '@tabler/icons-vue';
import { useSessionStore } from '../stores/session';
import PairingPanel from '../components/PairingPanel.vue';
import DropZone from '../components/DropZone.vue';
import TransferTable from '../components/TransferTable.vue';
import LandingStrip from '../components/LandingStrip.vue';

const { t } = useI18n();
const route = useRoute();
const store = useSessionStore();

/**
 * A file dropped outside the drop zone would make the browser open it, which ends the session. Text dragged
 * into a field keeps working.
 */
function keepPage(e: DragEvent): void {
    const textIntoField =
        !e.dataTransfer?.types.includes('Files') &&
        (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement);
    if (!textIntoField) e.preventDefault();
}

onMounted(() => {
    window.addEventListener('dragover', keepPage);
    window.addEventListener('drop', keepPage);
    const room = route.params.room;
    if (typeof room === 'string' && room.length > 0) store.joinRoom(room);
    else store.hostNew();
});

onUnmounted(() => {
    window.removeEventListener('dragover', keepPage);
    window.removeEventListener('drop', keepPage);
});

// The room goes back to "waiting" after a connection: the other device left, which is worth saying.
const peerLeft = ref(false);
watch(
    () => store.state.status,
    (status, previous) => {
        peerLeft.value = status === 'waiting' && (previous === 'connected' || previous === 'reconnecting');
    },
);

const errorMessage = computed(() => {
    switch (store.state.errorCode) {
        case 'room-full':
            return t('conn.roomFull');
        case 'room-not-found':
            return t('conn.notFound');
        case 'peer-failed':
            return t('conn.peerFailed');
        case 'rate-limited':
            return t('conn.rateLimited');
        default:
            return t('conn.error');
    }
});

const statusText = computed(() => {
    switch (store.state.status) {
        case 'waiting':
            return peerLeft.value ? t('conn.peerLeft') : t('conn.waiting');
        case 'connected':
            return t('conn.connected');
        case 'reconnecting':
            return t('conn.reconnecting');
        case 'closed':
            return t('conn.closed');
        case 'error':
            return errorMessage.value;
        default:
            return t('conn.connecting');
    }
});

const dotClass = computed(() => {
    switch (store.state.status) {
        case 'connected':
            return 'dot--ok';
        case 'reconnecting':
            return 'dot--warn';
        case 'error':
            return 'dot--danger';
        case 'waiting':
        case 'closed':
            return '';
        default:
            return 'dot--accent dot--pulse';
    }
});

const showMemoryWarn = computed(() => store.state.sinkMode === 'memory');
</script>

<template>
    <section class="page container">
        <h1 class="tagline">{{ t('tagline') }}</h1>

        <div class="status-bar">
            <p
                class="status"
                role="status"
            >
                <span
                    class="dot"
                    :class="dotClass"
                ></span>
                {{ statusText }}
            </p>
            <span
                v-if="store.state.status === 'connected'"
                class="secure"
            >
                <IconLock
                    :size="16"
                    stroke="1.75"
                    aria-hidden="true"
                />
                {{ t('conn.secure') }}
            </span>
            <button
                v-if="store.state.status === 'error'"
                class="btn btn--primary btn--sm"
                type="button"
                @click="store.hostNew()"
            >
                {{ t('pair.newRoom') }}
            </button>
        </div>

        <div class="panel main-card">
            <DropZone v-if="store.canSend" />
            <div
                v-else-if="store.state.status === 'error'"
                class="error-box"
            >
                <p class="problem">{{ errorMessage }}</p>
            </div>
            <PairingPanel v-else />
        </div>

        <p
            v-if="showMemoryWarn"
            class="warn-note"
        >
            <IconAlertTriangle
                class="warn-icon"
                :size="18"
                stroke="1.75"
                aria-hidden="true"
            />
            <span>{{ t('save.memoryWarn') }}</span>
        </p>

        <TransferTable />
        <LandingStrip />
    </section>
</template>

<style scoped>
.page {
    padding-block: 32px 64px;
}
.tagline {
    max-width: 52ch;
    margin: 0 auto 20px;
    text-align: center;
    font-size: 20px;
}
.status-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px 16px;
    margin-bottom: 16px;
}
.status {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 14px;
    font-weight: 500;
    color: var(--text-secondary);
}
.main-card {
    padding: 24px;
}
.error-box {
    padding: 24px;
    text-align: center;
}
.error-box .problem {
    margin: 0;
    font-size: 15px;
}
.warn-note {
    display: flex;
    justify-content: center;
    align-items: flex-start;
    gap: 8px;
    margin: 12px 0 0;
    font-size: 13px;
    color: var(--text-secondary);
}
.warn-icon {
    flex: none;
    color: var(--warn);
}
@media (max-width: 560px) {
    .main-card {
        padding: 16px;
    }
}
</style>
