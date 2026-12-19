// Refinement of a triangle mesh by edge bisection: every edge longer than `maxEdgeLength` (optionally
// only those touching a box) is split at its midpoint, and each triangle is cut according to how many
// of its edges were split (1 → 2, 2 → 3, 3 → 4 triangles). The split depends only on the edge, so
// both triangles sharing it agree: the result has no T-junctions, even across duplicated seam vertices
// (their midpoints land at the same place). Repeated until no edge is too long.
import { prepareMesh, type RawMesh } from './prepare.ts';

export interface RefineOptions {
  /** Longest edge allowed, in the mesh's units. */
  maxEdgeLength: number;
  /** Only edges with an end or their midpoint in this box are split. */
  within?: { min: readonly [number, number, number]; max: readonly [number, number, number] };
  /** Refinement stops with an error beyond this many triangles. */
  maxTriangles?: number;
}

export const MAX_REFINED_TRIANGLES = 4_000_000;

interface TriangleMesh {
  positions: number[];
  normals: number[];
  uvs: number[] | undefined;
  indices: number[];
}

function inside(box: NonNullable<RefineOptions['within']>, x: number, y: number, z: number): boolean {
  return x >= box.min[0] && x <= box.max[0] && y >= box.min[1] && y <= box.max[1] && z >= box.min[2] && z <= box.max[2];
}

/**
 * Merges vertices sharing position, normal and `st` (a mesh loaded per triangle corner becomes
 * indexed), and numbers the distinct positions (`places`), which identify edges across seams.
 */
function weld(positions: ArrayLike<number>, normals: ArrayLike<number>, uvs: ArrayLike<number> | undefined, indices: ArrayLike<number>):
  TriangleMesh & { places: number[]; placeCount: number } {
  const keys = new Map<string, number>();
  const places = new Map<string, number>();
  const remap = new Int32Array(positions.length / 3);
  const out: TriangleMesh & { places: number[]; placeCount: number } = {
    positions: [], normals: [], uvs: uvs ? [] : undefined, indices: [], places: [], placeCount: 0,
  };
  const q = (value: number, scale: number): number => Math.round(value * scale);
  for (let i = 0; i < remap.length; i++) {
    const place = `${q(positions[i * 3]!, 1e7)},${q(positions[i * 3 + 1]!, 1e7)},${q(positions[i * 3 + 2]!, 1e7)}`;
    const key = `${place}|${q(normals[i * 3]!, 1e4)},${q(normals[i * 3 + 1]!, 1e4)},${q(normals[i * 3 + 2]!, 1e4)}`
      + (uvs ? `|${q(uvs[i * 2]!, 1e6)},${q(uvs[i * 2 + 1]!, 1e6)}` : '');
    let index = keys.get(key);
    if (index === undefined) {
      index = out.positions.length / 3;
      keys.set(key, index);
      out.positions.push(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!);
      out.normals.push(normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!);
      if (uvs) out.uvs!.push(uvs[i * 2]!, uvs[i * 2 + 1]!);
      let at = places.get(place);
      if (at === undefined) places.set(place, at = out.placeCount++);
      out.places.push(at);
    }
    remap[i] = index;
  }
  for (let i = 0; i < indices.length; i++) out.indices.push(remap[indices[i]!]!);
  return out;
}

