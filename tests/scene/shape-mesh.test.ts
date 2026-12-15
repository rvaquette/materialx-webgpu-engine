import { describe, expect, it } from 'vitest';
import { extrusionMesh, tubeMesh } from '../../src/scene/shape-mesh.ts';

const centroids = (mesh: ReturnType<typeof extrusionMesh>): number[][] => {
  const result: number[][] = [];
  for (let i = 0; i < mesh.faceVertexIndices.length; i += 3) {
    const corners = [0, 1, 2].map(k => mesh.faceVertexIndices[i + k]! * 3);
    result.push([0, 1, 2].map(axis => corners.reduce((sum, c) => sum + mesh.points[c + axis]!, 0) / 3));
  }
  return result;
};

describe('extrusionMesh', () => {
  it('keeps even-odd holes open and faces every side outward', () => {
    const square = [0, 0, 1, 0, 1, 1, 0, 1];
    const hole = [0.3, 0.3, 0.7, 0.3, 0.7, 0.7, 0.3, 0.7];
    const mesh = extrusionMesh({ shapes: [[square, hole]], width: 1, length: 1, depth: 0.2 });
    const caps = centroids(mesh).filter(c => Math.abs(c[1]! - 0.2) < 1e-9);
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.every(c => Math.max(Math.abs(c[0]!), Math.abs(c[2]!)) > 0.2 - 1e-9)).toBe(true);
    for (let i = 0; i < mesh.faceVertexIndices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => mesh.faceVertexIndices[i + k]!);
      const p = (v: number) => [0, 1, 2].map(axis => mesh.points[v * 3 + axis]!);
      const e1 = p(b!).map((value, axis) => value - p(a!)[axis]!);
      const e2 = p(c!).map((value, axis) => value - p(a!)[axis]!);
      const face = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      const normal = [0, 1, 2].map(axis => mesh.normals!.values[a! * 3 + axis]!);
      expect(face[0]! * normal[0]! + face[1]! * normal[1]! + face[2]! * normal[2]!).toBeGreaterThan(0);
    }
    const holeWall = centroids(mesh).findIndex(c => Math.abs(c[0]! + 0.2) < 1e-9 && Math.abs(c[2]!) < 0.2);
    expect(holeWall).toBeGreaterThanOrEqual(0);
    expect(mesh.normals!.values[mesh.faceVertexIndices[holeWall * 3]! * 3]).toBeCloseTo(1);
  });

  it('maps outline coordinates like an image on a plane', () => {
    const mesh = extrusionMesh({ shapes: [[[0, 0, 0.5, 0, 0.5, 0.5]]], width: 4, length: 2, depth: 0.1 });
    const xs = mesh.points.filter((_, i) => i % 3 === 0);
    const zs = mesh.points.filter((_, i) => i % 3 === 2);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-2, 0]);
    expect([Math.min(...zs), Math.max(...zs)]).toEqual([-1, 0]);
    expect(() => extrusionMesh({ shapes: [[[0, 0, 1, 1]]], width: 1, length: 1, depth: 0.1 })).toThrow(/no triangles/);
  });
});

describe('tubeMesh', () => {
  it('sweeps an open tube whose s coordinate follows the path index', () => {
    const mesh = tubeMesh({ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], radius: 0.1, resolution: 4 });
    expect(mesh.points.length / 3).toBe(3 * 5);
    expect(mesh.faceVertexIndices.length / 3).toBe(2 * 4 * 2);
    const st = mesh.primvars![0]!.values;
    expect([st[0], st[5 * 2], st[10 * 2]]).toEqual([0, 0.5, 1]);
    for (let v = 0; v < 5; v++) {
      expect(Math.hypot(mesh.points[v * 3 + 1]!, mesh.points[v * 3 + 2]!)).toBeCloseTo(0.1);
    }
    expect(() => tubeMesh({ points: [[0, 0, 0], [0, 0, 0]], radius: 0.1, resolution: 4 })).toThrow(/coincide/);
  });
});
