import { chromium, expect, test } from '@playwright/test';

test('graphe de scène : les entrées de blend sont réunies et restent éditables', async ({ baseURL }) => {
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
    await page.locator('#mobile-nav [data-panel="script"]').tap();
    const panel = page.locator('#script-editor-panel');
    await expect(panel.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
    const source = `noise = new Fractal3d("float");
noise.octaves = 4;
blend = new Mix("color3");
blend.fg = [0.8, 0.35, 0.1];
blend.bg = [0.1, 0.15, 0.4];
blend.mix = noise.out;
surface = new StandardSurface();
surface.base_color = blend.out;`;
    await panel.evaluate((element, code) => { (element as HTMLElement & { script: string }).script = code; }, source);
    await panel.locator('[data-mobile-view="graph"]').tap();
    await panel.getByTestId('script-tab-scene-graph').tap();
    await panel.getByTestId('script-to-scene-graph').tap();
    const scene = panel.getByTestId('scene-graph').locator('.mx-node-graph');
    const chooser = scene.getByLabel('Choisir un nœud du graphe');
    await chooser.selectOption('blend');
    const labels = await chooser.locator('option').allTextContents();
    expect(labels.filter(label => label.startsWith('blend :'))).toHaveLength(1);
    expect(labels.some(label => /^blend\.(fg|bg|mix)/.test(label))).toBe(false);
    await expect(scene.getByLabel('fg 1', { exact: true })).toHaveValue('0.8');
    await expect(scene.getByLabel('bg 1', { exact: true })).toHaveValue('0.1');
    await expect(scene.getByText('Connecté à noise.out')).toBeVisible();
    await scene.getByLabel('fg 1', { exact: true }).fill('0.6');
    await scene.getByLabel('fg 1', { exact: true }).press('Tab');
    await expect.poll(() => panel.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('blend.fg = [0.6, 0.35, 0.1]');
    await expect(scene.getByText('Connecté à noise.out')).toBeVisible();
    await chooser.selectOption('surface');
    await expect(scene.getByText('Connecté à blend.out')).toBeVisible();
    await scene.getByRole('button', { name: 'Afficher le graphe' }).tap();
    await expect(scene.getByLabel('Graphe des nœuds : glisser pour déplacer, molette pour zoomer, glisser d’une sortie vers une entrée pour connecter')).toBeVisible();
  } finally {
    await browser.close();
  }
});
