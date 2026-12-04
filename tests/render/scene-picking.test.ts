import { describe, expect, it } from 'vitest';
import { createScenePicker } from '../../src/render/scene-picking.ts';
import { buildGeometry, type InstanceResource } from '../../src/render/scene-resources.ts';
import { prepareMesh } from '../../src/geometry/prepare.ts';
import { IDENTITY4, translation4 } from '../../src/scene/transforms.ts';
import { OrbitCamera } from '../../src/scene/orbit-camera.ts';

function fixture() {
  const mesh = prepareMesh({
    points: [-1, -1, 0, 1, -1, 0, 0, 1, 0],
    faceVertexCounts: [3], faceVertexIndices: [0, 1, 2],
  });
  const geometry = buildGeometry('triangle', '/Triangle', mesh);
  const instances: InstanceResource[] = [
    { id: 'back', primPath: '/Back', prototypeId: 'triangle', transform: translation4(0, 0, -1), hasGeometry: true },
    { id: 'front', primPath: '/Front', prototypeId: 'triangle', transform: IDENTITY4, hasGeometry: true },
  ];
  const pick = createScenePicker({ geometries: new Map([['triangle', geometry]]), instances });
  const camera = OrbitCamera.fromEyeTarget([0, 0, 5], [0, 0, 0], 1);
  return { geometry, instances, pick, camera };
}

describe('view object picking', () => {
  it.each(['perspective', 'orthographic'] as const)('picks the nearest visible triangle using a %s camera', projection => {
    const { pick, camera, instances } = fixture();
    camera.projection = projection;
    expect(pick(camera.viewProj(), 0.5, 0.5, new Set())).toBe('/Front');
    expect(pick(camera.viewProj(), 0.5, 0.5, new Set(['front']))).toBe('/Back');
    expect(pick(camera.viewProj(), 0.5, 0.5, new Set(['front', 'back']))).toBeUndefined();
    // Inside the triangle's bounding box but outside its actual surface.
    expect(pick(camera.viewProj(), 0.64, 0.36, new Set())).toBeUndefined();
    instances[1] = { ...instances[1]!, transform: translation4(4, 0, 0) };
    expect(pick(camera.viewProj(), 0.5, 0.5, new Set())).toBe('/Back');
  });

  it('refits deformed meshes without modifying the shared render BVH', () => {
    const { pick, camera, geometry } = fixture();
    const originalBounds = structuredClone(geometry.blas.bounds);
    const positions = geometry.streams.find(stream => stream.name === 'position')!.data.map((v, i) => i % 3 === 0 ? v + 3 : v);
    geometry.streams = geometry.streams.map(stream => stream.name === 'position' ? { ...stream, data: positions } : stream);
    geometry.bounds = { min: [2, -1, 0], max: [4, 1, 0] };
    camera.target[0] = 3;
    expect(pick(camera.viewProj(), 0.5, 0.5, new Set())).toBe('/Front');
    expect(geometry.blas.bounds).toEqual(originalBounds);
  });
});
