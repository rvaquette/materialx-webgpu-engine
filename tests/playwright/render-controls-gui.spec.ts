import { chromium, expect, test } from '@playwright/test';
import type { ViewerUiActions, ViewerUiState } from '../../src/viewer-ui.ts';

test.beforeEach(async ({ page }) => {
  await page.route('**/__render_gui_test__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/__render_gui_test__');
  await page.evaluate(async () => {
    const module = await (new Function('return import("/src/ui/render-settings.ts")')() as Promise<typeof import('../../src/ui/render-settings.ts')>);
    const state: ViewerUiState = {
      entry: 'scene', scenes: [], resolution: 128, pathTracingDepth: 12, pathTracingFireflyClamp: 0, rasterQuality: 'interactive',
      backend: 'pathtracing', environmentEnabled: true, lightingSource: 'scene', denoise: false,
      exposure: 0, tonemap: 'acesFilmic', busy: false, busyMessage: '', error: '', shaderErrors: '', warnings: '',
      objectPath: '/Object', objects: [{ path: '/Object', material: 'M' }], materialPath: '',
      turntable: { lights: [{ path: '/Key', type: 'sphere' }], running: false, message: '' },
      animation: { timeline: { start: 0, end: 100, timeCodesPerSecond: 24 }, time: 0, playing: false,
        temporalHistory: 0, variantSets: [{ path: '/Object', set: 'model', variants: ['A', 'B'], selection: 'A' }] },
      status: {
        backend: 'pathtracing', pathTracer: 'ready', pathTracingPaused: true, pathTracingAdaptive: false,
        pathTracingDenoise: true, pathTracingView: 'beauty', denoiser: { state: 'ready' }, rasterQuality: 'interactive',
        environmentEnabled: true, samples: 80, drawCount: 1, passes: [], warnings: 0,
        pathTracingLimits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.05 },
        pathTracingProgress: { elapsedSeconds: 12.6, stopReason: 'time-budget' },
        pathTracingMetrics: { sweepsPerSecond: 4, budgetRemainingSeconds: 0 },
      },
    };
    const events: Array<{ name: string; value: unknown }> = [];
    const log = (name: string, value: unknown) => events.push({ name, value });
    const idle = () => {};
    const actions: ViewerUiActions = {
      scene: idle, resolution: idle, pathTracingDepth: idle, quality: idle, backend: idle, pause: idle,
      pathTracingFireflyClamp: value => { state.pathTracingFireflyClamp = value; log('fireflyClamp', value); },
      openFiles: idle, object: idle, material: idle, restartPathTracing: idle,
      environment: value => { state.environmentEnabled = value; log('environment', value); },
      lightingPreset: value => { state.lightingSource = value; state.environmentEnabled = true; log('lighting', value); },
      denoise: value => { state.denoise = value; log('denoise', value); },
      exposure: value => { state.exposure = value; log('exposure', value); },
      tonemap: value => { state.tonemap = value; log('tonemap', value); },
      adaptive: value => { state.status!.pathTracingAdaptive = value; log('adaptive', value); },
      limits: value => { state.status!.pathTracingLimits = value; log('limits', value); },
      compareDenoiser: value => { state.status!.denoiserComparison = value; log('compare', value); },
      pathTracingView: value => { state.status!.pathTracingView = value; log('view', value); },
      exportAov: () => log('exportPng', true), exportAovHdr: () => log('exportHdr', true),
      temporalHistory: value => { state.animation!.temporalHistory = value; log('temporal', value); },
      variant: (path, set, value) => log('variant', { path, set, value }),
      turntable: value => log('turntable', value), cancelTurntable: () => log('cancel', true),
    };
    const turntable = { target: 'object' as const, path: '', angle: 0, frames: 12, samples: 16 };
    const root = module.createRenderSettingsPanel();
    const popup = module.createRenderSettingsPanel(false, 'view-render');
    document.body.append(root, popup);
    const panels = [
      new module.RenderSettingsPanel(root, state, actions, idle, turntable),
      new module.RenderSettingsPanel(popup, state, actions, idle, turntable),
    ];
    const context = window as typeof window & { guiTest: { state: ViewerUiState; events: typeof events; sync: () => void } };
    context.guiTest = { state, events, sync: () => panels.forEach(panel => panel.update()) };
  });
});

