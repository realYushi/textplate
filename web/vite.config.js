import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { deny, localInkpath } from './inkpath-dev.js';

export default defineConfig(env => ({
  server: { fs: { deny } },
  plugins: [
    svelte({ compilerOptions: { css: 'injected' } }),
    localInkpath(env),
  ],
}));
