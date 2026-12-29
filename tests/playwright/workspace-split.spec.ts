import { chromium, expect, test } from '@playwright/test';

test('split workspace keeps the render alongside script and material graph edits', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU unavailable.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#view-select-toggle')).toBeEnabled({ timeout: 120_000 });
    const view = page.locator('#view');
    const editor = page.locator('#script-editor-panel');
    await page.keyboard.press('F2');
    await expect(editor).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press('F2');
    await expect(view).toBeVisible();
    await expect(editor).toBeHidden();
    const split = page.getByRole('button', { name: 'Split workspace' });
    await split.click();
    await expect(view).toBeVisible();
    await expect(editor).toBeVisible({ timeout: 60_000 });
    const viewBox = (await view.boundingBox())!;
    const editorBox = (await editor.boundingBox())!;
    expect(viewBox.x + viewBox.width).toBeLessThanOrEqual(editorBox.x + 1);
    expect(viewBox.width).toBeGreaterThan(400);

    const beforeScript = await view.screenshot();
    const source = `surface = new StandardSurface();
surface.base_color = [0.8, 0.05, 0.02];
ball = new Sphere({ radius: 0.8, material: surface });
render.backend = "raster";
render.resolution = 128;
setCamera({ eye: [0, 0, 5], target: [0, 0, 0], fov: 45, projection: "perspective" });
await render(1);`;
    await editor.evaluate((element, code) => { (element as HTMLElement & { script: string }).script = code; }, source);
    await editor.getByTestId('script-apply').click();
    await expect(editor.getByTestId('script-status')).toContainText('Script exécuté', { timeout: 120_000 });
    await expect(view).toBeVisible();
    await expect(editor).toBeVisible();
    await expect.poll(async () => !(await view.screenshot()).equals(beforeScript), { timeout: 30_000 }).toBe(true);

    await page.locator('#view-select-toggle').click();
    const bounds = (await view.boundingBox())!;
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect(page.locator('#view-material-graph')).toBeEnabled();
    await page.locator('#view-material-graph').click();
    const graph = page.locator('#material-graph');
    await expect(graph.locator('.mx-node-graph')).toBeVisible();
    await expect(view).toBeVisible();
    const graphBox = (await graph.boundingBox())!;
    expect(viewBox.x + viewBox.width).toBeLessThanOrEqual(graphBox.x + 1);

    await page.setViewportSize({ width: 700, height: 900 });
    await graph.getByRole('button', { name: 'Afficher le formulaire' }).click({ timeout: 10_000 });
    const node = graph.getByLabel('Choisir un nœud du graphe');
    const nodeValues = await node.locator('option').evaluateAll(options =>
      options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
    for (const value of nodeValues) {
      await node.selectOption(value);
      if (await graph.getByLabel(/(?:Base Color|base_color) 1$/).count()) break;
    }
    const color = graph.getByLabel(/(?:Base Color|base_color) 1$/);
    await expect(color).toBeVisible();
    const beforeGraph = await view.screenshot();
    await color.fill('0.1');
    await color.press('Tab');
    await expect.poll(async () => !(await view.screenshot()).equals(beforeGraph), { timeout: 30_000 }).toBe(true);
    await expect(view).toBeVisible();
    await expect(graph).toBeVisible();
    await expect(graph.locator('#material-graph-export-status')).not.toContainText('Échec');

    await page.setViewportSize({ width: 1400, height: 900 });
    await page.keyboard.press('F2');
    await expect(editor).toBeVisible();
    await expect(view).toBeVisible();
    await page.getByRole('tab', { name: 'Material graph', exact: false }).click();
    await expect(graph).toBeVisible();
    await split.click();
    await expect(view).toBeVisible();
    await page.locator('#view-material-graph').click();
    await expect(graph).toBeVisible();
    await split.click();
    await expect(graph).toBeVisible();
    await expect(view).toBeVisible();
    await page.locator('#view-scene-script').click();
    await expect(editor).toBeVisible();
    expect(await editor.evaluate(element => (element as HTMLElement & { script: string }).script)).toBe(source);
    await expect(view).toBeVisible();
    await split.click();
    await expect(split).toHaveAttribute('aria-pressed', 'false');
    await expect(view).toBeVisible();
    await expect(editor).toBeHidden();
  } finally {
    await browser.close();
  }
});
