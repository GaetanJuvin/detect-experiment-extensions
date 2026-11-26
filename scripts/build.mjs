import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outdir = path.join(root, 'dist');
await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await cp(path.join(root, 'public'), outdir, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: { popup: 'src/popup.tsx', background: 'src/background.ts' },
  outdir, bundle: true, format: 'esm', target: 'chrome120',
  jsx: 'automatic', minify: true, sourcemap: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'external',
});
const manifest = JSON.parse(await readFile(path.join(outdir, 'manifest.json'), 'utf8'));
const required = ['activeTab', 'scripting', 'storage'].sort();
if (JSON.stringify([...manifest.permissions].sort()) !== JSON.stringify(required) || manifest.host_permissions || manifest.content_scripts) {
  throw new Error('Manifest permissions differ from the declared click-to-scan scope.');
}
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
await writeFile(path.join(outdir, 'BUILD.json'), JSON.stringify({ version: manifest.version, schemaVersion: 1, dependencies: packageJson.dependencies, build: 'Local bundled code. No network runtime dependency.' }, null, 2) + '\n');
console.log('Built Experiment Inspector into dist/. Load this folder as an unpacked Chrome extension.');