test('lil-gui synchronizes lighting and display across both render panels', async ({ page }) => {
  const sync = () => page.evaluate(() => (window as typeof window & { guiTest: { sync: () => void } }).guiTest.sync());
  const selected = (id: string) => page.locator(`#${id} option:checked`);
  await expect(page.locator('#render-settings-panel .lil-gui.root')).toHaveCount(1);
  await expect(selected('render-lighting')).toHaveText('Envmap (scene)');
  await page.locator('#render-lighting').selectOption({ label: 'No environment' });
  await sync();
  await expect(selected('view-render-lighting')).toHaveText('No environment');
  await page.locator('#view-render-lighting').selectOption({ label: 'Procedural HDR studio' });
  await sync();
  await expect(selected('render-lighting')).toHaveText('Procedural HDR studio');
  await page.evaluate(() => {
    const context = (window as typeof window & { guiTest: { state: ViewerUiState; sync: () => void } }).guiTest;
    context.state.lightingSource = 'custom';
    context.sync();
  });
  await expect(selected('render-lighting')).toHaveText('Custom procedural environment');
  await page.locator('#render-lighting').selectOption({ label: 'No environment' });
  await sync();
  await page.locator('#render-lighting').selectOption({ label: 'Custom procedural environment' });
  await sync();
  await expect(selected('view-render-lighting')).toHaveText('Custom procedural environment');
  await page.locator('#render-denoise').check();
  await sync();
  await expect(page.locator('#view-render-denoise')).toBeChecked();
  await expect(page.locator('#render-firefly-clamp')).toHaveValue('0');
  await page.locator('#render-firefly-clamp').fill('12.5');
  await page.locator('#render-firefly-clamp').press('Tab');
  await sync();
  await expect(page.locator('#view-render-firefly-clamp')).toHaveValue('12.5');
  await page.locator('#view-render-firefly-clamp').fill('0');
  await page.locator('#view-render-firefly-clamp').press('Tab');
  await sync();
  await expect(page.locator('#render-firefly-clamp')).toHaveValue('0');
  await page.locator('#render-exposure').fill('1.25');
  await page.locator('#render-exposure').press('Tab');
  await sync();
  await expect(page.locator('#view-render-exposure')).toHaveValue('1.25');
  await page.locator('#render-tonemap').selectOption({ label: 'Reinhard' });
  await sync();
  await expect(selected('view-render-tonemap')).toHaveText('Reinhard');
  await page.evaluate(() => {
    const context = (window as typeof window & { guiTest: { state: ViewerUiState; sync: () => void } }).guiTest;
    context.state.backend = 'raster';
    context.sync();
  });
  await expect(page.locator('#render-firefly-clamp')).toBeHidden();
  await expect(page.locator('#render-backend option')).toHaveCount(2);
});

