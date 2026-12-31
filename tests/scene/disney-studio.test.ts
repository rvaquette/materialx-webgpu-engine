import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadEnvironment } from '../../src/render/usd-scene-assets.ts';
import { pathTraceSettings } from '../../src/render/pathtracing/scene-settings.ts';
import { importCameras } from '../../src/usd/cameras.ts';
import { importUsdStage } from '../../src/usd/importer.ts';
import { importLights } from '../../src/usd/lights.ts';

describe('Disney studio scene', () => {
  it('loads the seven separate meshes, original camera and studio lights', async () => {
    const text = readFileSync('scenes/disney-studio/studio.usda', 'utf8');
    const scene = await importUsdStage('studio.usda', { reader: { read: async () => text } });
    const meshes = [...scene.prims.values()].filter(prim => prim.typeName === 'Mesh');
    expect(meshes.map(prim => prim.attributes.get('engine:geometry:object')?.value).sort()).toEqual([
      'Base', 'CoreSolidMaterial', 'SolidModel', 'Studio_L', 'SubSurfaceBar', 'TextBase', 'TextSubSurfaceBar',
    ]);
    expect(meshes.every(prim => prim.attributes.get('engine:geometry:file')?.value === './studio.glb' && prim.materialBinding)).toBe(true);

    const cameras = importCameras(scene);
    expect(cameras).toHaveLength(1);
    expect(cameras[0]!.transform.slice(12, 15)).toEqual([-0.0378881, 1.7835175, 3.2023988]);
    expect(cameras[0]!.fovY).toBeCloseTo(2 * Math.atan(32 / 70));

    const lights = importLights(scene);
    expect(lights.map(light => light.type)).toEqual(['rect', 'rect', 'distant']);
    expect(lights.map(light => light.intensity)).toEqual([500, 250, 100]);
    expect(lights.slice(0, 2).map(light => [light.width, light.height, light.normalize])).toEqual([
      [2, 2, true], [3, 3, true],
    ]);
    expect(pathTraceSettings(scene).converted).toBe(true);
    expect(await loadEnvironment(lights, 'studio.usda', () => {})).toBeUndefined();
  });
});
