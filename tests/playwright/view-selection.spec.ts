import { chromium, expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { openRenderView, tapMobileNavigation, tapSceneProject } from './mobile-navigation.ts';
import type { NodeGraphView } from '../../src/ui/node-graph-view.ts';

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
      await expect(page.getByRole('button', { name: 'Back to previous panel' })).toBeDisabled();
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
      for (const [selector, caption] of [
        ['#view-select-toggle', 'Select'], ['#view-scene-graph', 'Scene graph'],
        ['#view-scene-script', 'Scene script'], ['#view-material-graph', 'Material graph'],
        ['#view-size-toggle', 'Actual size'], ['#view-settings-button', 'Settings'],
        ['#render-pause', 'Pause'], ['#render-stop', 'Stop'], ['#render-restart', 'Restart'],
      ]) {
        await expect(page.locator(`${selector} .mx-icon-caption`)).toHaveText(caption!);
        await expect(page.locator(`${selector} .mx-icon-caption`)).toBeVisible();
      }
      await page.locator('#view-size-toggle').click();
      await expect(page.locator('#view-size-toggle .mx-icon-caption')).toHaveText('Fit view');
      await page.locator('#view-size-toggle').click();
      await expect(label).toBeHidden();
      await expect(materialGraph).toBeVisible();
      await expect(materialGraph).toBeDisabled();
      await expect(sceneGraph).toBeEnabled();
      await expect(sceneGraph.locator('.mx-icon-caption')).toHaveText('Scene graph');
      await expect(sceneGraph.locator('.mx-icon-caption')).toBeVisible();
      await sceneGraph.click();
      await expect(page.locator('#scene-graph-panel')).toBeVisible();
      await expect(page.locator('#scene-graph-panel [role="tab"]')).toHaveCount(0);
      await expect(page.locator('#scene-graph-panel [data-action="apply"], #scene-graph-panel [data-action="pause"]')).toHaveCount(0);
      await expect(page.getByTestId('scene-graph')).toBeVisible();
      await page.getByRole('button', { name: 'Back to previous panel' }).click();
      await expect(view).toBeVisible();
      const sceneScript = page.locator('#view-scene-script');
      await expect(sceneScript).toBeVisible();
      await expect(sceneScript).toBeEnabled();
      await expect(sceneScript.locator('.mx-icon-caption')).toHaveText('Scene script');
      await sceneScript.click();
      const scriptPanel = page.locator('#script-editor-panel');
      await expect(scriptPanel).toBeVisible();
      for (const action of ['to-xml', 'from-xml', 'from-material', 'export']) {
        await expect(scriptPanel.locator(`[data-action="${action}"]`)).toBeHidden();
      }
      await expect(scriptPanel.locator('.mx-toolbar > .mx-separator:visible')).toHaveCount(mobile ? 0 : 1);
      await expect(scriptPanel.getByTestId('script-debug-info')).toBeVisible();
      for (const command of ['apply', 'debug', 'pause', 'step', 'stop']) {
        await expect(scriptPanel.getByTestId(`script-${command}`)).toBeVisible();
      }
      await page.getByRole('button', { name: 'Back to previous panel' }).click();
      await expect(view).toBeVisible();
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
      await expect(page.locator('#view-material-script .mx-icon-caption')).toHaveText('Material script');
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
      await expect(graph.getByRole('button', { name: 'Close material graph', exact: true })).toHaveCount(0);
      await expect(graph.getByRole('button', { name: 'Scene graph', exact: true })).toHaveCount(0);
      await expect(graph.locator('.mx-node-graph')).toBeVisible();
      await expect(graph.getByText('Aperçu de la sortie', { exact: true })).toHaveCount(0);
      await expect(graph.locator('.material-node-preview')).toHaveCount(0);
      const tools = graph.getByRole('toolbar', { name: 'Material tools' });
      await expect(tools.getByRole('button', { name: 'Layout and export' })).toBeVisible();
      await expect(tools.locator('button svg')).toHaveCount(3);
      await expect(tools.getByRole('button', { name: 'Graph help', exact: true })).toHaveCount(0);
      await expect(tools.getByRole('button', { name: 'Material preview', exact: true })).toHaveCount(0);
      await expect(tools.getByRole('button', { name: 'Variants A/B', exact: true })).toHaveCount(0);
      const graphState = await graph.locator('.mx-node-graph').evaluate(element => {
        const view = (element as HTMLElement & { mxGraph: NodeGraphView }).mxGraph;
        const selected = element.querySelector('select')!.value;
        const viewport = view.viewport;
        view.select(undefined);
        return { selected, viewport };
      });
      await expect(tools.getByRole('button', { name: 'Selected node information' })).toBeDisabled();
      await graph.locator('.mx-node-graph').evaluate((element, id) => {
        (element as HTMLElement & { mxGraph: NodeGraphView }).mxGraph.select(id);
      }, graphState.selected);
      await tools.getByRole('button', { name: 'Selected node information' }).click();
      const reference = page.getByRole('region', { name: 'Référence des nœuds MaterialX', exact: true });
      await expect(reference).toBeVisible();
      const nodeLibrary = page.getByRole('dialog', { name: 'Nodes Library', exact: true });
      await expect(nodeLibrary).toBeVisible();
      expect(await nodeLibrary.evaluate(element => element.matches(':modal'))).toBe(true);
      await expect(reference.locator('h2')).toContainText('standard_surface');
      await page.keyboard.press('Escape');
      await expect(nodeLibrary).toBeHidden();
      await expect(graph.locator('.mx-node-graph')).toBeVisible();
      await tools.getByRole('button', { name: 'Selected node information' }).click();
      await expect(reference).toBeVisible();
      await reference.getByRole('button', { name: 'Retour au graphe du matériau' }).click();
      await expect(nodeLibrary).toBeHidden();
      await expect(graph.locator('.mx-node-graph')).toBeVisible();
      expect(await graph.locator('.mx-node-graph').evaluate(element =>
        (element as HTMLElement & { mxGraph: NodeGraphView }).mxGraph.viewport)).toEqual(graphState.viewport);
      await page.locator('#quick-tools').click();
      await page.locator('#mobile-node-reference').click();
      await expect(nodeLibrary).toBeVisible();
      await expect(reference.getByRole('button', { name: 'Retour au graphe du matériau' })).toBeHidden();
      expect(await nodeLibrary.evaluate(element =>
        element.scrollWidth <= element.clientWidth + 1 && element.getBoundingClientRect().height <= innerHeight)).toBe(true);
      await nodeLibrary.getByRole('button', { name: 'Close Nodes Library' }).click();
      await expect(graph).toBeVisible();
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
      for (let attempt = 0; attempt < 2; attempt++) {
        await openRenderView(page);
        await expect(graph).toBeHidden();
        await expect(materialGraph).toBeEnabled();
        await materialGraph.click();
        await expect(graph).toBeVisible();
        await expect(graph.locator('.mx-node-graph')).toBeVisible();
      }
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

test('View reconstructs an editable graph for an imported scene without changing the script', async ({ baseURL }, testInfo) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.route(url => url.pathname === '/scenes/__loaded_scene_test__.usda', route => route.fulfill({
      contentType: 'text/plain',
      body: `#usda 1.0
(
    defaultPrim = "World"
    upAxis = "Y"
)
def Xform "World" {
    def Sphere "Left" {
        double radius = 0.6
        double3 xformOp:translate = (-0.9, 0, 0)
        uniform token[] xformOpOrder = ["xformOp:translate"]
        rel material:binding = </World/Red>
    }
    def Sphere "Right" {
        double radius = 0.6
        double3 xformOp:translate = (0.9, 0, 0)
        uniform token[] xformOpOrder = ["xformOp:translate"]
        rel material:binding = </World/Blue>
    }
    def Material "Red" {
        token outputs:surface.connect = </World/Red/Surface.outputs:surface>
        def Shader "Surface" {
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor = (0.8, 0.05, 0.02)
            token outputs:surface
        }
    }
    def Material "Blue" {
        token outputs:surface.connect = </World/Blue/Surface.outputs:surface>
        def Shader "Surface" {
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor = (0.02, 0.1, 0.8)
            token outputs:surface
        }
    }
}`,
    }));
    await page.goto(`${baseURL}/?backend=raster&res=128&entry=./scenes/__loaded_scene_test__.usda`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU unavailable.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#view-select-toggle')).toBeEnabled({ timeout: 60_000 });
    await expect(page.locator('#view-selection-label')).toBeHidden();
    await tapMobileNavigation(page, '[data-panel="script"]');
    const panel = page.locator('#script-editor-panel');
    const editor = await panel.elementHandle();
    if (!editor) throw new Error('Script editor unavailable.');
    const source = await editor.evaluate(element => (element as HTMLElement & { script: string }).script);
    await openRenderView(page);
    const before = await page.locator('#view').screenshot();
    await page.locator('#view-scene-graph').tap();
    const graph = page.getByTestId('loaded-scene-graph').locator('.mx-node-graph');
    await expect(graph).toBeVisible();
    await expect(page.locator('#scene-graph-panel [role="tab"]')).toHaveCount(0);
    await expect(page.locator('#scene-graph-panel [data-action="apply"], #scene-graph-panel [data-action="pause"], #scene-graph-panel [data-action="stop"]')).toHaveCount(0);
    await expect(page.getByTestId('scene-graph-summary')).toContainText('2 objets, 2 matériaux, 0 lumières et Render');
    const shaderTab = page.getByTestId('script-tab-graph');
    await expect(shaderTab).toBeDisabled();
    const chooser = graph.getByLabel('Choisir un nœud du graphe');
    await expect(chooser.locator('option')).toHaveCount(6);
    await chooser.selectOption('object:/World/Left');
    await expect(shaderTab).toBeDisabled();
    await expect(graph.getByLabel('translate 1', { exact: true })).toHaveValue('-0.9');
    await expect(graph.getByText('Connecté à material:/World/Left.out', { exact: true })).toBeVisible();
    await graph.getByLabel('translate 1', { exact: true }).fill('-1.2');
    await graph.getByLabel('translate 1', { exact: true }).press('Tab');
    await expect(graph.getByLabel('translate 1', { exact: true })).toBeEnabled();
    await expect(graph.getByLabel('translate 1', { exact: true })).toHaveValue('-1.2');
    await graph.getByLabel('visible', { exact: true }).uncheck();
    await expect(graph.getByLabel('visible', { exact: true })).toBeEnabled();
    await expect(graph.getByLabel('visible', { exact: true })).not.toBeChecked();
    await chooser.selectOption('render');
    await expect(shaderTab).toBeDisabled();
    await graph.getByLabel('exposure', { exact: true }).fill('1');
    await graph.getByLabel('exposure', { exact: true }).press('Tab');
    await expect(graph.getByLabel('exposure', { exact: true })).toBeEnabled();
    await expect(graph.getByLabel('exposure', { exact: true })).toHaveValue('1');
    await openRenderView(page);
    await expect(page.locator('#canvas-container').getByTestId('script-apply')).toHaveCount(0);
    await expect.poll(async () => {
      const after = await page.locator('#view').screenshot();
      return !before.equals(after);
    }).toBe(true);
    await page.locator('#view-scene-graph').tap();
    await chooser.selectOption('object:/World/Left');
    await expect(graph.getByLabel('translate 1', { exact: true })).toHaveValue('-1.2');
    await expect(graph.getByLabel('visible', { exact: true })).not.toBeChecked();
    await chooser.selectOption('render');
    await expect(graph.getByLabel('exposure', { exact: true })).toHaveValue('1');
    await chooser.selectOption('material:/World/Right');
    await expect(shaderTab).toBeEnabled();
    const blueColor = graph.getByLabel(/(?:base_color|diffuseColor) 1$/);
    await expect(blueColor).toHaveCount(1);
    await blueColor.fill('0.25');
    await blueColor.press('Tab');
    await expect(blueColor).toBeEnabled();
    await expect(blueColor).toHaveValue('0.25');
    await chooser.selectOption('');
    await expect(shaderTab).toBeDisabled();
    await chooser.selectOption('material:/World/Right');
    await shaderTab.tap();
    await expect(page.locator('#material-graph .mx-node-graph')).toBeVisible();
    expect(await editor.evaluate(element => (element as HTMLElement & { script: string }).script)).toBe(source);
    await openRenderView(page);
    await page.locator('#view-scene-graph').tap();
    await expect(page.locator('#scene-graph-panel')).toBeVisible();
    await expect(chooser).toHaveValue('material:/World/Right');
    const remove = page.getByTestId('scene-node-delete');
    await expect(remove).toBeDisabled();
    await page.getByTestId('scene-object-type').selectOption('Cube');
    await page.getByTestId('scene-new-name').fill('AddedCube');
    await page.getByTestId('scene-object-add').tap();
    await expect(page.getByTestId('scene-object-add')).toBeEnabled({ timeout: 60_000 });
    await expect(page.getByTestId('scene-graph-error')).toBeHidden();
    await expect(chooser.locator('option[value="object:/World/AddedCube"]')).toHaveCount(1, { timeout: 60_000 });
    await chooser.selectOption('material:/World/Right');
    await expect(blueColor).toHaveValue('0.25');
    await chooser.selectOption('object:/World/Left');
    await expect(graph.getByLabel('translate 1', { exact: true })).toHaveValue('-1.2');
    await expect(graph.getByLabel('visible', { exact: true })).not.toBeChecked();
    await chooser.selectOption('object:/World/AddedCube');
    await expect(remove).toBeEnabled();
    page.once('dialog', dialog => dialog.accept());
    await remove.tap();
    await expect(chooser.locator('option[value="object:/World/AddedCube"]')).toHaveCount(0, { timeout: 60_000 });
    await expect(chooser.locator('option[value="material:/World/AddedCube"]')).toHaveCount(0);
    await page.getByTestId('scene-new-name').fill('ObjTriangle');
    const objPath = testInfo.outputPath('triangle.obj');
    await writeFile(objPath, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    await page.getByTestId('scene-obj-file').setInputFiles(objPath);
    await expect(chooser.locator('option[value="object:/World/ObjTriangle"]')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('scene-new-name').fill('ImportedSun');
    const lightPath = testInfo.outputPath('sun.mtlx');
    await writeFile(lightPath, '<materialx><directional_light name="sun" type="lightshader"><input name="direction" value="0, -1, 0"/><input name="intensity" value="3"/></directional_light></materialx>');
    await page.getByTestId('scene-light-file').setInputFiles(lightPath);
    await expect(chooser.locator('option[value="light:/World/ImportedSun"]')).toHaveCount(1, { timeout: 60_000 });
    await chooser.selectOption('light:/World/ImportedSun');
    await expect(shaderTab).toBeDisabled();
    await expect(remove).toBeEnabled();
    await expect(graph.getByLabel('intensity', { exact: true })).toHaveValue('3');
    page.once('dialog', dialog => dialog.accept());
    await remove.tap();
    await expect(chooser.locator('option[value="light:/World/ImportedSun"]')).toHaveCount(0, { timeout: 60_000 });
    await chooser.selectOption('material:/World/Right');
    await expect(blueColor).toHaveValue('0.25');
    await tapSceneProject(page);
    await page.locator('#save-project').tap();
    await expect(page.locator('#project-status')).toContainText('modifications structurelles', { timeout: 60_000 });
    await page.locator('#close-project').tap();
    await openRenderView(page);
    await page.locator('#view-scene-graph').tap();
    expect(await editor.evaluate(element => (element as HTMLElement & { script: string }).script)).toBe(source);
    await page.locator('#scene-project-button').tap();
    const reload = page.locator('#mobile-scene-reload');
    await expect(reload).toBeEnabled();
    page.once('dialog', dialog => dialog.dismiss());
    await reload.tap();
    await openRenderView(page);
    await page.locator('#view-scene-graph').tap();
    await chooser.selectOption('object:/World/Left');
    await expect(graph.getByLabel('translate 1', { exact: true })).toHaveValue('-1.2');
    await page.locator('#scene-project-button').tap();
    page.once('dialog', dialog => dialog.accept());
    await reload.tap();
    await expect(reload).toBeEnabled({ timeout: 60_000 });
    await expect(page.locator('#mobile-object-select')).toHaveValue('');
    await openRenderView(page);
    await page.locator('#view-scene-graph').tap();
    await expect(chooser.locator('option[value="object:/World/ObjTriangle"]')).toHaveCount(0);
    await chooser.selectOption('object:/World/Left');
    await expect(graph.getByLabel('translate 1', { exact: true })).toHaveValue('-0.9');
    await expect(graph.getByLabel('visible', { exact: true })).toBeChecked();
    await chooser.selectOption('material:/World/Right');
    await expect(blueColor).toHaveValue('0.02');
    await page.getByTestId('script-to-scene-graph').tap();
    await expect(page.getByTestId('loaded-scene-graph')).toBeHidden();
    await expect(page.getByTestId('scene-graph')).toBeVisible();
    expect(await editor.evaluate(element => (element as HTMLElement & { script: string }).script)).toBe(source);
  } finally {
    await browser.close();
  }
});

test('local glTF scene keeps its mesh and material while editing physical lights and its environment', async ({ baseURL }, testInfo) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU unavailable.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#view-select-toggle')).toBeEnabled({ timeout: 60_000 });
    const binary = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const fixture = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Triangle', mesh: 0, translation: [2, 0, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      materials: [{ name: 'Copper', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.4, 0.2, 1], metallicFactor: 0.9, roughnessFactor: 0.25 } }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      bufferViews: [{ buffer: 0, byteLength: binary.byteLength }],
      buffers: [{ byteLength: binary.byteLength, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...new Uint8Array(binary.buffer)))}` }],
    };
    const gltfPath = testInfo.outputPath('triangle.gltf');
    await writeFile(gltfPath, JSON.stringify(fixture));
    await page.locator('#local-scene-files').setInputFiles(gltfPath);
    await expect(page.locator('#view-select-toggle')).toBeEnabled({ timeout: 60_000 });
    await openRenderView(page);
    await page.locator('#view-scene-graph').tap();
    const graph = page.getByTestId('loaded-scene-graph').locator('.mx-node-graph');
    const chooser = graph.getByLabel('Choisir un nœud du graphe');
    await expect(chooser.locator('option[value="object:/World/Mesh_0_Triangle"]')).toHaveCount(1, { timeout: 60_000 });
    await chooser.selectOption('material:/World/Mesh_0_Triangle');
    const color = graph.getByLabel(/base_color 1$/);
    await expect(color).toHaveValue('0.8');
    await color.fill('0.3');
    await color.press('Tab');
    await expect(color).toBeEnabled();
    await page.getByTestId('scene-new-name').fill('Panel');
    await page.getByTestId('scene-light-type').selectOption('RectLight');
    await page.getByTestId('scene-light-add').tap();
    await expect(chooser.locator('option[value="light:/World/Panel"]')).toHaveCount(1, { timeout: 60_000 });
    await chooser.selectOption('light:/World/Panel');
    const width = graph.getByLabel('width', { exact: true });
    await width.fill('2.5');
    await width.press('Tab');
    await expect(width).toBeEnabled();
    await expect(width).toHaveValue('2.5');
    await page.getByTestId('scene-new-name').fill('Sky');
    await page.getByTestId('scene-light-type').selectOption('DomeLight');
    await page.getByTestId('scene-light-add').tap();
    await expect(chooser.locator('option[value="light:/World/Sky"]')).toHaveCount(1, { timeout: 60_000 });
    await chooser.selectOption('material:/World/Mesh_0_Triangle');
    await expect(color).toHaveValue('0.3');
    await expect(page.getByTestId('script-tab-graph')).toBeEnabled();
    await chooser.selectOption('light:/World/Panel');
    await expect(width).toHaveValue('2.5');
    for (const name of ['Sky', 'Panel']) {
      await chooser.selectOption(`light:/World/${name}`);
      page.once('dialog', dialog => dialog.accept());
      await page.getByTestId('scene-node-delete').tap();
      await expect(chooser.locator(`option[value="light:/World/${name}"]`)).toHaveCount(0, { timeout: 60_000 });
    }
    await expect(chooser.locator('option[value="object:/World/Mesh_0_Triangle"]')).toHaveCount(1);
    await chooser.selectOption('material:/World/Mesh_0_Triangle');
    await expect(color).toHaveValue('0.3');
    await expect(page.getByTestId('scene-graph-error')).toBeHidden();
  } finally { await browser.close(); }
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
