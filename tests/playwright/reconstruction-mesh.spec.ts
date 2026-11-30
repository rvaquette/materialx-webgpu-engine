import { expect, test, type Page } from '@playwright/test';
import { reconstructionGlb } from '../fixtures/reconstruction-glb.mjs';

test('affiche la préparation Hunyuan et désactive la génération sans soumettre d’image', async ({ page }) => {
  let calls = 0;
  await page.route('**/__reconstruction/**', route => {
    calls++;
    expect(new URL(route.request().url()).pathname).toBe('/__reconstruction/mesh/diagnose');
    expect(route.request().postDataJSON()).toEqual({});
    return route.fulfill({ json: {
      backend: 'hunyuan3d21', mode: 'preparation', ready: false, inferenceEnabled: false,
      root: 'D:\\Hunyuan3D-2.1', gpus: [{ name: 'NVIDIA T500', memoryMiB: 2048 }],
      issues: ['Python dédié non configuré.', 'VRAM insuffisante.'],
      warning: 'Aucun import du code Hunyuan ni téléchargement.',
    } });
  });
  await page.goto(`/reconstruction.html#${'a'.repeat(64)}`);
  await page.locator('#mesh-diagnose').click();
  await expect(page.locator('#mesh-status')).toContainText('préparation uniquement');
  await expect(page.locator('#mesh-status')).toContainText('D:\\Hunyuan3D-2.1');
  await expect(page.locator('#mesh-status')).toContainText('2048 Mio');
  await expect(page.locator('#mesh-status')).toContainText('Python dédié non configuré');
  await expect(page.locator('#mesh-start')).toBeDisabled();
  await expect(page.locator('#mesh-diagnose')).toBeEnabled();
  await expect(page.locator('#mesh-download')).toBeDisabled();
  expect(calls).toBe(1);
});

