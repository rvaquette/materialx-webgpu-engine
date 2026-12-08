import { readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import type { Project } from '../../src/project.ts';
import { strFromU8, unzipSync } from 'three/addons/libs/fflate.module.js';

test('project resources report missing files and unsupported substitutions', async ({ page }) => {
  await page.route('**/__project_assets_test__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.route('**/missing.png', route => route.fulfill({ status: 404, body: 'missing' }));
  await page.goto('/__project_assets_test__');
  const errors = await page.evaluate(async () => {
    const { ProjectAssetCollector } = await (new Function('return import("/src/project-assets.ts")')() as Promise<typeof import('../../src/project-assets.ts')>);
    const collector = new ProjectAssetCollector();
    const errors: string[] = [];
    for (const file of ['missing.png', 'tile.<UDIM>.png']) {
      try {
        await collector.xml(`<materialx><image><input type="filename" name="file" value="${file.replace('<', '&lt;').replace('>', '&gt;')}"/></image></materialx>`,
          new URL('/models/material.mtlx', location.href).href);
      } catch (error) { errors.push(String(error)); }
    }
    return errors;
  });
  expect(errors[0]).toContain('Texture inaccessible');
  expect(errors[0]).toContain('missing.png');
  expect(errors[1]).toContain('substitution non prise en charge');
});

test('assistant checks codecs and reports progress, cancellation and errors on mobile', async ({ page }) => {
  const html = readFileSync('index.html', 'utf8');
  const dialog = html.match(/<dialog id="export-dialog"[\s\S]*?<\/dialog>/)?.[0];
  const taskDialog = html.match(/<dialog id="tasks-dialog"[\s\S]*?<\/dialog>/)?.[0];
  if (!dialog || !taskDialog) throw new Error('Dialog missing');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/__export_assistant_test__', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><button id="open-export">Exporter</button><button id="mobile-export">Exporter mobile</button><button id="open-tasks">Tâches</button>${dialog}${taskDialog}`,
  }));
  await page.goto('/__export_assistant_test__');
  await page.evaluate(async () => {
    const { bindExportAssistant } = await (new Function('return import("/src/ui/export-assistant.ts")')() as Promise<typeof import('../../src/ui/export-assistant.ts')>);
    const { TaskCenter } = await (new Function('return import("/src/ui/tasks.ts")')() as Promise<typeof import('../../src/ui/tasks.ts')>);
    const tasks = new TaskCenter(document.querySelector<HTMLDialogElement>('#tasks-dialog')!, [document.querySelector<HTMLButtonElement>('#open-tasks')!]);
    const testWindow = window as typeof window & {
      progress: (text: string) => void; calls: string[];
      setDisney: (state: 'compiling' | 'ready' | 'error', samples: number) => void;
    };
    testWindow.calls = [];
    let width = 128;
    let disneyState: 'compiling' | 'ready' | 'error' | undefined;
    let disneySamples = 0;
    testWindow.setDisney = (state, samples) => { disneyState = state; disneySamples = samples; };
    testWindow.progress = bindExportAssistant({
      tasks,
      context: () => ({
        backend: disneyState ? 'disney' : 'raster', width, height: width, outputFormat: 'bgra8unorm', busy: false,
        ...(disneyState ? { disneyState, disneySamples } : {}),
      }),
      resize: async size => { width = typeof size === 'number' ? size : 1024; },
      codec: async format => format === 'webm',
      run: async (request, signal) => {
        testWindow.calls.push(`${request.kind}:${request.format}`);
        if (request.kind === 'image') throw new Error('échec simulé');
        testWindow.progress('Vidéo : image 1 / 24...');
        await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('abort')), { once: true }));
      },
    });
  });
  await page.locator('#mobile-export').click();
  await page.locator('#export-resolution').selectOption('256');
  await expect(page.locator('#export-status')).toContainText('Render resolution changed');
  await expect(page.locator('#export-resolution')).toHaveValue('256');
  await page.locator('#export-kind').selectOption('video');
  await expect(page.locator('#export-capabilities')).toContainText('Codec unavailable');
  await expect(page.locator('#export-submit')).toBeDisabled();
  await page.locator('#export-format').selectOption('webm');
  await expect(page.locator('#export-capabilities')).toContainText('Available');
  await page.locator('#export-submit').click();
  await expect(page.locator('#export-status')).toContainText('image 1 / 24');
  await expect(page.locator('#export-close')).toBeEnabled();
  await page.locator('#export-tasks').click();
  const videoTask = page.locator('.task-card').filter({ hasText: 'Export video' });
  await expect(videoTask).toContainText('Running');
  await expect(videoTask).toContainText('image 1 / 24');
  await videoTask.getByRole('button', { name: 'Stop' }).click();
  await expect(videoTask).toContainText('Stopped');
  await page.locator('[data-tasks-close]').click();
  await page.locator('#mobile-export').click();
  await page.locator('#export-kind').selectOption('image');
  await page.locator('#export-submit').click();
  await expect(page.locator('#export-status')).toContainText('échec simulé');
  await page.locator('#export-tasks').click();
  await expect(page.locator('.task-card').filter({ hasText: 'Export image' })).toContainText('Error');
  await page.locator('[data-tasks-close]').click();
  await page.locator('#mobile-export').click();
  expect(await page.evaluate(() => (window as typeof window & { calls: string[] }).calls)).toEqual(['video:webm', 'image:png']);
  await page.evaluate(() => (window as typeof window & { setDisney: (state: 'error' | 'ready', samples: number) => void }).setDisney('error', 0));
  await expect(page.locator('#export-capabilities')).toContainText('Disney tracer has failed');
  await expect(page.locator('#export-submit')).toBeDisabled();
  await page.evaluate(() => (window as typeof window & { setDisney: (state: 'error' | 'ready', samples: number) => void }).setDisney('ready', 0));
  await expect(page.locator('#export-capabilities')).toContainText('first frame');
  await expect(page.locator('#export-submit')).toBeDisabled();
  await page.evaluate(() => (window as typeof window & { setDisney: (state: 'error' | 'ready', samples: number) => void }).setDisney('ready', 1));
  await expect(page.locator('#export-submit')).toBeEnabled();
  await page.locator('#export-close').click();
  await expect(page.locator('#export-dialog')).not.toBeVisible();
});