test('advanced lil-gui preserves AOV, limits, variants and turntable controls', async ({ page }) => {
  const sync = () => page.evaluate(() => (window as typeof window & { guiTest: { sync: () => void } }).guiTest.sync());
  const events = () => page.evaluate(() => (window as typeof window & { guiTest: { events: Array<{ name: string; value: unknown }> } }).guiTest.events);
  const root = page.locator('#render-settings-panel');
  await root.getByText('Advanced settings', { exact: true }).click();
  await expect(root.getByText('Active render time: 12.6 s', { exact: false })).toBeVisible();
  await expect(root.getByText('Undo', { exact: true })).toHaveCount(0);
  await expect(root.getByText('Materials', { exact: true })).toHaveCount(0);
  await page.locator('#render-compare').click();
  await sync();
  expect(await events()).toContainEqual({ name: 'compare', value: true });
  await page.locator('#render-aov').selectOption({ label: 'Normales (monde)' });
  await sync();
  await page.locator('#render-export-aov').click();
  await page.locator('#render-export-aov-hdr').click();
  await page.locator('#render-adaptive').check();
  await sync();
  await page.locator('#render-noise-target').fill('8');
  await page.locator('#render-noise-target').press('Tab');
  await sync();
  expect(await events()).toContainEqual({ name: 'view', value: 'normal' });
  expect(await events()).toContainEqual({ name: 'exportPng', value: true });
  expect(await events()).toContainEqual({ name: 'exportHdr', value: true });
  expect(await events()).toContainEqual({ name: 'adaptive', value: true });
  expect(await events()).toContainEqual({ name: 'limits', value: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.08 } });
  await page.evaluate(() => {
    const context = (window as typeof window & { guiTest: { state: ViewerUiState; sync: () => void } }).guiTest;
    context.state.status!.pathTracingView = 'custom:mask:material_mask:4';
    context.sync();
  });
  await expect(page.locator('#render-aov option:checked')).toHaveText('AOV : mask');
  await expect(page.locator('#render-aov').locator('..').locator('..')).toHaveAttribute('title', /Only one AOV/);
  await root.getByText('Animation', { exact: true }).click();
  await page.locator('#render-temporal-history').selectOption({ label: 'Path tracing: retain 16 spp of history' });
  await sync();
  expect(await events()).toContainEqual({ name: 'temporal', value: 16 });
  await root.getByLabel('Object : model').selectOption({ label: 'B' });
  expect(await events()).toContainEqual({ name: 'variant', value: { path: '/Object', set: 'model', value: 'B' } });
  await page.evaluate(() => {
    const context = (window as typeof window & { guiTest: { state: ViewerUiState; sync: () => void } }).guiTest;
    context.state.animation!.variantSets = [{ path: '/Object', set: 'model', variants: ['A', 'B'] }];
    context.sync();
  });
  await expect(root.getByLabel('Object : model').locator('option:checked')).toHaveText('No variant');
  await root.getByText('Turntable / capture', { exact: true }).click();
  await page.locator('#render-turntable-target').selectOption({ label: 'Light' });
  await sync();
  await page.locator('#render-capture-sequence').click();
  expect(await events()).toContainEqual({ name: 'turntable', value: { target: 'light', path: '/Key', angle: 0, frames: 12, samples: 16 } });
  await page.evaluate(() => {
    const context = (window as typeof window & { guiTest: { state: ViewerUiState; sync: () => void } }).guiTest;
    context.state.busy = true;
    context.state.turntable!.running = true;
    context.sync();
  });
  await expect(page.locator('#render-adaptive')).toBeDisabled();
  await expect(page.locator('#render-capture-sequence')).toBeDisabled();
  await page.locator('#render-cancel-capture').click();
  expect(await events()).toContainEqual({ name: 'cancel', value: true });
});

test('raster Stop freezes the interactive render and Restart resumes it', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#render-progress')).toHaveText('Interactive render: raster', { timeout: 120_000 });
    await expect(page.locator('#render-stop')).toBeEnabled();
    await expect(page.locator('#render-pause')).toBeDisabled();
    await page.locator('#render-stop').click();
    await expect(page.locator('#render-progress')).toHaveText('Interactive render: raster — stopped');
    await expect(page.locator('#render-stop')).toBeDisabled();
    await expect(page.locator('#render-restart')).toBeEnabled();
    await page.locator('#render-restart').click();
    await expect(page.locator('#render-progress')).toHaveText('Interactive render: raster');
    await expect(page.locator('#render-stop')).toBeEnabled();
    await expect(page.locator('#render-pause')).toBeDisabled();
  } finally {
    await browser.close();
  }
});