function refineTriangles(mesh: TriangleMesh & { places: number[]; placeCount: number }, options: RefineOptions): TriangleMesh {
  const limit2 = options.maxEdgeLength * options.maxEdgeLength;
  const cap = options.maxTriangles ?? MAX_REFINED_TRIANGLES;
  const box = options.within;
  const { positions, normals, uvs, places } = mesh;
  let placeCount = mesh.placeCount;
  const p = (i: number, axis: number): number => positions[i * 3 + axis]!;
  // Whether edge (a, b) is split: geometry only, so every triangle sharing it agrees.
  const long = (a: number, b: number): boolean => {
    const ax = p(a, 0), ay = p(a, 1), az = p(a, 2), bx = p(b, 0), by = p(b, 1), bz = p(b, 2);
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    return dx * dx + dy * dy + dz * dz > limit2
      && (!box || inside(box, (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2) || inside(box, ax, ay, az) || inside(box, bx, by, bz));
  };
  // Triangles without a long edge never change again (their edges stay as they are).
  const settled: number[] = [];
  let active = mesh.indices;
  while (active.length) {
    const vertexCount = positions.length / 3;
    const places0 = placeCount;
    // Midpoint vertex of each split edge (per vertex pair: seams keep their own normals and st) and,
    // per pair of places, the first of them: both sides of a seam share its position.
    const midpoints = new Map<number, number>();
    const shared = new Map<number, number>();
    const split = (a: number, b: number): number => {
      const key = a < b ? a * vertexCount + b : b * vertexCount + a;
      const known = midpoints.get(key);
      if (known !== undefined) return known;
      const pa = places[a]!, pb = places[b]!;
      const where = pa < pb ? pa * places0 + pb : pb * places0 + pa;
      const twin = shared.get(where);
      const index = positions.length / 3;
      if (twin !== undefined) {
        positions.push(p(twin, 0), p(twin, 1), p(twin, 2));
        places.push(places[twin]!);
      } else {
        // On the curved surface: the Hermite midpoint of the edge, its tangents in the planes of the
        // normals at both ends (straight along a hard edge, whose normals are perpendicular to it).
        const dx = p(b, 0) - p(a, 0), dy = p(b, 1) - p(a, 1), dz = p(b, 2) - p(a, 2);
        const ax = normals[a * 3]!, ay = normals[a * 3 + 1]!, az = normals[a * 3 + 2]!;
        const bx = normals[b * 3]!, by = normals[b * 3 + 1]!, bz = normals[b * 3 + 2]!;
        const da = dx * ax + dy * ay + dz * az, db = dx * bx + dy * by + dz * bz;
        positions.push((p(a, 0) + p(b, 0)) / 2 + (db * bx - da * ax) / 8, (p(a, 1) + p(b, 1)) / 2 + (db * by - da * ay) / 8,
          (p(a, 2) + p(b, 2)) / 2 + (db * bz - da * az) / 8);
        places.push(placeCount++);
        shared.set(where, index);
      }
      const nx = normals[a * 3]! + normals[b * 3]!, ny = normals[a * 3 + 1]! + normals[b * 3 + 1]!, nz = normals[a * 3 + 2]! + normals[b * 3 + 2]!;
      const length = Math.hypot(nx, ny, nz) || 1;
      normals.push(nx / length, ny / length, nz / length);
      if (uvs) uvs.push((uvs[a * 2]! + uvs[b * 2]!) / 2, (uvs[a * 2 + 1]! + uvs[b * 2 + 1]!) / 2);
      midpoints.set(key, index);
      return index;
    };    const next: number[] = [];
    for (let t = 0; t < active.length; t += 3) {
      const a = active[t]!, b = active[t + 1]!, c = active[t + 2]!;
      const splitAb = long(a, b), splitBc = long(b, c), splitCa = long(c, a);
      if (!splitAb && !splitBc && !splitCa) {
        settled.push(a, b, c);
        continue;
      }
      const ab = splitAb ? split(a, b) : -1, bc = splitBc ? split(b, c) : -1, ca = splitCa ? split(c, a) : -1;
      if (splitAb && splitBc && splitCa) next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
      else if (splitAb && !splitBc && !splitCa) next.push(a, ab, c, ab, b, c);
      else if (splitBc && !splitAb && !splitCa) next.push(b, bc, a, bc, c, a);
      else if (splitCa && !splitAb && !splitBc) next.push(c, ca, b, ca, a, b);
      // Two split edges: a corner triangle and the remaining quad cut in two (winding kept).
      else if (!splitAb) next.push(c, ca, bc, ca, a, b, ca, b, bc);
      else if (!splitBc) next.push(a, ab, ca, ab, b, c, ab, c, ca);
      else next.push(b, bc, ab, bc, c, a, bc, a, ab);
      if ((settled.length + next.length) / 3 > cap) throw new RangeError(`Refinement exceeds ${cap} triangles; raise maxEdgeLength or narrow within.`);
    }
    active = next;
  }
  return { positions, normals, uvs, indices: settled };
}
/** A mesh refined until no edge (in `within`) is longer than `maxEdgeLength`, with vertex normals and `st`. */
export function refineRawMesh(raw: RawMesh, options: RefineOptions): RawMesh {
  if (!(options.maxEdgeLength > 0) || !Number.isFinite(options.maxEdgeLength)) throw new RangeError('maxEdgeLength must be a positive number.');
  const prepared = prepareMesh(raw);
  const refined = refineTriangles(weld(prepared.positions, prepared.normals, prepared.uvs, prepared.indices), options);
  return {
    points: refined.positions, faceVertexCounts: Array(refined.indices.length / 3).fill(3), faceVertexIndices: refined.indices,
    normals: { name: 'normals', interpolation: 'vertex', values: refined.normals, elementSize: 3 },
    ...(refined.uvs ? { primvars: [{ name: 'st', interpolation: 'vertex', values: refined.uvs, elementSize: 2 }] } : {}),
  };
}
