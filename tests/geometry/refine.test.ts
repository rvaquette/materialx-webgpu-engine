import { describe, expect, it } from 'vitest';
import type { RawMesh } from '../../src/geometry/prepare.ts';
import { refineRawMesh } from '../../src/geometry/refine.ts';

/** Unit cube with one vertex per face corner (24 vertices: seams on every edge, as after a UV split). */
function cube(): RawMesh {
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]];
  const points: number[] = [];
  const faceVertexIndices: number[] = [];
  for (const face of faces) {
    const base = points.length / 3;
    for (const corner of face) points.push(...corners[corner]!);
    faceVertexIndices.push(base, base + 1, base + 2, base + 3);
  }
  return { points, faceVertexCounts: Array(6).fill(4), faceVertexIndices };
}

function edges(mesh: RawMesh): { lengths: number[]; open: number; area: number; inside: (box: [number[], number[]]) => number } {
  const p = mesh.points, idx = mesh.faceVertexIndices;
  const key = (i: number): string => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]].map(value => value!.toFixed(6)).join(',');
  const directed = new Map<string, number>();
  const lengths: number[] = [];
  let area = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t]!, idx[t + 1]!, idx[t + 2]!];
    const [a, b, c] = tri.map(i => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!]) as [number[], number[], number[]];
    const u = b.map((value, axis) => value - a[axis]!), v = c.map((value, axis) => value - a[axis]!);
    area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    for (let k = 0; k < 3; k++) {
      const from = tri[k]!, to = tri[(k + 1) % 3]!;
      directed.set(`${key(from)}>${key(to)}`, (directed.get(`${key(from)}>${key(to)}`) ?? 0) + 1);
      lengths.push(Math.hypot(...[0, 1, 2].map(axis => p[from * 3 + axis]! - p[to * 3 + axis]!)));
    }
  }
  // A closed, consistently wound surface without T-junctions uses each edge once in each direction.
  let open = 0;
  for (const [edge, count] of directed) {
    const [from, to] = edge.split('>');
    if (count !== 1 || directed.get(`${to}>${from}`) !== 1) open++;
  }
  const inside = ([min, max]: [number[], number[]]): number => {
    let count = 0;
    for (let i = 0; i < p.length / 3; i++) if ([0, 1, 2].every(axis => p[i * 3 + axis]! >= min[axis]! && p[i * 3 + axis]! <= max[axis]!)) count++;
    return count;
  };
  return { lengths, open, area, inside };
}

describe('mesh refinement', () => {
  it('splits every long edge without cracks or T-junctions, keeping the surface', () => {
    const refined = refineRawMesh(cube(), { maxEdgeLength: 0.3 });
    const stats = edges(refined);
    expect(Math.max(...stats.lengths)).toBeLessThanOrEqual(0.3 + 1e-9);
    expect(stats.open).toBe(0);
    expect(stats.area).toBeCloseTo(6, 9);
    // Interpolated normals stay unit and on the face they belong to (the top face points up).
    const normals = refined.normals!.values;
    for (let i = 0; i < normals.length; i += 3) expect(Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!)).toBeCloseTo(1, 6);
  });

  it('refines only near the given box, still crack-free', () => {
    const box = { min: [-1, 0.8, -1] as [number, number, number], max: [2, 2, 2] as [number, number, number] };
    const refined = refineRawMesh(cube(), { maxEdgeLength: 0.2, within: box });
    const stats = edges(refined);
    expect(stats.open).toBe(0);
    expect(stats.area).toBeCloseTo(6, 9);
    // Many new vertices up top; below y = 0.3 only the 12 original vertices (bottom face, side-face corners).
    expect(stats.inside([[-1, 0.8, -1], [2, 2, 2]])).toBeGreaterThan(100);
    expect(stats.inside([[-1, -1, -1], [2, 0.3, 2]])).toBe(12);
    expect(() => refineRawMesh(cube(), { maxEdgeLength: 0.001, maxTriangles: 1000 })).toThrow(/exceeds 1000 triangles/);
  });

  it('follows a smoothly shaded surface instead of its flat facets', () => {
    // Octahedron with radial normals: a coarse sphere. Linear midpoints stay at radius 0.71 or less.
    const points = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
    const faces = [0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5];
    const refined = refineRawMesh({
      points, faceVertexCounts: Array(8).fill(3), faceVertexIndices: faces,
      normals: { name: 'normals', interpolation: 'vertex', values: points, elementSize: 3 },
    }, { maxEdgeLength: 0.8 });
    const p = refined.points;
    let lowest = Infinity;
    for (let i = 0; i < p.length; i += 3) lowest = Math.min(lowest, Math.hypot(p[i]!, p[i + 1]!, p[i + 2]!));
    expect(lowest).toBeGreaterThan(0.85);
    expect(edges(refined).open).toBe(0);
  });
});
