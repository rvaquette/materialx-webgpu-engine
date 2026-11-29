import type { RawMesh } from '../geometry/prepare.ts';

export const HAIR_LIMITS = {
  strands: 5_000,
  segments: 8,
  sides: 3,
} as const;

export interface HairSettings {
  density: number;
  length: number;
  thickness: number;
  seed: number;
  orientation: readonly number[];
  comb: readonly number[];
  curvature: number;
  waviness: number;
  clumping: number;
  segments: number;
}

export const HAIR_DEFAULTS: Readonly<HairSettings> = {
  density: 250,
  length: 0.1,
  thickness: 0.008,
  seed: 1,
  orientation: [0, 0, 0],
  comb: [0, 0, 0],
  curvature: 0.35,
  waviness: 0,
  clumping: 0,
  segments: 5,
};

export function validateHairSettings(settings: HairSettings): void {
  const { density, length, thickness, seed, curvature, waviness, clumping, segments } = settings;
  if (!Number.isFinite(density) || density <= 0 || density > 1_000_000) throw new RangeError('density must be in (0, 1000000].');
  if (!Number.isFinite(length) || length <= 0 || length > 100) throw new RangeError('length must be in (0, 100].');
  if (!Number.isFinite(thickness) || thickness <= 0 || thickness > 10) throw new RangeError('thickness must be in (0, 10].');
  if (!Number.isInteger(seed)) throw new RangeError('seed must be an integer.');
  if (!Number.isFinite(curvature) || curvature < 0 || curvature > 2) throw new RangeError('curvature must be in [0, 2].');
  if (!Number.isFinite(waviness) || waviness < 0 || waviness > 1) throw new RangeError('waviness must be in [0, 1].');
  if (!Number.isFinite(clumping) || clumping < 0 || clumping > 1) throw new RangeError('clumping must be in [0, 1].');
  if (!Number.isInteger(segments) || segments < 2 || segments > HAIR_LIMITS.segments) {
    throw new RangeError(`segments must be an integer from 2 to ${HAIR_LIMITS.segments}.`);
  }
  for (const [name, vector] of [['orientation', settings.orientation], ['comb', settings.comb]] as const) {
    if (vector.length !== 3 || vector.some(value => !Number.isFinite(value))) throw new RangeError(`${name} must be a finite vector3.`);
  }
}

type V3 = [number, number, number];
interface Triangle {
  a: V3;
  b: V3;
  c: V3;
  normal: V3;
  cumulativeArea: number;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, scale: number): V3 => [a[0] * scale, a[1] * scale, a[2] * scale];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function normalize(value: V3): V3 {
  const length = Math.hypot(...value);
  return length > 0 ? mul(value, 1 / length) : [0, 1, 0];
}

