import type { RawMesh } from '../geometry/prepare.ts';

type Vec3 = readonly [number, number, number];

export type SdfExpression =
  | { type: 'sphere'; center?: Vec3; radius: number }
  | { type: 'box'; center?: Vec3; size: Vec3; rounding?: number }
  | { type: 'torus'; center?: Vec3; majorRadius: number; minorRadius: number }
  | { type: 'mandelbulb'; center?: Vec3; power?: number; iterations?: number; bailout?: number; boundRadius?: number }
  | { type: 'metaballs'; balls: readonly { center: Vec3; radius: number }[]; smoothness: number }
  | { type: 'union' | 'difference' | 'intersection'; a: SdfExpression; b: SdfExpression }
  | { type: 'smoothUnion' | 'smoothDifference' | 'smoothIntersection'; a: SdfExpression; b: SdfExpression; smoothness: number };

export const DEFAULT_SDF_RESOLUTION = 32;
export const MIN_SDF_RESOLUTION = 12;
export const MAX_SDF_RESOLUTION = 96;
const MAX_SDF_NODES = 128;
const MAX_SDF_DEPTH = 16;
const MAX_SDF_GRID_SAMPLES = 1_000_000;
const MAX_SDF_EVALUATIONS = 30_000_000;
const MAX_SDF_TRIANGLES = 250_000;

type V3 = [number, number, number];
type Bounds = { min: V3; max: V3 };

const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
const sub = (a: Vec3, b: Vec3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const normalize = (v: Vec3): V3 => {
  const magnitude = length(v);
  return magnitude > 1e-12 ? [v[0] / magnitude, v[1] / magnitude, v[2] / magnitude] : [0, 1, 0];
};

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RangeError(`${path} must be an SDF object.`);
  }
  return value as Record<string, unknown>;
}

