import { ref } from 'vue';

const COPIED_MS = 1600;

/**
 * Clipboard copy with feedback: `copied` names the button that worked, for a moment, and `failed` stays up
 * until a copy works, so the screen can say how to copy by hand.
 */
export function useCopyFeedback() {
    const copied = ref<string | null>(null);
    const failed = ref(false);
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function copy(button: string, text: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            failed.value = true;
            copied.value = null;
            return;
        }
        failed.value = false;
        copied.value = button;
        clearTimeout(timer);
        timer = setTimeout(() => {
            copied.value = null;
        }, COPIED_MS);
    }

    return { copied, failed, copy };
}
