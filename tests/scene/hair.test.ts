import { describe, expect, it } from 'vitest';
import { createHairMesh, HAIR_DEFAULTS, HAIR_LIMITS } from '../../src/scene/hair.ts';
import type { RawMesh } from '../../src/geometry/prepare.ts';

const EMITTER: RawMesh = {
  points: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1],
  faceVertexCounts: [4],
  faceVertexIndices: [0, 1, 2, 3],
};

describe('procedural hair geometry', () => {
  it('creates deterministic strands as one compact mesh with capped tessellation', () => {
    const settings = { ...HAIR_DEFAULTS, density: 12, seed: 42, segments: 4 };
    const first = createHairMesh(EMITTER, settings);
    const second = createHairMesh(EMITTER, settings);
    expect(first.strandCount).toBe(48);
    expect(first.mesh.points).toEqual(second.mesh.points);
    expect(first.mesh.faceVertexCounts.length).toBe(first.strandCount * settings.segments * HAIR_LIMITS.sides * 2);
    expect(first.mesh.normals?.values.length).toBe(first.mesh.points.length);
    expect(first.mesh.primvars?.[0]?.values.length).toBe(first.mesh.points.length / 3 * 2);
    for (let triangle = 0; triangle < first.mesh.faceVertexIndices.length; triangle += 3) {
      const indices = first.mesh.faceVertexIndices.slice(triangle, triangle + 3);
      const p = indices.map(index => [0, 1, 2].map(axis => first.mesh.points[index! * 3 + axis]!));
      const edgeA = p[1]!.map((value, axis) => value - p[0]![axis]!);
      const edgeB = p[2]!.map((value, axis) => value - p[0]![axis]!);
      const faceNormal = [
        edgeA[1]! * edgeB[2]! - edgeA[2]! * edgeB[1]!,
        edgeA[2]! * edgeB[0]! - edgeA[0]! * edgeB[2]!,
        edgeA[0]! * edgeB[1]! - edgeA[1]! * edgeB[0]!,
      ];
      const averageNormal = [0, 1, 2].map(axis =>
        indices.reduce((sum, index) => sum + first.mesh.normals!.values[index! * 3 + axis]!, 0));
      expect(faceNormal.reduce((sum, value, axis) => sum + value * averageNormal[axis]!, 0)).toBeGreaterThan(0);
    }
    expect(createHairMesh(EMITTER, { ...settings, seed: 43 }).mesh.points).not.toEqual(first.mesh.points);
  });

  it('rejects surface densities that exceed the explicit strand budget', () => {
    expect(() => createHairMesh(EMITTER, { ...HAIR_DEFAULTS, density: 2_501 }))
      .toThrow(`limit is ${HAIR_LIMITS.strands}`);
  });
});