test('real raster image and encoded video are downloaded by the assistant', async ({ baseURL }) => {
  const downloadsPath = resolve('test-results', `export-assistant-downloads-${crypto.randomUUID()}`);
  await mkdir(downloadsPath, { recursive: true });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true, downloadsPath, args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'] });
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(new URL('/?res=128', baseURL).href);
    await expect(page.locator('#open-export')).toBeEnabled({ timeout: 90_000 });
    await page.locator('#open-export').click();
    await expect(page.locator('#export-submit')).toBeEnabled({ timeout: 90_000 });
    await page.locator('#export-resolution').selectOption('256');
    await expect(page.locator('#export-status')).toContainText('Render resolution changed', { timeout: 60_000 });
    await expect(page.locator('#export-submit')).toBeEnabled();
    const imageDownload = page.waitForEvent('download');
    await page.locator('#export-submit').click();
    const image = await imageDownload;
    expect(image.suggestedFilename()).toBe('export.png');
    const png = readFileSync((await image.path())!);
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect([...png.subarray(16, 24)]).toEqual([0, 0, 1, 0, 0, 0, 1, 0]);
    await expect(page.locator('#export-status')).toContainText('téléchargement');
    await page.locator('#export-kind').selectOption('video');
    await page.locator('#export-start').fill('0');
    await page.locator('#export-end').fill('2');
    await page.locator('#export-fps').fill('12');
    await expect(page.locator('#export-capabilities')).toContainText('Disponible', { timeout: 30_000 });
    const invalid = await page.locator('#export-form').evaluate(form => [...(form as HTMLFormElement).elements]
      .filter(element => element instanceof HTMLInputElement && !element.validity.valid)
      .map(element => `${element.id}: ${(element as HTMLInputElement).validationMessage}`));
    expect(invalid).toEqual([]);
    const videoDownload = page.waitForEvent('download', { timeout: 90_000 }).catch(() => undefined);
    await page.locator('#export-submit').click();
    await expect(page.locator('#export-status')).toContainText('téléchargement de export.mp4', { timeout: 60_000 });
    const video = await videoDownload;
    expect(video).toBeDefined();
    if (!video) throw new Error('Video download missing');
    expect(video.suggestedFilename()).toBe('export.mp4');
    const bytes = readFileSync((await video.path())!);
    expect(bytes.length).toBeGreaterThan(100);
    expect(String.fromCharCode(...bytes.subarray(4, 8))).toBe('ftyp');
    await expect(page.locator('#export-status')).toContainText('téléchargement');
  } finally {
    await browser?.close();
    await rm(downloadsPath, { recursive: true, force: true });
  }
});

