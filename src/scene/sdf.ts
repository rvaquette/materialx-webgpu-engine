import type { RawMesh } from '../geometry/prepare.ts';

type Vec3 = readonly [number, number, number];
type V3 = [number, number, number];

export interface SdfBounds {
  min: Vec3;
  max: Vec3;
}

export type SdfDistanceFunction = (point: Vec3) => number;

export const DEFAULT_SDF_RESOLUTION = 32;
export const MIN_SDF_RESOLUTION = 12;
export const MAX_SDF_RESOLUTION = 96;
const MAX_SDF_GRID_SAMPLES = 1_000_000;
const MAX_SDF_TRIANGLES = 250_000;

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const normalize = (v: Vec3): V3 => {
  const magnitude = Math.hypot(v[0], v[1], v[2]);
  return magnitude > 1e-12 ? [v[0] / magnitude, v[1] / magnitude, v[2] / magnitude] : [0, 1, 0];
};

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RangeError(`${path} must be an SDF object.`);
  }
  return value as Record<string, unknown>;
}

function vector(value: unknown, path: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 ||
      !value.every(component => typeof component === 'number' && Number.isFinite(component) &&
        component >= -1e4 && component <= 1e4)) {
    throw new RangeError(`${path} must contain three finite numbers from -10000 to 10000.`);
  }
  return [value[0] as number, value[1] as number, value[2] as number];
}

export function validateSdfBounds(value: unknown): SdfBounds {
  const bounds = record(value, 'bounds');
  const min = vector(bounds.min, 'bounds.min');
  const max = vector(bounds.max, 'bounds.max');
  if (min.some((component, axis) => component >= max[axis]!)) {
    throw new RangeError('bounds.min must be less than bounds.max on all axes.');
  }
  return { min, max };
}

const CUBE_TETRAHEDRA: readonly (readonly [number, number, number, number])[] = [
  [0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6],
  [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6],
];
const CUBE_CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
  [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
];

