import { chromium, expect, test } from '@playwright/test';

test('particle example videos decode and contain different animation frames', async ({ baseURL }) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/__p20_video_test__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(new URL('/__p20_video_test__', baseURL).href);
    const results = await page.evaluate(async () => {
      const files = ['p20-waterfall-raster.mp4', 'p20-waterfall-pathtracing.mp4', 'p20-sparks-raster.mp4', 'p20-sparks-pathtracing.mp4'];
      const results: { name: string; duration: number; width: number; height: number; difference: number }[] = [];
      for (const name of files) {
        const video = document.createElement('video');
        video.preload = 'auto';
        video.src = `/docs/images/p20/${name}`;
        await new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve();
          video.onerror = () => reject(new Error(`${name}: video error ${video.error?.code}`));
        });
        const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
        const context = canvas.getContext('2d')!;
        const frames: Uint8ClampedArray[] = [];
        for (const position of [0.25, 0.75]) {
          await new Promise<void>((resolve, reject) => {
            video.onseeked = () => resolve();
            video.onerror = () => reject(new Error(`${name}: seek failed`));
            video.currentTime = video.duration * position;
          });
          context.drawImage(video, 0, 0);
          frames.push(context.getImageData(0, 0, canvas.width, canvas.height).data);
        }
        let difference = 0;
        for (let i = 0; i < frames[0]!.length; i++) difference += Math.abs(frames[0]![i]! - frames[1]![i]!);
        results.push({ name, duration: video.duration, width: video.videoWidth, height: video.videoHeight, difference: difference / frames[0]!.length });
      }
      return results;
    });
    for (const result of results) {
      expect(result.duration, result.name).toBeGreaterThan(0);
      expect(result.width, result.name).toBeGreaterThan(0);
      expect(result.height, result.name).toBeGreaterThan(0);
      expect(result.difference, result.name).toBeGreaterThan(0.05);
    }
  } finally {
    await browser.close();
  }
});