test('exports GLB and USD and saves and reopens a project', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const downloadsPath = resolve('test-results', `export-assistant-scene-${crypto.randomUUID()}`);
  await mkdir(downloadsPath, { recursive: true });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true, downloadsPath, args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'] });
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(new URL('/?res=128', baseURL).href);
    await expect(page.locator('#open-export')).toBeEnabled({ timeout: 90_000 });
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await page.locator('#open-export').click();
    await expect(page.locator('#export-kind option')).toHaveCount(3);
    await expect(page.locator('#export-kind option[value="project"]')).toHaveCount(0);
    await page.locator('#export-close').click();
    await page.locator('#workflow-project').click();
    await page.locator('#project-name').fill('../invalid');
    await page.locator('#save-project').click();
    await expect(page.locator('#project-status')).toContainText('nom de fichier valide');
    await page.locator('#project-name').fill('scene');
    const externalDownload = page.waitForEvent('download', { timeout: 120_000 });
    await page.locator('#save-project').click();
    const externalProject = await externalDownload;
    await expect(page.locator('#project-status')).toContainText('Scène externe référencée');
    const externalChooser = page.waitForEvent('filechooser');
    await page.locator('#open-project').click();
    await (await externalChooser).setFiles((await externalProject.path())!);
    await expect(page.locator('#project-status')).toContainText('Projet ouvert.', { timeout: 90_000 });
    await expect(page.locator('#project-status')).toContainText('dépendances transitives');
    await page.locator('#close-project').click();

    await page.locator('#workflow-create').click();
    const editor = page.locator('#script-editor-panel');
    await expect(editor).toBeVisible();
    const script = `surface = new StandardSurface();
surface.base_color = [0.2, 0.4, 0.7];
new Cube({ size: 1, material: surface });
new DistantLight({ rotate: [0, 0, 0], intensity: 2 });
await render();
const sun = lights().find(light => light.type === "distant");
await setLight(sun.path, { transform: transform({ rotate: [0, 90, 0] }) });
await render();`;
    await editor.evaluate((element, code) => { (element as HTMLElement & { script: string }).script = code; }, script);
    const result = await page.evaluate(async code => {
      const run = (globalThis as typeof globalThis & {
        __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
      }).__mxRunScript;
      return run(code);
    }, script);
    expect(result.ok, result.message).toBe(true);

    await page.locator('#open-material-graph').click();
    await page.getByRole('toolbar', { name: 'Material tools' }).getByRole('button', { name: 'Layout and export' }).click();
    await expect(page.locator('#export-material-graph')).toBeVisible({ timeout: 60_000 });
    const materialDownload = page.waitForEvent('download', { timeout: 60_000 });
    await page.locator('#export-material-graph').click();
    const materialFile = await materialDownload;
    await expect(page.locator('#material-graph-export-status')).toContainText('Téléchargement lancé');
    await page.locator('#open-tasks').click();
    const materialTask = page.locator('.task-card').filter({ hasText: 'Export matériau' }).first();
    await expect(materialTask).toContainText('Finished');
    await expect(materialTask).toContainText(materialFile.suggestedFilename());
    await page.locator('[data-tasks-close]').click();
    await page.locator('#material-graph header button').click();

    await page.locator('#open-export').click();
    const exportFile = async (format: string, filename: string): Promise<{ bytes: Uint8Array; path: string }> => {
      await page.locator('#export-kind').selectOption('scene');
      await page.locator('#export-format').selectOption(format);
      await expect(page.locator('#export-submit')).toBeEnabled({ timeout: 60_000 });
      const pending = page.waitForEvent('download', { timeout: 120_000 }).catch(() => undefined);
      await page.locator('#export-submit').click();
      await expect(page.locator('#export-status')).toContainText(/Export complete|Export failed/, { timeout: 120_000 });
      await expect(page.locator('#export-status')).toContainText(`téléchargement de ${filename}`);
      const download = await pending;
      expect(download).toBeDefined();
      if (!download) throw new Error(`Missing download: ${filename}`);
      expect(download.suggestedFilename()).toBe(filename);
      const path = (await download.path())!;
      return { bytes: readFileSync(path), path };
    };

    await page.locator('#export-kind').selectOption('scene');
    await expect(page.locator('#export-capabilities')).toContainText('ne conserve pas l’éclairage ambiant');
    const { bytes: glb } = await exportFile('glb', 'export.glb');
    const glbHeader = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    expect([...glb.subarray(0, 4)]).toEqual([0x67, 0x6c, 0x54, 0x46]);
    expect(glbHeader.getUint32(4, true)).toBe(2);
    expect(glbHeader.getUint32(8, true)).toBe(glb.length);
    expect(glbHeader.getUint32(16, true)).toBe(0x4e4f534a);
    const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + glbHeader.getUint32(12, true)))) as {
      meshes?: { primitives: { attributes: { POSITION?: number } }[] }[];
      buffers?: unknown[];
      nodes?: { matrix?: number[]; extensions?: { KHR_lights_punctual?: { light: number } } }[];
      animations?: unknown[];
    };
    expect(gltf.meshes?.some(mesh => mesh.primitives.some(primitive => primitive.attributes.POSITION !== undefined))).toBe(true);
    expect(gltf.buffers?.length).toBeGreaterThan(0);
    const light = gltf.nodes?.find(node => node.extensions?.KHR_lights_punctual);
    expect(light?.matrix).toHaveLength(16);
    expect(-light!.matrix![8]!).toBeCloseTo(-1, 4);
    expect(-light!.matrix![9]!).toBeCloseTo(0, 4);
    expect(-light!.matrix![10]!).toBeCloseTo(0, 4);
    expect(gltf.animations ?? []).toHaveLength(0);

    const { bytes: usdZip } = await exportFile('usd.zip', 'export.usd.zip');
    expect([...usdZip.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const entries = unzipSync(usdZip);
    expect(entries['scene.usda']).toBeDefined();
    const usd = strFromU8(entries['scene.usda']!);
    expect(usd).toContain('#usda 1.0');
    expect(usd).toContain('def Mesh');
    expect(usd).toContain('faceVertexIndices');
    expect(Object.keys(entries).some(path => path.endsWith('.mtlx'))).toBe(true);
    expect(Object.entries(entries).some(([path, bytes]) =>
      path.endsWith('.png') && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71)).toBe(true);

    await page.locator('#export-close').click();
    await page.locator('#workflow-project').click();
    await page.locator('#project-name').fill('atelier');
    const pendingProject = page.waitForEvent('download', { timeout: 120_000 });
    await page.locator('#save-project').click();
    const projectDownload = await pendingProject;
    expect(projectDownload.suggestedFilename()).toBe('atelier.mxproject');
    await expect(page.locator('#project-status')).toContainText('Projet enregistré');
    const projectPath = (await projectDownload.path())!;
    const projectBytes = readFileSync(projectPath);
    const projectText = new TextDecoder().decode(projectBytes);
    const project: Project = JSON.parse(projectText);
    expect(project.format).toBe('materialx-webgpu-project');
    expect(project.version).toBe(2);
    expect(project.source).toEqual({ kind: 'script' });
    expect(project.script).toBe(script);
    expect(project.stage.usda).toContain('Cube');
    expect(project.stage.materials.length).toBeGreaterThan(0);
    expect(project.scene.camera).toBeDefined();
    expect(project.scene.lights.length).toBeGreaterThan(0);
    await page.locator('#close-project').click();
    await editor.evaluate(element => { (element as HTMLElement & { script: string }).script = '// changed'; });
    await page.locator('#workflow-project').click();
    const invalidProjectPath = resolve(downloadsPath, 'invalid.mxproject');
    await writeFile(invalidProjectPath, '{');
    let chooser = page.waitForEvent('filechooser');
    await page.locator('#open-project').click();
    await (await chooser).setFiles(invalidProjectPath);
    await expect(page.locator('#project-status')).toContainText('JSON invalide', { timeout: 60_000 });
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
    chooser = page.waitForEvent('filechooser');
    await page.locator('#open-project').click();
    await (await chooser).setFiles(projectPath);
    await expect(page.locator('#project-status')).toContainText('Projet ouvert.', { timeout: 60_000 });
    await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script), { timeout: 60_000 }).toBe(script);
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
    await page.locator('#close-project').click();

    const localGlb = resolve(downloadsPath, 'scene.glb');
    await writeFile(localGlb, glb);
    await page.locator('#local-scene-files').setInputFiles(localGlb);
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await page.locator('#workflow-project').click();
    await page.locator('#project-name').fill('portable-gltf');
    const gltfDownload = page.waitForEvent('download', { timeout: 120_000 });
    await page.locator('#save-project').click();
    const gltfProject = await gltfDownload;
    await expect(page.locator('#project-status')).toContainText('Fichiers glTF incorporés');
    const gltfProjectPath = (await gltfProject.path())!;
    const saved: Project = JSON.parse(readFileSync(gltfProjectPath, 'utf8'));
    expect(saved.source?.kind).toBe('gltf');
    expect(JSON.stringify(saved)).not.toContain('blob:');

    const isolated = await browser.newContext({ acceptDownloads: true });
    const otherPage = await isolated.newPage();
    await otherPage.goto(new URL('/?res=128', baseURL).href);
    await expect(otherPage.locator('#workflow-project')).toBeEnabled({ timeout: 90_000 });
    await expect(otherPage.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await otherPage.locator('#workflow-project').click();
    const otherChooser = otherPage.waitForEvent('filechooser');
    await otherPage.locator('#open-project').click();
    await (await otherChooser).setFiles(gltfProjectPath);
    await expect(otherPage.locator('#project-status')).toContainText('Projet ouvert.', { timeout: 90_000 });
    await expect(otherPage.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await otherPage.locator('#project-name').fill('portable-reopened');
    const resaved = otherPage.waitForEvent('download', { timeout: 120_000 });
    await otherPage.locator('#save-project').click();
    const reopened: Project = JSON.parse(readFileSync((await (await resaved).path())!, 'utf8'));
    expect(reopened.source?.kind).toBe('gltf');
    expect(reopened.materials.length).toBeGreaterThan(0);
    await isolated.close();
  } finally {
    await browser?.close();
    await rm(downloadsPath, { recursive: true, force: true });
  }
});

