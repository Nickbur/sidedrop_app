import type { Plugin } from 'vite';

/**
 * A check on the CSS the build ships. `vite build` minifies CSS with lightningcss, which drops a standard
 * `backdrop-filter` when a hand-written `-webkit-backdrop-filter` follows it in the same rule. Chrome, Edge, Firefox
 * and Android's WebView read only the standard property, so the blur vanishes from the built app while the dev
 * server — which serves the CSS unminified — still shows it. Write the standard property alone: lightningcss adds the
 * `-webkit-` copy the build targets need (Safari before 18).
 *
 * Runs in vite.config.ts (Node) as well as under Vitest, so it imports nothing from the app.
 */

/** The rules of a stylesheet that blur a backdrop through `-webkit-backdrop-filter` alone, by their selector. */
export function prefixedOnlyBackdrops(css: string): string[] {
    // Both groups always match, if only an empty string: the tuple states what `noUncheckedIndexedAccess` can't see.
    return [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)]
        .map((match) => match.slice(1) as [selector: string, body: string])
        .filter(([, body]) => /-webkit-backdrop-filter\s*:/.test(body))
        .filter(([, body]) => !/(?:^|[;\s])backdrop-filter\s*:/.test(body))
        .map(([selector]) => selector.trim());
}

/** Vite plugin: fails `vite build` when a stylesheet it wrote lost its standard `backdrop-filter`. */
export function cssOutputCheck(): Plugin {
    return {
        name: 'css-output-check',
        apply: 'build',
        // After Vite's own CSS plugins have put the final, minified stylesheets into the bundle.
        enforce: 'post',
        generateBundle(_output, bundle) {
            const broken = Object.values(bundle).flatMap((file) => {
                if (file.type !== 'asset' || !file.fileName.endsWith('.css')) return [];
                const css = typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source);
                return prefixedOnlyBackdrops(css).map((rule) => `${file.fileName}: ${rule}`);
            });
            if (broken.length) {
                this.error(
                    'css-output-check: the minified CSS blurs a backdrop with `-webkit-backdrop-filter` only, which ' +
                        'Chrome, Edge, Firefox and Android ignore — write the standard `backdrop-filter` alone (the ' +
                        `minifier adds the prefix):\n${broken.join('\n')}`,
                );
            }
        },
    };
}
