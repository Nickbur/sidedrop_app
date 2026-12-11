<script setup lang="ts">
import { useId } from 'vue';

// The gap between the screens is a mask referenced by id, so two marks on one page must not share it.
const gap = useId();
</script>

<template>
    <svg
        class="logo"
        viewBox="0 0 100 100"
        aria-hidden="true"
        focusable="false"
    >
        <mask
            :id="gap"
            maskUnits="userSpaceOnUse"
            x="0"
            y="0"
            width="100"
            height="100"
        >
            <rect
                width="100"
                height="100"
                fill="white"
            />
            <circle
                cx="50"
                cy="50"
                r="15"
                fill="black"
            />
        </mask>
        <g :mask="`url(#${gap})`">
            <rect
                x="8"
                y="22"
                width="36"
                height="56"
                rx="6"
                fill="currentColor"
            />
            <rect
                x="59"
                y="25"
                width="30"
                height="50"
                rx="4"
                fill="none"
                stroke="currentColor"
                stroke-width="6"
            />
        </g>
        <circle
            class="file"
            cx="50"
            cy="50"
            r="10"
        />
    </svg>
</template>

<style scoped>
.logo {
    flex: none;
    width: 28px;
    height: 28px;
}
.file {
    fill: var(--accent);
}
</style>
