import { describe, expect, it } from 'vitest';
import { shadowMatrix } from '../../../src/render/raster/shadows.ts';
import { IDENTITY4, transformPoint, translation4 } from '../../../src/scene/transforms.ts';
import type { SceneResources } from '../../../src/render/scene-resources.ts';
import type { SceneDraw } from '../../../src/render/raster/scene-frame.ts';

describe('raster shadow volume', () => {
  const resources = {
    geometries: new Map([['fur', { bounds: { min: [-1, -1, -1], max: [1, 1, 1] } }]]),
  } as unknown as SceneResources;
  const draw = { prototypeId: 'fur', instanceId: 'coat', pass: 'opaque', model: IDENTITY4 } as SceneDraw;

  it('fits transformed opaque bounds and follows changed light direction', () => {
    const moved = { ...draw, model: translation4(3, 5, -2) };
    for (const direction of [[0, -1, 0], [1, -2, 3]] as const) {
      const matrix = shadowMatrix(resources, [moved], new Set(), direction);
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
        const p = transformPoint(Array.from(matrix), [x + 3, y + 5, z - 2]);
        expect(Math.abs(p[0])).toBeLessThan(1);
        expect(Math.abs(p[1])).toBeLessThan(1);
        expect(p[2]).toBeGreaterThan(0);
        expect(p[2]).toBeLessThan(1);
      }
    }
  });

  it('excludes hidden and non-opaque draws and rejects invalid light directions', () => {
    const hidden = shadowMatrix(resources, [draw], new Set(['coat']), [0, -1, 0]);
    const transparent = shadowMatrix(resources, [{ ...draw, pass: 'transmission' }], new Set(), [0, -1, 0]);
    expect(Array.from(hidden)).toEqual(IDENTITY4);
    expect(Array.from(transparent)).toEqual(IDENTITY4);
    expect(() => shadowMatrix(resources, [draw], new Set(), [0, 0, 0])).toThrow('light direction');
  });
});
