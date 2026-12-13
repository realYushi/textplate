import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

// Keep Vite's defaults and the workspace's private assets off the dev server.
const deny = [
  '.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
  '**/.local/**', '*.wasm', '*.wasm.gz',
];

export default defineConfig({ server: { fs: { deny } }, plugins: [svelte()], worker: { format: 'es' } });
