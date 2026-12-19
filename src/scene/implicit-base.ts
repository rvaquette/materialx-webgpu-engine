// Implicit fields anchored to a mesh (`ImplicitSurface.base`): the base triangles lying in the
// field's bounds are taken out of the mesh and baked, into the scene grid buffer (`mxGrid`), as a
// sparse grid of signed distances: bricks of BRICK^3 fine voxels hold the exact distance within a
// narrow band around the triangles, and the triangle nearest each sample. `surfaceDistance(p)`
// interpolates it (exact on each flat facet, within microns at the edges between them) and projects
// p on that triangle for its texture coordinates, so a field like `surfaceDistance(p).x + depth *
// pattern` carves or embosses the mesh, its zero level meeting the remaining triangles without a
// seam. The shader walks no BVH: marching costs a few loads per step.
//
// Cell layout (vec4u, float values bitcast), relative to the region's first cell:
//   0: (triangle count, first table cell, first brick cell, 0)   1: (lattice origin, voxel size)
//   2: (bricks along x, y, z, open margin)                       3: (band, 0, 0, 0)
//   then 7 cells per triangle: (a, uvA.x) (b, uvA.y) (c, uvB.x) (nA, uvB.y) (nB, uvC.x) (nC, uvC.y)
//   (flags, 0, 0, 0), flags marking open edges (bits 0-2: ab, bc, ca) and their vertices (bits 3-5);
//   then one table cell per brick (x fastest): (brick index or NONE, lower bound of the distance
//   inside an empty brick, 0, 0); then BRICK_CELLS cells per brick: the (BRICK + 1)^3 sample
//   distances (x fastest; corners shared with the neighbours), then their nearest triangles.
// A point whose closest feature is open is outside: the surface ends at its border.

/** One base triangle in the field's object space. */
export interface BaseTriangle {
  /** a, b, c */
  positions: readonly number[];
  /** Vertex normals (a, b, c). */
  normals: readonly number[];
  /** Texture coordinates (a, b, c), zeros without uv. */
  uvs: readonly number[];
}

const HEADER_CELLS = 4;
const TRIANGLE_CELLS = 7;
/** Fine voxels per brick side, and samples per brick. */
const BRICK = 8;
const SAMPLES = (BRICK + 1) ** 3;
const BRICK_CELLS = Math.ceil(SAMPLES * 2 / 4);
const NONE = 0xffffffff;
/** Fine voxels along the longest side of the triangles' bounds. */
const VOXELS_ALONG = 320;
/** Exact distances are kept within this many voxel diagonals of the triangles. */
const BAND_DIAGONALS = 3;
/** Brick storage budget; coarser voxels beyond it. */
const MAX_BRICK_BYTES = 96 * 2 ** 20;

type Vec3 = [number, number, number];

