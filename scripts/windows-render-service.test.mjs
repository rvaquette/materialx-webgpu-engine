import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { assertServiceHealth, serviceWorkerConfig, serviceXml } from './windows-render-service.mjs';

const paths = {
  name: 'MaterialXRender8787', home: 'C:\\ProgramData\\MaterialXRender\\MaterialXRender8787',
  node: 'C:\\ProgramData\\MaterialXRender\\MaterialXRender8787\\node.exe',
  runner: 'D:\\Render & Lookdev\\scripts\\render-grid-worker.mjs',
  config: 'C:\\ProgramData\\MaterialXRender\\MaterialXRender8787\\worker.json',
};

test('service XML quotes executable arguments and uses restricted, recoverable, non-interactive service settings without secrets', () => {
  const xml = serviceXml(paths);
  assert.match(xml, /Render &amp; Lookdev/);
  assert.match(xml, /&quot;.*render-grid-worker\.mjs&quot; --config &quot;/);
  assert.match(xml, /<domain>NT AUTHORITY<\/domain><user>LocalService<\/user>/);
  assert.match(xml, /<startmode>Automatic<\/startmode>/);
  assert.match(xml, /<stopparentprocessfirst>true<\/stopparentprocessfirst>/);
  assert.match(xml, /<onfailure action="restart"/);
  assert.doesNotMatch(xml, /LocalSystem|<interactive|action="reboot"|token|password/);
  for (const change of [{ name: '../OtherService' }, { config: 'C:\\%USERNAME%\\worker.json' }, { runner: 'bad"path' }]) {
    assert.throws(() => serviceXml({ ...paths, ...change }));
  }
});

test('service config preserves GPU and Azure settings while forcing hardware validation and a private writable cache', () => {
  const original = {
    url: 'https://render.example/', port: 8787, origin: 'https://rvaquette.github.io', dist: 'dist',
    token: 'test-token-'.repeat(4), chrome: 'C:\\Browser\\chrome.exe', gpu: 'low-power',
    assetBaseUrl: 'https://assets.blob.core.windows.net/pack/versions/one/',
    assetCache: 'old-cache', timeout: 900, maxPause: 60, maxQueue: 2, frameInterval: 1000,
  };
  const grid = serviceWorkerConfig(original, { ...paths, mode: 'grid' });
  assert.equal(grid.gpu, 'low-power');
  assert.equal(grid.requireHardwareGpu, true);
  assert.equal(grid.gridWorker, true);
  assert.equal(grid.assetBaseUrl, original.assetBaseUrl);
  assert.equal(grid.assetCache, join(paths.home, 'cache'));
  assert.equal(grid.token, original.token);
  assert.equal(grid.timeout, 900);
  assert.equal(grid.maxPause, 60);
  assert.equal(grid.maxQueue, 2);
  assert.equal(grid.frameInterval, 1000);
  assert.equal(grid.chrome, join(paths.home, 'browser', 'chrome.exe'));
  assert.equal(serviceWorkerConfig(original, { ...paths, mode: 'remote' }).gridWorker, false);
  assert.throws(() => serviceWorkerConfig({ ...original, token: '' }, { ...paths, mode: 'grid' }));
  assert.throws(() => serviceWorkerConfig({ ...original, chrome: 'chrome.exe' }, { ...paths, mode: 'grid' }));
  assert.throws(() => serviceWorkerConfig(original, { ...paths, mode: 'wrong' }));
  assert.throws(() => serviceWorkerConfig({ ...original, maxQueue: -1 }, { ...paths, mode: 'grid' }));
});

test('health verification rejects interactive sessions, software rendering, wrong identities and wrong process IDs', () => {
  const valid = {
    name: paths.name, service: { State: 'Running', StartName: 'NT AUTHORITY\\LocalService' },
    health: { service: paths.name, pid: 123, gpu: { hardware: true } },
    processInfo: { ProcessId: 123, ParentProcessId: 100, SessionId: 0 },
  };
  assert.doesNotThrow(() => assertServiceHealth(valid));
  for (const change of [
    { service: { ...valid.service, State: 'Stopped' } },
    { service: { ...valid.service, StartName: 'LocalSystem' } },
    { health: { ...valid.health, gpu: { hardware: false } } },
    { health: { ...valid.health, service: 'OtherService' } },
    { processInfo: { ...valid.processInfo, SessionId: 1 } },
    { processInfo: { ...valid.processInfo, ProcessId: 124 } },
    { processInfo: null },
  ]) assert.throws(() => assertServiceHealth({ ...valid, ...change }));
});
