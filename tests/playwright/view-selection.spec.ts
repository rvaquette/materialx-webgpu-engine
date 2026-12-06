import { chromium, expect, test } from '@playwright/test';
import { openRenderView } from './mobile-navigation.ts';

for (const mobile of [false, true]) {
  test(`view selection and responsive material navigation (${mobile ? 'mobile' : 'desktop'})`, async ({ baseURL }, testInfo) => {
    test.setTimeout(240_000);
    const browser = await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    });
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      isMobile: mobile, hasTouch: true,
    });
    try {
      await page.goto(`${baseURL}/?backend=raster&res=128`);
      test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU unavailable.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      const result = await page.evaluate(async () => {
        const run = (window as typeof window & { __mxRunScript(code: string): Promise<{ ok: boolean; message?: string }> }).__mxRunScript;
        const code = `red = new StandardSurface();
red.base_color = [0.8, 0.05, 0.02];
blue = new StandardSurface();
blue.base_color = [0.02, 0.1, 0.8];
left = new Sphere({ radius: 0.6, material: red });
left.translate = [-0.9, 0, 0];
right = new Sphere({ radius: 0.6, material: blue });
right.translate = [0.9, 0, 0];
render.backend = "raster";
render.resolution = 128;
setCamera({ eye: [0, 0, 5], target: [0, 0, 0], fov: 45, projection: "perspective" });
await render(1);`;
        Object.assign(window, { __selectionTestScript: code });
        return run(code);
      });
      expect(result.ok, result.message).toBe(true);
      await openRenderView(page);
      const view = page.locator('#view');
      const select = page.locator('#view-select-toggle');
      const label = page.locator('#view-selection-label');
      const materialGraph = page.locator('#view-material-graph');
      const sceneGraph = page.locator('#view-scene-graph');
      await expect(label).toBeHidden();
      await expect(materialGraph).toBeVisible();
      await expect(materialGraph).toBeDisabled();
      await expect(sceneGraph).toBeEnabled();
      await sceneGraph.click();
      await expect(page.getByTestId('script-tab-scene-graph')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('scene-graph')).toBeVisible();
      await openRenderView(page);
      await select.click();
      await expect(select).toHaveAttribute('aria-pressed', 'true');
      const point = async (x: number, y: number) => {
        const box = await view.boundingBox();
        if (!box) throw new Error('View is missing.');
        const size = Math.min(box.width, box.height);
        return { x: box.x + (box.width - size) / 2 + size * x, y: box.y + (box.height - size) / 2 + size * y };
      };
      const pick = async (x: number, y: number) => {
        const position = await point(x, y);
        if (mobile) await page.touchscreen.tap(position.x, position.y);
        else await page.mouse.click(position.x, position.y);
      };
      const beforeSelection: Uint8Array = await view.screenshot();
      await pick(0.72, 0.5);
      await expect(label).toContainText('right');
      await expect(materialGraph).toBeEnabled();
      await expect.poll(async () => {
        const afterSelection: Uint8Array = await view.screenshot();
        return beforeSelection.length !== afterSelection.length
          || beforeSelection.some((value, index) => value !== afterSelection[index]);
      }, { timeout: 15_000 }).toBe(true);
      const rightLabel = await label.textContent();
      const start = await point(0.72, 0.5);
      const end = await point(0.28, 0.5);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 5 });
      await page.mouse.up();
      await expect(label).toHaveText(rightLabel!);
      await page.locator('#view-size-toggle').click();
      await pick(0.28, 0.5);
      await expect(label).toContainText('left');
      await pick(0.05, 0.9);
      await expect(label).toBeHidden();
      await expect(materialGraph).toBeDisabled();
      await pick(0.72, 0.5);
      await materialGraph.click();
      const graph = page.locator('#material-graph');
      await expect(graph).toBeVisible();
      await expect(graph.locator('.mx-node-graph')).toBeVisible();
      await expect(graph.getByText('Aperçu de la sortie', { exact: true })).toHaveCount(0);
      await expect(graph.locator('.material-node-preview')).toHaveCount(0);
      const tools = graph.getByRole('toolbar', { name: 'Material tools' });
      await expect(tools.getByRole('button', { name: 'Layout and export' })).toBeVisible();
      await expect(tools.locator('button svg')).toHaveCount(6);
      await expect(graph.locator('#export-material-graph')).toBeHidden();
      const diagram = await graph.locator('#material-graph-diagram').boundingBox();
      const graphBounds = await graph.boundingBox();
      expect(diagram!.height).toBeGreaterThanOrEqual(320);
      expect(diagram!.height / graphBounds!.height).toBeGreaterThan(0.75);
      expect(diagram!.width / graphBounds!.width).toBeGreaterThan(0.9);
      await tools.getByRole('button', { name: 'Layout and export' }).click();
      await expect(graph.locator('#export-material-graph')).toBeVisible();
      expect(await graph.locator('#material-graph-diagram').boundingBox()).toEqual(diagram);
      const download = page.waitForEvent('download');
      await graph.locator('#export-material-graph').click();
      expect((await download).suggestedFilename()).toMatch(/\.mtlx$/);
      await expect(graph.locator('#material-graph-export-status')).toContainText('Téléchargement lancé');
      await page.keyboard.press('Escape');
      await expect(graph.locator('#export-material-graph')).toBeHidden();
      await expect(graph).toBeVisible();
      expect(await graph.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('material-graph.png') });
      await openRenderView(page);
      await page.locator('#view-material-script').click();
      const editor = page.locator('#script-editor-panel');
      await expect(editor).toBeVisible();
      await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script), { timeout: 60_000 })
        .toContain('StandardSurface');
      const code = await editor.evaluate(element => (element as HTMLElement & { script: string }).script);
      expect(code).toContain('StandardSurface');
      expect(code).not.toContain('new Sphere');
      await openRenderView(page);
      await select.click();
      await expect(select).toHaveAttribute('aria-pressed', 'false');
      await expect(label).toBeHidden();
      await expect(materialGraph).toBeDisabled();
      await expect(sceneGraph).toBeEnabled();
      await select.click();
      await pick(0.72, 0.5);
      await expect(label).toContainText('right');
      const reload = await page.evaluate(async () => {
        const testWindow = window as typeof window & {
          __mxRunScript(code: string): Promise<{ ok: boolean; message?: string }>;
          __selectionTestScript: string;
        };
        return testWindow.__mxRunScript(testWindow.__selectionTestScript);
      });
      expect(reload.ok, reload.message).toBe(true);
      await expect(label).toBeHidden();
      await expect(materialGraph).toBeDisabled();
    } finally {
      await browser.close();
    }
  });
}

