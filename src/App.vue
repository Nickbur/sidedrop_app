<script setup lang="ts">
import { RouterView } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { IconLock, IconMoon, IconSun } from '@tabler/icons-vue';
import LogoMark from './components/LogoMark.vue';
import { LINKS } from './components/links';
import { setLocale } from './i18n';
import { useThemeStore } from './stores/theme';

const { t, locale } = useI18n();
const theme = useThemeStore();

const FOOTER = ['site', 'source', 'docs', 'privacy', 'terms'] as const;

function switchLang(): void {
    setLocale(locale.value === 'ru' ? 'en' : 'ru');
}
</script>

<template>
    <div class="app">
        <header class="topbar">
            <div class="topbar-inner container">
                <a
                    class="brand"
                    href="/"
                >
                    <LogoMark />
                    <span class="brand-name">{{ t('brand') }}</span>
                    <span class="brand-sub muted">{{ t('by') }}</span>
                </a>
                <div class="topbar-right">
                    <button
                        class="btn btn--sm switch"
                        type="button"
                        :title="t('lang.switch')"
                        :aria-label="t('lang.switch')"
                        @click="switchLang"
                    >
                        {{ locale === 'ru' ? 'EN' : 'RU' }}
                    </button>
                    <button
                        class="btn btn--sm switch"
                        type="button"
                        :title="t('theme.toggle')"
                        :aria-label="t('theme.toggle')"
                        @click="theme.toggle()"
                    >
                        <IconMoon
                            v-if="theme.theme === 'dark'"
                            :size="18"
                            stroke="1.75"
                            aria-hidden="true"
                        />
                        <IconSun
                            v-else
                            :size="18"
                            stroke="1.75"
                            aria-hidden="true"
                        />
                    </button>
                </div>
            </div>
        </header>

        <main class="main">
            <RouterView />
        </main>

        <footer class="foot">
            <div class="foot-inner container">
                <span class="secure">
                    <IconLock
                        :size="16"
                        stroke="1.75"
                        aria-hidden="true"
                    />
                    {{ t('conn.secure') }}
                </span>
                <nav class="foot-links">
                    <a
                        v-for="name in FOOTER"
                        :key="name"
                        :href="LINKS[name]"
                        target="_blank"
                        rel="noopener"
                        >{{ t(`footer.${name}`) }}</a
                    >
                </nav>
                <span class="muted foot-tag">{{ t('footer.tagline') }}</span>
            </div>
        </footer>
    </div>
</template>

<style scoped>
.app {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
}

.topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
}
.topbar-inner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    width: 100%;
    padding-block: 12px;
}
.brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--ink);
}
.brand:hover {
    color: var(--ink);
}
.brand-name {
    font-size: 18px;
    font-weight: 600;
}
.brand-sub {
    font-size: 13px;
}
.topbar-right {
    display: inline-flex;
    gap: 8px;
}
.switch {
    min-width: 40px;
    padding-inline: 10px;
}

.main {
    flex: 1;
    width: 100%;
}

.foot {
    border-top: 1px solid var(--border);
    padding-block: 20px;
}
.foot-inner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 12px 24px;
    width: 100%;
    font-size: 13px;
}
.foot-links {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px 16px;
}
@media (max-width: 560px) {
    .brand-sub {
        display: none;
    }
}
</style>
