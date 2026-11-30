import { expect, test } from '@playwright/test';

test('affine sans envoi distant, restaure la proposition puis protège les corrections suivantes', async ({ page }) => {
  let remoteCalls = 0;
  await page.route('**/__reconstruction/**', route => {
    remoteCalls++;
    return route.fulfill({ status: 500, json: { error: 'Aucun envoi autorisé.' } });
  });
  await page.goto('/reconstruction.html');
  await page.locator('#image').evaluate(input => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#800000';
    context.fillRect(0, 0, 64, 64);
    const bytes = Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]!), character => character.charCodeAt(0));
    const files = new DataTransfer();
    files.items.add(new File([bytes], 'reference.png', { type: 'image/png' }));
    (input as HTMLInputElement).files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#status')).toContainText('Image chargée');
  const box = await page.locator('#selection').boundingBox();
  if (!box) throw new Error('Sélection absente');
  await page.locator('#label').fill('objet rouge');
  await page.mouse.move(box.x + box.width * 0.02, box.y + box.height * 0.02);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.98, box.y + box.height * 0.98);
  await page.mouse.up();
  const proposal = {
    version: 1, camera: { eye: [3, 2, 4], target: [0, 0.5, 0], fov: 42 },
    light: { position: [-2, 4, 3], color: [1, 1, 1], intensity: 30 },
    ground: { enabled: false, color: [0.2, 0.2, 0.2], size: 5 },
    objects: [{ id: 'part', target: 'objet1', kind: 'sphere', position: [0, 0.5, 0],
      rotation: [0, 0, 0], scale: [1, 1, 1], color: [0.2, 0.4, 0.7],
      roughness: 0.3, metalness: 0, confidence: 'low', reason: 'une vue' }],
    unsupported: [],
  };
  await page.getByText('JSON avancé').click();
  const original = JSON.stringify(proposal);
  await page.locator('#scene').fill(original);
  const frame = await page.locator('#viewer').elementHandle().then(handle => handle?.contentFrame());
  if (!frame) throw new Error('Moteur absent');
  await frame.evaluate(() => {
    let color = [0.2, 0.4, 0.7];
    let roughness = 0.3;
    let metalness = 0;
    Object.assign(window, {
      __mxSetScriptParameters: async (changes: { id: string; value: number[] | number }[]) => {
        for (const change of changes) {
          if (change.id === 'color' && Array.isArray(change.value)) color = change.value;
          if (change.id === 'roughness' && typeof change.value === 'number') roughness = change.value;
          if (change.id === 'metalness' && typeof change.value === 'number') metalness = change.value;
        }
        return { ok: true };
      },
      __mxRunScript: async (code: string) => {
        const values = code.match(/material_part\.base_color = (\[[^\n;]+\]);/);
        if (values?.[1]) {
          color = JSON.parse(values[1]) as number[];
          roughness = Number(code.match(/specular_roughness = ([\d.e+-]+);/)?.[1]);
          metalness = Number(code.match(/metalness = ([\d.e+-]+);/)?.[1]);
        }
        if (code.includes('await save(')) {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 256;
          const context = canvas.getContext('2d')!;
          context.fillStyle = `rgb(${color.map(value => Math.round(value * 255)).join(',')})`;
          context.fillRect(0, 0, 256, 256);
          const save = Reflect.get(window, '__mxSaveFile') as (name: string, data: string) => Promise<void>;
          await save('reconstruction.png', canvas.toDataURL('image/png').split(',')[1]!);
        }
        return { ok: true, parameters: [
          { id: 'color', node: 'material_part', input: 'base_color', value: [...color] },
          { id: 'roughness', node: 'material_part', input: 'specular_roughness', value: roughness },
          { id: 'metalness', node: 'material_part', input: 'metalness', value: metalness },
        ] };
      },
    });
  });
  await page.locator('#fit').click();
  await expect(page.locator('#status')).toContainText('Résultat réversible');
  const fitted = JSON.parse(await page.locator('#scene').inputValue()) as typeof proposal;
  expect(fitted.objects[0]!.color[0]).toBeCloseTo(0.5, 1);
  expect(fitted.objects[0]!.color[1]).toBeLessThan(0.05);
  expect(fitted.objects[0]!.color[2]).toBeLessThan(0.05);
  await expect(page.locator('#undo-fit')).toBeEnabled();
  await page.locator('#undo-fit').click();
  expect(await page.locator('#scene').inputValue()).toBe(original);
  await page.locator('#fit').click();
  await expect(page.locator('#status')).toContainText('Résultat réversible');
  const roughness = page.locator('[data-object-id="part"]').getByLabel('Rugosité');
  await roughness.fill('0.41');
  await roughness.blur();
  await expect(page.locator('#undo-fit')).toBeDisabled();
  expect(JSON.parse(await page.locator('#scene').inputValue()).objects[0].roughness).toBe(0.41);
  expect(remoteCalls).toBe(0);
});
