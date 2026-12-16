import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const dir = process.argv[2]; const times = process.argv.slice(3).map(Number);
const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu'] });
const page = await browser.newPage();
await page.goto(pathToFileURL(`${dir}/index.html`).href);
const src = readFileSync(`${dir}/hj.frag`, 'utf8');
for (const t of times) {
  const url = await page.evaluate(([s, t]) => window.renderAt(s, t, 640, 360), [src, t]);
  writeFileSync(`${dir}/ref-${t}.png`, Buffer.from(url.split(',')[1], 'base64'));
  console.log('ref', t);
}
await browser.close();