function finite(value: unknown, path: string, min = -1e4, max = 1e4): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${path} must be a finite number from ${min} to ${max}.`);
  }
  return value;
}

function positive(value: unknown, path: string): number {
  return finite(value, path, Number.MIN_VALUE, 1e4);
}

function vector(value: unknown, path: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) throw new RangeError(`${path} must contain three numbers.`);
  return [
    finite(value[0], `${path}[0]`),
    finite(value[1], `${path}[1]`),
    finite(value[2], `${path}[2]`),
  ];
}

/** Validates and copies the JSON-compatible field tree accepted by scripted SDF objects. */
export function validateSdfExpression(value: unknown): SdfExpression {
  let nodeCount = 0;
  const visit = (input: unknown, path: string, depth: number): SdfExpression => {
    if (depth > MAX_SDF_DEPTH || ++nodeCount > MAX_SDF_NODES) {
      throw new RangeError(`SDF expression exceeds the ${MAX_SDF_DEPTH}-level or ${MAX_SDF_NODES}-node limit.`);
    }
    const node = record(input, path);
    const type = node.type;
    const center = (): Vec3 => node.center === undefined ? [0, 0, 0] : vector(node.center, `${path}.center`);
    if (type === 'sphere') return { type, center: center(), radius: positive(node.radius, `${path}.radius`) };
    if (type === 'box') {
      const size = vector(node.size, `${path}.size`);
      if (size.some(component => component <= 0)) throw new RangeError(`${path}.size components must be positive.`);
      const rounding = node.rounding === undefined ? 0 : finite(node.rounding, `${path}.rounding`, 0, Math.min(...size) * 0.5);
      return { type, center: center(), size, rounding };
    }
    if (type === 'torus') {
      return {
        type, center: center(),
        majorRadius: positive(node.majorRadius, `${path}.majorRadius`),
        minorRadius: positive(node.minorRadius, `${path}.minorRadius`),
      };
    }
    if (type === 'mandelbulb') {
      const iterations = finite(node.iterations ?? 8, `${path}.iterations`, 2, 12);
      if (!Number.isInteger(iterations)) throw new RangeError(`${path}.iterations must be an integer from 2 to 12.`);
      return {
        type, center: center(),
        power: finite(node.power ?? 8, `${path}.power`, 2, 16),
        iterations,
        bailout: finite(node.bailout ?? 4, `${path}.bailout`, 2, 16),
        boundRadius: positive(node.boundRadius ?? 2, `${path}.boundRadius`),
      };
    }
    if (type === 'metaballs') {
      if (!Array.isArray(node.balls) || node.balls.length < 2 || node.balls.length > 32) {
        throw new RangeError(`${path}.balls must contain 2 to 32 spheres.`);
      }
      const balls = node.balls.map((item, index) => {
        const ball = record(item, `${path}.balls[${index}]`);
        return {
          center: vector(ball.center, `${path}.balls[${index}].center`),
          radius: positive(ball.radius, `${path}.balls[${index}].radius`),
        };
      });
      return { type, balls, smoothness: positive(node.smoothness, `${path}.smoothness`) };
    }
    if (type === 'union' || type === 'difference' || type === 'intersection'
        || type === 'smoothUnion' || type === 'smoothDifference' || type === 'smoothIntersection') {
      const a = visit(node.a, `${path}.a`, depth + 1);
      const b = visit(node.b, `${path}.b`, depth + 1);
      if (type === 'smoothUnion' || type === 'smoothDifference' || type === 'smoothIntersection') {
        return { type, a, b, smoothness: positive(node.smoothness, `${path}.smoothness`) };
      }
      return { type, a, b };
    }
    throw new RangeError(`${path}.type must be sphere, box, torus, mandelbulb, metaballs, union, difference, intersection, smoothUnion, smoothDifference or smoothIntersection.`);
  };
  return visit(value, 'field', 0);
}

function smoothMin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1);
  return b * (1 - h) + a * h - k * h * (1 - h);
}

function smoothMax(a: number, b: number, k: number): number {
  return -smoothMin(-a, -b, k);
}

/** Evaluates one signed-distance expression; negative values are inside. */
export function evaluateSdf(expression: SdfExpression, p: Vec3): number {
  switch (expression.type) {
    case 'sphere':
      return length(sub(p, expression.center ?? [0, 0, 0])) - expression.radius;
    case 'box': {
      const q = sub(p, expression.center ?? [0, 0, 0]).map((value, i) =>
        Math.abs(value) - expression.size[i]! * 0.5 + (expression.rounding ?? 0)) as V3;
      return length([Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0)])
        + Math.min(Math.max(q[0], q[1], q[2]), 0) - (expression.rounding ?? 0);
    }
    case 'torus': {
      const q = sub(p, expression.center ?? [0, 0, 0]);
      return Math.hypot(Math.hypot(q[0], q[2]) - expression.majorRadius, q[1]) - expression.minorRadius;
    }
    case 'mandelbulb': {
      const center = expression.center ?? [0, 0, 0];
      const power = expression.power ?? 8;
      const iterations = expression.iterations ?? 8;
      const bailout = expression.bailout ?? 4;
      let z = sub(p, center);
      let derivative = 1;
      let radius = 0;
      for (let i = 0; i < iterations; i++) {
        radius = length(z);
        if (radius > bailout) break;
        if (radius < 1e-8) return -1e-4;
        const safeRadius = Math.max(radius, 1e-8);
        const theta = Math.acos(clamp(z[1] / safeRadius, -1, 1)) * power;
        const phi = Math.atan2(z[2], z[0]) * power;
        derivative = Math.pow(safeRadius, power - 1) * power * derivative + 1;
        const magnitude = Math.pow(safeRadius, power);
        z = add([
          magnitude * Math.sin(theta) * Math.cos(phi),
          magnitude * Math.cos(theta),
          magnitude * Math.sin(theta) * Math.sin(phi),
        ], sub(p, center));
      }
      return 0.5 * Math.log(Math.max(radius, 1e-8)) * radius / derivative;
    }
    case 'metaballs': {
      let distance = length(sub(p, expression.balls[0]!.center)) - expression.balls[0]!.radius;
      for (let i = 1; i < expression.balls.length; i++) {
        const ball = expression.balls[i]!;
        distance = smoothMin(distance, length(sub(p, ball.center)) - ball.radius, expression.smoothness);
      }
      return distance;
    }
    case 'union':
      return Math.min(evaluateSdf(expression.a, p), evaluateSdf(expression.b, p));
    case 'difference':
      return Math.max(evaluateSdf(expression.a, p), -evaluateSdf(expression.b, p));
    case 'intersection':
      return Math.max(evaluateSdf(expression.a, p), evaluateSdf(expression.b, p));
    case 'smoothUnion':
      return smoothMin(evaluateSdf(expression.a, p), evaluateSdf(expression.b, p), expression.smoothness);
    case 'smoothDifference':
      return smoothMax(evaluateSdf(expression.a, p), -evaluateSdf(expression.b, p), expression.smoothness);
    case 'smoothIntersection':
      return smoothMax(evaluateSdf(expression.a, p), evaluateSdf(expression.b, p), expression.smoothness);
  }
}

function mergeBounds(a: Bounds, b: Bounds): Bounds {
  return {
    min: a.min.map((value, i) => Math.min(value, b.min[i]!)) as V3,
    max: a.max.map((value, i) => Math.max(value, b.max[i]!)) as V3,
  };
}

function expand(bounds: Bounds, amount: number): Bounds {
  return { min: bounds.min.map(value => value - amount) as V3, max: bounds.max.map(value => value + amount) as V3 };
}

/** Conservative local-space bounds used to choose the finite extraction domain. */
export function sdfBounds(expression: SdfExpression): Bounds {
  switch (expression.type) {
    case 'sphere': {
      const r: V3 = [expression.radius, expression.radius, expression.radius];
      return { min: sub(expression.center ?? [0, 0, 0], r), max: add(expression.center ?? [0, 0, 0], r) };
    }
    case 'box': {
      const r = expression.size.map(value => value * 0.5 + (expression.rounding ?? 0)) as V3;
      const center = expression.center ?? [0, 0, 0];
      return { min: sub(center, r), max: add(center, r) };
    }
    case 'torus': {
      const r: V3 = [expression.majorRadius + expression.minorRadius, expression.minorRadius,
        expression.majorRadius + expression.minorRadius];
      const center = expression.center ?? [0, 0, 0];
      return { min: sub(center, r), max: add(center, r) };
    }
    case 'mandelbulb': {
      const radius = expression.boundRadius ?? 2;
      const r: V3 = [radius, radius, radius];
      const center = expression.center ?? [0, 0, 0];
      return { min: sub(center, r), max: add(center, r) };
    }
    case 'metaballs': {
      const first = expression.balls[0]!;
      let result: Bounds = {
        min: first.center.map(value => value - first.radius) as V3,
        max: first.center.map(value => value + first.radius) as V3,
      };
      for (const ball of expression.balls.slice(1)) {
        result = mergeBounds(result, {
          min: ball.center.map(value => value - ball.radius) as V3,
          max: ball.center.map(value => value + ball.radius) as V3,
        });
      }
      return expand(result, expression.smoothness);
    }
    case 'union':
      return mergeBounds(sdfBounds(expression.a), sdfBounds(expression.b));
    case 'difference':
      return sdfBounds(expression.a);
    case 'intersection': {
      const a = sdfBounds(expression.a), b = sdfBounds(expression.b);
      return {
        min: a.min.map((value, i) => Math.max(value, b.min[i]!)) as V3,
        max: a.max.map((value, i) => Math.min(value, b.max[i]!)) as V3,
      };
    }
    case 'smoothUnion':
      return expand(mergeBounds(sdfBounds(expression.a), sdfBounds(expression.b)), expression.smoothness * 0.25);
    case 'smoothDifference':
      return expand(sdfBounds(expression.a), expression.smoothness * 0.25);
    case 'smoothIntersection': {
      const a = sdfBounds(expression.a), b = sdfBounds(expression.b);
      return expand({
        min: a.min.map((value, i) => Math.max(value, b.min[i]!)) as V3,
        max: a.max.map((value, i) => Math.min(value, b.max[i]!)) as V3,
      }, expression.smoothness * 0.25);
    }
  }
}

function evaluationCost(expression: SdfExpression): number {
  switch (expression.type) {
    case 'mandelbulb':
      return 4 * (expression.iterations ?? 8);
    case 'metaballs':
      return 4 * expression.balls.length;
    case 'union':
    case 'difference':
    case 'intersection':
    case 'smoothUnion':
    case 'smoothDifference':
    case 'smoothIntersection':
      return 1 + evaluationCost(expression.a) + evaluationCost(expression.b);
    default:
      return 1;
  }
}

const CUBE_TETRAHEDRA: readonly (readonly [number, number, number, number])[] = [
  [0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6],
  [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6],
];
const CUBE_CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
  [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
];

/** Extracts a watertight indexed triangle surface by marching tetrahedra. */
export function sdfToMesh(input: unknown, resolution = DEFAULT_SDF_RESOLUTION): RawMesh {
  const expression = validateSdfExpression(input);
  if (!Number.isInteger(resolution) || resolution < MIN_SDF_RESOLUTION || resolution > MAX_SDF_RESOLUTION) {
    throw new RangeError(`SDF resolution must be an integer from ${MIN_SDF_RESOLUTION} to ${MAX_SDF_RESOLUTION}.`);
  }
  const bounds = sdfBounds(expression);
  if (bounds.min.some((value, axis) => value >= bounds.max[axis]!)) {
    throw new RangeError('SDF field has empty or disjoint bounds.');
  }
  const maxExtent = Math.max(...bounds.max.map((value, i) => value - bounds.min[i]!));
  const step = maxExtent / resolution;
  const pad = step * 1.5;
  const min = bounds.min.map(value => value - pad) as V3;
  const max = bounds.max.map(value => value + pad) as V3;
  const dims = max.map((value, i) => Math.ceil((value - min[i]!) / step)) as V3;
  const [nx, ny, nz] = dims;
  const sampleCount = (nx + 1) * (ny + 1) * (nz + 1);
  if (sampleCount > MAX_SDF_GRID_SAMPLES) throw new RangeError(`SDF extraction exceeds ${MAX_SDF_GRID_SAMPLES} field samples.`);
  if (sampleCount * evaluationCost(expression) > MAX_SDF_EVALUATIONS) {
    throw new RangeError(`SDF extraction exceeds ${MAX_SDF_EVALUATIONS} field evaluations; lower the resolution or simplify the field.`);
  }
  const indexOf = (x: number, y: number, z: number): number => (z * (ny + 1) + y) * (nx + 1) + x;
  const pointsAt = (x: number, y: number, z: number): V3 => [min[0] + x * step, min[1] + y * step, min[2] + z * step];
  const values = new Float32Array(sampleCount);
  for (let z = 0; z <= nz; z++) for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
    values[indexOf(x, y, z)] = evaluateSdf(expression, pointsAt(x, y, z));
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
