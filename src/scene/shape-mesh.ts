// Meshes built from script data: planar outlines extruded along +Y (`Extrusion`) and tubes swept
// along a 3D polyline (`Tube`). Both carry vertex normals and `st` coordinates like the primitives.
import { ShapeUtils, Vector2 } from 'three';
import type { RawMesh } from '../geometry/prepare.ts';

/** Contours are flat `[u0, v0, u1, v1, …]` lists; a shape's contours are filled with the even-odd rule. */
export type ExtrusionShape = readonly (readonly number[])[];

export interface ExtrusionSettings {
  shapes: readonly ExtrusionShape[];
  /** Object-space size of the unit square of the outline coordinates: x = (u − ½)·width, z = (v − ½)·length. */
  width: number;
  length: number;
  depth: number;
}

export const MAX_SHAPE_MESH_VERTICES = 4_000_000;
/** Adjacent side faces closer than this angle share a smooth normal. */
const SMOOTH_COS = Math.cos(50 * Math.PI / 180);

class Builder {
  readonly points: number[] = [];
  readonly normals: number[] = [];
  readonly st: number[] = [];
  readonly indices: number[] = [];

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, s: number, t: number): number {
    if (this.points.length / 3 >= MAX_SHAPE_MESH_VERTICES) {
      throw new RangeError(`the mesh exceeds ${MAX_SHAPE_MESH_VERTICES.toLocaleString('en-US')} vertices.`);
    }
    this.points.push(x, y, z);
    this.normals.push(nx, ny, nz);
    this.st.push(s, t);
    return this.points.length / 3 - 1;
  }

  /** Adds a triangle wound counterclockwise around `normal`. */
  triangle(a: number, b: number, c: number, normal: readonly number[]): void {
    const p = this.points;
    const e1 = [p[b * 3]! - p[a * 3]!, p[b * 3 + 1]! - p[a * 3 + 1]!, p[b * 3 + 2]! - p[a * 3 + 2]!];
    const e2 = [p[c * 3]! - p[a * 3]!, p[c * 3 + 1]! - p[a * 3 + 1]!, p[c * 3 + 2]! - p[a * 3 + 2]!];
    const face = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    const facing = face[0]! * normal[0]! + face[1]! * normal[1]! + face[2]! * normal[2]!;
    if (facing === 0) return;
    if (facing < 0) this.indices.push(a, c, b);
    else this.indices.push(a, b, c);
  }

  mesh(): RawMesh {
    if (!this.indices.length) throw new RangeError('the mesh has no triangles.');
    return {
      points: this.points,
      faceVertexCounts: new Array<number>(this.indices.length / 3).fill(3),
      faceVertexIndices: this.indices,
      normals: { name: 'normals', interpolation: 'vertex', values: this.normals, elementSize: 3 },
      primvars: [{ name: 'st', interpolation: 'vertex', values: this.st, elementSize: 2 }],
      subdivisionScheme: 'none',
    };
  }
}

