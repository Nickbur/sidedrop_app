<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useSessionStore } from '../stores/session';
import { useCopyFeedback } from './useCopyFeedback';
import QrCanvas from './QrCanvas.vue';

const { t } = useI18n();
const store = useSessionStore();
const { copied, failed: copyFailed, copy } = useCopyFeedback();

const codeInput = ref('');

const formattedCode = computed(() => {
    const c = store.state.code ?? '';
    return c.length > 3 ? `${c.slice(0, 3)}-${c.slice(3)}` : c;
});

// The server grants the link and the code together, so a button that copies the code is only on screen with one.
function copyCode(): void {
    if (store.state.code) void copy('code', store.state.code);
}

function join(): void {
    const code = codeInput.value.trim();
    if (code) store.joinCode(code);
}
</script>

<template>
    <div class="pairing">
        <h2>{{ t('pair.title') }}</h2>
        <p class="muted sub">{{ t('pair.subtitle') }}</p>

        <div class="pair-grid">
            <div class="qr-wrap">
                <QrCanvas
                    v-if="store.state.link"
                    :value="store.state.link"
                    role="img"
                    :aria-label="t('pair.scan')"
                />
                <div
                    v-else
                    class="placeholder placeholder--qr"
                    aria-hidden="true"
                ></div>
                <span class="qr-label muted">{{ t('pair.scan') }}</span>
            </div>

            <div class="pair-fields">
                <template v-if="store.state.link">
                    <div class="field-block">
                        <span class="label">{{ t('pair.link') }}</span>
                        <div class="copy-row">
                            <input
                                class="field link"
                                :value="store.state.link"
                                :aria-label="t('pair.link')"
                                readonly
                            />
                            <button
                                class="btn btn--sm"
                                type="button"
                                @click="copy('link', store.state.link)"
                            >
                                {{ copied === 'link' ? t('pair.copied') : t('pair.copyLink') }}
                            </button>
                        </div>
                    </div>

                    <div class="field-block">
                        <span class="label">{{ t('pair.codeLabel') }}</span>
                        <div class="copy-row">
                            <span class="code">{{ formattedCode }}</span>
                            <button
                                class="btn btn--sm"
                                type="button"
                                @click="copyCode"
                            >
                                {{ copied === 'code' ? t('pair.copied') : t('pair.copyCode') }}
                            </button>
                        </div>
                    </div>
                </template>
                <div
                    v-else
                    class="waiting-fields"
                    aria-hidden="true"
                >
                    <span class="placeholder placeholder--label"></span>
                    <span class="placeholder placeholder--field"></span>
                    <span class="placeholder placeholder--label"></span>
                    <span class="placeholder placeholder--field"></span>
                </div>

                <p
                    v-if="copyFailed"
                    class="problem"
                    role="alert"
                >
                    {{ t('pair.copyFailed') }}
                </p>

                <div class="divider">
                    <span>{{ t('pair.enterPrompt') }}</span>
                </div>

                <form
                    class="copy-row"
                    @submit.prevent="join"
                >
                    <input
                        v-model="codeInput"
                        class="field code-input"
                        :placeholder="t('pair.enterPlaceholder')"
                        :aria-label="t('pair.enterPrompt')"
                        autocomplete="off"
                        autocapitalize="characters"
                        spellcheck="false"
                    />
                    <button
                        class="btn btn--primary"
                        type="submit"
                        :disabled="!codeInput.trim()"
                    >
                        {{ t('pair.join') }}
                    </button>
                </form>
            </div>
        </div>
    </div>
</template>

<style scoped>
.pairing {
    text-align: center;
}
.pairing h2 {
    font-size: 18px;
}
.sub {
    max-width: 52ch;
    margin: 8px auto 24px;
}
.pair-grid {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 32px;
    text-align: left;
}
.qr-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
}
.qr-label {
    font-size: 13px;
}
.pair-fields {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 16px;
    min-width: 280px;
    max-width: 400px;
}
.field-block {
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.label {
    font-size: 13px;
    font-weight: 500;
    color: var(--text-muted);
}
.copy-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}
.copy-row .field {
    flex: 1;
    width: auto;
}
.copy-row .link {
    font-size: 13px;
}
.code {
    flex: 1;
    padding: 4px 12px;
    border-radius: var(--radius-small);
    background: var(--surface-sunk);
    font-family: var(--font-mono);
    font-size: 22px;
    font-weight: 600;
    letter-spacing: 0.12em;
    user-select: all;
}
.code-input {
    font-family: var(--font-mono);
}
.waiting-fields {
    display: flex;
    flex-direction: column;
    gap: 8px;
}
.placeholder {
    display: block;
    border-radius: var(--radius-small);
    background: var(--surface-sunk);
}
.placeholder--qr {
    width: 208px;
    height: 208px;
}
.placeholder--label {
    width: 96px;
    height: 16px;
}
.placeholder--field {
    height: 40px;
}
.problem {
    margin: 0;
}
.divider {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 13px;
    color: var(--text-muted);
}
.divider::before,
.divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border);
}
@media (max-width: 560px) {
    .pair-grid {
        flex-direction: column;
        gap: 24px;
    }
    .pair-fields {
        width: 100%;
        min-width: 0;
    }
}
</style>