test('path tracing selection highlight is a display-only outline', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=pathtracing&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU unavailable.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    const result = await page.evaluate(async () => {
      const run = (window as typeof window & { __mxRunScript(code: string): Promise<{ ok: boolean; message?: string }> }).__mxRunScript;
      return run(`surface = new StandardSurface();
surface.base_color = [0.2, 0.4, 0.8];
left = new Sphere({ radius: 0.6, material: surface });
left.translate = [-0.9, 0, 0];
right = new Sphere({ radius: 0.6, material: surface });
right.translate = [0.9, 0, 0];
render.backend = "pathtracing";
render.resolution = 128;
setCamera({ eye: [0, 0, 5], target: [0, 0, 0], fov: 45, projection: "perspective" });
await render(1);`);
    });
    expect(result.ok, result.message).toBe(true);
    await openRenderView(page);
    const pause = page.getByRole('button', { name: 'Pause interactive accumulation' });
    await expect(pause).toBeEnabled({ timeout: 120_000 });
    await pause.click();
    await expect(page.getByRole('button', { name: 'Resume interactive accumulation' })).toBeEnabled();
    const view = page.locator('#view');
    const beforeSelection: Uint8Array = await view.screenshot();
    await page.locator('#view-select-toggle').click();
    const box = await view.boundingBox();
    if (!box) throw new Error('View is missing.');
    await page.mouse.click(box.x + box.width * 0.72, box.y + box.height * 0.5);
    await expect(page.locator('#view-selection-label')).toContainText('right');
    await expect.poll(async () => {
      const afterSelection: Uint8Array = await view.screenshot();
      return beforeSelection.length !== afterSelection.length
        || beforeSelection.some((value, index) => value !== afterSelection[index]);
    }, { timeout: 15_000 }).toBe(true);
  } finally {
    await browser.close();
  }
});

test('selection excludes letterboxing and never sends its pointer gestures to orbit controls', async ({ page }) => {
  await page.route('**/__selection_test__', route => route.fulfill({
    contentType: 'text/html', body: '<canvas width="200" height="100" style="width:400px;height:400px;object-fit:contain;touch-action:none"></canvas>',
  }));
  await page.goto('/__selection_test__');
  await page.evaluate(async () => {
    const { bindViewSelection } = await (new Function('return import("/src/ui/view-selection.ts")')() as Promise<typeof import('../../src/ui/view-selection.ts')>);
    const canvas = document.querySelector('canvas')!;
    const state = Object.assign(window, { picks: [] as number[][], orbit: 0 });
    bindViewSelection(canvas, { enabled: () => true, select: (x, y) => state.picks.push([x, y]) });
    canvas.addEventListener('pointerdown', () => state.orbit++);
    canvas.addEventListener('pointermove', event => { if (event.buttons) state.orbit++; });
  });
  const view = page.locator('canvas');
  await view.click({ position: { x: 200, y: 30 } });
  expect(await page.evaluate(() => (window as typeof window & { picks: number[][] }).picks)).toEqual([]);
  await view.click({ position: { x: 100, y: 200 } });
  expect(await page.evaluate(() => (window as typeof window & { picks: number[][] }).picks)).toEqual([[0.25, 0.5]]);
  expect(await page.evaluate(() => (window as typeof window & { orbit: number }).orbit)).toBe(0);
});