test('a textured script project opens without its original texture in an isolated context', async ({ baseURL }, testInfo) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'] });
  try {
    const first = await browser.newContext({ acceptDownloads: true });
    const page = await first.newPage();
    await page.goto(new URL('/?res=128', baseURL).href);
    await expect(page.locator('#workflow-project')).toBeEnabled({ timeout: 90_000 });
    const script = readFileSync('examples/scripts/p33-projet-portable.js', 'utf8').replace('await save("p33-projet-portable.png");', '');
    await page.locator('#workflow-create').click();
    await page.locator('#script-editor-panel').evaluate((element, code) => {
      (element as HTMLElement & { script: string }).script = code;
    }, script);
    const result = await page.evaluate(async code => (globalThis as typeof globalThis & {
      __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
    }).__mxRunScript(code), script);
    expect(result.ok, result.message).toBe(true);
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    const before = await page.locator('#view').screenshot({ path: testInfo.outputPath('before.png') });
    await page.locator('#workflow-project').click();
    const download = page.waitForEvent('download', { timeout: 90_000 });
    await page.locator('#save-project').click();
    const path = (await (await download).path())!;
    const saved: Project = JSON.parse(readFileSync(path, 'utf8'));
    expect(saved.stage.materials.some(([, xml]) => xml.includes('data:image/png;base64,'))).toBe(true);

    const second = await browser.newContext({ acceptDownloads: true });
    await second.route('**/scenes/mtlx-library/nodes/image/textures/grid.png', route => route.abort());
    const other = await second.newPage();
    await other.goto(new URL('/?res=128', baseURL).href);
    await expect(other.locator('#workflow-project')).toBeEnabled({ timeout: 90_000 });
    await expect(other.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await other.locator('#workflow-project').click();
    const chooser = other.waitForEvent('filechooser');
    await other.locator('#open-project').click();
    await (await chooser).setFiles(path);
    await expect(other.locator('#project-status')).toContainText('Projet ouvert.', { timeout: 90_000 });
    await expect(other.locator('#project-dialog')).not.toBeVisible();
    await expect(other.locator('#canvas-container')).toBeVisible();
    await other.locator('#workflow-create').click();
    await expect(other.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    const after = await other.locator('#view').screenshot({ path: testInfo.outputPath('after.png') });
    expect(after.length === before.length && after.every((value: number, index: number) => value === before[index])).toBe(true);
    await second.close();
    await first.close();
  } finally { await browser.close(); }
});

test('a local glTF project includes external buffers and rejects missing ones', async ({ baseURL }, testInfo) => {
  test.setTimeout(300_000);
  const gltfPath = testInfo.outputPath('scene.gltf');
  const binPath = testInfo.outputPath('triangle.bin');
  const binary = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  await writeFile(binPath, new Uint8Array(binary.buffer));
  await writeFile(gltfPath, JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ uri: 'triangle.bin', byteLength: 36 }],
  }));
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'] });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(new URL('/?res=128', baseURL).href);
    await expect(page.locator('#workflow-project')).toBeEnabled({ timeout: 90_000 });
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await page.locator('#local-scene-files').setInputFiles([gltfPath, binPath]);
    await expect(page.locator('#mobile-scene-select option').filter({ hasText: 'Local - scene.gltf' })).toHaveCount(1, { timeout: 90_000 });
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await page.locator('#workflow-project').click();
    const download = page.waitForEvent('download', { timeout: 90_000 });
    await page.locator('#save-project').click();
    const projectPath = (await (await download).path())!;
    const project: Project = JSON.parse(readFileSync(projectPath, 'utf8'));
    expect(project.source?.kind).toBe('gltf');
    if (project.source?.kind !== 'gltf') throw new Error('Expected embedded glTF');
    expect(project.source.files.map(file => file.path).sort()).toEqual(['scene.gltf', 'triangle.bin']);
    const broken = { ...project, source: { ...project.source, files: project.source.files.filter(file => file.path !== 'triangle.bin') } };
    const brokenPath = testInfo.outputPath('missing.mxproject');
    await writeFile(brokenPath, JSON.stringify(broken));
    const context = await browser.newContext();
    const other = await context.newPage();
    await other.goto(new URL('/?res=128', baseURL).href);
    await expect(other.locator('#workflow-project')).toBeEnabled({ timeout: 90_000 });
    await expect(other.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await other.locator('#workflow-project').click();
    let chooser = other.waitForEvent('filechooser');
    await other.locator('#open-project').click();
    await (await chooser).setFiles(brokenPath);
    await expect(other.locator('#project-status')).toContainText('Missing or ambiguous glTF resource', { timeout: 90_000 });
    chooser = other.waitForEvent('filechooser');
    await other.locator('#open-project').click();
    await (await chooser).setFiles(projectPath);
    await expect(other.locator('#project-status')).toContainText('Projet ouvert.', { timeout: 90_000 });
    const externalPath = testInfo.outputPath('external.mxproject');
    await writeFile(externalPath, JSON.stringify({ ...project, source: {
      kind: 'external', url: new URL('/missing-project.usda', baseURL).href,
    } }));
    await other.route('**/missing-project.usda', route => route.fulfill({ status: 404 }));
    chooser = other.waitForEvent('filechooser');
    await other.locator('#open-project').click();
    await (await chooser).setFiles(externalPath);
    await expect(other.locator('#project-status')).toContainText('Scène externe inaccessible', { timeout: 90_000 });
    await expect(other.locator('#project-status')).toContainText('HTTP 404');
    await context.close();
  } finally { await browser.close(); }
});
