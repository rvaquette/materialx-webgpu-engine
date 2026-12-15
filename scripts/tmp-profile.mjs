import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
const code = readFileSync(process.argv[2], 'utf8');
const server = await createServer({ root: process.cwd(), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const port = server.httpServer.address().port;
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
try {
  const page = await browser.newPage();
  await page.exposeFunction('__mxSaveFile', async () => {});
  page.on('console', m => { if (m.text().startsWith('[script]')) console.log(m.text()); });
  await page.goto(`http://127.0.0.1:${port}/?mxRunner=1`);
  await page.waitForFunction(() => typeof globalThis.__mxRunScript === 'function');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
  await cdp.send('Profiler.start');
  const result = await page.evaluate(c => globalThis.__mxRunScript(c), code);
  const { profile } = await cdp.send('Profiler.stop');
  console.log('ok', result.ok, result.message ?? '');
  const byId = new Map(profile.nodes.map(n => [n.id, n]));
  const counts = new Map();
  profile.samples.forEach((id, i) => counts.set(id, (counts.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
  const self = new Map();
  for (const [id, us] of counts) { const f = byId.get(id).callFrame; const key = `${f.functionName || '(anon)'} ${f.url.split('/').slice(-2).join('/').split('?')[0]}:${f.lineNumber + 1}`; self.set(key, (self.get(key) ?? 0) + us); }
  for (const [k, us] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log((us / 1e6).toFixed(1).padStart(7), 's ', k);
  const measures = await page.evaluate(() => performance.getEntriesByType('measure').map(m => [m.name, Math.round(m.duration)]));
  const agg = new Map(); for (const [n, d] of measures) agg.set(n, [(agg.get(n)?.[0] ?? 0) + d, (agg.get(n)?.[1] ?? 0) + 1]);
  for (const [n, [d, c]] of [...agg].sort((a, b) => b[1][0] - a[1][0]).slice(0, 20)) console.log('measure', (d / 1000).toFixed(1).padStart(7), 's x', c, n);
  const ratios = await page.evaluate(() => performance.getEntriesByType('measure').filter(m => m.name === 'pathtracing:dynamic-update' || m.name === 'pathtracing:bvh-rebuild').map(m => m.name.slice(12, 16) + ':' + (m.detail?.costRatio ?? 0).toFixed(2)));
  console.log('ratios', ratios.join(' '));
  writeFileSync(process.argv[3], JSON.stringify(profile));
} finally { await browser.close(); await server.close(); }