/** Builds one renderable tube mesh from an emitter mesh; no per-strand scene objects are created. */
export function createHairMesh(emitter: RawMesh, settings: HairSettings): { mesh: RawMesh; strandCount: number } {
  validateHairSettings(settings);
  const triangles: Triangle[] = [];
  let totalArea = 0, faceOffset = 0;
  const holes = new Set(emitter.holeIndices ?? []);
  const vertex = (index: number): V3 => [
    emitter.points[index * 3]!, emitter.points[index * 3 + 1]!, emitter.points[index * 3 + 2]!,
  ];
  for (let face = 0; face < emitter.faceVertexCounts.length; face++) {
    const count = emitter.faceVertexCounts[face]!;
    if (holes.has(face)) {
      faceOffset += count;
      continue;
    }
    const first = emitter.faceVertexIndices[faceOffset]!;
    for (let i = 1; i + 1 < count; i++) {
      const a = vertex(first), b = vertex(emitter.faceVertexIndices[faceOffset + i]!), c = vertex(emitter.faceVertexIndices[faceOffset + i + 1]!);
      const normalVector = cross(sub(b, a), sub(c, a));
      if (emitter.leftHanded) {
        normalVector[0] = -normalVector[0];
        normalVector[1] = -normalVector[1];
        normalVector[2] = -normalVector[2];
      }
      const area = Math.hypot(...normalVector) * 0.5;
      if (area > 0 && Number.isFinite(area)) {
        totalArea += area;
        triangles.push({ a, b, c, normal: normalize(normalVector), cumulativeArea: totalArea });
      }
    }
    faceOffset += count;
  }
  if (!(totalArea > 0) || !Number.isFinite(totalArea)) throw new RangeError('emitter has no finite surface area.');
  const strandCount = Math.max(1, Math.round(totalArea * settings.density));
  if (strandCount > HAIR_LIMITS.strands) {
    throw new RangeError(`density would create ${strandCount} strands; the limit is ${HAIR_LIMITS.strands}.`);
  }

  let state = settings.seed >>> 0;
  const random = (): number => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const points: number[] = [];
  const normals: number[] = [];
  const st: number[] = [];
  const faceVertexCounts: number[] = [];
  const faceVertexIndices: number[] = [];
  const sides = HAIR_LIMITS.sides;
  const orientation = settings.orientation as V3;
  const comb = settings.comb as V3;
  let clumpDirection: V3 = [0, 0, 0];
  let clumpTriangle: Triangle | undefined;
  let clumpRoot: V3 | undefined;
  let clumpNormal: V3 | undefined;
  const chooseTriangle = (): Triangle => {
    const choice = random() * totalArea;
    let low = 0, high = triangles.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (choice < triangles[middle]!.cumulativeArea) high = middle;
      else low = middle + 1;
    }
    return triangles[low]!;
  };
  const sampleTriangle = (triangle: Triangle): V3 => {
    const rootWeight = Math.sqrt(random());
    const secondWeight = random();
    return add(add(mul(triangle.a, 1 - rootWeight), mul(triangle.b, rootWeight * (1 - secondWeight))),
      mul(triangle.c, rootWeight * secondWeight));
  };

  for (let strand = 0; strand < strandCount; strand++) {
    if (strand % 8 === 0) {
      clumpDirection = normalize([random() - 0.5, random() * 0.2, random() - 0.5]);
      clumpTriangle = settings.clumping > 0 ? chooseTriangle() : undefined;
      clumpRoot = clumpTriangle && sampleTriangle(clumpTriangle);
      clumpNormal = clumpTriangle?.normal;
    }
    const triangle = clumpTriangle ?? chooseTriangle();
    const sampledRoot = sampleTriangle(triangle);
    const amount = settings.clumping * 0.65;
    const root = clumpRoot ? add(mul(sampledRoot, 1 - amount), mul(clumpRoot, amount)) : sampledRoot;
    const normal = clumpNormal ? normalize(add(mul(triangle.normal, 1 - amount * 0.5), mul(clumpNormal, amount * 0.5))) : triangle.normal;
    const biased = normalize(add(normal, orientation));
    const variation: V3 = [random() - 0.5, random() * 0.15, random() - 0.5];
    const direction = normalize(add(add(biased, mul(variation, 0.12)), mul(clumpDirection, settings.clumping * 0.5)));
    const side = normalize(cross(direction, Math.abs(direction[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const phase = random() * Math.PI * 2;
    const strandLength = settings.length * (0.85 + random() * 0.3);
    const centers: V3[] = [];
    for (let step = 0; step <= settings.segments; step++) {
      const t = step / settings.segments;
      const bend = mul(comb, settings.curvature * strandLength * t * t);
      const wave = mul(side, Math.sin(t * Math.PI * 4 + phase) * settings.waviness * strandLength * t);
      centers.push(add(add(add(root, mul(normal, settings.thickness * 0.35)), mul(direction, strandLength * t)), add(bend, wave)));
    }
    const firstVertex = points.length / 3;
    let frameNormal = side;
    for (let step = 0; step <= settings.segments; step++) {
      const tangent = normalize(sub(centers[Math.min(step + 1, settings.segments)]!, centers[Math.max(step - 1, 0)]!));
      frameNormal = normalize(sub(frameNormal, mul(tangent, dot(frameNormal, tangent))));
      const frameBinormal = normalize(cross(tangent, frameNormal));
      const t = step / settings.segments;
      const radius = settings.thickness * 0.5 * (1 - 0.9 * t);
      for (let radial = 0; radial < sides; radial++) {
        const angle = radial * Math.PI * 2 / sides;
        const normalAtVertex = normalize(add(mul(frameNormal, Math.cos(angle)), mul(frameBinormal, Math.sin(angle))));
        const point = add(centers[step]!, mul(normalAtVertex, radius));
        points.push(...point);
        normals.push(...normalAtVertex);
        st.push(t, radial / sides);
      }
    }
    for (let step = 0; step < settings.segments; step++) {
      for (let radial = 0; radial < sides; radial++) {
        const a = firstVertex + step * sides + radial;
        const b = firstVertex + step * sides + (radial + 1) % sides;
        const c = firstVertex + (step + 1) * sides + radial;
        const d = firstVertex + (step + 1) * sides + (radial + 1) % sides;
        faceVertexCounts.push(3, 3);
        faceVertexIndices.push(a, b, c, b, d, c);
      }
    }
  }

  return {
    strandCount,
    mesh: {
      points,
      faceVertexCounts,
      faceVertexIndices,
      normals: { name: 'normals', interpolation: 'vertex', values: normals, elementSize: 3 },
      primvars: [{ name: 'st', interpolation: 'vertex', values: st, elementSize: 2 }],
    },
  };
}
