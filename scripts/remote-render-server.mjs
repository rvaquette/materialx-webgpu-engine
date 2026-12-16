// Remote render server: runs material scripts (docs/SCRIPTING.md) sent by the web viewer in the
// built app (dist/) inside headless Chrome on this machine's GPU, and streams the rendering
// progress, intermediate frames, `log` messages and `save(...)` files back as server-sent events.
// It only listens on 127.0.0.1: expose it through a tunnel (docs/REMOTE_RENDER.md).
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { corsHeaders, createAuthenticator } from './remote-render-auth.mjs';
import { GRID_PROTOCOL, hashRenderBuild, validateGridRequest } from './render-grid-protocol.mjs';
import { createRemoteAssetCache, renderAssetBaseUrl, routeRenderRequest } from './remote-render-assets.mjs';
import { probeRenderGpu } from './render-gpu-probe.mjs';

// Also the root of the standalone render-server package (scripts/package-render-server.mjs).
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `Usage: npm run render:remote -- [--port 8787] [--origin https://rvaquette.github.io ...] [--dist dist]
  [--timeout 1800] [--max-pause 1800] [--frame-interval 1000] [--max-queue 4] [--gpu high-performance|low-power|default] [--headed] [--grid-worker]
  [--asset-base-url https://account.blob.core.windows.net/container/versions/version] [--asset-cache .cache/remote-assets]

--timeout counts rendering time only; a job paused longer than --max-pause seconds is cancelled.
--grid-worker enables HDR sample batches; --adapter-luid high,low selects a Windows DXGI adapter.
--require-hardware-gpu verifies real GPU compute/readback at startup and refuses software adapters.
--android [--device serial] renders in Chrome on a USB Android device (adb, MX_ADB) instead of this PC's GPU;
the server still runs here, serves dist/ to the device through adb reverse and routes its requests.
Azure scene assets use dist/scene-assets.json or --asset-base-url (MX_REMOTE_ASSET_BASE_URL).

Authentication (at least one; both are checked when set):
  MX_REMOTE_TOKEN            shared bearer token, 32+ characters, entered once in the viewer
  MX_REMOTE_ACCESS_TEAM      Cloudflare Access team domain, e.g. myteam.cloudflareaccess.com
  MX_REMOTE_ACCESS_AUD       Access application audience (AUD) tag
  MX_REMOTE_EMAILS           optional comma-separated e-mail allowlist for Access users
MX_REMOTE_ORIGINS (comma-separated) adds allowed web origins; MX_CHROME selects the browser and
MX_CHROME_ARGS (space-separated) adds Chrome flags, e.g. for Linux GPU VMs. See docs/REMOTE_RENDER.md.`;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.mtlx': 'application/xml', '.xml': 'application/xml',
  '.usda': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.hdr': 'application/octet-stream', '.exr': 'application/octet-stream',
};
const WEBGPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'];
const GPU_ARGS = {
  'high-performance': ['--force_high_performance_gpu', '--force-high-performance-gpu'],
  'low-power': ['--force_low_power_gpu'],
  default: [],
};
const MAX_SCRIPT_BYTES = 512 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

const log = message => console.log(`[remote-render] ${new Date().toISOString()} ${message}`);

/** Serves the built viewer to the local browser only, cross-origin isolated (binary USD). */
export async function startStaticServer(dist) {
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`${dist}/index.html is missing: run npm run build first.`);
  const server = createServer(async (request, response) => {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    response.setHeader('Cache-Control', 'no-cache');
    if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405).end(); return; }
    let path;
    try { path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
    catch { response.writeHead(400).end(); return; }
    const file = resolve(dist, `.${path.endsWith('/') ? `${path}index.html` : path}`);
    const rel = relative(dist, file);
    if (rel.startsWith('..') || isAbsolute(rel) || path.includes('\0')) { response.writeHead(403).end(); return; }
    try {
      const info = await stat(file);
      if (!info.isFile()) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': info.size });
      if (request.method === 'HEAD') { response.end(); return; }
      createReadStream(file).on('error', error => response.destroy(error)).pipe(response);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(done => server.close(done)) };
}

