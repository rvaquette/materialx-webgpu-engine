import { describe, expect, it } from 'vitest';
import { evaluateSdf, sdfToMesh, validateSdfExpression } from '../../src/scene/sdf.ts';

describe('implicit SDF fields', () => {
  it('evaluates primitives, smooth combinations and metaballs with negative interior distances', () => {
    const blended = validateSdfExpression({
      type: 'smoothUnion',
      smoothness: 0.4,
      a: { type: 'sphere', center: [-0.4, 0, 0], radius: 0.7 },
      b: { type: 'box', center: [0.4, 0, 0], size: [0.8, 0.8, 0.8], rounding: 0.1 },
    });
    const blobs = validateSdfExpression({
      type: 'metaballs', smoothness: 0.35,
      balls: [
        { center: [-0.35, 0, 0], radius: 0.5 },
        { center: [0.35, 0, 0], radius: 0.5 },
      ],
    });
    expect(evaluateSdf({ type: 'sphere', radius: 1 }, [0, 0, 0])).toBe(-1);
    expect(evaluateSdf(blended, [0, 0, 0])).toBeLessThan(0);
    expect(evaluateSdf(blobs, [0, 0, 0])).toBeLessThan(0);
    expect(evaluateSdf(validateSdfExpression({
      type: 'smoothDifference', smoothness: 0.2,
      a: { type: 'sphere', radius: 1 },
      b: { type: 'sphere', center: [0.4, 0, 0], radius: 0.3 },
    }), [0.4, 0, 0])).toBeGreaterThan(0);
  });

  it('extracts a closed, outward-normalled sphere mesh within the triangle budget', () => {
    const mesh = sdfToMesh({ type: 'sphere', radius: 1 }, 24);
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
    const fractal = sdfToMesh({ type: 'mandelbulb', iterations: 3 }, 20);
    expect(fractal.faceVertexIndices.length).toBeGreaterThan(0);
  });

  it('rejects invalid fields and extraction settings', () => {
    expect(() => validateSdfExpression({ type: 'sphere', radius: 0 })).toThrow(/radius/);
    expect(() => validateSdfExpression({ type: 'smoothUnion', a: {}, b: {}, smoothness: 0 })).toThrow(/type/);
    expect(() => validateSdfExpression({
      type: 'mandelbulb', iterations: 2.5,
    })).toThrow(/iterations must be an integer/);
    expect(() => sdfToMesh({ type: 'sphere', radius: 1 }, 8)).toThrow(/resolution/);
    expect(() => sdfToMesh({ type: 'intersection', a: { type: 'sphere', radius: 1 }, b: { type: 'sphere', center: [4, 0, 0], radius: 1 } }, 16))
      .toThrow(/empty or disjoint bounds/);
  });
});
