import { chromium, expect, test } from '@playwright/test';

test('script mobile : saisie, paramètres, graphes, résultat et brouillon', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
    await page.locator('#mobile-nav [data-panel="script"]').tap();
    const panel = page.locator('#script-editor-panel');
    const status = panel.getByTestId('script-status');
    await expect(status).toContainText('Script valide', { timeout: 60_000 });
    const code = `surface = new StandardSurface();
surface.base_color = [0.1, 0.3, 0.9];
surface.specular_roughness = 0.5;
expose(surface, "base_color", "Couleur");
new Sphere({ material: surface });
render.backend = "raster";
await render(1);`;
    const setCode = async (value: string): Promise<void> => panel.evaluate((element, text) => {
      (element as HTMLElement & { script: string }).script = text;
    }, value);
    const script = (): Promise<string> => panel.evaluate(element => (element as HTMLElement & { script: string }).script);
    await setCode(code);
    await expect(status).toContainText('Script valide');
    const content = panel.getByTestId('script-content');
    await content.tap();
    await content.press('Control+End');
    await panel.locator('[data-insert=";"]').tap();
    await expect.poll(script).toBe(`${code};`);
    await panel.locator('[data-action="touch-undo"]').tap();
    await expect.poll(script).toBe(code);

    await panel.getByTestId('script-apply').tap();
    await expect(status).toHaveText('Script exécuté.', { timeout: 120_000 });
    await panel.locator('[data-mobile-view="parameters"]').tap();
    const parameters = panel.getByTestId('script-parameters');
    await expect(parameters.getByLabel('Couleur 1')).toBeVisible();
    await parameters.getByLabel('Couleur 1').fill('0.8');
    await parameters.getByLabel('Couleur 1').press('Tab');
    await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
    await expect(parameters.getByRole('alert')).toHaveCount(0);
    expect(await script()).toBe(code);

    await panel.locator('[data-mobile-view="graph"]').tap();
    const graph = panel.getByTestId('script-graph').locator('.mx-node-graph');
    await graph.getByLabel('Choisir un nœud du graphe').selectOption('surface');
    await graph.getByLabel('specular_roughness', { exact: true }).fill('0.2');
    await graph.getByLabel('specular_roughness', { exact: true }).press('Tab');
    await expect.poll(script).toContain('surface.specular_roughness = 0.2;');
    await panel.getByTestId('script-tab-scene-graph').tap();
    const scene = panel.getByTestId('scene-graph').locator('.mx-node-graph');
    await scene.getByLabel('Choisir un nœud du graphe').selectOption('sphereA');
    await scene.getByLabel('radius', { exact: true }).fill('0.9');
    await scene.getByLabel('radius', { exact: true }).press('Tab');
    await expect(scene.getByLabel('radius', { exact: true })).toHaveValue('0.9');
    await panel.locator('[data-action="show-result"]').tap();
    await expect(page.locator('#view')).toBeVisible();
    await page.locator('#mobile-nav [data-panel="script"]').tap();
    await panel.locator('[data-mobile-view="code"]').tap();
    const changed = await script();
    await page.reload();
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await page.locator('#mobile-nav [data-panel="script"]').tap();
    await expect.poll(script, { timeout: 60_000 }).toBe(changed);
  } finally {
    await browser.close();
  }
});
