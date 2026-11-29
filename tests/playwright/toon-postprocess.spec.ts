import { chromium, expect, test } from '@playwright/test';

test('cel bands and color-contrast outlines process raster and path-tracing displays', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage();
  try {
    await page.goto(new URL('/', baseURL).href);
    await page.waitForFunction(() => typeof (globalThis as { __mxRunScript?: unknown }).__mxRunScript === 'function', null, { timeout: 120_000 });
    const differences = await page.evaluate(async () => {
      const saved: Record<string, string> = {};
      const globals = globalThis as typeof globalThis & {
        __mxSaveFile: (name: string, base64: string) => Promise<void>;
        __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
      };
      globals.__mxSaveFile = async (name, data) => { saved[name] = data; };
      const run = await globals.__mxRunScript(`
const surface = new StandardSurface();
surface.base_color = [0.85, 0.2, 0.08];
surface.specular_roughness = 0.7;
surface.specular = 0;
const floor = new StandardSurface();
floor.base_color = [0.65, 0.68, 0.72];
floor.specular = 0;
new Sphere({ radius: 0.9, translate: [0, 0.9, 0], material: surface });
new Plane({ width: 6, length: 6, material: floor });
new DistantLight({ rotate: [-40, -25, 0], intensity: 3 });
const image = new ImageShader();
render.resolution = 128;
render.environment = false;
setCamera({ eye: [3.2, 2.6, 4.2], target: [0, 0.7, 0], fov: 40 });
render.backend = "raster";
await render(1);
await save("raster-plain.png");
image.toon = true;
image.toonLevels = 3;
image.outlineStrength = 1;
image.outlineThreshold = 0.08;
await postprocess(image.out);
await save("raster-toon.png");
render.backend = "pathtracing";
await render(24);
await save("pathtracing-toon.png");
image.toon = false;
image.outlineStrength = 0;
await postprocess(image.out);
await save("pathtracing-plain.png");
`);
      if (!run.ok) throw new Error(run.message);
      const pixels = async (name: string) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${saved[name]}`)).blob());
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const difference = async (before: string, after: string) => {
        const a = await pixels(before);
        const b = await pixels(after);
        let total = 0;
        for (let i = 0; i < a.length; i += 4) {
          total += Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
        }
        return total / (a.length / 4 * 3);
      };
      return {
        raster: await difference('raster-plain.png', 'raster-toon.png'),
        pathtracing: await difference('pathtracing-plain.png', 'pathtracing-toon.png'),
      };
    });
    expect(differences.raster).toBeGreaterThan(2);
    expect(differences.pathtracing).toBeGreaterThan(2);
  } finally {
    await browser.close();
  }
});
