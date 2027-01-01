import { describe, expect, it } from 'vitest';
import { drapeClothObj } from '../../src/scene/cloth-drape.ts';

describe('drapeClothObj', () => {
  it('drapes over a sphere without going through it or stretching much', () => {
    const segments = 24, size = 3;
    const lines = drapeClothObj({
      size, segments, position: [0, 2.05, 0], sphere: { center: [0, 1, 0], radius: 1 }, duration: 2,
    }).split('\n');
    const points = lines.filter(line => line.startsWith('v ')).map(line => line.slice(2).split(' ').map(Number));
    expect(points).toHaveLength((segments + 1) ** 2);
    expect(lines.filter(line => line.startsWith('f '))).toHaveLength(segments * segments * 2);
    for (const [x, y, z] of points) {
      expect(Math.hypot(x!, y! - 1, z!)).toBeGreaterThan(0.99);
      expect(y).toBeGreaterThanOrEqual(0);
    }
    // The corners fell well below the top, and the threads kept their length.
    expect(points[0]![1]).toBeLessThan(1);
    let total = 0;
    for (let row = 0; row <= segments; row++) {
      for (let column = 0; column < segments; column++) {
        const a = points[row * (segments + 1) + column]!, b = points[row * (segments + 1) + column + 1]!;
        total += Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
      }
    }
    expect(total / (segments * (segments + 1))).toBeCloseTo(size / segments, 2);
  });
});
