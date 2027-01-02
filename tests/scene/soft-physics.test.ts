import { describe, expect, it } from 'vitest';
import { simulateSoftBodies } from '../../src/scene/soft-physics.ts';

const height = (points: readonly number[]) => points.filter((_, i) => i % 3 === 1);

describe('simulateSoftBodies', () => {
  it('keeps pinned cloth vertices while the rest falls, without crossing the floor', async () => {
    const [animation] = await simulateSoftBodies({
      bodies: [{ type: 'cloth', size: [1, 1], segments: 8, position: [0, 0.6, 0], rotation: 0, vertical: false, pin: 'edge', mass: 0.5, selfContact: false, textureSize: 1 }],
      colliders: [], duration: 1, floor: 0, gravity: [0, -9.81, 0], wind: [0, 0, 0],
    });
    const first = height(animation![0]!.mesh.points);
    const last = height(animation!.at(-1)!.mesh.points);
    expect(animation).toHaveLength(25);
    expect(last.length).toBe(first.length);
    expect(Math.max(...last)).toBeCloseTo(0.6, 2);
    expect(Math.min(...last)).toBeLessThan(0.3);
    expect(Math.min(...last)).toBeGreaterThan(-0.02);
  }, 30_000);
});