async function selectOverlappingObjects(page: Page) {
  await page.goto(`/reconstruction.html#${'a'.repeat(64)}`);
  await page.locator('#image').evaluate(async input => {
    const canvas = document.createElement('canvas');
    canvas.width = 100;
    canvas.height = 200;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#00ff00';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      result => result ? resolve(result) : reject(new Error('PNG absent')), 'image/png'));
    const files = new DataTransfer();
    files.items.add(new File([blob], 'portrait.png', { type: 'image/png' }));
    (input as HTMLInputElement).files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#status')).toContainText('Image chargée');
  for (const label of ['premier', 'second']) {
    await page.locator('#label').fill(label);
    const box = await page.locator('#selection').boundingBox();
    if (!box) throw new Error('Sélection absente');
    await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.8);
    await page.mouse.up();
  }
}

test('isole les masques chevauchants et génère un GLB sans contacter Copilot', async ({ page }) => {
  const sent: { id: string; image: string }[] = [];
  let remoteCalls = 0;
  let starts = 0;
  await page.route('**/__reconstruction/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (!path.includes('/mesh/')) { remoteCalls++; return route.fulfill({ status: 500, json: { error: 'Interdit' } }); }
    if (path.endsWith('/start')) {
      starts++;
      sent.push(...route.request().postDataJSON().objects);
      return route.fulfill({ status: 202, json: { id: 'local', state: 'running', total: 2, completed: 0, elapsedMs: 0, phase: 'Inférence' } });
    }
    if (path.endsWith('/status')) return route.fulfill({ json: starts === 1
      ? { id: 'local', state: 'succeeded', total: 2, elapsedMs: 1234 }
      : { id: 'local', state: 'failed', error: 'Mémoire insuffisante' } });
    if (path.endsWith('/cancel')) return route.fulfill({ json: { cancelled: false } });
    if (path.endsWith('/result')) return route.fulfill({ contentType: 'model/gltf-binary', body: reconstructionGlb(['objet1', 'objet2']) });
    return route.fulfill({ status: 404, json: { error: 'Inconnu' } });
  });
  await selectOverlappingObjects(page);
  await page.locator('#mesh-start').click();
  await expect(page.locator('#mesh-status')).toContainText('confirmez');
  expect(starts).toBe(0);
  await page.locator('#mask-target').selectOption('objet1');
  const masked = page.locator('#masked');
  await masked.scrollIntoViewIfNeeded();
  const box = await masked.boundingBox();
  if (!box) throw new Error('Aperçu absent');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const center = () => masked.evaluate((canvas: HTMLCanvasElement) =>
    [...canvas.getContext('2d')!.getImageData(100, 100, 1, 1).data]);
  expect(await center()).toEqual([128, 128, 128, 255]);
  await page.locator('#mask-target').selectOption('objet2');
  expect(await center()).toEqual([0, 255, 0, 255]);
  await expect(page.locator('#consent')).toBeDisabled();
  await page.locator('#mesh-confirm').check();
  await page.locator('#mesh-start').click();
  await expect(page.locator('#mesh-status')).toContainText('GLB texturé disponible');
  expect(sent.map(object => object.id)).toEqual(['objet1', 'objet2']);
  const pixels = await page.evaluate(async images => Promise.all(images.map(async image => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return { width: canvas.width, height: canvas.height,
      center: [...context.getImageData(256, 256, 1, 1).data], margin: [...context.getImageData(0, 0, 1, 1).data] };
  })), sent.map(object => object.image));
  expect(pixels).toEqual([
    { width: 512, height: 512, center: [0, 0, 0, 0], margin: [0, 0, 0, 0] },
    { width: 512, height: 512, center: [0, 255, 0, 255], margin: [0, 0, 0, 0] },
  ]);
  const frame = await page.locator('#viewer').elementHandle().then(handle => handle?.contentFrame());
  if (!frame) throw new Error('Moteur absent');
  await frame.evaluate(() => {
    Object.assign(window, { __mxImportGltf: async (files: File[]) => {
      if (files.length !== 1 || files[0]!.name !== 'reconstruction.glb') throw new Error('Fichier absent');
      return { ok: true };
    } });
  });
  await page.locator('#mesh-import').click();
  await expect(page.locator('#mesh-status')).toContainText('GLB ouvert');
  await expect(page.locator('#comparison-state')).toContainText('pas de placement reconstruit');
  const download = page.waitForEvent('download');
  await page.locator('#mesh-download').click();
  expect((await download).suggestedFilename()).toBe('reconstruction.glb');
  await page.locator('#mesh-confirm').check();
  await page.locator('#mesh-start').click();
  await expect(page.locator('#mesh-status')).toContainText('Mémoire insuffisante');
  await expect(page.locator('#mesh-download')).toBeEnabled();
  await page.locator('#mask-target').selectOption('objet1');
  await page.locator('#reset-mask').click();
  await expect(page.locator('#mesh-download')).toBeDisabled();
  await expect(page.locator('#mesh-status')).toContainText('masques modifiés');
  expect(remoteCalls).toBe(0);
});

test('annule le calcul local et autorise une relance sans publier de résultat', async ({ page }) => {
  let cancelled = false;
  let starts = 0;
  let results = 0;
  await page.route('**/__reconstruction/mesh/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/start')) {
      starts++;
      cancelled = false;
      return route.fulfill({ status: 202, json: { id: 'local', state: 'running', phase: 'Inférence', completed: 0, total: 2, elapsedMs: 0 } });
    }
    if (path.endsWith('/status')) return route.fulfill({ json: {
      id: 'local', state: cancelled ? 'cancelled' : 'running', phase: 'Inférence', completed: 0, total: 2, elapsedMs: 500,
    } });
    if (path.endsWith('/cancel')) { cancelled = true; return route.fulfill({ json: { cancelled: true } }); }
    results++;
    return route.fulfill({ status: 500, json: { error: 'Aucun résultat attendu' } });
  });
  await selectOverlappingObjects(page);
  for (let index = 0; index < 2; index++) {
    await page.locator('#mesh-confirm').check();
    await page.locator('#mesh-start').click();
    await expect(page.locator('#mesh-cancel')).toBeEnabled();
    await page.locator('#mesh-cancel').click();
    await expect(page.locator('#mesh-start')).toBeEnabled();
    await expect(page.locator('#mesh-confirm')).not.toBeChecked();
    await expect(page.locator('#mesh-download')).toBeDisabled();
  }
  expect(starts).toBe(2);
  expect(results).toBe(0);
});
