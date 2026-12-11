<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconUpload } from '@tabler/icons-vue';
import { useSessionStore } from '../stores/session';
import { fromDataTransfer, fromFileList } from '../core/fileTree';

const { t } = useI18n();
const store = useSessionStore();

const dragOver = ref(false);
const readFailed = ref(false);
const showText = ref(false);
const textValue = ref('');
const filesInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);

async function onDrop(e: DragEvent): Promise<void> {
    e.preventDefault();
    dragOver.value = false;
    readFailed.value = false;
    if (!store.canSend || !e.dataTransfer) return;
    try {
        const dropped = await fromDataTransfer(e.dataTransfer);
        if (dropped.length > 0) store.sendFiles(dropped);
    } catch {
        // A file or folder the browser may not open: say so, or the drop looks ignored.
        readFailed.value = true;
    }
}

function onDragOver(e: DragEvent): void {
    e.preventDefault();
    if (store.canSend) dragOver.value = true;
}

function onDragLeave(e: DragEvent): void {
    // dragleave also fires when the pointer moves onto a child of the zone.
    const zone = e.currentTarget as HTMLElement;
    if (!zone.contains(e.relatedTarget as Node | null)) dragOver.value = false;
}

function pickFiles(): void {
    filesInput.value?.click();
}
function pickFolder(): void {
    folderInput.value?.click();
}

function onFilesChosen(e: Event): void {
    const input = e.target as HTMLInputElement;
    const dropped = fromFileList(input.files);
    if (dropped.length > 0) store.sendFiles(dropped);
    input.value = '';
}

function sendText(): void {
    const value = textValue.value.trim();
    if (!value) return;
    store.sendText(value);
    textValue.value = '';
    showText.value = false;
}
</script>

<template>
    <div>
        <div
            class="drop"
            :class="{ over: dragOver, disabled: !store.canSend }"
            @drop="onDrop"
            @dragover="onDragOver"
            @dragleave="onDragLeave"
            @click="store.canSend && pickFiles()"
        >
            <IconUpload
                class="drop-icon"
                :size="20"
                stroke="1.75"
                aria-hidden="true"
            />
            <p class="drop-title">{{ store.canSend ? t('drop.title') : t('drop.disabledTitle') }}</p>
            <p class="muted drop-hint">{{ store.canSend ? t('drop.hint') : t('drop.disabledHint') }}</p>

            <div
                v-if="store.canSend"
                class="drop-actions"
                @click.stop
            >
                <button
                    class="btn btn--primary"
                    type="button"
                    @click="pickFiles"
                >
                    {{ t('drop.files') }}
                </button>
                <button
                    class="btn"
                    type="button"
                    @click="pickFolder"
                >
                    {{ t('drop.folder') }}
                </button>
                <button
                    class="btn"
                    type="button"
                    :aria-expanded="showText"
                    @click="showText = !showText"
                >
                    {{ t('drop.text') }}
                </button>
            </div>
        </div>

        <p
            v-if="readFailed"
            class="problem"
            role="alert"
        >
            {{ t('drop.readFailed') }}
        </p>

        <div
            v-if="showText && store.canSend"
            class="text-send panel"
        >
            <textarea
                v-model="textValue"
                class="field"
                rows="3"
                :placeholder="t('text.placeholder')"
                :aria-label="t('text.title')"
                @keydown.ctrl.enter="sendText"
                @keydown.meta.enter="sendText"
            ></textarea>
            <div class="text-actions">
                <button
                    class="btn btn--sm"
                    type="button"
                    @click="showText = false"
                >
                    {{ t('text.cancel') }}
                </button>
                <button
                    class="btn btn--primary btn--sm"
                    type="button"
                    :disabled="!textValue.trim()"
                    @click="sendText"
                >
                    {{ t('text.send') }}
                </button>
            </div>
        </div>

        <input
            ref="filesInput"
            type="file"
            multiple
            hidden
            @change="onFilesChosen"
        />
        <input
            ref="folderInput"
            type="file"
            webkitdirectory
            multiple
            hidden
            @change="onFilesChosen"
        />
    </div>
</template>

<style scoped>
.drop {
    padding: 40px 24px;
    border: 2px dashed var(--border-strong);
    border-radius: var(--radius-panel);
    background: var(--surface);
    text-align: center;
    cursor: pointer;
    transition:
        background-color var(--dur),
        border-color var(--dur);
}
.drop.over {
    border-color: var(--accent);
    background: var(--accent-soft);
}
.drop.disabled {
    cursor: default;
}
.drop-icon {
    color: var(--accent);
}
.drop-title {
    margin: 8px 0 4px;
    font-size: 18px;
    font-weight: 600;
}
.drop-hint {
    margin: 0;
    font-size: 13px;
}
.drop-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 16px;
}
.text-send {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 12px;
    padding: 12px;
}
.text-send textarea {
    resize: vertical;
}
.text-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
}
</style>
