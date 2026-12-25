import { describe, expect, it } from 'vitest';
import { importCameras } from '../../src/usd/cameras.ts';
import { importUsdStage } from '../../src/usd/importer.ts';
import { resolveFrameCamera } from './usd-scene.harness.ts';

describe('USD image harness camera', () => {
  it.each(['perspective', 'orthographic'])('preserves pixel proportions for %s cameras', async projection => {
    const text = `#usda 1.0
def Camera "Camera" {
  token projection = "${projection}"
  float focalLength = 50
  float horizontalAperture = 36
  float verticalAperture = 24
}`;
    const scene = await importUsdStage('camera.usda', { reader: { read: async () => text } });
    const cameras = importCameras(scene);
    for (const aspect of [1, 4 / 3, 16 / 9]) {
      const { viewProj } = resolveFrameCamera(cameras, () => {}, undefined, undefined, aspect);
      expect(viewProj[0]! * aspect).toBeCloseTo(viewProj[5]!, 6);
    }
  });

  it('preserves pixel proportions for the fallback preview camera', () => {
    const square = resolveFrameCamera([], () => {});
    const wide = resolveFrameCamera([], () => {}, undefined, undefined, 16 / 9);
    expect(wide.viewProj[0]! * 16 / 9).toBeCloseTo(square.viewProj[0]!, 6);
    expect(wide.viewProj[5]).toBeCloseTo(square.viewProj[5]!, 6);
  });
});
