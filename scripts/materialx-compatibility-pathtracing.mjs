import { createHash } from 'node:crypto';
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const limit = process.argv[2] === undefined ? undefined : Number(process.argv[2]);
if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('Expected a positive probe limit.');
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
});
server.middlewares.use((request, response, next) => {
  if (request.url !== '/__materialx_pathtracing_probe.html') return next();
  response.setHeader('content-type', 'text/html');
  response.end('<!doctype html><title>MaterialX path-tracing probe</title>');
});
let browser;
try {
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Vite did not provide a TCP port.');
  browser = await chromium.launch({
    ...(process.env.MX_CHROME ? { executablePath: process.env.MX_CHROME } : { channel: 'chrome' }),
    headless: true, args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${address.port}/__materialx_pathtracing_probe.html`);
  const sources = [
    ...(await readdir('src/compiler')).filter(file => file.endsWith('.ts')).map(file => `src/compiler/${file}`),
    ...(await readdir('src/gpu')).filter(file => file.endsWith('.ts')).map(file => `src/gpu/${file}`),
    ...(await readdir('src/render/pathtracing')).filter(file => file.endsWith('.ts')).map(file => `src/render/pathtracing/${file}`),
    'src/materialx/graph.ts', 'src/materialx/surface-graph.ts', 'scripts/materialx-compatibility-cpu.ts',
    'scripts/materialx-compatibility-pathtracing.mjs', 'tests/fixtures/materialx-compatibility-pathtracing.ts',
    'docs/generated/materialx-nodedefs.json',
  ].sort();
  const hashes = Object.fromEntries(await Promise.all(sources.map(async file =>
    [file, createHash('sha256').update(await readFile(file)).digest('hex')])));
  const file = 'docs/generated/materialx-pathtracing-probes.json';
  const browserVersion = await browser.version();
  let report;
  if (limit === undefined) {
    try {
      const previous = JSON.parse(await readFile(file, 'utf8'));
      if (previous.browser === browserVersion && JSON.stringify(previous.sources) === JSON.stringify(hashes)
          && !previous.complete) report = previous;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const results = report?.results ?? [];
  const batchSize = limit ?? 10;
  do {
    const probe = await page.evaluate(async ({ count, offset }) => {
      const load = new Function('path', 'return import(path)');
      return (await load('/tests/fixtures/materialx-compatibility-pathtracing.ts')).materialxPathTracingProbes(count, offset);
    }, { count: batchSize, offset: results.length });
    if (report && JSON.stringify(report.adapter) !== JSON.stringify(probe.adapter)) {
      throw new Error('The WebGPU adapter changed; the existing partial report was not modified.');
    }
    results.push(...probe.results);
    report = { browser: browserVersion, adapter: probe.adapter, sources: hashes,
      complete: probe.results.length < batchSize, results };
    if (limit === undefined) {
      await writeFile(`${file}.tmp`, `${JSON.stringify(report, null, 2)}\n`);
      await rename(`${file}.tmp`, file);
    }
    console.log(`Path-tracing probes: ${results.length}${report.complete ? ' (complete)' : ''}`);
    for (const result of probe.results.filter(result => result.status !== 'matched')) console.log(result);
    if (limit !== undefined) break;
  } while (!report.complete);
  for (const status of ['matched', 'different', 'error']) {
    console.log(`${status}: ${results.filter(result => result.status === status).length}`);
  }
} finally {
  await browser?.close();
  await server.close();
}
