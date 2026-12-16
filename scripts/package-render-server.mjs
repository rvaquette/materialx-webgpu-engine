// Builds the standalone render-server package: the built viewer (dist/) plus only the Node
// scripts and the Playwright dependency needed by remote rendering and render grid workers,
// without the application sources (docs/RENDER_GRID.md#paquet-serveur-sans-code-source).
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Files copied from the repository, relative to its root. */
export const RENDER_SERVER_FILES = [
  'scripts/remote-render-server.mjs',
  'scripts/remote-render-auth.mjs',
  'scripts/remote-render-assets.mjs',
  'scripts/render-grid-protocol.mjs',
  'scripts/render-gpu-probe.mjs',
  'scripts/install-render-grid.mjs',
  'scripts/render-grid-worker.mjs',
  'scripts/windows-render-service.mjs',
  'tests/playwright/android.ts',
  'examples/scripts/p40-windows-service.js',
];
const DEPENDENCY = '@playwright/test';

/** The root lockfile restricted to the Playwright dependency closure, so `npm ci` installs nothing else. */
export function renderServerLock(lock, name, version) {
  const entry = lock.packages[`node_modules/${DEPENDENCY}`];
  if (!entry) throw new Error(`${DEPENDENCY} is missing from package-lock.json.`);
  const packages = { '': { name, version, dependencies: { [DEPENDENCY]: entry.version }, engines: { node: '>=20' } } };
  const pending = [DEPENDENCY];
  while (pending.length) {
    const dependency = pending.pop();
    const key = `node_modules/${dependency}`;
    if (packages[key]) continue;
    const found = lock.packages[key];
    if (!found) throw new Error(`${key} is missing from package-lock.json.`);
    const { dev: _dev, devOptional: _devOptional, peer: _peer, ...copy } = found;
    packages[key] = copy;
    pending.push(...Object.keys({ ...found.dependencies, ...found.optionalDependencies }));
  }
  return { name, version, lockfileVersion: 3, requires: true, packages };
}

export async function packageRenderServer({ dist = join(root, 'dist'), out = join(root, 'render-server') } = {}) {
  dist = resolve(dist);
  out = resolve(out);
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`${dist}/index.html is missing: build the viewer first.`);
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const name = 'materialx-render-server';
  const packageLock = renderServerLock(lock, name, manifest.version);
  await rm(out, { recursive: true, force: true });
  for (const file of RENDER_SERVER_FILES) {
    await mkdir(dirname(join(out, file)), { recursive: true });
    await cp(join(root, file), join(out, file));
  }
  await cp(dist, join(out, 'dist'), { recursive: true });
  await writeFile(join(out, 'package.json'), `${JSON.stringify({
    name, version: manifest.version, private: true, type: 'module',
    description: 'MaterialX WebGPU remote render server and render grid worker (built viewer, no sources).',
    engines: manifest.engines,
    scripts: {
      'render:remote': 'node scripts/remote-render-server.mjs',
      'render:service': 'node scripts/windows-render-service.mjs',
      'grid:install': 'node scripts/install-render-grid.mjs',
    },
    dependencies: packageLock.packages[''].dependencies,
  }, null, 2)}\n`);
  await writeFile(join(out, 'package-lock.json'), `${JSON.stringify(packageLock, null, 2)}\n`);
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { dist: { type: 'string' }, out: { type: 'string' } } });
  packageRenderServer({ dist: values.dist, out: values.out })
    .then(out => console.log(`Render server package: ${out}`))
    .catch(error => { console.error(`[package-render-server] ${error.message}`); process.exitCode = 1; });
}
