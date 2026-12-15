import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashRenderBuild, validateGridRequest } from './render-grid-protocol.mjs';
import { installationSettings } from './install-render-grid.mjs';

test('grid request rejects oversized dimensions, overlapping u32/f32 seed limits and incompatible protocols', () => {
  const valid = { script: 'setup', width: 8, height: 8, samples: 4, sampleOffset: 0, protocol: 1, buildHash: 'a'.repeat(64) };
  assert.equal(validateGridRequest(valid).samples, 4);
  for (const change of [{ width: 2049 }, { width: 0 }, { sampleOffset: -1 }, { sampleOffset: 16777215 }, { protocol: 2 }, { samples: 1.5 }]) {
    assert.throws(() => validateGridRequest({ ...valid, ...change }));
  }
});

test('build fingerprint includes asset contents and paths, independent of directory location', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mx-grid-build-'));
  try {
    await writeFile(join(folder, 'scene.usda'), 'scene one');
    const first = await hashRenderBuild(folder);
    await writeFile(join(folder, 'scene.usda'), 'scene two');
    assert.notEqual(await hashRenderBuild(folder), first);
    assert.notEqual(await hashRenderBuild(folder, 'https://assets.blob.core.windows.net/pack/versions/one/'),
      await hashRenderBuild(folder, 'https://assets.blob.core.windows.net/pack/versions/two/'));
  } finally { await rm(folder, { recursive: true }); }
});

test('installer refuses insecure remote URLs, credentials and invalid ports', () => {
  const base = { url: 'https://render.example/', port: '8787', origin: 'https://rvaquette.github.io', dist: 'dist' };
  assert.equal(installationSettings(base).port, 8787);
  assert.equal(installationSettings({ ...base, 'asset-base-url': 'https://assets.blob.core.windows.net/pack/versions/one' }).assetBaseUrl,
    'https://assets.blob.core.windows.net/pack/versions/one/');
  assert.throws(() => installationSettings({ ...base, 'asset-base-url': 'http://localhost/private' }));
  assert.deepEqual([installationSettings({ ...base, android: true, device: 'R5CT12345' })].map(s => [s.android, s.device]), [[true, 'R5CT12345']]);
  for (const change of [{ url: 'http://remote.example/' }, { url: 'https://user:secret@remote.example/' }, { port: '70000' }, { origin: 'https://example/path' },
    { device: 'R5CT12345' }, { android: true, gpu: 'low-power' }, { android: true, device: 'bad serial' }]) {
    assert.throws(() => installationSettings({ ...base, ...change }));
  }
});
