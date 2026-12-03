import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { startStaticServer } from './remote-render-server.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const flags = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'];

async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  const port = server.address().port;
  await new Promise(done => server.close(done));
  return port;
}

async function startWorker(gpu, origin, adapterLuid) {
  const port = await freePort();
  const token = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [join(root, 'scripts', 'remote-render-server.mjs'), '--grid-worker',
    '--gpu', gpu, '--port', String(port), '--origin', origin, '--dist', join(root, 'dist'),
    ...(adapterLuid ? ['--adapter-luid', adapterLuid] : [])], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, MX_REMOTE_TOKEN: token },
  });
  child.stdout.on('data', data => process.stdout.write(`[${gpu}] ${data}`));
  child.stderr.on('data', data => process.stderr.write(`[${gpu}] ${data}`));
  const exited = new Promise((done, reject) => { child.once('error', reject); child.once('exit', done); });
  const controller = new AbortController();
  const stop = async () => {
    controller.abort();
    if (child.connected) child.send({ type: 'shutdown' });
    await exited;
  };
  const settings = { url: `http://localhost:${port}/`, token };
  const ready = (async () => {
    let lastError;
    for (const end = Date.now() + 600_000; Date.now() < end; await sleep(1000, undefined, { signal: controller.signal })) {
      try {
        const response = await fetch(`${settings.url}status`, { headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const status = await response.json();
        if (status.pid !== child.pid || !status.grid) throw new Error('Wrong process or missing grid capability.');
        return { settings, capability: status.grid, stop };
      } catch (error) { controller.signal.throwIfAborted(); lastError = error; }
    }
    throw new Error(`Worker ${gpu} did not start: ${lastError?.message}`);
  })();
  try {
    return await Promise.race([ready, exited.then(code => { throw new Error(`Worker ${gpu} exited (${code}).`); })]);
  } catch (error) {
    controller.abort();
    if (child.connected) child.send({ type: 'shutdown' });
    throw error;
  }
}

async function render(worker, script, size, samples, sampleOffset) {
  const started = performance.now();
  const response = await fetch(`${worker.settings.url}grid/jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${worker.settings.token}` },
    body: JSON.stringify({ protocol: 1, buildHash: worker.capability.buildHash, script, width: size, height: size, samples, sampleOffset }),
    signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok) throw new Error(`Worker HTTP ${response.status}: ${await response.text()}`);
  let contribution;
  let done;
  for (const block of (await response.text()).split('\n\n')) {
    const event = /^event: (.+)$/m.exec(block)?.[1];
    const data = /^data: (.+)$/m.exec(block)?.[1];
    if (event === 'contribution' && data) contribution = JSON.parse(data);
    if (event === 'done' && data) done = JSON.parse(data);
  }
  assert.equal(done?.ok, true, done?.message);
  assert.ok(contribution, 'Missing HDR contribution.');
  const bytes = Buffer.from(contribution.data, 'base64');
  assert.equal(bytes.byteLength, size * size * 16);
  const values = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.ok(values.every(Number.isFinite), 'Non-finite HDR pixels.');
  return { ...contribution, data: undefined, values, seconds: (performance.now() - started) / 1000 };
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string', default: 'docs/images/p39' },
    size: { type: 'string', default: '128' }, samples: { type: 'string', default: '8' },
    'high-adapter-luid': { type: 'string' }, 'low-adapter-luid': { type: 'string' } } });
  const size = Number(values.size);
  const samples = Number(values.samples);
  if (!Number.isSafeInteger(size) || size < 8 || size > 512 || !Number.isSafeInteger(samples) || samples < 2 || samples > 256) {
    throw new Error('Use --size 8–512 and --samples 2–256.');
  }
  const script = await readFile(join(root, 'examples', 'scripts', 'p39-grille-rendu.js'), 'utf8');
  const out = resolve(values.out);
  const app = await startStaticServer(join(root, 'dist'));
  const workers = [];
  let browser;
  let page;
  try {
    workers.push(await startWorker('high-performance', app.origin, values['high-adapter-luid']));
    workers.push(await startWorker('low-power', app.origin, values['low-adapter-luid']));
    assert.equal(workers[0].capability.buildHash, workers[1].capability.buildHash);
    console.log(`Adapters reported: ${JSON.stringify(workers.map(worker => worker.capability.gpu))}`);
    assert.notDeepEqual(workers[0].capability.gpu, workers[1].capability.gpu, 'Chrome selected the same GPU for both workers.');
    console.log(`Two adapters confirmed: ${JSON.stringify(workers.map(worker => worker.capability.gpu))}`);
    const firstSamples = Math.ceil(samples / 2);
    const started = performance.now();
    const contributions = await Promise.all([
      render(workers[0], script, size, firstSamples, 0),
      render(workers[1], script, size, samples - firstSamples, firstSamples),
    ]);
    const distributedSeconds = (performance.now() - started) / 1000;
    assert.equal(contributions[0].sceneHash, contributions[1].sceneHash, 'Prepared scenes diverged between adapters.');
    assert.deepEqual(contributions[0].gpu, workers[0].capability.gpu, 'The render did not use the high-performance adapter.');
    assert.deepEqual(contributions[1].gpu, workers[1].capability.gpu, 'The render did not use the low-power adapter.');
    const baseline = await render(workers[0], script, size, samples, 0);
    assert.equal(baseline.sceneHash, contributions[0].sceneHash);
    let squaredError = 0;
    let squaredReference = 0;
    let maxError = 0;
    for (let i = 0; i < baseline.values.length; i++) {
      if (i % 4 === 3) { assert.equal(baseline.values[i], 1); continue; }
      const assembled = (contributions[0].values[i] * firstSamples + contributions[1].values[i] * (samples - firstSamples)) / samples;
      const error = Math.abs(assembled - baseline.values[i]);
      squaredError += error ** 2;
      squaredReference += baseline.values[i] ** 2;
      maxError = Math.max(maxError, error);
    }
    const relativeRmse = Math.sqrt(squaredError / Math.max(squaredReference, 1e-20));
    assert.ok(relativeRmse < 0.02, `HDR relative RMSE ${relativeRmse} exceeds 2%.`);
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: flags,
      ...(process.env.MX_CHROME ? { executablePath: process.env.MX_CHROME, channel: undefined } : {}) });
    page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1400, height: 1000 } });
    page.setDefaultTimeout(600_000);
    await page.goto(app.origin);
    await page.locator('#open-script-editor').click();
    await page.getByTestId('script-examples').selectOption({ label: 'Priorité 39 : scène statique pour la grille de rendu.' });
    await page.getByTestId('script-remote').evaluate(element => { element.open = true; });
    await page.getByTestId('script-grid-mode').check();
    await page.getByTestId('script-grid-workers').fill(JSON.stringify(workers.map(worker => worker.settings)));
    await page.getByTestId('script-grid-size').fill(`${size}x${size}`);
    await page.getByTestId('script-grid-samples').fill(String(samples));
    await page.getByTestId('script-grid-batch').fill(String(firstSamples));
    const uiStarted = performance.now();
    const download = page.waitForEvent('download');
    await page.getByTestId('script-remote-run').click();
    await page.waitForFunction(() => {
      const text = document.querySelector('[data-testid="remote-progress"]')?.textContent ?? '';
      return (text.match(/running — lot/g) ?? []).length === 2;
    });
    const pauses = workers.map(worker => page.waitForResponse(response =>
      response.url().startsWith(worker.settings.url) && response.url().endsWith('/pause')));
    await page.getByTestId('remote-pause').click();
    for (const response of await Promise.all(pauses)) assert.equal(response.status(), 204);
    await page.waitForFunction(() => document.querySelector('[data-testid="remote-pause"]')?.getAttribute('title')?.includes('Reprendre'));
    const resumes = workers.map(worker => page.waitForResponse(response =>
      response.url().startsWith(worker.settings.url) && response.url().endsWith('/resume')));
    await page.getByTestId('remote-pause').click();
    for (const response of await Promise.all(resumes)) assert.equal(response.status(), 204);
    await (await download).saveAs(join(out, 'p39-grille-rendu.png'));
    const uiSeconds = (performance.now() - uiStarted) / 1000;
    await page.getByTestId('remote-progress').waitFor({ state: 'visible' });
    assert.match(await page.getByTestId('remote-progress').innerText(), /Grille terminée/);
    const image = await page.getByTestId('remote-frame').evaluate(async element => {
      await element.decode();
      return { width: element.naturalWidth, height: element.naturalHeight };
    });
    assert.deepEqual(image, { width: size, height: size });
    let newJobs = 0;
    page.on('request', request => { if (new URL(request.url()).pathname === '/grid/jobs') newJobs++; });
    await page.getByTestId('script-grid-resume').check();
    const resumedDownload = page.waitForEvent('download');
    await page.getByTestId('script-remote-run').click();
    await resumedDownload;
    assert.equal(newJobs, 0, 'Resume re-rendered completed batches.');

    await page.getByTestId('script-grid-resume').uncheck();
    await page.getByTestId('script-remote-run').click();
    await page.waitForFunction(() => {
      const text = document.querySelector('[data-testid="remote-progress"]')?.textContent ?? '';
      return (text.match(/running — lot/g) ?? []).length === 2;
    });
    let cancelledDownloads = 0;
    const countDownload = () => { cancelledDownloads++; };
    page.on('download', countDownload);
    await page.getByTestId('remote-stop').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="remote-progress"]')?.textContent?.startsWith('Rendu distant arrêté.'));
    assert.equal(cancelledDownloads, 0, 'Cancellation produced a final image.');
    page.off('download', countDownload);
    await page.getByTestId('script-grid-resume').check();
    let stopped = false;
    let stopPromise;
    page.on('request', request => {
      if (!stopped && request.url() === `${workers[1].settings.url}grid/jobs`) {
        stopped = true;
        stopPromise = workers[1].stop();
      }
    });
    const recoveredDownload = page.waitForEvent('download');
    await page.getByTestId('script-remote-run').click();
    await recoveredDownload;
    assert.ok(stopped, 'The low-power worker was not interrupted.');
    await stopPromise;
    assert.match(await page.getByTestId('remote-progress').innerText(), /Grille terminée/);
    assert.match(await page.locator('[data-testid="script-console"]').innerText(), /réattribué/);
    await mkdir(out, { recursive: true });
    const report = { size, samples, physicalMachines: 1, adapters: workers.map(worker => worker.capability.gpu),
      buildHash: workers[0].capability.buildHash, relativeRmse, maxError,
      distributedSeconds, singleGpuSeconds: baseline.seconds, gain: baseline.seconds / distributedSeconds,
      uiSeconds, resumeWithoutNewJobs: true, pauseResume: true, cancellation: true, interruptedWorkerRecovery: true };
    await writeFile(join(out, 'validation.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    if (page && !page.isClosed()) {
      console.error('Grid UI diagnostics:', await page.locator('[data-testid="remote-progress"], [data-testid="script-console"]').allTextContents());
    }
    throw error;
  } finally {
    await browser?.close();
    await Promise.all(workers.map(worker => worker.stop()));
    await app.close();
  }
}

main().catch(error => { console.error(`[grid-validation] ${error.stack ?? error.message}`); process.exitCode = 1; });
