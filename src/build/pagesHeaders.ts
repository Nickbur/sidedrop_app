import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * The app is a static SPA on Cloudflare Pages, which sends its response headers from `public/_headers` (copied into
 * `dist/`). The Content-Security-Policy names an origin that depends on the build (the signaling server the bundle
 * talks to), so `_headers` carries `${CSP_…}` placeholders, and this plugin fills `dist/_headers` at the end of
 * `vite build` from the very VITE_* values Vite bakes into the bundle — so the policy can't name another server than
 * the bundle calls, and a build against your own server needs no edit.
 */

type Env = Record<string, string | undefined>;

/** `scheme://host[:port]` of a URL, or '' when the value is empty or not an absolute URL. */
function originOf(value: string | undefined): string {
    if (!value?.trim()) return '';
    try {
        const url = new URL(value.trim());
        return `${url.protocol}//${url.host}`;
    } catch {
        return '';
    }
}

/**
 * The values of the placeholders:
 * `CSP_API_ORIGIN` = the origin of VITE_API_URL (or of `defaultApiUrl`, the app's own fallback in
 * src/api.ts, when the build sets none — so the policy names the server the bundle really calls);
 * `CSP_API_WS_ORIGIN` = the same with ws(s) (the signaling WebSocket); `CSP_SENTRY_ORIGIN` = the origin of
 * VITE_SENTRY_DSN without its key, empty when error reporting is off. Sidedrop reports no errors, so its `_headers`
 * names only the two API origins.
 */
export function cspValues(env: Env, defaultApiUrl = ''): Record<string, string> {
    const api = originOf(env.VITE_API_URL ?? defaultApiUrl);
    return {
        CSP_API_ORIGIN: api,
        CSP_API_WS_ORIGIN: api.replace(/^http/, 'ws'),
        CSP_SENTRY_ORIGIN: originOf(env.VITE_SENTRY_DSN),
    };
}

/** The headers file with every `${NAME}` replaced; a placeholder without a value, or an empty API, fails the build. */
export function fillHeaders(template: string, values: Record<string, string>): string {
    return template.replace(/\$\{([A-Z_]+)\}/g, (_, name: string) => {
        const value = values[name];
        if (value === undefined) throw new Error(`_headers: no value for \${${name}}`);
        if (name === 'CSP_API_ORIGIN' && !value) throw new Error('_headers: VITE_API_URL is not an absolute URL');
        return value;
    });
}

/**
 * `assets/404.html`, which the plugin adds to the build next to Vite's hashed output. Cloudflare Pages answers a
 * missing file with the closest `404.html` up the directory tree and, when there is none, with the app's `index.html`
 * (status 200 — the SPA fallback). Under `/assets/*` that fallback would carry the year-long cache `public/_headers`
 * gives the hashed files: a tab from before a deploy asking for a chunk that is gone would keep HTML under the chunk's
 * name, and a rollback that brings the chunk back would still get it. With this page the answer is a 404, which Pages
 * sends `no-store`; every other unknown path still falls back to `index.html`, so the app's routes keep working.
 */
export const HASHED_NOT_FOUND = '<!doctype html>\n<meta charset="utf-8" />\n<title>Not found</title>\n';

/**
 * Fills `${outDir}/_headers` once the build has written it (Vite copies `public/` before the bundle is closed), and
 * adds the 404 page of the hashed output (`assets/404.html`, HASHED_NOT_FOUND).
 * `defaultApiUrl` is the API the app falls back to when VITE_API_URL is unset (src/api.ts).
 */
export function pagesHeaders({ defaultApiUrl }: { defaultApiUrl: string }): Plugin {
    let outDir = 'dist';
    let env: Env = {};
    return {
        name: 'pages-headers',
        apply: 'build',
        configResolved(config) {
            outDir = resolve(config.root, config.build.outDir);
            env = config.env as Env;
        },
        generateBundle() {
            this.emitFile({ type: 'asset', fileName: 'assets/404.html', source: HASHED_NOT_FOUND });
        },
        closeBundle() {
            const file = resolve(outDir, '_headers');
            if (!existsSync(file)) return;
            writeFileSync(file, fillHeaders(readFileSync(file, 'utf8'), cspValues(env, defaultApiUrl)));
        },
    };
}
