import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Vite serves the whole workspace through /@fs/. Keep its default deny list
// (overriding server.fs.deny replaces it), plus private lab imports.
export const deny = [
  '.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
  '**/.local/**', '*.wasm', '*.wasm.gz',
];

export function localInkpath({ command, mode, isPreview }, optIn = process.env.INKPATH_LOCAL) {
  if (command !== 'serve' || isPreview || mode !== 'development' || optIn !== '1') return false;
  const endpoint = '/__inkpath';
  return {
    name: 'local-inkpath',
    apply: 'serve',
    config: () => ({ server: { host: '127.0.0.1' }, define: { 'import.meta.env.INKPATH_ENDPOINT': JSON.stringify(endpoint) } }),
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== endpoint) return next();
        const address = server.httpServer?.address();
        const host = '127.0.0.1:' + address?.port;
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        if (address?.address !== '127.0.0.1' || req.socket.remoteAddress !== '127.0.0.1' ||
            req.method !== 'POST' || req.headers.host !== host || req.headers.origin !== 'http://' + host ||
            req.headers['sec-fetch-site'] !== 'same-origin') {
          return res.writeHead(403).end();
        }
        try {
          const bytes = await readFile(join(import.meta.dirname, '../packages/inkpath/.local/inkpath.wasm.gz'));
          res.writeHead(200, { 'Content-Type': 'application/gzip' }).end(bytes);
        } catch {
          res.writeHead(404).end();
        }
      });
    },
  };
}
