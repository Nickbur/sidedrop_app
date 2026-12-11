<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import QRCode from 'qrcode';

const props = defineProps<{ value: string; size?: number }>();
const canvas = ref<HTMLCanvasElement | null>(null);

// The passport's ink on paper, the same in both themes so that any camera reads it.
const INK = '#15202b';
const PAPER = '#f9fafb';

async function render(): Promise<void> {
    if (!canvas.value || !props.value) return;
    try {
        await QRCode.toCanvas(canvas.value, props.value, {
            width: props.size ?? 208,
            margin: 2,
            color: { dark: INK, light: PAPER },
        });
    } catch {
        /* the link and the code next to the canvas still pair the devices */
    }
}

onMounted(render);
watch(() => props.value, render);
</script>

<template>
    <canvas
        ref="canvas"
        class="qr"
        :width="size ?? 208"
        :height="size ?? 208"
    />
</template>

<style scoped>
.qr {
    display: block;
    border-radius: var(--radius-small);
    background: var(--qr-paper);
}
</style>
