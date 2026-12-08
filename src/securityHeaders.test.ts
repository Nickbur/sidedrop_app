import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';
import { describe, expect, it, vi } from 'vitest';
// The files as the static host and the build see them (Vite's `?raw` hands over their exact text).
import headers from '../public/_headers?raw';
import indexHtml from '../index.html?raw';
import envProd from '../env/env.prod?raw';
import viteConfig from '../vite.config';

/**
 * Guards the response headers the static host sends (public/_headers, the Cloudflare Pages format): the CSP allows
 * exactly the inline scripts index.html runs, by hash (none today — add one and this fails until its hash is listed),
 * the web font index.html links and the signaling socket the built app opens, and keeps the strict baseline.
 */

/** A header of the `/*` rule. */
function header(name: string, file: string = headers): string {
    const value = new RegExp(`^/\\*\\n(?: {4}.+\\n)*? {4}${name}: (.+)$`, 'm').exec(file)?.[1];
    expect(value, `${name} is sent for every path`).toBeDefined();
    return value ?? '';
}

/** The CSP as directive → sources. */
const csp = (file?: string): Map<string, string[]> =>
    new Map(
        header('Content-Security-Policy', file)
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

/** VITE_API_URL of the production settings. */
const prodApiUrl = (/^VITE_API_URL=(.*)$/m.exec(envProd)?.[1] ?? '').trim().replace(/^['"]|['"]$/g, '');

/** `_headers` as `vite build` leaves it for this env — through the plugin vite.config.ts wires in. */
function builtHeaders(env: Record<string, string | undefined>): string {
    const plugin = (viteConfig.plugins ?? []).flat().find((p) => (p as Plugin).name === 'pages-headers') as
        Plugin | undefined;
    expect(plugin, 'vite.config.ts fills _headers').toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), 'sidedrop-headers-'));
    try {
        writeFileSync(join(dir, '_headers'), headers);
        (plugin?.configResolved as (config: ResolvedConfig) => void)({
            root: dir,
            build: { outDir: '.' },
            env,
        } as unknown as ResolvedConfig);
        (plugin?.closeBundle as () => void)();
        return readFileSync(join(dir, '_headers'), 'utf8');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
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

    it.each([
        ['the production settings', prodApiUrl],
        ['another signaling server', 'https://signal.example:8443'],
        ['no setting (the local default)', undefined],
    ])('built with %s allows the signaling socket the app opens and its server', async (_name, apiUrl) => {
        vi.stubEnv('VITE_API_URL', apiUrl);
        vi.resetModules();
        const { signalingWsUrl } = await import('./api');
        const socket = new URL(signalingWsUrl()).origin;

        const built = builtHeaders({ VITE_API_URL: apiUrl });

        expect(csp(built).get('connect-src')).toEqual(["'self'", socket.replace(/^ws/, 'http'), socket]);
        expect(built).not.toContain('${');
    });

    it.each(['', '/api'])('fails the build when VITE_API_URL is "%s", not an absolute URL', (apiUrl) => {
        expect(() => builtHeaders({ VITE_API_URL: apiUrl })).toThrow('VITE_API_URL is not an absolute URL');
    });

    it('reaches the production signaling server over TLS only', () => {
        const [self, ...server] = csp(builtHeaders({ VITE_API_URL: prodApiUrl })).get('connect-src') ?? [];
        expect(self).toBe("'self'");
        expect(server).toEqual([expect.stringMatching(/^https:\/\//), expect.stringMatching(/^wss:\/\//)]);
    });

    it('allows the web font index.html links: its stylesheet and the files it points at', () => {
        expect(indexHtml).toContain('https://fonts.googleapis.com/css2');
        expect(csp().get('style-src')).toEqual(["'self'", 'https://fonts.googleapis.com']);
        expect(csp().get('font-src')).toEqual(["'self'", 'https://fonts.gstatic.com']);
    });

    // Zips are stored, not compressed (core/save.test.ts pins `level: 0`), so fflate never starts its blob: worker.
    it('lets no blob: worker start', () => {
        expect(csp().get('worker-src')).toEqual(["'self'"]);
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

describe('caching', () => {
    it("keeps the build's hashed files for a year, immutable", () => {
        expect(/^\/assets\/\*\n {4}Cache-Control: (.+)$/m.exec(headers)?.[1]).toBe(
            'public, max-age=31536000, immutable',
        );
    });

    it("keeps /assets/ to the build's own output, so that cache never pins a stale file", () => {
        // The hashed files, and the 404 page src/build/pagesHeaders.ts adds there. Vite copies public/ as it is, names
        // and all: a file under public/assets/ would keep its name when its content changes, and browsers would go on
        // using the old one for a year.
        expect(existsSync(join(process.cwd(), 'public', 'assets'))).toBe(false);
        // …and the hashed output stays where the rule looks for it.
        expect(viteConfig.build?.assetsDir ?? 'assets').toBe('assets');
    });

    it('answers a missing file under /assets/ with a 404, never with the app under that cache', () => {
        // The build vite.config.ts runs adds a 404 page there (src/build/pagesHeaders.ts): Pages then answers a missing
        // chunk with it instead of falling back to index.html.
        const plugin = (viteConfig.plugins ?? []).flat().find((p) => (p as Plugin).name === 'pages-headers') as
            Plugin | undefined;
        const emitFile = vi.fn();
        (plugin?.generateBundle as unknown as (this: { emitFile: typeof emitFile }) => void).call({ emitFile });
        expect(emitFile).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'assets/404.html' }));
    });
});
