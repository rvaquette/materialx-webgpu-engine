import { chromium, expect, test } from '@playwright/test';
import { tapMobileNavigation } from './mobile-navigation.ts';
import { writeFile } from 'node:fs/promises';

test('graphe de scène : ajoute et supprime les objets, OBJ et lumières dans le script', async ({ baseURL }, testInfo) => {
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
    await tapMobileNavigation(page, '[data-panel="script"]');
    const panel = page.locator('#script-editor-panel');
    await expect(panel.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
    const editor = await panel.elementHandle();
    if (!editor) throw new Error('Éditeur indisponible.');
    await editor.evaluate(element => { (element as HTMLElement & { script: string }).script =
      'surface = new StandardSurface();\nball = new Sphere({ material: surface });\nawait render(1);'; });
    await panel.locator('[data-mobile-view="graph"]').tap();
    await page.getByTestId('script-tab-scene-graph').tap();
    const graph = page.getByTestId('scene-graph');
    const chooser = graph.getByLabel('Choisir un nœud du graphe');
    await page.getByTestId('scene-new-name').fill('AddedCube');
    await page.getByTestId('scene-object-type').selectOption('Cube');
    await page.getByTestId('scene-object-add').tap();
    await expect(page.getByTestId('scene-graph-error')).toBeHidden();
    await expect(chooser.locator('option[value="AddedCube"]')).toHaveCount(1);
    const code = await editor.evaluate(element => (element as HTMLElement & { script: string }).script);
    expect(code).toContain('new Cube()');
    expect(code).toContain('AddedCube.material = AddedCube_material');
    expect(code.indexOf('AddedCube_material =')).toBeLessThan(code.indexOf('AddedCube ='));
    await chooser.selectOption('AddedCube');
    await expect(page.getByTestId('scene-node-delete')).toBeEnabled();
    page.once('dialog', dialog => dialog.accept());
    await page.getByTestId('scene-node-delete').tap();
    await expect(chooser.locator('option[value="AddedCube"]')).toHaveCount(0);
    const objPath = testInfo.outputPath('object.obj');
    await writeFile(objPath, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    await page.getByTestId('scene-new-name').fill('ImportedObj');
    await page.getByTestId('scene-obj-file').setInputFiles(objPath);
    await expect(chooser.locator('option[value="ImportedObj"]')).toHaveCount(1);
    await expect(page.getByTestId('scene-graph-error')).toBeHidden();
    const lightPath = testInfo.outputPath('spot.mtlx');
    await writeFile(lightPath, '<materialx><spot_light name="spot" type="lightshader"><input name="inner_angle" value="0.95"/><input name="outer_angle" value="0.8"/></spot_light></materialx>');
    await page.getByTestId('scene-new-name').fill('ImportedSpot');
    await page.getByTestId('scene-light-file').setInputFiles(lightPath);
    await expect(chooser.locator('option[value="ImportedSpot"]')).toHaveCount(1);
    await expect(page.getByTestId('scene-graph-error')).toBeHidden();
    await chooser.selectOption('ImportedSpot');
    await expect(page.getByTestId('script-tab-graph')).toBeDisabled();
    page.once('dialog', dialog => dialog.accept());
    await page.getByTestId('scene-node-delete').tap();
    await expect(chooser.locator('option[value="ImportedSpot"]')).toHaveCount(0);
  } finally { await browser.close(); }
});

test('graphe de scène : shaders en lecture seule et accès à leur graphe', async ({ baseURL }) => {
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
    await tapMobileNavigation(page, '[data-panel="script"]');
    const panel = page.locator('#script-editor-panel');
    await expect(panel.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
    const editor = await panel.elementHandle();
    if (!editor) throw new Error('Éditeur indisponible.');
    const source = `noise = new Fractal3d("float");
noise.octaves = 4;
blend = new Mix("color3");
blend.fg = [0.8, 0.35, 0.1];
blend.bg = [0.1, 0.15, 0.4];
blend.mix = noise.out;
surface = new StandardSurface();
surface.base_color = blend.out;
sphere = new Sphere();
sphere.material = surface;
sphere.radius = 0.5;
render.backend = "raster";
render.depth = 2;
await render(1);
render.depth = 4;
await render(2);`;
    await panel.evaluate((element, code) => { (element as HTMLElement & { script: string }).script = code; }, source);
    await panel.locator('[data-mobile-view="graph"]').tap();
    const graphs = page.locator('#script-graph-panel, #scene-graph-panel');
    const scriptGraph = graphs.getByTestId('script-graph').locator('.mx-node-graph');
    await scriptGraph.getByRole('button', { name: 'Agrandir le graphe en plein écran' }).tap();
    await expect(page.getByRole('dialog', { name: 'Graphe en plein écran' })).toBeVisible();
    const fullscreenBounds = await scriptGraph.boundingBox();
    expect(fullscreenBounds).toMatchObject({ x: 0, y: 0, width: 390, height: 844 });
    await scriptGraph.getByLabel('Choisir un nœud du graphe').selectOption('noise');
    await expect(scriptGraph.getByLabel('octaves', { exact: true })).toHaveValue('4');
    await scriptGraph.getByRole('button', { name: 'Afficher le graphe' }).tap();
    const scale = () => scriptGraph.evaluate(element =>
      (element as HTMLElement & { mxGraph: { viewport: { scale: number } } }).mxGraph.viewport.scale);
    const beforeZoom = await scale();
    await scriptGraph.getByRole('button', { name: 'Zoomer le graphe', exact: true }).tap();
    expect(await scale()).toBeGreaterThan(beforeZoom);
    const map = scriptGraph.getByRole('button', { name: /Mini-carte du graphe/ });
    const mapImage = () => map.locator('canvas').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
    await expect(map).toBeVisible();
    await scriptGraph.getByRole('button', { name: 'Centrer le nœud sélectionné' }).tap();
    const viewport = () => scriptGraph.evaluate(element =>
      (element as HTMLElement & { mxGraph: { viewport: { scale: number; offset: [number, number] } } }).mxGraph.viewport);
    const centered = await viewport();
    const imageBefore = await mapImage();
    await map.tap({ position: { x: 8, y: 44 } });
    await expect.poll(async () => (await viewport()).offset[0]).not.toBeCloseTo(centered.offset[0]);
    await expect.poll(mapImage).not.toBe(imageBefore);
    await scriptGraph.getByRole('button', { name: 'Centrer le nœud sélectionné' }).tap();
    const recentered = await viewport();
    expect(recentered.offset[0]).toBeCloseTo(centered.offset[0], 3);
    expect(recentered.offset[1]).toBeCloseTo(centered.offset[1], 3);
    await map.focus();
    await page.keyboard.press('ArrowRight');
    expect((await viewport()).offset[0]).toBeLessThan(recentered.offset[0]);
    await scriptGraph.getByRole('button', { name: 'Afficher le formulaire' }).tap();
    await scriptGraph.getByLabel('Choisir un nœud du graphe').selectOption('');
    await scriptGraph.getByRole('button', { name: 'Afficher le graphe' }).tap();
    await expect(scriptGraph.getByRole('button', { name: 'Centrer le nœud sélectionné' })).toBeDisabled();
    await scriptGraph.getByRole('button', { name: 'Centrer le graphe' }).tap();
    expect(await scale()).toBeLessThanOrEqual(centered.scale);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(scriptGraph.getByRole('button', { name: 'Quitter le plein écran du graphe' })).toBeVisible();
    expect(await scriptGraph.boundingBox()).toMatchObject({ x: 0, y: 0, width: 844, height: 390 });
    await page.setViewportSize({ width: 818, height: 524 });
    const fullscreen = page.getByRole('dialog', { name: 'Graphe en plein écran' });
    await expect(fullscreen.getByRole('button', { name: 'Quitter le plein écran du graphe' })).toBeVisible();
    await expect(fullscreen.getByRole('button', { name: 'Zoomer le graphe', exact: true })).toBeVisible();
    await fullscreen.getByRole('button', { name: 'Afficher le formulaire' }).click();
    await expect(fullscreen.getByLabel('Choisir un nœud du graphe')).toBeVisible();
    await fullscreen.getByRole('button', { name: 'Afficher le graphe' }).click();
    await fullscreen.getByRole('button', { name: 'Quitter le plein écran du graphe' }).click();
    await expect(page.getByRole('dialog', { name: 'Graphe en plein écran' })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await tapMobileNavigation(page, '[data-panel="script"]');
    await panel.locator('[data-mobile-view="graph"]').tap();
    await graphs.getByTestId('script-tab-scene-graph').tap();
    await graphs.getByTestId('script-to-scene-graph').tap();
    const scene = graphs.getByTestId('scene-graph').locator('.mx-node-graph');
    const chooser = scene.getByLabel('Choisir un nœud du graphe');
    await expect(graphs.getByTestId('script-tab-graph')).toBeDisabled();
    const labels = await chooser.locator('option').allTextContents();
    expect(labels.filter(label => label.startsWith('surface :'))).toHaveLength(1);
    expect(labels.filter(label => label === 'Render')).toHaveLength(1);
    expect(labels.some(label => /^(blend|noise)\s*[:.]/.test(label))).toBe(false);
    await chooser.selectOption('surface');
    await expect(graphs.getByTestId('script-tab-graph')).toBeEnabled();
    await expect(scene.getByRole('button', { name: 'Ouvrir le graphe shader' })).toBeVisible();
    await expect(scene.getByLabel('base_color', { exact: true })).toHaveCount(0);
    expect(await editor.evaluate(element => (element as HTMLElement & { script: string }).script)).toBe(source);
    await chooser.selectOption('sphere');
    await expect(graphs.getByTestId('script-tab-graph')).toBeDisabled();
    await expect(scene.getByText('Connecté à surface.out')).toBeVisible();
    await scene.getByLabel('radius', { exact: true }).fill('0.6');
    await scene.getByLabel('radius', { exact: true }).press('Tab');
    await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('sphere.radius = 0.6');
    await chooser.selectOption({ label: 'Render' });
    const depths = scene.locator('input[aria-label^="depth · ligne"]');
    await expect(depths).toHaveCount(2);
    await expect(depths.nth(0)).toHaveValue('2');
    await expect(depths.nth(1)).toHaveValue('4');
    await expect(scene.getByRole('button', { name: 'Supprimer ce nœud' })).toHaveCount(0);
    await depths.nth(1).fill('6');
    await depths.nth(1).press('Tab');
    await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('render.depth = 6;');
    expect(await editor.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('render.depth = 2;\nawait render(1);');
    const samples = scene.locator('input[aria-label^="samples · ligne"]');
    await expect(samples).toHaveCount(2);
    await samples.nth(1).fill('3');
    await samples.nth(1).press('Tab');
    await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('await render(3);');
    const beforeMove = await editor.evaluate(element => (element as HTMLElement & { script: string }).script);
    await expect(graphs.getByRole('button', { name: 'Move earlier' })).toBeDisabled();
    expect(await editor.evaluate(element => (element as HTMLElement & { script: string }).script)).toBe(beforeMove);
    await chooser.selectOption('surface');
    await expect(scene.getByRole('button', { name: 'Ouvrir le graphe shader' })).toBeVisible();
    await scene.getByRole('button', { name: 'Afficher le graphe' }).tap();
    await expect(scene.getByLabel('Graphe des nœuds : glisser pour déplacer, molette pour zoomer, glisser d’une sortie vers une entrée pour connecter')).toBeVisible();
    await expect(scene.getByRole('button', { name: /Mini-carte du graphe/ })).toBeVisible();
    await expect(scene.getByRole('button', { name: 'Centrer le nœud sélectionné' })).toBeEnabled();
    await scene.getByRole('button', { name: 'Agrandir le graphe en plein écran' }).tap();
    expect(await scene.boundingBox()).toMatchObject({ x: 0, y: 0, width: 390, height: 844 });
    await scene.getByRole('button', { name: 'Afficher le formulaire' }).tap();
    await expect(chooser).toHaveValue('surface');
    await scene.getByRole('button', { name: 'Ouvrir le graphe shader' }).tap();
    await expect(page.getByRole('dialog', { name: 'Graphe en plein écran' })).toHaveCount(0);
    await expect(scriptGraph.getByLabel('Choisir un nœud du graphe')).toHaveValue('surface');
    await scriptGraph.getByRole('button', { name: 'Afficher le formulaire' }).tap();
    await scriptGraph.getByLabel('Choisir un nœud du graphe').selectOption('blend');
    await scriptGraph.getByLabel('fg 1', { exact: true }).fill('0.4');
    await scriptGraph.getByLabel('fg 1', { exact: true }).press('Tab');
    await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('blend.fg = [0.4, 0.35, 0.1]');
    await scriptGraph.getByRole('button', { name: 'Agrandir le graphe en plein écran' }).tap();
    await scriptGraph.getByRole('button', { name: 'Render view' }).tap();
    await expect(page.getByRole('dialog', { name: 'Graphe en plein écran' })).toHaveCount(0);
    await expect(page.locator('#view')).toBeVisible();
  } finally {
    await browser.close();
  }
});