/** Event stream of one job; writes are dropped once the client is gone. */
function eventStream(response) {
  let open = true;
  const ping = setInterval(() => open && response.write(': ping\n\n'), 15_000);
  response.on('close', () => { open = false; clearInterval(ping); });
  return {
    get open() { return open; },
    send(event, data) { if (open) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
    end() { clearInterval(ping); if (open) response.end(); open = false; },
  };
}

async function readJson(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Script too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON body.'), { status: 400 }); }
}

/**
 * Runs one script in a fresh browser context restricted to the local static server. `job.control`
 * becomes available once the viewer runs: it pauses or resumes the script and its rendering.
 */
async function runJob({ browser, appOrigin, assets, script, grid, stream, signal, timeoutMs, maxPauseMs, frameIntervalMs, job }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', acceptDownloads: false });
  const abort = () => { void context.close().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  let outputBytes = 0;
  // The viewer reports errors while its page is torn down; they are not the script's.
  let forward = true;
  try {
    await context.route('**/*', route => routeRenderRequest(route, {
      appOrigin, assets, onError: error => {
        log(error.message);
        stream.send('log', { level: 'error', message: error.message });
      },
    }));
    await context.routeWebSocket(/.*/, socket => socket.close());
    await context.addInitScript(() => {
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {
        Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
      }
    });
    await context.exposeBinding('__mxSaveFile', async (_source, name, base64) => {
      const file = basename(String(name)).slice(0, 200) || 'output.bin';
      outputBytes += base64.length * 3 / 4;
      if (outputBytes > MAX_OUTPUT_BYTES) throw new Error('Remote output limit exceeded (256 MiB).');
      stream.send('file', { name: file, data: base64 });
    });
    const page = await context.newPage();
    page.on('console', message => {
      if (!forward) return;
      const text = message.text();
      if (text.startsWith('[script]')) stream.send('log', { message: text.slice(9) });
      else if (message.type() === 'error') stream.send('log', { level: 'error', message: text.slice(0, 2000) });
    });
    page.on('pageerror', error => forward && stream.send('log', { level: 'error', message: error.message.slice(0, 2000) }));
    stream.send('status', { stage: 'loading' });
    await page.goto(`${appOrigin}/`);
    await page.waitForFunction(() => typeof globalThis.__mxRunScript === 'function', undefined, { timeout: 120_000 });
    job.control = action => page.evaluate(name => globalThis.__mxControl?.(name), action);
    stream.send('status', { stage: 'running' });

    let finished = false;
    const frames = (async () => {
      let lastFrame = '';
      let lastProgress = '';
      while (!finished && stream.open) {
        await sleep(frameIntervalMs);
        if (finished) break;
        try {
          const progress = await page.evaluate(() => globalThis.__mxProgress?.());
          const json = JSON.stringify(progress ?? {});
          if (json !== lastProgress) { lastProgress = json; stream.send('progress', progress ?? {}); }
          const frame = grid ? undefined : await page.evaluate(captureView);
          if (frame && frame !== lastFrame) { lastFrame = frame; stream.send('frame', { image: frame }); }
        } catch { /* the page is busy loading or closing; try again at the next tick */ }
      }
    })();
    // Only active time counts against --timeout; a pause longer than --max-pause cancels the job.
    let timer;
    const timeout = new Promise((_, reject) => {
      let active = 0;
      let last = performance.now();
      timer = setInterval(() => {
        const now = performance.now();
        if (!job.paused) active += now - last;
        last = now;
        if (active > timeoutMs) reject(new Error(`Script timed out after ${timeoutMs / 1000} s of rendering.`));
        else if (job.paused && now - job.pausedSince > maxPauseMs) reject(new Error(`Paused for more than ${maxPauseMs / 1000} s: cancelled.`));
      }, 1000);
    });
    let result;
    try {
      result = await Promise.race([
        grid ? page.evaluate(request => globalThis.__mxRunGrid(request), grid)
          : page.evaluate(code => globalThis.__mxRunScript(code), script),
        timeout,
      ]);
    }
    finally {
      clearInterval(timer);
      job.control = undefined;
      finished = true;
      await frames;
    }
    if (grid) {
      const bytes = Buffer.from(result.data, 'base64');
      if (bytes.length !== grid.width * grid.height * 16 || bytes.length > MAX_OUTPUT_BYTES) throw new Error('Invalid grid contribution size.');
      stream.send('contribution', { ...result, width: grid.width, height: grid.height, samples: grid.samples, sampleOffset: grid.sampleOffset });
      return { ok: true };
    }
    const frame = await page.evaluate(captureView).catch(() => undefined);
    if (frame) stream.send('frame', { image: frame });
    stream.send('progress', await page.evaluate(() => globalThis.__mxProgress?.()).catch(() => ({})) ?? {});
    forward = false;
    return result;
  } finally {
    forward = false;
    signal.removeEventListener('abort', abort);
    await context.close().catch(() => {});
  }
}

/**
 * Android worker: the job runs in one Chrome tab of the USB device, driven over DevTools
 * (tests/playwright/android.ts). The tab reloads the built app for each job; the static server port
 * is reversed to the device. Unlike desktop jobs, network requests are not confined by routing.
 */
async function runAndroidJob({ android, appOrigin, script, grid, stream, signal, timeoutMs, maxPauseMs, frameIntervalMs, job }) {
  const { tab } = android;
  android.stream = stream;
  let outputBytes = 0;
  android.save = (name, base64) => {
    const file = basename(String(name)).slice(0, 200) || 'output.bin';
    outputBytes += base64.length * 3 / 4;
    if (outputBytes > MAX_OUTPUT_BYTES) throw new Error('Remote output limit exceeded (256 MiB).');
    stream.send('file', { name: file, data: base64 });
  };
  const abort = () => { void tab.navigate('about:blank').catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  let finished = false;
  try {
    stream.send('status', { stage: 'loading' });
    await tab.navigate(`${appOrigin}/?job=${Date.now()}`);
    for (const end = Date.now() + 120_000; ; await sleep(500)) {
      if (signal.aborted) throw new Error('Cancelled by the client.');
      if (await tab.evaluate("typeof globalThis.__mxRunScript === 'function'").catch(() => false)) break;
      if (Date.now() > end) throw new Error('The viewer did not start on the Android device (keep it unlocked).');
    }
    job.control = action => tab.evaluate(`globalThis.__mxControl?.(${JSON.stringify(action)})`);
    stream.send('status', { stage: 'running' });
    const progress = (async () => {
      let last = '';
      while (!finished && stream.open) {
        await sleep(frameIntervalMs);
        if (finished) break;
        try {
          const value = await tab.evaluate('globalThis.__mxProgress?.()');
          const json = JSON.stringify(value ?? {});
          if (json !== last) { last = json; stream.send('progress', value ?? {}); }
        } catch { /* busy or reloading: next tick */ }
      }
    })();
    let timer;
    const timeout = new Promise((_, reject) => {
      let active = 0;
      let last = performance.now();
      timer = setInterval(() => {
        const now = performance.now();
        if (!job.paused) active += now - last;
        last = now;
        if (active > timeoutMs) reject(new Error(`Script timed out after ${timeoutMs / 1000} s of rendering.`));
        else if (job.paused && now - job.pausedSince > maxPauseMs) reject(new Error(`Paused for more than ${maxPauseMs / 1000} s: cancelled.`));
      }, 1000);
    });
    let result;
    try {
      // CDP needs its own deadline: the job timeout counts active time only, so allow pauses on top.
      const deadline = timeoutMs + maxPauseMs + 60_000;
      result = await Promise.race([
        grid ? tab.evaluate(`globalThis.__mxRunGrid(${JSON.stringify(grid)})`, deadline)
          : tab.evaluate(`globalThis.__mxRunScript(${JSON.stringify(script)})`, deadline),
        timeout,
      ]);
    } finally {
      clearInterval(timer);
      job.control = undefined;
      finished = true;
      await progress;
    }
    if (grid) {
      const bytes = Buffer.from(result.data, 'base64');
      if (bytes.length !== grid.width * grid.height * 16 || bytes.length > MAX_OUTPUT_BYTES) throw new Error('Invalid grid contribution size.');
      stream.send('contribution', { ...result, width: grid.width, height: grid.height, samples: grid.samples, sampleOffset: grid.sampleOffset });
      return { ok: true };
    }
    stream.send('progress', await tab.evaluate('globalThis.__mxProgress?.()').catch(() => ({})) ?? {});
    return result;
  } finally {
    finished = true;
    signal.removeEventListener('abort', abort);
    android.stream = undefined;
    android.save = undefined;
  }
}

/** Opens the Android device's worker tab and wires its console and file bindings to the current job. */
async function openAndroidWorker(appOrigin, serial) {
  if (serial) process.env.MX_ANDROID_SERIAL = serial;
  const { androidDevice, openAndroidTab } = await import('../tests/playwright/android.ts');
  const device = await androidDevice();
  if (!device) throw new Error('No single authorized Android device (adb devices; MX_ADB, --device serial).');
  const port = Number(new URL(appOrigin).port);
  const tab = await openAndroidTab(device, `http://localhost:${port}/?worker=${Date.now()}`, port);
  const android = { device, tab, origin: `http://localhost:${port}`, stream: undefined, save: undefined };
  tab.onConsole((type, text) => {
    if (!android.stream) return;
    if (text.startsWith('[script]')) android.stream.send('log', { message: text.slice(9) });
    else if (type === 'error') android.stream.send('log', { level: 'error', message: text.slice(0, 2000) });
  });
  await tab.bind('__mxSaveFileBinding', payload => {
    try {
      const { name, data } = JSON.parse(payload);
      android.save?.(name, data);
    } catch (error) { android.stream?.send('log', { level: 'error', message: error.message }); }
  });
  await tab.addInitScript([
    "for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {",
    '  Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });',
    '}',
    'globalThis.__mxSaveFile = async (name, data) => { globalThis.__mxSaveFileBinding(JSON.stringify({ name, data })); };',
  ].join('\n'));
  log(`Android worker: ${device.label}`);
  return android;
}

/** probeRenderGpu's page interface over the Android tab (functions are sent as source). */
const androidProbePage = tab => ({
  evaluate: (fn, argument) => tab.evaluate(`(${fn.toString()})(${JSON.stringify(argument)})`, 60_000),
});

/** The viewer canvas as a WebP data URL (runs in the page). */
async function captureView() {
  const canvas = document.getElementById('view');
  if (!(canvas instanceof HTMLCanvasElement) || !canvas.width) return undefined;
  const blob = await new Promise(done => canvas.toBlob(done, 'image/webp', 0.92));
  if (!blob) return undefined;
  return new Promise((done, reject) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function main() {
  const { values } = parseArgs({ options: {
    port: { type: 'string', default: '8787' }, origin: { type: 'string', multiple: true, default: [] },
    dist: { type: 'string', default: 'dist' }, timeout: { type: 'string', default: '1800' }, 'max-pause': { type: 'string', default: '1800' },
    'frame-interval': { type: 'string', default: '1000' }, 'max-queue': { type: 'string', default: '4' },
    gpu: { type: 'string', default: 'high-performance' }, headed: { type: 'boolean' }, 'grid-worker': { type: 'boolean' },
    'adapter-luid': { type: 'string' },
    'asset-base-url': { type: 'string' }, 'asset-cache': { type: 'string', default: '.cache/remote-assets' },
    'require-hardware-gpu': { type: 'boolean' }, android: { type: 'boolean' }, device: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(HELP); return; }
  const integer = (name, min) => {
    const value = Number(values[name]);
    if (!Number.isSafeInteger(value) || value < min) throw new Error(`--${name} must be an integer >= ${min}.`);
    return value;
  };
  const port = integer('port', 1);
  const timeoutMs = integer('timeout', 1) * 1000;
  const maxPauseMs = integer('max-pause', 1) * 1000;
  const frameIntervalMs = Math.max(250, integer('frame-interval', 1));
  const maxQueue = integer('max-queue', 0);
  const gpuArgs = GPU_ARGS[values.gpu];
  if (!gpuArgs) throw new Error('--gpu must be high-performance, low-power or default.');
  if (values.android && (values.headed || values['adapter-luid'] || values.gpu === 'low-power')) {
    throw new Error('--android drives the device GPU: --headed, --adapter-luid and --gpu low-power do not apply.');
  }
  if (values.device && !values.android) throw new Error('--device requires --android.');
  if (values['adapter-luid']) {
    if (process.platform !== 'win32' || !/^-?\d+,\d+$/.test(values['adapter-luid'])) throw new Error('--adapter-luid requires a Windows DXGI high,low identifier.');
  }
  const origins = [...new Set([
    ...values.origin, ...(process.env.MX_REMOTE_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean),
  ])];
  if (!origins.length) origins.push('https://rvaquette.github.io');
  const env = process.env;
  const authenticate = createAuthenticator({
    token: env.MX_REMOTE_TOKEN || undefined,
    access: env.MX_REMOTE_ACCESS_TEAM || env.MX_REMOTE_ACCESS_AUD ? {
      team: env.MX_REMOTE_ACCESS_TEAM ?? '', audience: env.MX_REMOTE_ACCESS_AUD ?? '',
      emails: (env.MX_REMOTE_EMAILS ?? '').split(',').map(email => email.trim()).filter(Boolean),
    } : undefined,
  });
  if ((env.MX_REMOTE_ACCESS_TEAM && !env.MX_REMOTE_ACCESS_AUD) || (!env.MX_REMOTE_ACCESS_TEAM && env.MX_REMOTE_ACCESS_AUD)) {
    throw new Error('Set both MX_REMOTE_ACCESS_TEAM and MX_REMOTE_ACCESS_AUD.');
  }

  const assetBaseUrl = await renderAssetBaseUrl(resolve(root, values.dist), values['asset-base-url'] ?? env.MX_REMOTE_ASSET_BASE_URL);
  const assetCacheDirectory = resolve(root, values['asset-cache']);
  const cacheInDist = relative(resolve(root, values.dist), assetCacheDirectory);
  if (assetBaseUrl && (cacheInDist === '' || !cacheInDist.startsWith('..') && !isAbsolute(cacheInDist))) {
    throw new Error('--asset-cache must be outside dist so grid build hashes remain stable.');
  }
  const assets = assetBaseUrl ? createRemoteAssetCache({
    baseUrl: assetBaseUrl, directory: assetCacheDirectory,
  }) : undefined;
  if (assets) log(`Azure scene pack ${assetBaseUrl}; cache ${resolve(root, values['asset-cache'])}`);
  const app = await startStaticServer(resolve(root, values.dist));
  const launch = () => chromium.launch({
    headless: !values.headed, args: [...WEBGPU_ARGS, ...gpuArgs,
      ...(values['grid-worker'] && values.gpu === 'low-power' ? ['--use-webgpu-power-preference=force-low-power'] : []),
      ...(values['adapter-luid'] ? [`--use-adapter-luid=${values['adapter-luid']}`] : []),
      ...(env.MX_CHROME_ARGS ?? '').split(/\s+/).filter(Boolean)],
    ...(env.MX_CHROME ? { executablePath: env.MX_CHROME } : { channel: 'chrome' }),
  });
  let android;
  let browser;
  try {
    if (values.android) {
      android = await openAndroidWorker(app.origin, values.device);
      await android.tab.route(route => routeRenderRequest(route, {
        appOrigin: android.origin, assets, onError: error => log(error.message),
      }));
    } else browser = await launch();
  } catch (error) {
    await app.close();
    throw error;
  }
  const closeBrowser = async () => {
    await browser?.close().catch(() => {});
    await android?.tab.close().catch(() => {});
  };
  let gridCapability;
  let verifiedGpu;
  if (values['grid-worker'] || values['require-hardware-gpu']) {
    try {
      log('checking GPU and hashing the render build for grid compatibility');
      let gpu;
      if (android) {
        await android.tab.navigate(`${android.origin}/?probe=${Date.now()}`);
        gpu = await probeRenderGpu(androidProbePage(android.tab), 'high-performance', !!values['require-hardware-gpu']);
      } else {
        const probe = await browser.newPage();
        await probe.route('**/*', route => routeRenderRequest(route, { appOrigin: app.origin, assets, onError: error => log(error.message) }));
        try {
          await probe.goto(app.origin);
          gpu = await probeRenderGpu(probe, values.gpu === 'low-power' ? 'low-power' : 'high-performance', !!values['require-hardware-gpu']);
        } finally { await probe.close(); }
      }
      verifiedGpu = gpu;
      if (values['grid-worker']) {
        gridCapability = { protocol: GRID_PROTOCOL, buildHash: await hashRenderBuild(resolve(root, values.dist), assetBaseUrl), gpu, maxDimension: 2048 };
      }
    } catch (error) {
      await closeBrowser();
      await app.close();
      throw error;
    }
  }
  let running;
  let queued = 0;
  let tail = Promise.resolve();
  /** Submitted jobs (queued or running) by id. */
  const jobs = new Map();

  const server = createServer(async (request, response) => {
    const cors = corsHeaders(request.headers.origin, origins);
    if (cors) for (const [name, value] of Object.entries(cors)) response.setHeader(name, value);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const path = new URL(request.url, 'http://localhost').pathname;
    // A browser request from any other site is refused before authentication.
    if (request.headers.origin && !cors) { response.writeHead(403).end('Origin not allowed.'); return; }
    if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
    if (request.method === 'GET' && path === '/') {
      // Landing page: opening it once logs the browser in to Cloudflare Access.
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('MaterialX remote render server.\n');
      return;
    }
    let user;
    try { user = await authenticate(request.headers); }
    catch (error) {
      log(`refused ${request.method} ${path} from ${request.headers['cf-connecting-ip'] ?? request.socket.remoteAddress}: ${error.message}`);
      response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    if (request.method === 'GET' && path === '/status') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ busy: Boolean(running), queued, maxQueue, pid: process.pid,
          ...(verifiedGpu ? { gpu: verifiedGpu } : {}), ...(env.MX_REMOTE_SERVICE_ID ? { service: env.MX_REMOTE_SERVICE_ID } : {}),
          ...(gridCapability ? { grid: gridCapability } : {}) }));
      return;
    }
    const control = /^\/jobs\/([0-9a-f-]{36})\/(pause|resume|cancel)$/.exec(path);
    if (request.method === 'POST' && control) {
      // Like POST /jobs, application/json forces a CORS preflight for browser callers.
      if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) { response.writeHead(415).end(); return; }
      const job = jobs.get(control[1]);
      // Only the user who submitted a job controls it.
      if (!job || job.user !== user.email) { response.writeHead(404).end('Unknown job.'); return; }
      const action = control[2];
      try {
        if (action === 'cancel') job.cancel();
        else {
          if (!job.control) { response.writeHead(409).end('The job is not running yet.'); return; }
          const held = await job.control(action);
          if (held !== job.paused) {
            job.paused = held;
            job.pausedSince = performance.now();
            job.stream.send('status', { stage: held ? 'paused' : 'running' });
            log(`job ${control[1]} by ${user.email}: ${held ? 'paused' : 'resumed'}`);
          }
        }
        response.writeHead(204).end();
      } catch (error) {
        response.writeHead(409).end(error.message);
      }
      return;
    }
    const isGrid = path === '/grid/jobs';
    if (request.method !== 'POST' || (path !== '/jobs' && !isGrid)) { response.writeHead(404).end(); return; }
    if (isGrid && !gridCapability) { response.writeHead(409).end('Grid mode is not enabled (--grid-worker).'); return; }
    // application/json forces a CORS preflight: plain forms from other sites cannot post jobs.
    if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) { response.writeHead(415).end(); return; }
    let body;
    try { body = await readJson(request, MAX_SCRIPT_BYTES); }
    catch (error) { response.writeHead(error.status ?? 400).end(error.message); return; }
    if (typeof body?.script !== 'string' || !body.script.trim()) { response.writeHead(400).end('Expected { "script": "..." }.'); return; }
    let grid;
    if (isGrid) {
      try {
        grid = validateGridRequest(body);
        if (body.buildHash !== gridCapability.buildHash) throw new Error('Render build mismatch: install the same dist on all workers.');
      } catch (error) { response.writeHead(400).end(error.message); return; }
    }
    if (queued + (running ? 1 : 0) > maxQueue) { response.writeHead(429, { 'Retry-After': '30' }).end('Render queue full.'); return; }

    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    response.flushHeaders();
    const stream = eventStream(response);
    const controller = new AbortController();
    response.on('close', () => controller.abort());
    const id = randomUUID();
    const entry = { user: user.email, stream, paused: false, pausedSince: 0, control: undefined, cancel: () => controller.abort() };
    jobs.set(id, entry);
    stream.send('job', { id });
    const position = queued + (running ? 1 : 0);
    queued++;
    if (position) stream.send('status', { stage: 'queued', position });
    const job = tail.then(async () => {
      queued--;
      if (controller.signal.aborted) { jobs.delete(id); return; }
      const started = performance.now();
      running = { user: user.email };
      log(`job ${id} by ${user.email}: ${body.script.length} bytes`);
      try {
        const options = { script: body.script, grid, stream, signal: controller.signal, timeoutMs, maxPauseMs, frameIntervalMs, job: entry };
        let result;
        if (android) result = await runAndroidJob({ ...options, android, appOrigin: android.origin });
        else {
          if (!browser.isConnected()) browser = await launch();
          result = await runJob({ ...options, browser, appOrigin: app.origin, assets });
        }
        stream.send('done', result);
        log(`job ${id} by ${user.email}: ${result.ok ? 'ok' : `failed (${result.message})`} in ${((performance.now() - started) / 1000).toFixed(1)} s`);
      } catch (error) {
        const message = controller.signal.aborted ? 'Cancelled by the client.' : error.message;
        stream.send('done', { ok: false, message });
        log(`job ${id} by ${user.email}: ${message}`);
      } finally {
        running = undefined;
        jobs.delete(id);
        stream.end();
      }
    });
    tail = job.catch(() => {});
  });
  try { await new Promise((done, reject) => server.once('error', reject).listen(port, '127.0.0.1', done)); }
  catch (error) {
    await closeBrowser();
    await app.close();
    throw error;
  }
  log(`listening on http://127.0.0.1:${port} for ${origins.join(', ')}; app ${app.origin}; GPU ${android ? android.device.label : values.gpu}`);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('stopping');
    server.close();
    server.closeAllConnections();
    await closeBrowser();
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.on('message', message => { if (message?.type === 'shutdown') void shutdown(); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`[remote-render] ${error.message}`); process.exitCode = 1; });
}
