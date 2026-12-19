import { describe, expect, it } from 'vitest';
import { packBaseSurface, triangleDistance, type BaseTriangle } from '../../src/scene/implicit-base.ts';
import { implicitLibraryWgsl, implicitProgram, validateImplicitSettings } from '../../src/scene/implicit.ts';
import { simulationLayout } from '../../src/scene/simulation.ts';
import { cutImplicitBases } from '../../src/render/implicit-base.ts';
import { buildGeometry, type InstanceResource, type SceneResources } from '../../src/render/scene-resources.ts';
import { IDENTITY4 } from '../../src/scene/transforms.ts';

/** n x n unit quads of the plane y = 0 over [0, n]^2, normals +y. */
function plane(n: number): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) { positions.push(x, 0, z); normals.push(0, 1, 0); }
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * (n + 1) + x;
      indices.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

const triangle = (positions: number[]): BaseTriangle => ({ positions, normals: [0, 1, 0, 0, 1, 0, 0, 1, 0], uvs: [0, 0, 1, 0, 0, 1] });

/** Sample of the packed sparse grid at lattice point (x, y, z), decoded like the WGSL helper. */
function latticeSample(cells: Uint32Array, x: number, y: number, z: number): number {
  const floats = new Float32Array(cells.buffer);
  const [, table, bricks] = cells;
  const dims = [cells[8]!, cells[9]!, cells[10]!];
  const b = [x, y, z].map((value, axis) => Math.min(Math.floor(value / 8), dims[axis]! - 1));
  const entry = (table! + b[0]! + dims[0]! * (b[1]! + dims[1]! * b[2]!)) * 4;
  if (cells[entry] === 0xffffffff) return floats[entry + 1]!;
  const local = [x, y, z].map((value, axis) => value - b[axis]! * 8);
  return floats[(bricks! + cells[entry]! * 365) * 4 + local[0]! + 9 * (local[1]! + 9 * local[2]!)]!;
}

describe('implicit fields anchored to a base mesh', () => {
  it('measures the signed distance to a triangle, outside past its open features', () => {
    const t = triangle([0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(triangleDistance(0.2, 0.5, 0.2, t, 0)).toBeCloseTo(0.5);
    expect(triangleDistance(0.2, -0.5, 0.2, t, 0)).toBeCloseTo(-0.5);
    // Beyond the open edge ca (x = 0), the point is outside, the margin farther.
    expect(triangleDistance(-0.3, -0.4, 0.2, t, 4, 0.1)).toBeCloseTo(0.6);
    expect(triangleDistance(-0.3, -0.4, 0.2, t, 0)).toBeCloseTo(-0.5);
  });

  it('bakes exact signed distances near the triangles and lower bounds in empty bricks', () => {
    const { positions, indices } = plane(4);
    const triangles: BaseTriangle[] = [];
    for (let t = 0; t < indices.length; t += 3) {
      triangles.push(triangle([...indices.slice(t, t + 3)].flatMap(v => [...positions.slice(v * 3, v * 3 + 3)])));
    }
    const cells = packBaseSurface(triangles);
    const floats = new Float32Array(cells.buffer);
    expect(cells[0]).toBe(32);
    const [ox, oy, oz, voxel] = [floats[4]!, floats[5]!, floats[6]!, floats[7]!];
    const band = floats[12]!;
    const at = (x: number, y: number, z: number): number[] => [x, y, z].map((value, axis) => Math.round((value - [ox, oy, oz][axis]!) / voxel));
    const [x, y0, z] = at(2, 0, 2);
    // Lattice heights are not on the plane: the sample equals the signed height of its lattice point.
    const height = (y: number): number => oy + y * voxel;
    expect(latticeSample(cells, x!, y0!, z!)).toBeCloseTo(height(y0!), 6);
    expect(latticeSample(cells, x!, y0! + 2, z!)).toBeCloseTo(height(y0! + 2), 6);
    expect(latticeSample(cells, x!, y0! - 2, z!)).toBeCloseTo(height(y0! - 2), 6);
    // Far above the plane: a positive lower bound, never more than the true distance.
    const top = cells[9]! * 8;
    const far = latticeSample(cells, x!, top, z!);
    expect(far).toBeGreaterThan(0);
    expect(far).toBeLessThanOrEqual(height(top) + 1e-6);
    expect(far).toBeLessThanOrEqual(band + 1e-6);
  });

  it('cuts the base triangles inside the bounds and anchors the field to them and their ring', () => {
    const mesh = plane(6);
    const geometry = buildGeometry('/World/base', '/World/base', {
      positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, attributes: new Map(), subsets: [],
      subdivision: { scheme: 'none', level: 0, applied: false }, displacement: { required: false },
    });
    const instance = (path: string): InstanceResource => ({ id: path, prototypeId: path, primPath: path, transform: IDENTITY4, hasGeometry: true });
    const settings = validateImplicitSettings({
      code: 'fn sdf(p: vec3f, time: f32) -> f32 { return surfaceDistance(p).x; }',
      bounds: { min: [1.5, -1, 1.5], max: [4.5, 1, 4.5] }, base: '/World/base',
    });
    const resources = { geometries: new Map([['/World/base', geometry]]), materials: new Map(),
      instances: [instance('/World/base'), instance('/World/field')], tlas: undefined as never,
      pendingGeometry: [], pendingMaterials: [], unboundGprims: [], implicits: new Map([['/World/field', settings]]) } as SceneResources;
    const cut = cutImplicitBases(resources);
    // The 2 x 2 quads from (2, 2) to (4, 4) leave the mesh; they and the ring of triangles sharing
    // one of their vertices anchor the field.
    expect(cut.geometries.get('/World/base')!.triangleCount).toBe(72 - 8);
    const inside = (v: number): boolean => [0, 2].every(axis => mesh.positions[v * 3 + axis]! >= 2 && mesh.positions[v * 3 + axis]! <= 4);
    let ring = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const corners = [...mesh.indices.slice(t, t + 3)];
      if (!corners.every(inside) && corners.some(inside)) ring++;
    }
    const anchored = cut.implicits!.get('/World/field')!;
    expect(anchored.surfaceData![0]).toBe(8 + ring);
    const layout = simulationLayout(cut.implicits!.values());
    const program = implicitProgram(anchored, layout);
    expect(program.surface).toBe(0);
    const wgsl = implicitLibraryWgsl([program]);
    expect(wgsl).toContain('case 0u: { return mxi0_mxSurfaceNormal(p, g, epsilon); }');
    // The sparse grid is sampled from two sites only: the field's surfaceDistance and the normal probes.
    expect(wgsl.match(/(?<!fn )mxi0_mxsSample\(p/g)).toHaveLength(2);
    expect(() => validateImplicitSettings({ code: settings.code, bounds: settings.bounds })).toThrow(/needs a base mesh/);
  });
});