/** Open edges and vertices of a triangle soup, welding positions closer than `tolerance`. */
function boundaryFlags(triangles: readonly BaseTriangle[], tolerance: number): Uint8Array {
  const ids = new Map<string, number>();
  const vertex = (x: number, y: number, z: number): number => {
    const key = `${Math.round(x / tolerance)},${Math.round(y / tolerance)},${Math.round(z / tolerance)}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, id = ids.size);
    return id;
  };
  const corners = triangles.map(({ positions: p }) => [0, 1, 2].map(i => vertex(p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!)));
  const edgeKey = (i: number, j: number): string => (i < j ? `${i}-${j}` : `${j}-${i}`);
  const uses = new Map<string, number>();
  for (const [a, b, c] of corners) for (const key of [edgeKey(a!, b!), edgeKey(b!, c!), edgeKey(c!, a!)]) uses.set(key, (uses.get(key) ?? 0) + 1);
  const open = new Set<number>();
  for (const [a, b, c] of corners) {
    for (const [i, j] of [[a!, b!], [b!, c!], [c!, a!]] as const) if (uses.get(edgeKey(i, j)) === 1) { open.add(i); open.add(j); }
  }
  return Uint8Array.from(corners, ([a, b, c]) => {
    let flags = 0;
    if (uses.get(edgeKey(a!, b!)) === 1) flags |= 1;
    if (uses.get(edgeKey(b!, c!)) === 1) flags |= 2;
    if (uses.get(edgeKey(c!, a!)) === 1) flags |= 4;
    if (open.has(a!)) flags |= 8;
    if (open.has(b!)) flags |= 16;
    if (open.has(c!)) flags |= 32;
    return flags;
  });
}

/** Bit of the triangle flags telling whether a closest-point feature is open (0 face, 1-3 vertex a-c, 4 ab, 5 bc, 6 ca). */
const regionBit = (region: number): number => (region === 0 ? 0 : region >= 4 ? 1 << (region - 4) : 1 << (region + 2));

/**
 * Signed distance from p to one triangle (closest point after Ericson, without allocation: the
 * grid evaluates it millions of times): negative behind its interpolated normal; a point whose
 * closest feature is open is outside, `openMargin` farther (the mesh covers the border).
 */
export function triangleDistance(px: number, py: number, pz: number, triangle: BaseTriangle, flags: number, openMargin = 0): number {
  const { positions: q, normals: n } = triangle;
  const ax = q[0]!, ay = q[1]!, az = q[2]!;
  const abx = q[3]! - ax, aby = q[4]! - ay, abz = q[5]! - az;
  const acx = q[6]! - ax, acy = q[7]! - ay, acz = q[8]! - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let u: number, v: number, region: number;
  const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
  if (d1 <= 0 && d2 <= 0) { u = 0; v = 0; region = 1; }
  else if (d3 >= 0 && d4 <= d3) { u = 1; v = 0; region = 2; }
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) { u = d1 / (d1 - d3); v = 0; region = 4; }
  else if (d6 >= 0 && d5 <= d6) { u = 0; v = 1; region = 3; }
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) { u = 0; v = d2 / (d2 - d6); region = 6; }
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { v = (d4 - d3) / ((d4 - d3) + (d5 - d6)); u = 1 - v; region = 5; }
  else { const scale = 1 / (va + vb + vc); u = vb * scale; v = vc * scale; region = 0; }
  // Closest point a + u ab + v ac: weights (1 - u - v, u, v) on a, b, c.
  const ex = apx - u * abx - v * acx, ey = apy - u * aby - v * acy, ez = apz - u * abz - v * acz;
  const distance = Math.sqrt(ex * ex + ey * ey + ez * ez);
  if (flags & regionBit(region)) return distance + openMargin;
  const w = 1 - u - v;
  const side = ex * (n[0]! * w + n[3]! * u + n[6]! * v) + ey * (n[1]! * w + n[4]! * u + n[7]! * v) + ez * (n[2]! * w + n[5]! * u + n[8]! * v);
  return side < 0 ? -distance : distance;
}

/**
 * Grid cells of the base triangles and of their sparse distance grid (see the layout above). Near
 * open edges the distance grows by `openMargin`: the surface stops short of its border, which the
 * caller keeps in the mesh (a ring of triangles both in the mesh and in the field).
 */
export function packBaseSurface(triangles: readonly BaseTriangle[], openMargin = 0): Uint32Array {
  if (!triangles.length) throw new RangeError('The base surface has no triangle.');
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { positions } of triangles) {
    for (let i = 0; i < 9; i++) {
      lo[i % 3] = Math.min(lo[i % 3]!, positions[i]!);
      hi[i % 3] = Math.max(hi[i % 3]!, positions[i]!);
    }
  }
  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-9);
  const flags = boundaryFlags(triangles, extent * 1e-6);
  let voxel = extent / VOXELS_ALONG;
  for (;;) {
    const baked = bakeBricks(triangles, flags, lo, hi, voxel, openMargin);
    if (baked.bricks.length * BRICK_CELLS * 16 <= MAX_BRICK_BYTES) return packCells(triangles, flags, baked, voxel, openMargin);
    voxel *= 1.3;
  }
}

interface BakedBricks {
  origin: Vec3;
  dims: Vec3;
  band: number;
  /** Brick index per table cell, or -1. */
  table: Int32Array;
  bricks: Array<{ distances: Float32Array; nearest: Uint32Array }>;
}

/** Splats each triangle's signed distance into the samples of the bricks within the band of it. */
function bakeBricks(triangles: readonly BaseTriangle[], flags: Uint8Array, lo: Vec3, hi: Vec3, voxel: number, openMargin: number): BakedBricks {
  const band = BAND_DIAGONALS * voxel * Math.sqrt(3);
  const origin: Vec3 = [lo[0] - band - voxel, lo[1] - band - voxel, lo[2] - band - voxel];
  const dims = [0, 1, 2].map(axis => Math.max(1, Math.ceil((hi[axis]! - lo[axis]! + 2 * band + 2 * voxel) / (BRICK * voxel)))) as Vec3;
  const table = new Int32Array(dims[0] * dims[1] * dims[2]).fill(-1);
  const bricks: BakedBricks['bricks'] = [];
  const brickAt = (bx: number, by: number, bz: number): BakedBricks['bricks'][number] => {
    const at = bx + dims[0] * (by + dims[1] * bz);
    let index = table[at]!;
    if (index < 0) {
      index = table[at] = bricks.length;
      bricks.push({ distances: new Float32Array(SAMPLES).fill(band), nearest: new Uint32Array(SAMPLES).fill(NONE) });
    }
    return bricks[index]!;
  };
  const samples = dims.map(count => count * BRICK + 1);
  triangles.forEach((triangle, index) => {
    const p = triangle.positions;
    // Face normal for a cheap slab test before the exact distance.
    const ux = p[3]! - p[0]!, uy = p[4]! - p[1]!, uz = p[5]! - p[2]!;
    const vx = p[6]! - p[0]!, vy = p[7]! - p[1]!, vz = p[8]! - p[2]!;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length > 0) { nx /= length; ny /= length; nz /= length; }
    const from = [0, 1, 2].map(axis => Math.max(0, Math.floor((Math.min(p[axis]!, p[3 + axis]!, p[6 + axis]!) - band - origin[axis]!) / voxel)));
    const to = [0, 1, 2].map(axis => Math.min(samples[axis]! - 1, Math.ceil((Math.max(p[axis]!, p[3 + axis]!, p[6 + axis]!) + band - origin[axis]!) / voxel)));
    for (let z = from[2]!; z <= to[2]!; z++) {
      const pz = origin[2] + z * voxel;
      for (let y = from[1]!; y <= to[1]!; y++) {
        const py = origin[1] + y * voxel;
        for (let x = from[0]!; x <= to[0]!; x++) {
          const px = origin[0] + x * voxel;
          if (length > 0 && Math.abs((px - p[0]!) * nx + (py - p[1]!) * ny + (pz - p[2]!) * nz) >= band) continue;
          const distance = triangleDistance(px, py, pz, triangle, flags[index]!, openMargin);
          if (Math.abs(distance) >= band) continue;
          // A sample on a brick face belongs to the bricks on both sides.
          const xs = x % BRICK === 0 && x > 0 ? [x / BRICK - 1, x / BRICK] : [Math.min(Math.floor(x / BRICK), dims[0] - 1)];
          const ys = y % BRICK === 0 && y > 0 ? [y / BRICK - 1, y / BRICK] : [Math.min(Math.floor(y / BRICK), dims[1] - 1)];
          const zs = z % BRICK === 0 && z > 0 ? [z / BRICK - 1, z / BRICK] : [Math.min(Math.floor(z / BRICK), dims[2] - 1)];
          for (const bz of zs) {
            if (bz >= dims[2]) continue;
            for (const by of ys) {
              if (by >= dims[1]) continue;
              for (const bx of xs) {
                if (bx >= dims[0]) continue;
                const brick = brickAt(bx, by, bz);
                const at = (x - bx * BRICK) + (BRICK + 1) * ((y - by * BRICK) + (BRICK + 1) * (z - bz * BRICK));
                if (Math.abs(distance) < Math.abs(brick.distances[at]!)) {
                  brick.distances[at] = distance;
                  brick.nearest[at] = index;
                }
              }
            }
          }
        }
      }
    }
  });
  return { origin, dims, band, table, bricks };
}

function packCells(triangles: readonly BaseTriangle[], flags: Uint8Array, baked: BakedBricks, voxel: number, openMargin: number): Uint32Array {
  const { origin, dims, band, table, bricks } = baked;
  const tableCell = HEADER_CELLS + triangles.length * TRIANGLE_CELLS;
  const brickCell = tableCell + table.length;
  const buffer = new ArrayBuffer((brickCell + bricks.length * BRICK_CELLS) * 16);
  const words = new Uint32Array(buffer);
  const floats = new Float32Array(buffer);
  words.set([triangles.length, tableCell, brickCell, 0]);
  floats.set([...origin, voxel], 4);
  words.set(dims, 8);
  floats[11] = openMargin;
  floats[12] = band;
  triangles.forEach(({ positions: p, normals: n, uvs: t }, index) => {
    const at = (HEADER_CELLS + index * TRIANGLE_CELLS) * 4;
    floats.set([p[0]!, p[1]!, p[2]!, t[0]!, p[3]!, p[4]!, p[5]!, t[1]!, p[6]!, p[7]!, p[8]!, t[2]!,
      n[0]!, n[1]!, n[2]!, t[3]!, n[3]!, n[4]!, n[5]!, t[4]!, n[6]!, n[7]!, n[8]!, t[5]!], at);
    words[at + 24] = flags[index]!;
  });
  // Empty bricks get a lower bound of the distance from their Chebyshev distance (in bricks) to the
  // nearest occupied one, which holds every triangle: farther than one brick, whole bricks separate them.
  const steps = new Int32Array(table.length).fill(-1);
  let front: number[] = [];
  table.forEach((index, at) => { if (index >= 0) { steps[at] = 0; front.push(at); } });
  for (let step = 1; front.length; step++) {
    const next: number[] = [];
    for (const at of front) {
      const x = at % dims[0], y = Math.floor(at / dims[0]) % dims[1], z = Math.floor(at / (dims[0] * dims[1]));
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, nz = z + dz;
        if (nx < 0 || ny < 0 || nz < 0 || nx >= dims[0] || ny >= dims[1] || nz >= dims[2]) continue;
        const neighbour = nx + dims[0] * (ny + dims[1] * nz);
        if (steps[neighbour]! >= 0) continue;
        steps[neighbour] = step;
        next.push(neighbour);
      }
    }
    front = next;
  }
  const diagonal = voxel * Math.sqrt(3);
  table.forEach((index, at) => {
    const cell = (tableCell + at) * 4;
    words[cell] = index >= 0 ? index : NONE;
    floats[cell + 1] = index >= 0 ? 0 : Math.max(band - diagonal, (steps[at]! - 1) * BRICK * voxel);
  });
  bricks.forEach(({ distances, nearest }, index) => {
    const at = (brickCell + index * BRICK_CELLS) * 4;
    floats.set(distances, at);
    words.set(nearest, at + SAMPLES);
  });
  return words;
}

/**
 * Helpers of a field anchored to a base mesh packed at grid cell `base` (-1: not available, the
 * surface reads as empty): `surfaceDistance(p)` = (signed distance, u, v, approximate) and
 * `mxSurfaceNormal`, used by `mx_implicit_normal`. Prefixed per field by implicitLibraryWgsl.
 * Outside the band of the triangles, the distance is a lower bound (w = 1, uv = 0).
 */
export function baseSurfaceHelpersWgsl(base: number): string {
  if (base < 0) {
    return /* wgsl */ `fn surfaceDistance(p: vec3f) -> vec4f { return vec4f(1e30, 0.0, 0.0, 1.0); }
fn mxSurfaceNormal(p: vec3f, g: vec3f, epsilon: f32) -> vec3f { return g; }
`;
  }
  const side = BRICK + 1;
  return /* wgsl */ `struct MxsSample { d: f32, tri: u32 };
fn mxsCell(i: u32) -> vec4f { return bitcast<vec4f>(mxGrid[${base}u + i]); }
fn mxsTriangle(t: u32) -> u32 { return ${HEADER_CELLS}u + t * ${TRIANGLE_CELLS}u; }
fn mxsWord(cell: u32, word: u32) -> u32 { return mxGrid[${base}u + cell + word / 4u][word % 4u]; }
// Signed distance at p (trilinear in its brick) and the triangle nearest to p; far from the
// triangles, a lower bound of the distance and no triangle.
fn mxsSample(p: vec3f) -> MxsSample {
  let head = mxGrid[${base}u];
  let frame = mxsCell(1u);
  let dims = mxGrid[${base}u + 2u].xyz;
  let band = mxsCell(3u).x;
  let g = (p - frame.xyz) / frame.w;
  let q = clamp(g, vec3f(0.0), vec3f(dims * ${BRICK}u));
  let outside = length(g - q) * frame.w;
  if (outside > 0.0) { return MxsSample(max(band, outside), ${NONE}u); }
  let brick = min(vec3u(q / ${BRICK}.0), dims - 1u);
  let entry = mxGrid[${base}u + head.y + brick.x + dims.x * (brick.y + dims.y * brick.z)];
  if (entry.x == ${NONE}u) { return MxsSample(bitcast<f32>(entry.y), ${NONE}u); }
  let local = q - vec3f(brick * ${BRICK}u);
  let i = min(vec3u(local), vec3u(${BRICK - 1}u));
  let f = local - vec3f(i);
  let cell = head.z + entry.x * ${BRICK_CELLS}u;
  let s = i.x + ${side}u * (i.y + ${side}u * i.z);
  let d000 = bitcast<f32>(mxsWord(cell, s));
  let d100 = bitcast<f32>(mxsWord(cell, s + 1u));
  let d010 = bitcast<f32>(mxsWord(cell, s + ${side}u));
  let d110 = bitcast<f32>(mxsWord(cell, s + ${side + 1}u));
  let d001 = bitcast<f32>(mxsWord(cell, s + ${side * side}u));
  let d101 = bitcast<f32>(mxsWord(cell, s + ${side * side + 1}u));
  let d011 = bitcast<f32>(mxsWord(cell, s + ${side * side + side}u));
  let d111 = bitcast<f32>(mxsWord(cell, s + ${side * side + side + 1}u));
  let d = mix(mix(mix(d000, d100, f.x), mix(d010, d110, f.x), f.y), mix(mix(d001, d101, f.x), mix(d011, d111, f.x), f.y), f.z);
  let n = vec3u(round(local));
  let tri = mxsWord(cell, ${SAMPLES}u + n.x + ${side}u * (n.y + ${side}u * n.z));
  // Near the edge of the band, samples clamped to it may overestimate: step one diagonal less.
  let diagonal = frame.w * 1.7320508;
  return MxsSample(select(d, d - diagonal, d > band - 2.0 * diagonal), tri);
}
// Barycentrics of p projected on the plane of triangle abc.
fn mxsBarycentric(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> vec3f {
  let e0 = b - a;
  let e1 = c - a;
  let e2 = p - a;
  let d00 = dot(e0, e0);
  let d01 = dot(e0, e1);
  let d11 = dot(e1, e1);
  let d20 = dot(e2, e0);
  let d21 = dot(e2, e1);
  let scale = 1.0 / max(d00 * d11 - d01 * d01, 1e-30);
  let v = (d11 * d20 - d01 * d21) * scale;
  let w = (d00 * d21 - d01 * d20) * scale;
  return vec3f(1.0 - v - w, v, w);
}
fn surfaceDistance(p: vec3f) -> vec4f {
  let s = mxsSample(p);
  if (s.tri == ${NONE}u) { return vec4f(s.d, 0.0, 0.0, 1.0); }
  let at = mxsTriangle(s.tri);
  let a = mxsCell(at);
  let b = mxsCell(at + 1u);
  let c = mxsCell(at + 2u);
  let w = mxsBarycentric(p, a.xyz, b.xyz, c.xyz);
  let uv = vec2f(a.w, b.w) * w.x + vec2f(c.w, mxsCell(at + 3u).w) * w.y + vec2f(mxsCell(at + 4u).w, mxsCell(at + 5u).w) * w.z;
  return vec4f(s.d, uv, 0.0);
}
fn mxSurfaceNormal(p: vec3f, g: vec3f, epsilon: f32) -> vec3f {
  // The base's own share of the gradient, probed like mx_implicit_trace, gives way to the
  // interpolated mesh normal: the relief keeps its slopes and the facets shade smoothly. The
  // fifth probe, at p, gives the nearest triangle (one sampling site).
  var flat = vec3f(0.0);
  var tri = ${NONE}u;
  for (var k = 0u; k < 5u; k++) {
    var e = vec3f(0.0);
    if (k < 4u) { e = 0.5773 * (2.0 * vec3f(f32(((k + 3u) >> 1u) & 1u), f32((k >> 1u) & 1u), f32(k & 1u)) - 1.0); }
    let s = mxsSample(p + epsilon * e);
    if (k < 4u) { flat += e * s.d; } else { tri = s.tri; }
  }
  if (tri == ${NONE}u) { return g; }
  let at = mxsTriangle(tri);
  let w = mxsBarycentric(p, mxsCell(at).xyz, mxsCell(at + 1u).xyz, mxsCell(at + 2u).xyz);
  let normal = mxsCell(at + 3u).xyz * w.x + mxsCell(at + 4u).xyz * w.y + mxsCell(at + 5u).xyz * w.z;
  if (dot(normal, normal) < 1e-30) { return g; }
  return normalize(normal) * length(flat) + (g - flat);
}
`;
}
