import { describe, expect, it } from 'vitest';
import { sdfToMesh, validateSdfBounds } from '../../src/scene/sdf.ts';

const sphere = (center: readonly number[], radius: number) => (point: readonly number[]): number =>
  Math.hypot(point[0]! - center[0]!, point[1]! - center[1]!, point[2]! - center[2]!) - radius;

const smoothUnion = (a: (point: readonly number[]) => number, b: (point: readonly number[]) => number, k: number) =>
  (point: readonly number[]): number => {
    const da = a(point), db = b(point);
    const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (db - da) / k));
    return db * (1 - h) + da * h - k * h * (1 - h);
  };

describe('script-defined SDF fields', () => {
  it('validates explicit extraction bounds', () => {
    expect(validateSdfBounds({ min: [-1, -2, -3], max: [1, 2, 3] })).toEqual({
      min: [-1, -2, -3], max: [1, 2, 3],
    });
    expect(() => validateSdfBounds({ min: [0, 0, 0], max: [1, 0, 1] })).toThrow(/less than/);
    expect(() => validateSdfBounds({ min: [0, NaN, 0], max: [1, 1, 1] })).toThrow(/finite numbers/);
  });

  it('extracts a closed, outward-normalled mesh from a custom smooth-union function', () => {
    const field = smoothUnion(sphere([-0.4, 0, 0], 0.7), sphere([0.4, 0, 0], 0.7), 0.35);
    expect(field([0, 0, 0])).toBeLessThan(0);
    const mesh = sdfToMesh(field, { min: [-1.4, -1.1, -1.1], max: [1.4, 1.1, 1.1] }, 24);
    expect(mesh.faceVertexIndices.length).toBeGreaterThan(0);
    expect(mesh.faceVertexIndices.length / 3).toBeLessThan(250_000);
    for (let i = 0; i < mesh.points.length; i += 3) {
      const p = mesh.points.slice(i, i + 3);
      const n = mesh.normals!.values.slice(i, i + 3);
      expect(Math.hypot(...n)).toBeCloseTo(1, 5);
      expect(p.reduce((sum, value, axis) => sum + value * n[axis]!, 0)).toBeGreaterThan(0);
    }
    const edgeUses = new Map<string, number>();
    for (let i = 0; i < mesh.faceVertexIndices.length; i += 3) {
      const triangle = mesh.faceVertexIndices.slice(i, i + 3);
      for (let edge = 0; edge < 3; edge++) {
        const a = triangle[edge]!, b = triangle[(edge + 1) % 3]!;
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        edgeUses.set(key, (edgeUses.get(key) ?? 0) + 1);
      }
    }
    expect([...edgeUses.values()].every(count => count === 2)).toBe(true);
    for (const index of mesh.primvars![0]!.values) expect(index).toBeGreaterThanOrEqual(0);
  });

  it('rejects invalid functions, bounds, and extraction settings', () => {
    const bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
    expect(() => sdfToMesh(null as never, bounds)).toThrow(/function/);
    expect(() => sdfToMesh(() => NaN, bounds)).toThrow(/finite signed distance/);
    expect(() => sdfToMesh(sphere([0, 0, 0], 1), bounds, 8)).toThrow(/resolution/);
    expect(() => sdfToMesh(() => 1, bounds, 16)).toThrow(/did not produce a surface/);
  });
});
