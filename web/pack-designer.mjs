import { execFileSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { name, version, license, type, exports: entries, peerDependencies, files } =
  JSON.parse(readFileSync('package.json', 'utf8'));
const stage = mkdtempSync(join(tmpdir(), 'textplate-pack-'));
try {
  for (const file of globSync([...files, 'LICENSE'])) {
    cpSync(file, join(stage, file), { recursive: true });
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify({
    name, version, license, type, private: true, exports: entries, peerDependencies,
  }, null, 2));
  execFileSync('pnpm', ['--dir', 'web', 'exec', 'tsc', '--ignoreConfig', '--allowJs',
    '--declaration', '--emitDeclarationOnly', '--target', 'es2022', '--module', 'esnext',
    '--moduleResolution', 'bundler', '--skipLibCheck', '--outDir', join(stage, 'web'),
    'core.js', 'designer/viewport.js'], { stdio: 'inherit' });
  const output = join(process.cwd(), 'build');
  mkdirSync(output, { recursive: true });
  const archive = execFileSync('npm', ['pack', '--silent', '--pack-destination', output],
    { cwd: stage, encoding: 'utf8' }).trim();
  console.log(join(output, archive));

  if (process.argv.includes('--check')) {
    const cwd = join(stage, 'consumer');
    cpSync('examples/simple-designer', cwd, {
      recursive: true, filter: path => !/(^|[/\\])(node_modules|dist)$/.test(path),
    });
    cpSync('web/tsconfig.json', join(cwd, 'tsconfig.json'));
    const manifest = join(cwd, 'package.json');
    const app = JSON.parse(readFileSync(manifest, 'utf8'));
    cpSync(join(output, archive), join(cwd, archive));
    app.dependencies[name] = 'file:./' + archive;
    writeFileSync(manifest, JSON.stringify(app));
    for (const args of [['install', '--prefer-offline'], ['check'], ['build']]) {
      execFileSync('pnpm', args, { cwd, stdio: 'inherit' });
    }
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
