import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Project } from '../../src/project.ts';
import { reconstructionGlb } from '../fixtures/reconstruction-glb.mjs';

const pilot: { cases: Record<string, {
  reference: string;
  targets: Array<{ id: string; label: string; rect: number[] }>;
  trials: Array<{ scene: { objects: Array<{ id: string; target: string }>; unsupported: Array<{ id: string }> } }>;
}> } = JSON.parse(readFileSync('docs\\reconstruction-p36-pilot.json', 'utf8'));

test.use({
  channel: 'chrome',
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] },
});

const meshCases = [{ label: 'un GLB multi-objets texturé', bytes: () => reconstructionGlb(['objet1', 'objet2']) }];
const generatedGlb = process.env['MX_RECONSTRUCTION_GLB'];
if (generatedGlb) meshCases.push({ label: 'le GLB réel TripoSR', bytes: () => readFileSync(generatedGlb) });

test('arrête un script en pause, refuse les exécutions concurrentes puis autorise la relance', async ({ page }) => {
  test.skip(process.env['MX_RUN_RECONSTRUCTION_GPU'] !== '1', 'Test GPU exécuté sur demande.');
  await page.goto('/?res=128&backend=raster');
  await page.waitForFunction(() => typeof Reflect.get(window, '__mxCancelScript') === 'function', null, { timeout: 90_000 });
  const result = await page.evaluate(async () => {
    const run = Reflect.get(window, '__mxRunScript') as (code: string) => Promise<{ ok: boolean; message?: string }>;
    const control = Reflect.get(window, '__mxControl') as (action: 'pause' | 'resume') => boolean;
    const cancel = Reflect.get(window, '__mxCancelScript') as () => boolean;
    control('pause');
    const pending = run('await render();');
    const concurrent = await run('await render();');
    const cancelled = cancel();
    const stopped = await pending;
    const restarted = await run('await render();');
    return { concurrent, cancelled, stopped, restarted, idleCancel: cancel() };
  });
  expect(result.concurrent.ok).toBe(false);
  expect(result.concurrent.message).toContain('déjà en cours');
  expect(result.cancelled).toBe(true);
  expect(result.stopped.ok).toBe(false);
  expect(result.restarted.ok, result.restarted.message).toBe(true);
  expect(result.idleCancel).toBe(false);
});

for (const sample of meshCases) test(`importe ${sample.label} et rouvre son projet portable`, async ({ page, browser }, testInfo) => {
  test.skip(process.env['MX_RUN_RECONSTRUCTION_GPU'] !== '1', 'Test GPU exécuté sur demande.');
  test.setTimeout(300_000);
  const glb = sample.bytes();
  await page.goto('/?res=128&backend=raster');
  await page.waitForFunction(() => typeof Reflect.get(window, '__mxImportGltf') === 'function', null, { timeout: 180_000 });
  const imported = await page.evaluate(async data => {
    const load = Reflect.get(window, '__mxImportGltf') as (files: File[]) => Promise<{ ok: boolean; message?: string }>;
    return load([new File([new Uint8Array(data)], 'reconstruction.glb', { type: 'model/gltf-binary' })]);
  }, [...glb]);
  expect(imported.ok, imported.message).toBe(true);
  await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
  if (generatedGlb && sample.label === 'le GLB réel TripoSR') await page.locator('#view').screenshot({ path: testInfo.outputPath('triposr-render.png') });
  await page.locator('#workflow-project').click();
  await page.locator('#project-name').fill('p36-maillages');
  const downloaded = page.waitForEvent('download', { timeout: 120_000 });
  await page.locator('#save-project').click();
  const path = await (await downloaded).path();
  if (!path) throw new Error('Projet non téléchargé');
  await expect(page.locator('#project-status')).toContainText('Fichiers glTF incorporés');
  const project: Project = JSON.parse(readFileSync(path, 'utf8'));
  expect(project.version).toBe(2);
  expect(project.source?.kind).toBe('gltf');
  if (project.source?.kind !== 'gltf') throw new Error('Source glTF absente');
  expect(project.source.files).toHaveLength(1);
  expect(project.source.files[0]!.data).toMatch(/^data:.*;base64,/);
  expect(JSON.stringify(project)).not.toContain('blob:');
  const encoded = project.source.files[0]!.data.split(',')[1]!;
  expect([...Uint8Array.from(atob(encoded), character => character.charCodeAt(0))]).toEqual([...glb]);
  const nodes = project.materials.flatMap(([, material]) => material.graph.nodes);
  expect(nodes.some(node => node.category === 'gltf_pbr')).toBe(true);
  expect(nodes.some(node => node.category === 'image' && node.inputs.some(input =>
    input.type === 'filename' && input.source.kind === 'value' && input.source.value.startsWith('data:image/png;base64,')))).toBe(true);

  const context = await browser.newContext({ acceptDownloads: true });
  try {
    const reopened = await context.newPage();
    await reopened.goto('/?res=128&backend=raster');
    await expect(reopened.locator('#workflow-project')).toBeEnabled({ timeout: 120_000 });
    await expect(reopened.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 120_000 });
    await reopened.locator('#workflow-project').click();
    const chooser = reopened.waitForEvent('filechooser');
    await reopened.locator('#open-project').click();
    await (await chooser).setFiles(path);
    await expect(reopened.locator('#project-status')).toContainText('Projet ouvert.', { timeout: 120_000 });
    await reopened.locator('#close-project').click();
    const result = await reopened.evaluate(async () => {
      const run = Reflect.get(window, '__mxRunScript') as (code: string) => Promise<{ ok: boolean; message?: string }>;
      return run('await render();');
    });
    expect(result.ok, result.message).toBe(true);
  } finally { await context.close(); }
});

