import { describe, expect, it, vi } from 'vitest';
import { cssOutputCheck, prefixedOnlyBackdrops } from './cssOutput';

describe('prefixedOnlyBackdrops', () => {
    it('finds a rule that blurs through the -webkit- copy alone (what the minifier leaves of a bad source)', () => {
        expect(prefixedOnlyBackdrops('.header{color:red;-webkit-backdrop-filter:blur(10px)}')).toEqual(['.header']);
    });

    it('accepts a rule that keeps the standard property, with or without the prefixed copy', () => {
        expect(
            prefixedOnlyBackdrops(
                '.a{-webkit-backdrop-filter:blur(1px);backdrop-filter:blur(1px)}' +
                    '.b{backdrop-filter:saturate(1.4) blur(var(--b))}' +
                    '.c { -webkit-backdrop-filter: blur(2px);\n  backdrop-filter: blur(2px); }',
            ),
        ).toEqual([]);
    });

    it('looks inside at-rules and pseudo-elements, reporting the innermost selector', () => {
        const css =
            '@media (width>=768px){.dialog::backdrop{-webkit-backdrop-filter:blur(2px)}}' +
            '@supports (display:grid){.ok{backdrop-filter:none}}';
        expect(prefixedOnlyBackdrops(css)).toEqual(['.dialog::backdrop']);
    });

    it('ignores stylesheets without a backdrop blur', () => {
        expect(prefixedOnlyBackdrops('.a{filter:blur(2px)}.b{-webkit-filter:blur(1px)}')).toEqual([]);
        expect(prefixedOnlyBackdrops('')).toEqual([]);
    });
});

describe('the cssOutputCheck plugin', () => {
    type Hooks = {
        generateBundle: (this: { error: (message: string) => void }, output: unknown, bundle: object) => void;
    };
    const run = (bundle: object) => {
        const error = vi.fn();
        (cssOutputCheck() as unknown as Hooks).generateBundle.call({ error }, {}, bundle);
        return error;
    };

    it('fails the build, naming every broken rule, when a written stylesheet lost its standard backdrop-filter', () => {
        const error = run({
            'immutable/index-a1.css': {
                type: 'asset',
                fileName: 'immutable/index-a1.css',
                source: '.header{-webkit-backdrop-filter:blur(8px)}',
            },
            'immutable/Dialog-b2.css': {
                type: 'asset',
                fileName: 'immutable/Dialog-b2.css',
                source: new TextEncoder().encode('.overlay{-webkit-backdrop-filter:blur(2px)}'),
            },
        });
        expect(error).toHaveBeenCalledOnce();
        expect(error).toHaveBeenCalledWith(expect.stringContaining('immutable/index-a1.css: .header'));
        expect(error).toHaveBeenCalledWith(expect.stringContaining('immutable/Dialog-b2.css: .overlay'));
    });

    it('passes a bundle whose stylesheets keep the standard property, and looks only at stylesheets', () => {
        const error = run({
            'immutable/index-a1.css': {
                type: 'asset',
                fileName: 'immutable/index-a1.css',
                source: '.header{-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}',
            },
            'immutable/index-c3.js': {
                type: 'chunk',
                fileName: 'immutable/index-c3.js',
                code: 'const css=".x{-webkit-backdrop-filter:blur(1px)}"',
            },
            'notes.txt': { type: 'asset', fileName: 'notes.txt', source: '.x{-webkit-backdrop-filter:blur(1px)}' },
        });
        expect(error).not.toHaveBeenCalled();
    });

    it('is a build-time plugin that runs after Vite wrote the minified CSS', () => {
        const plugin = cssOutputCheck();
        expect(plugin.apply).toBe('build');
        expect(plugin.enforce).toBe('post');
    });
});
