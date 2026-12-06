import { describe, expect, it } from 'vitest';
// The files as the static host and the build see them (Vite's `?raw` hands over their exact text).
import headers from '../public/_headers?raw';
import indexHtml from '../index.html?raw';
import envProd from '../env/env.prod?raw';

/**
 * Guards the response headers the static host sends (public/_headers, the Cloudflare Pages format): the CSP allows
 * exactly the inline scripts index.html runs, by hash (none today — add one and this fails until its hash is listed),
 * reaches the API of the production build (env/env.prod), and keeps the strict baseline.
 */

/** A header of the `/*` rule. */
function header(name: string): string {
    const value = new RegExp(`^/\\*\\n(?: {4}.+\\n)*? {4}${name}: (.+)$`, 'm').exec(headers)?.[1];
    expect(value, `${name} is sent for every path`).toBeDefined();
    return value ?? '';
}

/** The CSP as directive → sources. */
const csp = (): Map<string, string[]> =>
    new Map(
        header('Content-Security-Policy')
            .split(';')
            .map((d) => d.trim().split(/\s+/))
            .map(([name = '', ...sources]) => [name, sources]),
    );

/** `'sha256-…'` of every script index.html runs inline (data blocks such as JSON-LD never run). */
async function inlineScriptHashes(): Promise<string[]> {
    const bodies = [...indexHtml.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g)]
        .filter(([, attrs = '']) => !/type="application\/(ld\+)?json"/.test(attrs))
        .map(([, , body = '']) => body);
    return Promise.all(
        bodies.map(async (body) => {
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
            return `'sha256-${btoa(String.fromCharCode(...digest))}'`;
        }),
    );
}

/** The origin of VITE_API_URL in the production settings. */
function prodApiOrigin(): string {
    const value = /^VITE_API_URL=(.*)$/m.exec(envProd)?.[1] ?? '';
    return new URL(value.trim().replace(/^['"]|['"]$/g, '')).origin;
}

describe('the Content-Security-Policy', () => {
    it('allows exactly the inline scripts index.html carries, by hash', async () => {
        const allowed = (csp().get('script-src') ?? []).filter((s) => s.startsWith("'sha256-"));
        expect(allowed.sort()).toEqual((await inlineScriptHashes()).sort());
    });

    it('never allows inline or eval-ed script', () => {
        expect(csp().get('script-src')).toEqual(["'self'"]);
    });

    it('keeps the strict baseline', () => {
        const policy = csp();
        expect(policy.get('default-src')).toEqual(["'self'"]);
        expect(policy.get('object-src')).toEqual(["'none'"]);
        expect(policy.get('base-uri')).toEqual(["'none'"]);
        expect(policy.get('frame-ancestors')).toEqual(["'none'"]);
        expect(policy.get('form-action')).toEqual(["'self'"]);
        expect(policy.has('upgrade-insecure-requests')).toBe(true);
    });

    it("reaches the production API's signaling WebSocket", () => {
        expect(prodApiOrigin()).toBe('https://api.burakov.net');
        expect(csp().get('connect-src')).toEqual(["'self'", prodApiOrigin().replace(/^http/, 'ws')]);
    });

    it('lets fflate pack zips in the workers it starts from blob: URLs', () => {
        expect(csp().get('worker-src')).toEqual(["'self'", 'blob:']);
    });
});

describe('the other headers', () => {
    it('deny framing, sniffing, the Referer and every powerful feature', () => {
        expect(header('X-Frame-Options')).toBe('DENY');
        expect(header('X-Content-Type-Options')).toBe('nosniff');
        expect(header('Referrer-Policy')).toBe('no-referrer');
        expect(header('Cross-Origin-Opener-Policy')).toBe('same-origin');
        expect(header('Permissions-Policy')).toContain('camera=()');
        expect(header('Permissions-Policy')).not.toContain('(self)');
    });
});
