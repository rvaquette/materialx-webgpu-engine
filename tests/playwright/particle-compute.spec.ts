import { chromium, expect, test } from '@playwright/test';

test('particle GPU samples are deterministic across seeks and retain previous positions', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage();
  try {
    await page.route('**/__p20_gpu_test__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(new URL('/__p20_gpu_test__', baseURL).href);
    const result = await page.evaluate(async () => {
      const { computeParticleSamples } = await import('../../src/render/particle-compute.ts');
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('No WebGPU adapter available.');
      const device = await adapter.requestDevice();
      try {
        const settings: import('../../src/render/particle-compute.ts').ParticleSimulation = {
          count: 4, seed: 7, emission: { kind: 'continuous', rate: 2 }, lifetime: 2,
          origin: [0, 1, 0], positionSpread: [0, 0, 0], velocity: [0, -1, 0], velocitySpread: [0.2, 0, 0],
          gravity: [0, 0, 0], wind: [0, 0, 0], turbulence: 0,
          step: 0.125, restitution: 0.5, ground: 0,
        };
        const sample = async (time: number, previous: number, input = settings) => {
          const value = await computeParticleSamples(device, input, time, previous);
          return { positions: [...value.positions], previous: [...value.previousPositions], ages: [...value.ages] };
        };
        const first = await sample(0.75, 0.25);
        await sample(1.75, 1.5);
        const again = await sample(0.75, 0.25);
        const other = await sample(0.75, 0.25, { ...settings, seed: 8 });
        const bounced = await sample(1.5, 0.75);
        const reused = await sample(2.25, 1.75);
        const burst = await sample(2, -0.5, { ...settings, emission: { kind: 'burst' } });
        const spread = await sample(0, 0, {
          ...settings, emission: { kind: 'burst' }, positionSpread: [1, 0, 1],
        });
        const continuousSpread = await sample(0.75, 0, {
          ...settings, positionSpread: [1, 0, 1], velocity: [0, 0, 0],
          velocitySpread: [0, 0, 0], ground: 0,
        });
        const { ground: _ground, ...withoutGround } = settings;
        const sphere = await sample(0.5, 0, {
          ...withoutGround, emission: { kind: 'burst' }, origin: [0, 2, 0], velocity: [0, -2, 0],
          velocitySpread: [0, 0, 0], sphere: { center: [0, 0, 0], radius: 1.5 },
        });
        // Bursts at 0 and 1 s: slots 0 and 2 belong to the first, 1 and 3 to the second.
        const timed = await sample(0.5, 0.25, { ...settings, emission: { kind: 'burst', times: [0, 1] } });
        const timedLater = await sample(1.5, 1.25, { ...settings, emission: { kind: 'burst', times: [0, 1] } });
        return { first, again, other, bounced, reused, burst, spread, continuousSpread, sphere, timed, timedLater };
      } finally {
        device.destroy();
      }
    });
    expect(result.again).toEqual(result.first);
    expect(result.other.positions[0]).not.toBe(result.first.positions[0]);
    expect(result.first.positions.filter((_value, index) => index % 4 === 3)).toEqual([1, 1, 0, 0]);
    expect(result.first.previous.filter((_value, index) => index % 4 === 3)).toEqual([1, 0, 0, 0]);
    expect(result.bounced.positions[1]).toBeGreaterThanOrEqual(0);
    expect(result.bounced.previous.slice(0, 4)).toEqual(result.first.positions.slice(0, 4));
    expect(result.reused.positions[3]).toBe(1);
    expect(result.reused.previous[3]).toBe(0);
    expect(result.burst.positions.filter((_value, index) => index % 4 === 3)).toEqual([0, 0, 0, 0]);
    expect(result.burst.previous.filter((_value, index) => index % 4 === 3)).toEqual([0, 0, 0, 0]);
    expect(result.spread.positions.slice(0, 3)).not.toEqual(result.spread.positions.slice(4, 7));
    expect(Math.abs(result.spread.positions[0]!)).toBeLessThanOrEqual(1);
    expect(result.continuousSpread.positions[0]).not.toBe(result.continuousSpread.positions[4]);
    expect(result.sphere.positions[1]).toBeGreaterThanOrEqual(1.5);
    expect(result.timed.positions.filter((_value, index) => index % 4 === 3)).toEqual([1, 0, 1, 0]);
    expect(result.timedLater.positions.filter((_value, index) => index % 4 === 3)).toEqual([1, 1, 1, 1]);
    expect(result.timedLater.positions[5]).toBeCloseTo(result.timed.positions[1]!, 5);
    // Lifetime 2 s: the burst at 0 is a quarter through its life at 0.5 s; dead slots report 0.
    expect(result.timed.ages).toEqual([0.25, 0, 0.25, 0]);
  } finally {
    await browser.close();
  }
});
