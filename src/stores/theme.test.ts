import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useThemeStore } from './theme';

/**
 * Light or dark: a remembered choice wins, then the system preference, then
 * light. The theme lands on `<html data-theme>` before the app mounts, so a wrong
 * pick shows up as a flash of the wrong colours on every visit.
 */

/** Storage that refuses every read and write, as in a locked-down private window. */
function blockStorage(reason: string): void {
    const refuse = (): never => {
        throw new Error(reason);
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, clear: () => undefined });
}

function prefersDark(matches: boolean): void {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches && query === '(prefers-color-scheme: dark)' }));
}

beforeEach(() => {
    setActivePinia(createPinia());
});

describe('theme store: init', () => {
    it('defaults to light', () => {
        prefersDark(false);
        const theme = useThemeStore();
        theme.init();
        expect(theme.theme).toBe('light');
        expect(document.documentElement.dataset.theme).toBe('light');
    });

    it('follows a system that prefers dark', () => {
        prefersDark(true);
        const theme = useThemeStore();
        theme.init();
        expect(theme.theme).toBe('dark');
        expect(document.documentElement.dataset.theme).toBe('dark');
    });

    it('prefers the remembered choice over the system', () => {
        prefersDark(true);
        localStorage.setItem('sidedrop_theme', 'light');
        const theme = useThemeStore();
        theme.init();
        expect(theme.theme).toBe('light');
    });

    it('ignores a remembered value it does not know', () => {
        prefersDark(false);
        localStorage.setItem('sidedrop_theme', 'sepia');
        const theme = useThemeStore();
        theme.init();
        expect(theme.theme).toBe('light');
    });

    it('starts light when storage is blocked, even if the system prefers dark', () => {
        blockStorage('SecurityError');
        prefersDark(true);
        const theme = useThemeStore();
        theme.init();
        expect(theme.theme).toBe('light');
    });
});

describe('theme store: toggle', () => {
    it('switches between light and dark and remembers the choice', () => {
        prefersDark(false);
        const theme = useThemeStore();
        theme.init();

        theme.toggle();
        expect(theme.theme).toBe('dark');
        expect(document.documentElement.dataset.theme).toBe('dark');
        expect(localStorage.getItem('sidedrop_theme')).toBe('dark');

        theme.toggle();
        expect(theme.theme).toBe('light');
        expect(localStorage.getItem('sidedrop_theme')).toBe('light');
    });

    it('still switches when the choice cannot be stored', () => {
        blockStorage('QuotaExceededError');
        const theme = useThemeStore();
        theme.toggle();
        expect(theme.theme).toBe('dark');
    });
});