const positive = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be a positive number.`);
  return value;
};

/** Contour without repeated or closing points, or undefined when it encloses no area. */
function cleanContour(contour: readonly number[], label: string): number[] | undefined {
  if (!Array.isArray(contour) || contour.length % 2 !== 0) throw new RangeError(`${label} must be a flat [u, v, …] list.`);
  const points: number[] = [];
  for (let i = 0; i < contour.length; i += 2) {
    const u = contour[i], v = contour[i + 1];
    if (typeof u !== 'number' || typeof v !== 'number' || !Number.isFinite(u) || !Number.isFinite(v)) {
      throw new RangeError(`${label} must contain finite numbers.`);
    }
    if (points.length && points[points.length - 2] === u && points[points.length - 1] === v) continue;
    points.push(u, v);
  }
  if (points.length >= 4 && points[0] === points[points.length - 2] && points[1] === points[points.length - 1]) points.length -= 2;
  return points.length >= 6 && signedArea(points) !== 0 ? points : undefined;
}

function signedArea(points: readonly number[]): number {
  let area = 0;
  for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
    area += points[j]! * points[i + 1]! - points[i]! * points[j + 1]!;
  }
  return area / 2;
}

function inside(points: readonly number[], x: number, y: number): boolean {
  let result = false;
  for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
    const xi = points[i]!, yi = points[i + 1]!, xj = points[j]!, yj = points[j + 1]!;
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) result = !result;
  }
  return result;
}

/**
 * Solid extrusion of planar outlines from y = 0 to y = depth. Contours nested at an odd depth are
 * holes of their innermost enclosing contour; separate shapes may overlap.
 */
export function extrusionMesh(settings: ExtrusionSettings): RawMesh {
  const width = positive(settings.width, 'Extrusion width');
  const length = positive(settings.length, 'Extrusion length');
  const depth = positive(settings.depth, 'Extrusion depth');
  if (!Array.isArray(settings.shapes) || !settings.shapes.length) throw new RangeError('Extrusion shapes must be a non-empty array.');
  const builder = new Builder();
  settings.shapes.forEach((shape, shapeIndex) => {
    if (!Array.isArray(shape)) throw new RangeError(`Extrusion shapes[${shapeIndex}] must be an array of contours.`);
    // Object-space contours: x = (u - 0.5) * width, z = (v - 0.5) * length.
    const contours = shape
      .map((contour, contourIndex) => cleanContour(contour, `Extrusion shapes[${shapeIndex}][${contourIndex}]`))
      .filter((contour): contour is number[] => contour !== undefined)
      .map(contour => contour.map((value, i) => i % 2 ? (value - 0.5) * length : (value - 0.5) * width));
    if (!contours.length) return;
    const areas = contours.map(contour => Math.abs(signedArea(contour)));
    const parents = contours.map((contour, index) => {
      let parent = -1;
      let depthCount = 0;
      contours.forEach((other, otherIndex) => {
        if (otherIndex === index || areas[otherIndex]! <= areas[index]! || !inside(other, contour[0]!, contour[1]!)) return;
        depthCount++;
        if (parent < 0 || areas[otherIndex]! < areas[parent]!) parent = otherIndex;
      });
      return { parent, hole: depthCount % 2 === 1 };
    });
    const st = (x: number, z: number): [number, number] => [x / width + 0.5, 0.5 - z / length];
    contours.forEach((outer, index) => {
      if (parents[index]!.hole) return;
      const holes = contours.filter((_, holeIndex) => parents[holeIndex]!.hole && parents[holeIndex]!.parent === index);
      const toVectors = (points: readonly number[]): Vector2[] =>
        Array.from({ length: points.length / 2 }, (_, i) => new Vector2(points[i * 2]!, points[i * 2 + 1]!));
      const all = [outer, ...holes].flatMap(contour => toVectors(contour));
      const triangles = ShapeUtils.triangulateShape(toVectors(outer), holes.map(toVectors));
      for (const [y, ny] of [[depth, 1], [0, -1]] as const) {
        const base = all.map(point => builder.vertex(point.x, y, point.y, 0, ny, 0, ...st(point.x, point.y)));
        for (const [a, b, c] of triangles) builder.triangle(base[a!]!, base[b!]!, base[c!]!, [0, ny, 0]);
      }
    });
    contours.forEach((contour, index) => {
      const count = contour.length / 2;
      // Outward side normals: counterclockwise solids face (dz, -dx), holes face inward.
      const sign = (signedArea(contour) > 0 ? 1 : -1) * (parents[index]!.hole ? -1 : 1);
      const edgeNormals = Array.from({ length: count }, (_, i) => {
        const j = (i + 1) % count;
        const dx = contour[j * 2]! - contour[i * 2]!, dz = contour[j * 2 + 1]! - contour[i * 2 + 1]!;
        const size = Math.hypot(dx, dz) || 1;
        return [sign * dz / size, -sign * dx / size] as const;
      });
      const cornerNormal = (corner: number, edge: number): readonly [number, number] => {
        const previous = edgeNormals[(corner + count - 1) % count]!, next = edgeNormals[corner]!;
        if (previous[0] * next[0] + previous[1] * next[1] < SMOOTH_COS) return edgeNormals[edge]!;
        const x = previous[0] + next[0], z = previous[1] + next[1], size = Math.hypot(x, z) || 1;
        return [x / size, z / size];
      };
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        const corners = [[i, cornerNormal(i, i)], [j, cornerNormal(j, i)]] as const;
        const [bottomA, topA, bottomB, topB] = corners.flatMap(([corner, normal]) => {
          const x = contour[corner * 2]!, z = contour[corner * 2 + 1]!;
          const [s, t] = st(x, z);
          return [builder.vertex(x, 0, z, normal[0], 0, normal[1], s, t), builder.vertex(x, depth, z, normal[0], 0, normal[1], s, t)];
        });
        const face = [edgeNormals[i]![0], 0, edgeNormals[i]![1]];
        builder.triangle(bottomA!, bottomB!, topB!, face);
        builder.triangle(bottomA!, topB!, topA!, face);
      }
    });
  });
  return builder.mesh();
}

export interface TubeSettings {
  /** Path points `[[x, y, z], …]` in object space. */
  points: readonly (readonly number[])[];
  radius: number;
  /** Segments around the path. */
  resolution: number;
}

/**
 * Open tube around a polyline. `st.s` runs from 0 to 1 by point index along the path and `st.t`
 * around it, so a material can map the path parameter (for instance to the time of a trail point).
 */
export function tubeMesh(settings: TubeSettings): RawMesh {
  const radius = positive(settings.radius, 'Tube radius');
  const segments = settings.resolution;
  if (!Number.isInteger(segments) || segments < 3 || segments > 64) throw new RangeError('Tube resolution must be an integer from 3 to 64.');
  if (!Array.isArray(settings.points) || settings.points.length < 2) throw new RangeError('Tube points must contain at least two points.');
  const points = settings.points.map((point, index) => {
    if (!Array.isArray(point) || point.length !== 3 || point.some(value => typeof value !== 'number' || !Number.isFinite(value))) {
      throw new RangeError(`Tube points[${index}] must be [x, y, z].`);
    }
    return point as unknown as readonly [number, number, number];
  });
  const tangents = points.map((_, i) => {
    const a = points[Math.max(0, i - 1)]!, b = points[Math.min(points.length - 1, i + 1)]!;
    const t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const size = Math.hypot(t[0]!, t[1]!, t[2]!);
    return size > 0 ? t.map(value => value / size) : undefined;
  });
  const fallback = tangents.find(Boolean);
  if (!fallback) throw new RangeError('Tube points must not all coincide.');
  for (let i = 0; i < tangents.length; i++) tangents[i] ??= tangents[i - 1] ?? fallback;
  // Parallel-transported frame: no twist along the path.
  const cross = (a: readonly number[], b: readonly number[]): number[] =>
    [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const normalize = (v: number[]): number[] => { const size = Math.hypot(v[0]!, v[1]!, v[2]!) || 1; return v.map(value => value / size); };
  const first = tangents[0]!;
  let normal = normalize(cross(first, Math.abs(first[1]!) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const builder = new Builder();
  const rings: number[][] = [];
  points.forEach((point, i) => {
    const tangent = tangents[i]!;
    const projected = normal.map((value, axis) => value - tangent[axis]! * (normal[0]! * tangent[0]! + normal[1]! * tangent[1]! + normal[2]! * tangent[2]!));
    normal = Math.hypot(projected[0]!, projected[1]!, projected[2]!) > 1e-6 ? normalize(projected) : normalize(cross(tangent, [0, 1, 0]));
    const binormal = cross(tangent, normal);
    const s = i / (points.length - 1);
    rings.push(Array.from({ length: segments + 1 }, (_, k) => {
      const angle = 2 * Math.PI * (k % segments) / segments;
      const n = normal.map((value, axis) => Math.cos(angle) * value + Math.sin(angle) * binormal[axis]!);
      return builder.vertex(point[0] + radius * n[0]!, point[1] + radius * n[1]!, point[2] + radius * n[2]!, n[0]!, n[1]!, n[2]!, s, k / segments);
    }));
  });
  const p = builder.points, nrm = builder.normals;
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < segments; k++) {
      const a = rings[i]![k]!, b = rings[i]![k + 1]!, c = rings[i + 1]![k + 1]!, d = rings[i + 1]![k]!;
      const outward = [0, 1, 2].map(axis => nrm[a * 3 + axis]! + nrm[c * 3 + axis]!);
      if (p[a * 3] === p[d * 3] && p[a * 3 + 1] === p[d * 3 + 1] && p[a * 3 + 2] === p[d * 3 + 2]) continue;
      builder.triangle(a, b, c, outward);
      builder.triangle(a, c, d, outward);
    }
  }
  return builder.mesh();
}
