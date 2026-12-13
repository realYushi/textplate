import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { deny } from '../../web/inkpath-dev.js';

export default defineConfig({ server: { fs: { deny } }, plugins: [svelte()], worker: { format: 'es' } });