/** Polygonizes a script-defined signed-distance function over its explicitly bounded domain. */
export function sdfToMesh(field: SdfDistanceFunction, domain: unknown, resolution = DEFAULT_SDF_RESOLUTION): RawMesh {
  if (typeof field !== 'function') throw new TypeError('SDF field must be a function.');
  const bounds = validateSdfBounds(domain);
  if (!Number.isInteger(resolution) || resolution < MIN_SDF_RESOLUTION || resolution > MAX_SDF_RESOLUTION) {
    throw new RangeError(`SDF resolution must be an integer from ${MIN_SDF_RESOLUTION} to ${MAX_SDF_RESOLUTION}.`);
  }
  const maxExtent = Math.max(...bounds.max.map((value, i) => value - bounds.min[i]!));
  if (!(maxExtent > 0) || !Number.isFinite(maxExtent)) throw new RangeError('SDF field has invalid extraction bounds.');
  const step = maxExtent / resolution;
  const pad = step * 1.5;
  const min = bounds.min.map(value => value - pad) as V3;
  const max = bounds.max.map(value => value + pad) as V3;
  const dims = max.map((value, i) => Math.ceil((value - min[i]!) / step)) as V3;
  const [nx, ny, nz] = dims;
  const sampleCount = (nx + 1) * (ny + 1) * (nz + 1);
  if (sampleCount > MAX_SDF_GRID_SAMPLES) throw new RangeError(`SDF extraction exceeds ${MAX_SDF_GRID_SAMPLES} field samples.`);
  const indexOf = (x: number, y: number, z: number): number => (z * (ny + 1) + y) * (nx + 1) + x;
  const pointsAt = (x: number, y: number, z: number): V3 => [min[0] + x * step, min[1] + y * step, min[2] + z * step];
  const values = new Float32Array(sampleCount);
  for (let z = 0; z <= nz; z++) for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
    const point = pointsAt(x, y, z);
    const value = field(point);
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new RangeError(`SDF field must return a finite signed distance at [${point.join(', ')}].`);
    }
    values[indexOf(x, y, z)] = value;
  }
  const gradients = new Float32Array(sampleCount * 3);
  for (let z = 0; z <= nz; z++) for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
    const i = indexOf(x, y, z);
    for (let axis = 0; axis < 3; axis++) {
      const coord = axis === 0 ? x : axis === 1 ? y : z;
      const limit = dims[axis]!;
      const before = [x, y, z], after = [x, y, z];
      before[axis] = Math.max(0, coord - 1);
      after[axis] = Math.min(limit, coord + 1);
      const delta = (after[axis]! - before[axis]!) * step;
      gradients[i * 3 + axis] = delta > 0
        ? (values[indexOf(after[0]!, after[1]!, after[2]!)]! - values[indexOf(before[0]!, before[1]!, before[2]!)]!) / delta
        : 0;
    }
  }
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const edgeVertices = new Map<number, number>();
  const vertexAtEdge = (ia: number, ib: number, pa: V3, pb: V3, va: number, vb: number): number => {
    const lo = Math.min(ia, ib), hi = Math.max(ia, ib);
    const key = lo * sampleCount + hi;
    const prior = edgeVertices.get(key);
    if (prior !== undefined) return prior;
    const t = clamp(va / (va - vb), 0, 1);
    const p: V3 = [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t];
    const n = normalize([0, 1, 2].map(axis =>
      gradients[ia * 3 + axis]! * (1 - t) + gradients[ib * 3 + axis]! * t) as V3);
    const index = positions.length / 3;
    positions.push(...p);
    normals.push(...n);
    uvs.push((p[0] - min[0]) / (max[0] - min[0]), (p[2] - min[2]) / (max[2] - min[2]));
    edgeVertices.set(key, index);
    return index;
  };
  const addTriangle = (a: number, b: number, c: number): void => {
    const abx = positions[b * 3]! - positions[a * 3]!;
    const aby = positions[b * 3 + 1]! - positions[a * 3 + 1]!;
    const abz = positions[b * 3 + 2]! - positions[a * 3 + 2]!;
    const acx = positions[c * 3]! - positions[a * 3]!;
    const acy = positions[c * 3 + 1]! - positions[a * 3 + 1]!;
    const acz = positions[c * 3 + 2]! - positions[a * 3 + 2]!;
    const faceX = aby * acz - abz * acy, faceY = abz * acx - abx * acz, faceZ = abx * acy - aby * acx;
    const nx = normals[a * 3]! + normals[b * 3]! + normals[c * 3]!;
    const ny = normals[a * 3 + 1]! + normals[b * 3 + 1]! + normals[c * 3 + 1]!;
    const nz = normals[a * 3 + 2]! + normals[b * 3 + 2]! + normals[c * 3 + 2]!;
    if (faceX * nx + faceY * ny + faceZ * nz < 0) indices.push(a, c, b);
    else indices.push(a, b, c);
    if (indices.length / 3 > MAX_SDF_TRIANGLES) {
      throw new RangeError(`SDF extraction exceeds ${MAX_SDF_TRIANGLES} triangles; lower the resolution or simplify the field.`);
    }
  };
  const edgeVertex = (ca: number, cb: number, cornerIds: number[], cornerPoints: V3[], cornerValues: number[]): number => {
    const ia = cornerIds[ca]!, ib = cornerIds[cb]!;
    return vertexAtEdge(ia, ib, cornerPoints[ca]!, cornerPoints[cb]!, cornerValues[ca]!, cornerValues[cb]!);
  };
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const ids = CUBE_CORNERS.map(([dx, dy, dz]) => indexOf(x + dx, y + dy, z + dz));
    const positionsAtCorners = CUBE_CORNERS.map(([dx, dy, dz]) => pointsAt(x + dx, y + dy, z + dz));
    const distances = ids.map(index => values[index]!);
    for (const tetra of CUBE_TETRAHEDRA) {
      const inside = tetra.filter(corner => distances[corner]! < 0);
      if (inside.length === 0 || inside.length === 4) continue;
      const outside = tetra.filter(corner => distances[corner]! >= 0);
      if (inside.length === 1) {
        addTriangle(
          edgeVertex(inside[0]!, outside[0]!, ids, positionsAtCorners, distances),
          edgeVertex(inside[0]!, outside[1]!, ids, positionsAtCorners, distances),
          edgeVertex(inside[0]!, outside[2]!, ids, positionsAtCorners, distances),
        );
      } else if (inside.length === 3) {
        addTriangle(
          edgeVertex(outside[0]!, inside[0]!, ids, positionsAtCorners, distances),
          edgeVertex(outside[0]!, inside[1]!, ids, positionsAtCorners, distances),
          edgeVertex(outside[0]!, inside[2]!, ids, positionsAtCorners, distances),
        );
      } else {
        const a = edgeVertex(inside[0]!, outside[0]!, ids, positionsAtCorners, distances);
        const b = edgeVertex(inside[0]!, outside[1]!, ids, positionsAtCorners, distances);
        const c = edgeVertex(inside[1]!, outside[0]!, ids, positionsAtCorners, distances);
        const d = edgeVertex(inside[1]!, outside[1]!, ids, positionsAtCorners, distances);
        addTriangle(a, b, c);
        addTriangle(b, d, c);
      }
    }
  }
  if (indices.length === 0) throw new RangeError('SDF field did not produce a surface inside its extraction bounds.');
  return {
    points: positions,
    faceVertexCounts: new Array<number>(indices.length / 3).fill(3),
    faceVertexIndices: indices,
    normals: { name: 'normals', interpolation: 'vertex', values: normals, elementSize: 3 },
    primvars: [{ name: 'st', interpolation: 'vertex', values: uvs, elementSize: 2 }],
    subdivisionScheme: 'none',
  };
}
