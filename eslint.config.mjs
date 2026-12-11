// ESLint flat config: Vue 3 + TypeScript (type-aware). Formatting is Prettier's job:
// eslint-config-prettier switches off every stylistic rule.
import { defineConfig, globalIgnores } from 'eslint/config';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import vitest from '@vitest/eslint-plugin';
import vue from 'eslint-plugin-vue';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default defineConfig(
    globalIgnores(['**/dist/', '**/dev-dist/', '**/coverage/', 'android/', 'ios/', 'public/', 'src-tauri/']),
    js.configs.recommended,
    tseslint.configs.recommended,
    vue.configs['flat/recommended'],
    {
        files: ['**/*.vue'],
        languageOptions: { parserOptions: { parser: tseslint.parser } },
        // TypeScript (vue-tsc) already reports undefined names; core no-undef misreads type-only globals.
        rules: { 'no-undef': 'off' },
    },
    {
        files: ['**/*.{ts,mts,cts,vue}'],
        languageOptions: {
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
                extraFileExtensions: ['.vue'],
            },
        },
        rules: {
            '@typescript-eslint/no-floating-promises': 'error',
            '@typescript-eslint/no-misused-promises': 'error',
        },
    },
    {
        rules: {
            // A leading underscore marks an intentionally unused binding (`_req`, `_unused`).
            '@typescript-eslint/no-unused-vars': [
                'error',
                {
                    argsIgnorePattern: '^_',
                    varsIgnorePattern: '^_',
                    caughtErrorsIgnorePattern: '^_',
                    destructuredArrayIgnorePattern: '^_',
                },
            ],
        },
    },
    {
        languageOptions: { globals: globals.browser },
        rules: {
            // Ionic web components take named slots through the native `slot` attribute.
            'vue/no-deprecated-slot-attribute': 'off',
            // Routed pages (Login, Settings, ...) are never used as tags, so single words are safe.
            'vue/multi-word-component-names': 'off',
        },
    },
    {
        files: ['*.{js,mjs,cjs,ts,mts}', 'scripts/**', 'tools/**'],
        languageOptions: { globals: globals.node },
    },
    {
        files: ['**/*.cjs'],
        languageOptions: { sourceType: 'commonjs' },
        rules: { '@typescript-eslint/no-require-imports': 'off' },
    },
    {
        // Nothing focused, switched off or left as a placeholder reaches `build`: a known bug is pinned with
        // `it.fails`, not skipped (a conditional `skipIf` for a live, opt-in suite stays allowed).
        files: ['**/*.test.{ts,mjs}'],
        plugins: { vitest },
        rules: {
            'vitest/no-focused-tests': 'error',
            'vitest/no-disabled-tests': 'error',
            'vitest/warn-todo': 'error',
        },
    },
    {
        // `x as unknown as T` switches the type check off for one value. Tests may cast mocks freely.
        files: ['src/**/*.{ts,vue}'],
        ignores: ['src/**/*.test.ts', 'src/test/**'],
        rules: {
            'no-restricted-syntax': [
                'error',
                {
                    selector:
                        "TSAsExpression[expression.type='TSAsExpression'][expression.typeAnnotation.type='TSUnknownKeyword']",
                    message:
                        'A double cast through `unknown` hides a type mismatch: fix the types, or keep it with `// eslint-disable-next-line no-restricted-syntax -- <reason>`.',
                },
            ],
        },
    },
    prettier,
);
