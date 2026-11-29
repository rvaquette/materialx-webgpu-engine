import { chromium, expect, test } from '@playwright/test';

test('camera keyframes animate the exported video', async ({ baseURL }) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/__p26_camera_video_test__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(new URL('/__p26_camera_video_test__', baseURL).href);
    const result = await page.evaluate(async () => {
      const video = document.createElement('video');
      video.preload = 'auto';
      video.src = '/docs/images/p26/p26-camera-motion.mp4';
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error(`camera video error ${video.error?.code}`));
      });
      const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
      const context = canvas.getContext('2d')!;
      const frames: Uint8ClampedArray[] = [];
      for (const fraction of [0.1, 0.9]) {
        await new Promise<void>((resolve, reject) => {
          video.onseeked = () => resolve();
          video.onerror = () => reject(new Error(`camera video seek error ${video.error?.code}`));
          video.currentTime = video.duration * fraction;
        });
        context.drawImage(video, 0, 0);
        frames.push(context.getImageData(0, 0, canvas.width, canvas.height).data);
      }
      let difference = 0;
      for (let i = 0; i < frames[0]!.length; i++) difference += Math.abs(frames[0]![i]! - frames[1]![i]!);
      return { duration: video.duration, width: video.videoWidth, height: video.videoHeight, difference: difference / frames[0]!.length };
    });
    expect(result.duration).toBeGreaterThan(0);
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
    expect(result.difference).toBeGreaterThan(0.05);
  } finally {
    await browser.close();
  }
});
