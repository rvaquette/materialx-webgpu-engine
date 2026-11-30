import { expect, test } from '@playwright/test';

test('signale le serveur de développement sans API ni jeton', async ({ page }) => {
  let requests = 0;
  await page.route('**/__reconstruction/**', route => {
    requests++;
    return route.fulfill({ status: 404, body: 'Not Found' });
  });
  await page.goto('/reconstruction.html');
  await expect(page.locator('#models')).toBeDisabled();
  await expect(page.locator('#server-help')).toContainText('npm run reconstruct');
  expect(requests).toBe(0);
  await page.goto(`/reconstruction.html#${'a'.repeat(64)}`);
  await page.reload();
  await page.locator('#models').click();
  await expect(page.locator('#status')).toContainText('API de reconstruction absente');
  await expect(page.locator('#status')).toContainText('npm run reconstruct');
  expect(requests).toBe(1);
});

test('sélectionne uniquement les objets choisis et préserve les corrections', async ({ page }) => {
  let analyses = 0;
  let sentImage = '';
  await page.route('**/__reconstruction/models', route => route.fulfill({ json: {
    models: [{ id: 'vision', name: 'Vision test', vendor: 'Test', provider: 'Test', warning: '' }],
  } }));
  await page.route('**/__reconstruction/analyse', async route => {
    analyses++;
    const payload = route.request().postDataJSON();
    sentImage = payload.image;
    expect(payload.targets).toHaveLength(2);
    await route.fulfill({ json: { scene: {
      version: 1, camera: { eye: [3, 2, 4], target: [0, 0.5, 0], fov: 42 },
      light: { position: [-2, 4, 3], color: [1, 1, 1], intensity: 30 },
      ground: { enabled: false, color: [0.2, 0.2, 0.2], size: 5 },
      objects: [{
        id: 'sphere', target: 'objet1', kind: 'sphere', position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
        color: [0.1, 0.4, 0.7], roughness: 0.3, metalness: 0, confidence: 'low', reason: 'une vue',
      }, {
        id: 'membre', target: 'objet1', kind: 'capsule', position: [0.5, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
        color: [0.1, 0.4, 0.7], roughness: 0.3, metalness: 0, confidence: 'low', reason: 'approximation',
      }],
      unsupported: [{ id: 'objet2', label: 'tissu', reason: 'géométrie indéterminée' }],
    } } });
  });
  await page.goto(`/reconstruction.html#${'a'.repeat(64)}`);
  await page.locator('#image').setInputFiles('docs/images/p31/p31-rendu-export.png');
  await expect(page.locator('#status')).toContainText('Image chargée');
  const canvas = page.locator('#selection');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas absent');
  for (const [label, x] of [['sphère', 0.15], ['tissu', 0.55]] as const) {
    await page.locator('#label').fill(label);
    await page.mouse.move(box.x + x * box.width, box.y + 0.2 * box.height);
    await page.mouse.down();
    await page.mouse.move(box.x + (x + 0.2) * box.width, box.y + 0.6 * box.height);
    await page.mouse.up();
  }
  await expect(page.locator('#targets li')).toHaveCount(2);
  await page.locator('#models').click();
  await page.locator('#model').selectOption('vision');
  await page.locator('#consent').check();
  const mask = page.locator('#masked');
  await mask.scrollIntoViewIfNeeded();
  const maskBox = await mask.boundingBox();
  if (!maskBox) throw new Error('Aperçu masqué absent');
  const pixel = () => mask.evaluate((canvas: HTMLCanvasElement) =>
    [...canvas.getContext('2d')!.getImageData(77, 102, 1, 1).data]);
  expect(await pixel()).not.toEqual([128, 128, 128, 255]);
  await page.mouse.click(maskBox.x + maskBox.width * 77 / 256, maskBox.y + maskBox.height * 102 / 256);
  expect(await pixel()).toEqual([128, 128, 128, 255]);
  await expect(page.locator('#consent')).not.toBeChecked();
  await page.locator('#reset-mask').click();
  expect(await pixel()).not.toEqual([128, 128, 128, 255]);
  await mask.scrollIntoViewIfNeeded();
  const secondBox = await mask.boundingBox();
  if (!secondBox) throw new Error('Aperçu masqué absent');
  await page.mouse.click(secondBox.x + secondBox.width * 77 / 256, secondBox.y + secondBox.height * 102 / 256);
  expect(await pixel()).toEqual([128, 128, 128, 255]);
  await page.locator('#analyse').click();
  await expect(page.locator('#status')).toContainText('accord explicite');
  expect(analyses).toBe(0);
  await page.locator('#consent').check();
  await page.locator('#analyse').click();
  await expect(page.locator('#status')).toContainText('Proposition reçue');
  expect(analyses).toBe(1);
  await page.locator('#scene-editor fieldset[data-object-id="membre"]').getByRole('button', { name: 'Rejeter cette partie' }).click();
  expect(JSON.parse(await page.locator('#scene').inputValue()).objects).toHaveLength(1);
  expect(JSON.parse(await page.locator('#scene').inputValue()).unsupported).toHaveLength(1);
  expect(sentImage.length).toBeGreaterThan(0);
  const sentPixel = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return [...context.getImageData(77, 102, 1, 1).data];
  }, sentImage);
  expect(sentPixel).toEqual([128, 128, 128, 255]);
  const maskedPixel = await page.locator('#masked').evaluate((canvas: HTMLCanvasElement) =>
    [...canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data]);
  expect(maskedPixel).toEqual([128, 128, 128, 255]);
  const sphere = page.locator('#scene-editor fieldset[data-object-id="sphere"]');
  await expect(sphere).toContainText('Confiance : low');
  await expect(page.locator('#scene-editor')).toContainText('géométrie indéterminée');
  await sphere.getByLabel('Position X').fill('1.25');
  await sphere.getByLabel('Position X').blur();
  expect(JSON.parse(await page.locator('#scene').inputValue()).objects[0].position[0]).toBe(1.25);
  await sphere.getByLabel('Rugosité').fill('2');
  await sphere.getByLabel('Rugosité').blur();
  await expect(page.locator('#status')).toContainText('Modification impossible');
  await expect(sphere.getByLabel('Rugosité')).toHaveValue('0.3');
  expect(JSON.parse(await page.locator('#scene').inputValue()).objects[0].roughness).toBe(0.3);
  await page.getByText('JSON avancé').click();
  const scene = JSON.parse(await page.locator('#scene').inputValue());
  scene.objects[0].position[1] = 0.75;
  await page.locator('#scene').fill(JSON.stringify(scene));
  await expect(sphere.getByLabel('Position Y')).toHaveValue('0.75');
  await page.locator('#targets li').nth(1).getByRole('button').click();
  expect(JSON.parse(await page.locator('#scene').inputValue()).objects[0].position[0]).toBe(1.25);
  expect(JSON.parse(await page.locator('#scene').inputValue()).unsupported).toEqual([]);
  const frame = await page.locator('#viewer').elementHandle().then(handle => handle?.contentFrame());
  if (!frame) throw new Error('Moteur indisponible');
  await frame.evaluate(() => {
    Object.assign(window, {
      __mxRunScript: async (code: string) => {
        Object.assign(window, { __lastReconstructionScript: code });
        return { ok: true };
      },
    });
  });
  await page.locator('#compare').click();
  await expect(page.locator('#status')).toContainText('Rendu terminé');
  await expect(page.locator('#open-editor')).toBeVisible();
  await expect(page.locator('#comparison-state')).toContainText('hypothèses actuelles');
  expect(await frame.evaluate(() => Reflect.get(window, '__lastReconstructionScript'))).toContain('[1.25,0.75,0]');
  await page.locator('#scene').fill(await page.locator('#scene').inputValue() + ' ');
  await expect(page.locator('#comparison-state')).toContainText('pas à jour');
  await expect(page.locator('#open-editor')).toBeHidden();
  await frame.evaluate(() => {
    let finish: ((result: { ok: boolean }) => void) | undefined;
    Object.assign(window, {
      __mxRunScript: () => new Promise(resolve => { finish = resolve; }),
      __mxCancelScript: () => { finish?.({ ok: true }); return true; },
    });
  });
  const corrected = await page.locator('#scene').inputValue();
  await page.locator('#compare').click();
  await expect(page.locator('#stop-render')).toBeEnabled();
  await page.locator('#stop-render').click();
  await expect(page.locator('#status')).toContainText('Comparaison arrêtée');
  await expect(page.locator('#compare')).toBeEnabled();
  await expect(page.locator('#open-editor')).toBeHidden();
  expect(await page.locator('#scene').inputValue()).toBe(corrected);
  await frame.evaluate(() => Object.assign(window, { __mxRunScript: async () => ({ ok: true }) }));
  await page.locator('#compare').click();
  await expect(page.locator('#status')).toContainText('Rendu terminé');
  await expect(page.locator('#comparison-state')).toContainText('hypothèses actuelles');
  expect(JSON.parse(await page.locator('#scene').inputValue()).objects[0].position[0]).toBe(1.25);
  await page.locator('#export').click();
  await expect(page.locator('#status')).toContainText('Script téléchargé');
  await sphere.getByRole('button', { name: 'Rejeter cette partie' }).click();
  expect(JSON.parse(await page.locator('#scene').inputValue()).objects).toEqual([]);
  expect(JSON.parse(await page.locator('#scene').inputValue()).unsupported[0].reason).toContain('rejetée');
  await page.locator('#targets li').first().getByRole('button').click();
  expect(JSON.parse(await page.locator('#scene').inputValue()).objects).toEqual([]);
  await expect(page.locator('#targets li')).toHaveCount(0);
});

