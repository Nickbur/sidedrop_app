import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedConfig } from 'vite';
import { cspValues, fillHeaders, HASHED_NOT_FOUND, pagesHeaders } from './pagesHeaders';

describe('cspValues — the placeholders', () => {
    it('takes the origin of the API, its WebSocket twin and the Sentry host without the key', () => {
        expect(
            cspValues({
                VITE_API_URL: 'https://api.burakov.net/v1/',
                VITE_SENTRY_DSN: 'https://abc123@errors.example/4',
            }),
        ).toEqual({
            CSP_API_ORIGIN: 'https://api.burakov.net',
            CSP_API_WS_ORIGIN: 'wss://api.burakov.net',
            CSP_SENTRY_ORIGIN: 'https://errors.example',
        });
    });

    it('keeps a port, and turns plain http into ws', () => {
        expect(cspValues({ VITE_API_URL: 'http://localhost:3000' })).toMatchObject({
            CSP_API_ORIGIN: 'http://localhost:3000',
            CSP_API_WS_ORIGIN: 'ws://localhost:3000',
        });
    });

    it("falls back to the app's own default API when the build sets none — never when it sets one", () => {
        expect(cspValues({}, 'http://localhost:3000').CSP_API_ORIGIN).toBe('http://localhost:3000');
        expect(cspValues({ VITE_API_URL: 'https://api.burakov.net' }, 'http://localhost:3000').CSP_API_ORIGIN).toBe(
            'https://api.burakov.net',
        );
    });

    it('leaves Sentry out when it is off, and an unusable API empty', () => {
        expect(cspValues({ VITE_API_URL: 'not a url', VITE_SENTRY_DSN: '  ' })).toEqual({
            CSP_API_ORIGIN: '',
            CSP_API_WS_ORIGIN: '',
            CSP_SENTRY_ORIGIN: '',
        });
        expect(cspValues({}).CSP_SENTRY_ORIGIN).toBe('');
    });
});

describe('fillHeaders', () => {
    const values = cspValues({ VITE_API_URL: 'https://api.burakov.net' });

    it('replaces every placeholder and nothing else', () => {
        expect(fillHeaders("connect-src 'self' ${CSP_API_ORIGIN} ${CSP_API_WS_ORIGIN}; x: $uri", values)).toBe(
            "connect-src 'self' https://api.burakov.net wss://api.burakov.net; x: $uri",
        );
    });

    it('fails the build on a placeholder it has no value for', () => {
        expect(() => fillHeaders('a ${CSP_UNKNOWN}', values)).toThrow('no value for ${CSP_UNKNOWN}');
    });

    it('fails the build when the API is not an absolute URL', () => {
        expect(() => fillHeaders('${CSP_API_ORIGIN}', cspValues({ VITE_API_URL: '' }))).toThrow('VITE_API_URL');
    });
});

describe('pagesHeaders — the Vite plugin', () => {
    let dir = '';
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    /** Runs the plugin's hooks against a temporary build output, `template` being the copied `_headers`, if any. */
    function build(env: Record<string, string>, template?: string): string {
        dir = mkdtempSync(join(tmpdir(), 'pages-headers-'));
        if (template !== undefined) writeFileSync(join(dir, '_headers'), template);
        const plugin = pagesHeaders({ defaultApiUrl: 'http://localhost:3000' });
        expect(plugin.apply).toBe('build');
        (plugin.configResolved as (config: ResolvedConfig) => void)({
            root: dir,
            build: { outDir: '.' },
            env,
        } as unknown as ResolvedConfig);
        (plugin.closeBundle as () => void)();
        return join(dir, '_headers');
    }

    it('fills the copied _headers from the build env once the bundle is written', () => {
        const file = build(
            { VITE_API_URL: 'https://api.burakov.net' },
            "/*\n    Content-Security-Policy: connect-src 'self' ${CSP_API_ORIGIN} ${CSP_API_WS_ORIGIN}\n",
        );
        expect(readFileSync(file, 'utf8')).toBe(
            "/*\n    Content-Security-Policy: connect-src 'self' https://api.burakov.net wss://api.burakov.net\n",
        );
    });

    it('does nothing when the build has no _headers', () => {
        expect(existsSync(build({ VITE_API_URL: 'https://api.burakov.net' }))).toBe(false);
    });

    it('names the default API in a build that sets none, like the bundle it ships with', () => {
        const file = build({}, 'connect-src ${CSP_API_WS_ORIGIN}');
        expect(readFileSync(file, 'utf8')).toBe('connect-src ws://localhost:3000');
    });

    it('adds a 404 page to the hashed output, so Pages answers a missing chunk with 404, not the app', () => {
        const plugin = pagesHeaders({ defaultApiUrl: 'http://localhost:3000' });
        const emitFile = vi.fn();
        (plugin.generateBundle as unknown as (this: { emitFile: typeof emitFile }) => void).call({ emitFile });
        expect(emitFile).toHaveBeenCalledExactlyOnceWith({
            type: 'asset',
            fileName: 'assets/404.html',
            source: HASHED_NOT_FOUND,
        });
    });

    it('keeps that page bare: a doctype, a charset and a title — no script, nothing to load', () => {
        expect(HASHED_NOT_FOUND).toMatch(/^<!doctype html>\n<meta charset="utf-8" \/>\n/);
        expect(HASHED_NOT_FOUND).toContain('<title>Not found</title>');
        expect(HASHED_NOT_FOUND).not.toMatch(/<script|<link|src=/);
    });
});