for (const [name, sample] of Object.entries(pilot.cases)) test(`rouvre la proposition ${name} du corpus dans le moteur`, async ({ page }) => {
  test.skip(process.env['MX_RUN_RECONSTRUCTION_GPU'] !== '1', 'Test GPU exécuté sur demande.');
  test.setTimeout(240_000);
  await page.goto(`/reconstruction.html#${'a'.repeat(64)}`);
  await page.locator('#image').setInputFiles(sample.reference.replaceAll('/', '\\'));
  await expect(page.locator('#status')).toContainText('Image chargée');
  for (const target of sample.targets) {
    await page.locator('#label').fill(target.label);
    const box = await page.locator('#selection').boundingBox();
    if (!box) throw new Error('Canvas absent');
    const [x, y, width, height] = target.rect;
    if (x === undefined || y === undefined || width === undefined || height === undefined) throw new Error('Rectangle invalide');
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * (x + width), box.y + box.height * (y + height));
    await page.mouse.up();
  }
  const proposal = structuredClone(sample.trials.at(-1)?.scene);
  if (!proposal) throw new Error('Proposition absente');
  const targetIds = new Map(sample.targets.map((target, index) => [target.id, `objet${index + 1}`]));
  for (const object of proposal.objects) {
    const mapped = targetIds.get(object.target);
    if (!mapped) throw new Error(`Sélection absente : ${object.target}`);
    object.target = mapped;
  }
  for (const item of proposal.unsupported) {
    const mapped = targetIds.get(item.id);
    if (!mapped) throw new Error(`Sélection absente : ${item.id}`);
    item.id = mapped;
  }
  await page.getByText('JSON avancé').click();
  await page.locator('#scene').fill(JSON.stringify(proposal));
  const frame = await page.locator('#viewer').elementHandle().then(handle => handle?.contentFrame());
  if (!frame) throw new Error('Moteur indisponible');
  await frame.waitForFunction(() => typeof Reflect.get(window, '__mxRunScript') === 'function', null, { timeout: 180_000 });
  await page.locator('#compare').click();
  await expect(page.locator('#status')).toContainText('Rendu terminé', { timeout: 120_000 });
  await expect(page.locator('#open-editor')).toBeVisible();
  const popupPromise = page.waitForEvent('popup');
  await page.locator('#open-editor').click();
  const editorPage = await popupPromise;
  const editor = editorPage.locator('#script-editor-panel');
  await expect(editor).toBeVisible({ timeout: 120_000 });
  await expect(editorPage.locator('#workflow-project')).toBeEnabled({ timeout: 120_000 });
  await expect(editorPage.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 120_000 });
  const script = await editor.evaluate(element => (element as HTMLElement & { script: string }).script);
  for (const object of proposal.objects) expect(script).toContain(`object_${object.id} = new `);
  await editorPage.getByTestId('script-apply').click();
  await expect(editorPage.getByTestId('script-status')).toContainText('Script exécuté.', { timeout: 120_000 });
  await expect(editorPage.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 120_000 });
  await editorPage.locator('#workflow-project').click();
  await editorPage.locator('#project-name').fill('reconstruction');
  const downloadPromise = editorPage.waitForEvent('download', { timeout: 120_000 });
  await editorPage.locator('#save-project').click();
  const download = await downloadPromise;
  await expect(editorPage.locator('#project-status')).toContainText('Projet enregistré', { timeout: 120_000 });
  const projectPath = await download.path();
  if (!projectPath) throw new Error('Projet non téléchargé');
  const project = JSON.parse(readFileSync(projectPath, 'utf8')) as {
    script: string; stage: { usda: string; materials: unknown[] };
  };
  expect(project.script).toBe(script);
  for (const object of proposal.objects) expect(project.stage.usda).toContain(`object_${object.id}`);
  expect(project.stage.materials.length).toBeGreaterThan(0);
  const chooserPromise = editorPage.waitForEvent('filechooser');
  await editorPage.locator('#open-project').click();
  await (await chooserPromise).setFiles(projectPath);
  await expect(editorPage.locator('#project-status')).toContainText('Projet ouvert.', { timeout: 120_000 });
  await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script)).toBe(script);
  await editorPage.locator('#close-project').click();
  const rerender = await editorPage.evaluate(async () => {
    const run = Reflect.get(window, '__mxRunScript') as (code: string) => Promise<{ ok: boolean; message?: string }>;
    return run('await render();');
  });
  expect(rerender.ok, rerender.message).toBe(true);
});