test('cadre une image portrait sans déformation et adapte les rectangles envoyés', async ({ page }) => {
  let payload: { image: string; targets: { rect: number[] }[] } | undefined;
  await page.route('**/__reconstruction/models', route => route.fulfill({ json: {
    models: [{ id: 'vision', name: 'Vision test', vendor: 'Test', provider: 'Test', warning: '' }],
  } }));
  await page.route('**/__reconstruction/analyse', async route => {
    payload = route.request().postDataJSON();
    await route.fulfill({ json: { scene: {
      version: 1, camera: { eye: [3, 2, 4], target: [0, 0.5, 0], fov: 42 },
      light: { position: [-2, 4, 3], color: [1, 1, 1], intensity: 30 },
      ground: { enabled: false, color: [0.2, 0.2, 0.2], size: 5 },
      objects: [], unsupported: [{ id: 'objet1', label: 'rouge', reason: 'forme indéterminée' }],
    } } });
  });
  await page.goto(`/reconstruction.html#${'a'.repeat(64)}`);
  await page.locator('#image').evaluate(async input => {
    const canvas = document.createElement('canvas');
    canvas.width = 100;
    canvas.height = 200;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ff0000';
    context.fillRect(0, 0, 100, 200);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(result => result ? resolve(result) : reject(new Error('Encodage PNG impossible')), 'image/png'));
    const files = new DataTransfer();
    files.items.add(new File([blob], 'portrait.png', { type: 'image/png' }));
    (input as HTMLInputElement).files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#status')).toContainText('Image chargée');
  const box = await page.locator('#selection').boundingBox();
  if (!box) throw new Error('Canvas absent');
  await page.locator('#label').fill('rouge');
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7);
  await page.mouse.up();
  await page.locator('#models').click();
  await page.locator('#model').selectOption('vision');
  await page.locator('#consent').check();
  await page.locator('#analyse').click();
  await expect(page.locator('#status')).toContainText('Proposition reçue');
  expect(payload).toBeDefined();
  const rect = payload!.targets[0]!.rect;
  for (const [index, expected] of [0.35, 0.2, 0.2, 0.5].entries()) expect(rect[index]).toBeCloseTo(expected, 2);
  const pixels = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return { width: canvas.width, height: canvas.height,
      inside: [...context.getImageData(80, 80, 1, 1).data], outside: [...context.getImageData(20, 80, 1, 1).data] };
  }, payload!.image);
  expect(pixels).toEqual({ width: 200, height: 200, inside: [255, 0, 0, 255], outside: [128, 128, 128, 255] });
});

