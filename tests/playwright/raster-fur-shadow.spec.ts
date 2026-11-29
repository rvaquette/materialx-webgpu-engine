import { chromium, expect, test } from '@playwright/test';

for (const analytic of [false, true]) test(`opaque fur casts a ${analytic ? 'mixed-light' : 'fallback'} raster shadow on the ground`, async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage();
  try {
    await page.goto(new URL('/', baseURL).href);
    await page.waitForFunction(() => typeof (globalThis as { __mxRunScript?: unknown }).__mxRunScript === 'function', null, { timeout: 120_000 });
    const result = await page.evaluate(async (withAreaLight) => {
      const saved: Record<string, string> = {};
      const globals = globalThis as typeof globalThis & {
        __mxSaveFile: (name: string, base64: string) => Promise<void>;
        __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
      };
      globals.__mxSaveFile = async (name, data) => { saved[name] = data; };
      const run = await globals.__mxRunScript(`
const ground = new StandardSurface();
ground.base_color = [0.8, 0.8, 0.8];
ground.specular = 0;
const furMaterial = new StandardSurface();
furMaterial.base_color = [0.8, 0.8, 0.8];
const emitter = new Sphere({ radius: 0.3, resolution: 16 });
emitter.translate = [0, 1, 0];
const fur = new HairSystem({ emitter, density: 800, length: 0.3, thickness: 0.025, seed: 21, segments: 4, material: furMaterial });
new Plane({ width: 8, length: 8, material: ground });
${withAreaLight ? 'new PointLight({ translate: [0, 3, 0], radius: 0.4, intensity: 0 });' : ''}
const sun = new DistantLight({ rotate: [-45, 0, 0], intensity: 3 });
render.resolution = 256;
setCamera({ eye: [0, 5, 0.01], target: [0, 0, 0], fov: 45 });
render.backend = "raster";
await render(1);
await setVisibility(emitter.path, false);
await save("fur.png");
await setLight(sun.path, { transform: transform({ rotate: [-135, 0, 0] }) });
await save("flipped.png");
await setLight(sun.path, { transform: transform({ rotate: [-45, 0, 0] }) });
await setTransform(fur.path, transform({ translate: [1, 1, 0] }));
await save("translated.png");
await setVisibility(fur.path, false);
await save("bare.png");
`);
      if (!run.ok) throw new Error(run.message);
      const pixels = async (name: string) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${saved[name]}`)).blob());
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const fur = await pixels('fur.png');
      const bare = await pixels('bare.png');
      const flipped = await pixels('flipped.png');
      const translated = await pixels('translated.png');
      let darkened = 0, moved = 0, translatedPixels = 0, largest = 0;
      // This strip is outside the projected fur silhouette; only its cast shadow
      // can change the ground there.
      for (let y = 30; y < 70; y++) for (let x = 90; x < 166; x++) {
        const i = (y * 256 + x) * 4;
        const difference = bare[i]! - fur[i]!;
        if (difference > 15) darkened++;
        if (flipped[i]! - fur[i]! > 15) moved++;
        if (translated[i]! - fur[i]! > 15) translatedPixels++;
        largest = Math.max(largest, difference);
      }
      return { darkened, moved, translatedPixels, largest };
    }, analytic);
    expect(result.darkened, JSON.stringify(result)).toBeGreaterThan(20);
    expect(result.moved, JSON.stringify(result)).toBeGreaterThan(20);
    expect(result.translatedPixels, JSON.stringify(result)).toBeGreaterThan(20);
  } finally {
    await browser.close();
  }
});
