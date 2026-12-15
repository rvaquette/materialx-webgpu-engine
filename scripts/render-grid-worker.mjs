import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { installationSettings } from './install-render-grid.mjs';

async function main() {
  const { values } = parseArgs({ options: { config: { type: 'string' }, check: { type: 'boolean' } } });
  if (!values.config) throw new Error('Specify --config worker.json.');
  const config = JSON.parse(await readFile(resolve(values.config), 'utf8'));
  const settings = installationSettings(config);
  if (typeof config.token !== 'string' || config.token.length < 32 || typeof config.chrome !== 'string') throw new Error('Invalid worker configuration.');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const child = spawn(process.execPath, [join(root, 'scripts', 'remote-render-server.mjs'),
    ...(config.gridWorker === false ? [] : ['--grid-worker']),
    ...(config.requireHardwareGpu ? ['--require-hardware-gpu'] : []),
    ...(config.timeout !== undefined ? ['--timeout', String(config.timeout)] : []),
    ...(config.maxPause !== undefined ? ['--max-pause', String(config.maxPause)] : []),
    ...(config.frameInterval !== undefined ? ['--frame-interval', String(config.frameInterval)] : []),
    ...(config.maxQueue !== undefined ? ['--max-queue', String(config.maxQueue)] : []),
    '--port', String(settings.port), '--origin', settings.origin, '--dist', settings.dist, '--gpu', settings.gpu,
    ...(settings.assetBaseUrl ? ['--asset-base-url', settings.assetBaseUrl] : []),
    ...(settings.assetCache ? ['--asset-cache', settings.assetCache] : []),
    ...(settings.adapterLuid ? ['--adapter-luid', settings.adapterLuid] : []),
    ...(settings.android ? ['--android'] : []), ...(settings.device ? ['--device', settings.device] : [])], {
    cwd: root, stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, MX_REMOTE_TOKEN: config.token, MX_CHROME: config.chrome,
      ...(config.serviceId ? { MX_REMOTE_SERVICE_ID: config.serviceId } : {}) },
  });
  const exited = new Promise((done, reject) => { child.once('error', reject); child.once('exit', (code, signal) => done({ code, signal })); });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    if (child.connected) child.send({ type: 'shutdown' });
  };
  const controller = new AbortController();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (values.check) {
      const ready = (async () => {
        let lastError;
        for (const deadline = Date.now() + 600_000; Date.now() < deadline; await sleep(1000, undefined, { signal: controller.signal })) {
          try {
            const response = await fetch(`http://127.0.0.1:${settings.port}/status`, {
              headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const status = await response.json();
            if (status.pid !== child.pid) throw new Error('Unexpected render process; port may already be occupied.');
            if (config.gridWorker !== false && (status.grid?.protocol !== 1 || !status.grid.gpu || !/^[a-f0-9]{64}$/.test(status.grid.buildHash))) {
              throw new Error('Grid capabilities missing.');
            }
            if (config.requireHardwareGpu && !status.gpu?.hardware) throw new Error('Hardware GPU validation missing.');
            console.log(`Renderer ready: ${JSON.stringify(status.gpu ?? status.grid?.gpu)}${status.grid ? `; build ${status.grid.buildHash}` : ''}`);
            return;
          } catch (error) { controller.signal.throwIfAborted(); lastError = error; }
        }
        throw new Error(`Worker did not become ready: ${lastError?.message}`);
      })();
      await Promise.race([ready, exited.then(result => { throw new Error(`Worker exited before readiness (${result.code ?? result.signal}).`); })]);
      stop();
      await exited;
    } else {
      const result = await exited;
      if (result.code !== 0) throw new Error(`Worker exited (${result.code ?? result.signal}).`);
    }
  } finally {
    controller.abort();
    stop();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

main().catch(error => { console.error(`[grid-worker] ${error.message}`); process.exitCode = 1; });
