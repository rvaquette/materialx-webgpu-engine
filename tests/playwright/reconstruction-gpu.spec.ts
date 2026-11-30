import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test.use({
  channel: 'chrome',
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] },
});

test('compare une scène validée dans le moteur', async ({ page }) => {
  test.skip(process.env['MX_RUN_RECONSTRUCTION_GPU'] !== '1', 'Test GPU exécuté sur demande.');
  test.setTimeout(240_000);
  await page.goto(`/reconstruction.html#${'a'.repeat(64)}`);
  await page.locator('#image').setInputFiles('docs/images/p31/p31-rendu-export.png');
  await expect(page.locator('#status')).toContainText('Image chargée');
  const box = await page.locator('#selection').boundingBox();
  if (!box) throw new Error('Canvas absent');
  await page.locator('#label').fill('sphère');
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.65);
  await page.mouse.up();
  await page.locator('#scene').fill(JSON.stringify({
    version: 1, camera: { eye: [3, 2, 4], target: [0, 0.5, 0], fov: 42 },
    light: { position: [-2, 4, 3], color: [1, 1, 1], intensity: 30 },
    ground: { enabled: false, color: [0.2, 0.2, 0.2], size: 5 },
    objects: [{
      id: 'sphere', target: 'objet1', kind: 'sphere', position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
      color: [0.1, 0.4, 0.7], roughness: 0.3, metalness: 0, confidence: 'low', reason: 'hypothèse manuelle',
    }], unsupported: [],
  }));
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
  const script = await editor.evaluate(element => (element as HTMLElement & { script: string }).script);
  expect(script).toContain('object_sphere = new Sphere()');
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
  expect(project.stage.usda).toContain('object_sphere');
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
