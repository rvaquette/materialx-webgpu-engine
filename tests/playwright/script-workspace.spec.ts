import { chromium, expect, test } from '@playwright/test';

test('mobile : panneaux de script partagés et rendu distant accessibles', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toHaveAttribute('hidden', '', { timeout: 120_000 });
    const nav = page.locator('#mobile-nav');
    await nav.locator('[data-panel="script"]').tap();
    const editor = page.locator('#script-editor-panel');
    await expect(editor.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
    await expect(editor.getByTestId('script-close')).toHaveCount(0);
    await expect(editor.getByTestId('script-share')).toHaveCount(0);
    await editor.getByRole('button', { name: '+ Tools' }).tap();
    await expect(editor.getByRole('button', { name: '- Tools' })).toHaveAttribute('aria-expanded', 'true');
    await editor.getByRole('button', { name: '- Tools' }).tap();
    await editor.evaluate(element => {
      (element as HTMLElement & { script: string }).script = 'surface = new StandardSurface();\nsurface.specular_roughness = 0.5;\nlog("workspace");';
    });
    await expect(editor.getByTestId('script-status')).toContainText('Script valide');
    await nav.locator('[data-panel="script-graph"]').tap();
    const graphs = page.locator('#script-graph-panel');
    await expect(graphs).toBeVisible();
    await expect(page.getByRole('button', { name: 'Script graphs', exact: true })).toBeHidden();
    const graph = graphs.getByTestId('script-graph').locator('.mx-node-graph');
    await graph.getByLabel('Choisir un nœud du graphe').selectOption('surface');
    await graph.getByLabel('specular_roughness', { exact: true }).fill('0.2');
    await graph.getByLabel('specular_roughness', { exact: true }).press('Tab');
    await nav.locator('[data-panel="script"]').tap();
    await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('surface.specular_roughness = 0.2;');
    await nav.locator('[data-panel="script-results"]').tap();
    const results = page.locator('#script-results-panel');
    await results.getByRole('button', { name: 'Apply / run (Ctrl+Enter)' }).tap();
    await expect(results.locator('[data-shared-status]')).toContainText('Matériau appliqué.', { timeout: 120_000 });
    await expect(results.getByTestId('script-console')).toContainText('workspace');
    await nav.locator('[data-panel="script-remote"]').tap();
    const remote = page.locator('#script-remote-panel');
    await expect(remote.getByTestId('script-remote-url')).toBeVisible();
    await remote.getByTestId('script-grid-mode').check();
    await expect(remote.getByTestId('script-grid-workers')).toBeVisible();
    await remote.getByTestId('script-grid-workers').fill('invalid JSON');
    await remote.getByTestId('script-remote-run').tap();
    await expect(results.locator('[data-shared-status]')).toHaveClass(/error/);
    await nav.locator('[data-panel="script"]').tap();
    await expect(editor.getByTestId('script-status')).toHaveClass(/error/);
  } finally {
    await browser.close();
  }
});

test('bureau : panneaux ancrables rouvrables et script conservé', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await page.locator('#open-script-editor').click();
    const editor = page.locator('#script-editor-panel');
    await expect(editor.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Script graphs', exact: true }).click();
    await expect(page.locator('#script-graph-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Script results', exact: true }).click();
    await expect(page.locator('#script-results-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Remote render', exact: true }).click();
    await expect(page.locator('#script-remote-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Remote render', exact: true }).click();
    await expect(page.locator('#script-remote-panel')).toBeHidden();
    await page.getByRole('button', { name: 'Remote render', exact: true }).click();
    await expect(page.locator('#script-remote-panel')).toBeVisible();
    await expect(editor.getByTestId('script-status')).toContainText('Script valide');
  } finally {
    await browser.close();
  }
});
