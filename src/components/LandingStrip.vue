<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { LINKS } from './links';

const { t } = useI18n();

const STEPS = ['open', 'pair', 'drop'] as const;
</script>

<template>
    <section
        class="how"
        aria-labelledby="how-title"
    >
        <h2 id="how-title">{{ t('landing.title') }}</h2>
        <ol>
            <li
                v-for="step in STEPS"
                :key="step"
            >
                {{ t(`landing.${step}`) }}
            </li>
        </ol>
        <p class="muted">{{ t('landing.seen') }}</p>
        <p class="links">
            <a
                :href="LINKS.privacy"
                target="_blank"
                rel="noopener"
                >{{ t('landing.privacy') }}</a
            >
            <a
                :href="LINKS.source"
                target="_blank"
                rel="noopener"
                >{{ t('landing.source') }}</a
            >
        </p>
    </section>
</template>

<style scoped>
.how {
    max-width: 68ch;
    margin: 56px auto 0;
}
.how h2 {
    font-size: 18px;
}
.how ol {
    margin: 12px 0 16px;
    padding-left: 20px;
}
.how p {
    margin: 0 0 12px;
}
.links {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 24px;
}
</style>
