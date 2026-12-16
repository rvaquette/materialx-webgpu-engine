import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { builtinModules } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { RENDER_SERVER_FILES, packageRenderServer, renderServerLock } from './package-render-server.mjs';

test('render server package is self-contained: dist, server scripts and Playwright only', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'mx-render-server-'));
  try {
    const dist = join(temp, 'dist');
    await mkdir(join(dist, 'assets'), { recursive: true });
    await writeFile(join(dist, 'index.html'), '<!doctype html>');
    await writeFile(join(dist, 'assets', 'app.js'), 'export {};');
    const out = await packageRenderServer({ dist, out: join(temp, 'package') });
    assert.equal(await readFile(join(out, 'dist', 'assets', 'app.js'), 'utf8'), 'export {};');
    const manifest = JSON.parse(await readFile(join(out, 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(manifest.dependencies), ['@playwright/test']);
    assert.equal(manifest.devDependencies, undefined);
    const lock = JSON.parse(await readFile(join(out, 'package-lock.json'), 'utf8'));
    assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
    for (const file of RENDER_SERVER_FILES.filter(file => /\.(mjs|ts)$/.test(file))) {
      const source = await readFile(join(out, file), 'utf8');
      for (const [, specifier] of source.matchAll(/(?:from\s+|import\()\s*'([^']+)'/g)) {
        if (specifier.startsWith('.')) {
          assert.ok(existsSync(resolve(dirname(join(out, file)), specifier)), `${file} imports missing ${specifier}`);
        } else {
          assert.ok(specifier === '@playwright/test' || specifier.startsWith('node:') || builtinModules.includes(specifier),
            `${file} imports ${specifier}, not installed in the render server package`);
        }
      }
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('render server lockfile keeps only the Playwright closure without dev flags', () => {
  const lock = { packages: {
    '': {},
    'node_modules/@playwright/test': { version: '1.0.0', dev: true, dependencies: { playwright: '1.0.0' } },
    'node_modules/playwright': { version: '1.0.0', dev: true, dependencies: { 'playwright-core': '1.0.0' }, optionalDependencies: { fsevents: '2.0.0' } },
    'node_modules/playwright-core': { version: '1.0.0', dev: true },
    'node_modules/fsevents': { version: '2.0.0', dev: true, optional: true },
    'node_modules/vite': { version: '8.0.0', dev: true },
  } };
  const result = renderServerLock(lock, 'server', '0.1.0');
  assert.deepEqual(Object.keys(result.packages).sort(), ['', 'node_modules/@playwright/test', 'node_modules/fsevents',
    'node_modules/playwright', 'node_modules/playwright-core']);
  assert.ok(Object.values(result.packages).every(entry => !('dev' in entry)));
  assert.equal(result.packages['node_modules/fsevents'].optional, true);
});
