// Room acoustics by sound ray tracing over the scene's triangles (the path tracer's per-mesh BVHs).
// Energy rays leave the source in three octave-ish bands (low, mid, high); each reflection keeps
// 1 - absorption of the struck material, part of it scattered (Lambert) and the rest mirrored, and
// the air absorbs the high band over distance. A sphere around the listener collects the energy of
// every segment that crosses it (energy × chord / volume: an intensity), into 1 ms bins: the energy
// histogram of the room. The reverberation time comes from its Schroeder decay; the impulse
// response is band-filtered noise shaped by the histogram, relative to the direct sound.

import { buildTlas, transformAabb, type Bvh } from '../geometry/bvh.ts';
import { soundMaterialName } from './sound-impact.ts';

export type Vector3 = readonly [number, number, number];

/** Absorption per band (low near 250 Hz, mid near 1 kHz, high near 4 kHz) and diffuse share of reflections. */
export interface AcousticMaterial {
  absorption: readonly [number, number, number];
  scattering: number;
}

/** A mesh of the scene: local positions and triangles, its BVH, world transform (column-major) and material. */
export interface AcousticMesh {
  positions: Float32Array;
  indices: Uint32Array;
  bvh: Bvh;
  transform: readonly number[];
  material: AcousticMaterial;
}

export interface RoomOptions {
  source: Vector3;
  listener: Vector3;
  /** Rays from the source. */
  rays?: number;
  /** Radius of the listening sphere (scene units, meters). */
  receiver?: number;
  /** Seconds of response (energy below 60 dB stops a ray earlier). */
  seconds?: number;
  speedOfSound?: number;
  seed?: number;
}

export interface RoomResponse {
  /** Energy histogram per band, BIN_SECONDS per bin, as intensity relative to a unit source; reflections only. */
  histogram: [Float32Array, Float32Array, Float32Array];
  /** Intensity of the direct sound at the listener (free field, 1 / (4π d²)). */
  direct: number;
  /** Seconds the direct sound takes to reach the listener (the impulse response starts there). */
  delay: number;
  /** Whether the direct path is unobstructed. */
  lineOfSight: boolean;
  /** Reverberation time per band (seconds, from the Schroeder decay), 0 when the energy escapes too fast to tell. */
  rt60: [number, number, number];
  /** Rays that left the scene without returning (open spaces). */
  escaped: number;
}

export const ROOM_BANDS_HZ = [250, 1000, 4000] as const;
export const ROOM_BIN_SECONDS = 0.001;
export const ROOM_DEFAULTS = { rays: 6000, receiver: 0.5, seconds: 3, speedOfSound: 343 } as const;
/** Air absorption per meter of energy, per band (about 20 °C, 50 % humidity). */
const AIR = [0.0002, 0.001, 0.006] as const;
const MAX_BOUNCES = 400;

const PRESETS: Record<string, AcousticMaterial> = {
  metal: { absorption: [0.03, 0.03, 0.04], scattering: 0.1 },
  glass: { absorption: [0.18, 0.06, 0.04], scattering: 0.05 },
  wood: { absorption: [0.15, 0.1, 0.08], scattering: 0.3 },
  stone: { absorption: [0.02, 0.04, 0.07], scattering: 0.4 },
  plastic: { absorption: [0.05, 0.05, 0.08], scattering: 0.2 },
  fabric: { absorption: [0.2, 0.55, 0.7], scattering: 0.7 },
};

/** Acoustic material of a MaterialX surface: the impact classes of P48, plus soft fabric (very rough or with sheen). */
export function acousticMaterial(surface: { metalness?: number | undefined; transmission?: number | undefined; roughness?: number | undefined;
  color?: readonly number[]; sheen?: number | undefined }): AcousticMaterial {
  if ((surface.metalness ?? 0) < 0.5 && (surface.transmission ?? 0) < 0.5 && ((surface.sheen ?? 0) >= 0.3 || (surface.roughness ?? 0) >= 0.85)) {
    return PRESETS.fabric!;
  }
  return PRESETS[soundMaterialName(surface)]!;
}

/** Acoustic material of a resolved MaterialX surface's literal inputs (standard_surface, open_pbr_surface…); plastic without surface. */
export function surfaceAcoustics(inputs: ReadonlyMap<string, { source: { kind: string; value?: readonly number[] } }> | undefined): AcousticMaterial {
  const read = (...names: string[]): readonly number[] | undefined => {
    for (const name of names) {
      const source = inputs?.get(name)?.source;
      if (source?.value && (source.kind === 'value' || source.kind === 'default')) return source.value;
    }
    return undefined;
  };
  const scalar = (...names: string[]): number | undefined => read(...names)?.[0];
  const sheen = scalar('sheen', 'fuzz_weight');
  const color = read('base_color');
  return acousticMaterial({
    metalness: scalar('metalness', 'base_metalness'), transmission: scalar('transmission', 'transmission_weight'),
    roughness: scalar('specular_roughness', 'roughness'), sheen, ...(color ? { color } : {}),
  });
}

/** Reproducible random numbers in [0, 1) (mulberry32). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A mesh's BVH flattened for tracing: node boxes (6 per node), links (left, right, start, count) and triangles in leaf order (9 per triangle). */
interface FlatBvh {
  boxes: Float64Array;
  links: Int32Array;
  triangles: Float64Array;
}

const flatBvhs = new WeakMap<Bvh, { positions: Float32Array; flat: FlatBvh }>();

function flatten(mesh: AcousticMesh): FlatBvh {
  const cached = flatBvhs.get(mesh.bvh);
  if (cached?.positions === mesh.positions) return cached.flat;
  const { nodes, triangleOrder } = mesh.bvh;
  const boxes = new Float64Array(nodes.length * 6);
  const links = new Int32Array(nodes.length * 4);
  nodes.forEach((node, i) => {
    boxes.set(node.min, i * 6);
    boxes.set(node.max, i * 6 + 3);
    links[i * 4] = node.left;
    links[i * 4 + 1] = node.right;
    links[i * 4 + 2] = node.start;
    links[i * 4 + 3] = node.count;
  });
  const triangles = new Float64Array(triangleOrder.length * 9);
  for (let k = 0; k < triangleOrder.length; k++) {
    for (let v = 0; v < 3; v++) {
      const index = mesh.indices[triangleOrder[k]! * 3 + v]! * 3;
      triangles[k * 9 + v * 3] = mesh.positions[index]!;
      triangles[k * 9 + v * 3 + 1] = mesh.positions[index + 1]!;
      triangles[k * 9 + v * 3 + 2] = mesh.positions[index + 2]!;
    }
  }
  const flat = { boxes, links, triangles };
  flatBvhs.set(mesh.bvh, { positions: mesh.positions, flat });
  return flat;
}

function invert(m: readonly number[]): Float64Array | undefined {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m as number[] as [number, number, number, number,
    number, number, number, number, number, number, number, number, number, number, number, number];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return undefined;
  const d = 1 / det;
  return Float64Array.from([
    (a11 * b11 - a12 * b10 + a13 * b09) * d, (a02 * b10 - a01 * b11 - a03 * b09) * d, (a31 * b05 - a32 * b04 + a33 * b03) * d, (a22 * b04 - a21 * b05 - a23 * b03) * d,
    (a12 * b08 - a10 * b11 - a13 * b07) * d, (a00 * b11 - a02 * b08 + a03 * b07) * d, (a32 * b02 - a30 * b05 - a33 * b01) * d, (a20 * b05 - a22 * b02 + a23 * b01) * d,
    (a10 * b10 - a11 * b08 + a13 * b06) * d, (a01 * b08 - a00 * b10 - a03 * b06) * d, (a30 * b04 - a31 * b02 + a33 * b00) * d, (a21 * b02 - a20 * b04 - a23 * b00) * d,
    (a11 * b07 - a10 * b09 - a12 * b06) * d, (a00 * b09 - a01 * b07 + a02 * b06) * d, (a31 * b01 - a30 * b03 - a32 * b00) * d, (a20 * b03 - a21 * b01 + a22 * b00) * d,
  ]);
}

/** Entry distance of a ray (origin o, inverse direction i) into the box at `at` in `boxes`, within [0, far); Infinity when missed. */
function slab(boxes: Float64Array, at: number, ox: number, oy: number, oz: number, ix: number, iy: number, iz: number, far: number): number {
  let t0 = (boxes[at]! - ox) * ix, t1 = (boxes[at + 3]! - ox) * ix;
  let near = Math.min(t0, t1);
  far = Math.min(far, Math.max(t0, t1));
  t0 = (boxes[at + 1]! - oy) * iy; t1 = (boxes[at + 4]! - oy) * iy;
  near = Math.max(near, Math.min(t0, t1));
  far = Math.min(far, Math.max(t0, t1));
  t0 = (boxes[at + 2]! - oz) * iz; t1 = (boxes[at + 5]! - oz) * iz;
  near = Math.max(near, Math.min(t0, t1), 0);
  far = Math.min(far, Math.max(t0, t1));
  return near <= far ? near : Infinity;
}

const safeInverse = (value: number): number => 1 / (Math.abs(value) < 1e-12 ? (value < 0 ? -1e-12 : 1e-12) : value);

/**
 * Nearest-hit tracer over the meshes: a top-level BVH over their world boxes, then each mesh's own BVH
 * in its local space. `hit` returns the distance (Infinity when missed) and leaves the world normal
 * and the struck material in `normal` and `material`.
 */
function createTracer(meshes: readonly AcousticMesh[]) {
  const items = meshes.flatMap(mesh => {
    const inverse = invert(mesh.transform);
    return inverse && mesh.bvh.nodes.length ? [{ mesh, inverse, flat: flatten(mesh) }] : [];
  });
  const tlas = buildTlas(items.map(item => transformAabb(item.mesh.bvh.bounds, item.mesh.transform)));
  const top: FlatBvh = { boxes: new Float64Array(tlas.nodes.length * 6), links: new Int32Array(tlas.nodes.length * 4), triangles: new Float64Array(0) };
  tlas.nodes.forEach((node, i) => {
    top.boxes.set(node.min, i * 6);
    top.boxes.set(node.max, i * 6 + 3);
    top.links.set([node.left, node.right, node.start, node.count], i * 4);
  });
  const order = tlas.instanceOrder;
  const topStack = new Int32Array(256);
  const stack = new Int32Array(256);
  const normal = new Float64Array(3);
  let material: AcousticMaterial | undefined;
  const hit = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far: number): number => {
    let best = far;
    let found = false;
    if (!items.length) return Infinity;
    const ix = safeInverse(dx), iy = safeInverse(dy), iz = safeInverse(dz);
    let topCount = 0;
    topStack[topCount++] = 0;
    while (topCount) {
      const node = topStack[--topCount]!;
      if (slab(top.boxes, node * 6, ox, oy, oz, ix, iy, iz, best) === Infinity) continue;
      const count = top.links[node * 4 + 3]!;
      if (!count) {
        topStack[topCount++] = top.links[node * 4]!;
        topStack[topCount++] = top.links[node * 4 + 1]!;
        continue;
      }
      const start = top.links[node * 4 + 2]!;
      for (let k = start; k < start + count; k++) {
        const { inverse: m, flat, mesh } = items[order[k]!]!;
        // The ray in the mesh's local space; t keeps its world meaning (affine transform, unnormalized direction).
        const lox = m[0]! * ox + m[4]! * oy + m[8]! * oz + m[12]!, loy = m[1]! * ox + m[5]! * oy + m[9]! * oz + m[13]!;
        const loz = m[2]! * ox + m[6]! * oy + m[10]! * oz + m[14]!;
        const ldx = m[0]! * dx + m[4]! * dy + m[8]! * dz, ldy = m[1]! * dx + m[5]! * dy + m[9]! * dz, ldz = m[2]! * dx + m[6]! * dy + m[10]! * dz;
        const lix = safeInverse(ldx), liy = safeInverse(ldy), liz = safeInverse(ldz);
        const { boxes, links, triangles } = flat;
        let count2 = 0;
        stack[count2++] = 0;
        while (count2) {
          const n = stack[--count2]!;
          if (slab(boxes, n * 6, lox, loy, loz, lix, liy, liz, best) === Infinity) continue;
          const leaf = links[n * 4 + 3]!;
          if (!leaf) {
            stack[count2++] = links[n * 4]!;
            stack[count2++] = links[n * 4 + 1]!;
            continue;
          }
          const first = links[n * 4 + 2]!;
          for (let i = first; i < first + leaf; i++) {
            const at = i * 9;
            const ax = triangles[at]!, ay = triangles[at + 1]!, az = triangles[at + 2]!;
            const e1x = triangles[at + 3]! - ax, e1y = triangles[at + 4]! - ay, e1z = triangles[at + 5]! - az;
            const e2x = triangles[at + 6]! - ax, e2y = triangles[at + 7]! - ay, e2z = triangles[at + 8]! - az;
            // Möller-Trumbore.
            const px = ldy * e2z - ldz * e2y, py = ldz * e2x - ldx * e2z, pz = ldx * e2y - ldy * e2x;
            const det = e1x * px + e1y * py + e1z * pz;
            if (Math.abs(det) < 1e-14) continue;
            const f = 1 / det;
            const sx = lox - ax, sy = loy - ay, sz = loz - az;
            const u = f * (sx * px + sy * py + sz * pz);
            if (u < 0 || u > 1) continue;
            const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
            const v = f * (ldx * qx + ldy * qy + ldz * qz);
            if (v < 0 || u + v > 1) continue;
            const t = f * (e2x * qx + e2y * qy + e2z * qz);
            if (t <= 1e-6 || t >= best) continue;
            best = t;
            found = true;
            material = mesh.material;
            // Local normal to world: the inverse transpose, i.e. the rows of the inverse.
            const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
            normal[0] = m[0]! * nx + m[1]! * ny + m[2]! * nz;
            normal[1] = m[4]! * nx + m[5]! * ny + m[6]! * nz;
            normal[2] = m[8]! * nx + m[9]! * ny + m[10]! * nz;
          }
        }
      }
    }
    if (!found) return Infinity;
    const length = Math.hypot(normal[0]!, normal[1]!, normal[2]!) || 1;
    normal[0] = normal[0]! / length;
    normal[1] = normal[1]! / length;
    normal[2] = normal[2]! / length;
    return best;
  };
  return { hit, normal, material: (): AcousticMaterial => material! };
}

/** Schroeder reverberation time of an energy histogram: the -5 to -35 dB decay (or -5 to -25) extended to 60 dB. */
export function reverberationTime(histogram: Float32Array, binSeconds = ROOM_BIN_SECONDS): number {
  const remaining = new Float64Array(histogram.length + 1);
  for (let i = histogram.length - 1; i >= 0; i--) remaining[i] = remaining[i + 1]! + histogram[i]!;
  const total = remaining[0]!;
  if (!(total > 0)) return 0;
  const db = (i: number): number => 10 * Math.log10(Math.max(remaining[i]! / total, 1e-30));
  const fit = (from: number, to: number): number | undefined => {
    let a = -1;
    let b = -1;
    for (let i = 0; i < histogram.length; i++) {
      if (a < 0 && db(i) <= from) a = i;
      if (db(i) <= to) { b = i; break; }
    }
    if (a < 0 || b <= a + 2) return undefined;
    // Least-squares slope of the decay (dB per second) between the two levels.
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = a; i <= b; i++) {
      const x = i * binSeconds, y = db(i);
      sx += x; sy += y; sxx += x * x; sxy += x * y;
    }
    const n = b - a + 1;
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    return slope < 0 ? -60 / slope : undefined;
  };
  return fit(-5, -35) ?? fit(-5, -25) ?? 0;
}

/** Energy collected by a range of the rays (traceRoomRays); the parts of a room add up. */
export interface RoomRays {
  histogram: [Float32Array, Float32Array, Float32Array];
  escaped: number;
}

const rayCount = (options: RoomOptions): number => Math.max(1, Math.round(options.rays ?? ROOM_DEFAULTS.rays));

/**
 * Traces rays [first, first + count) of the `rays` of a room. Each ray has its own random sequence,
 * so the parts traced apart (workers) add up to the same response as one pass.
 */
export function traceRoomRays(meshes: readonly AcousticMesh[], options: RoomOptions, first = 0, count = rayCount(options) - first): RoomRays {
  const rays = rayCount(options);
  const radius = options.receiver ?? ROOM_DEFAULTS.receiver;
  const seconds = options.seconds ?? ROOM_DEFAULTS.seconds;
  const c = options.speedOfSound ?? ROOM_DEFAULTS.speedOfSound;
  const bins = Math.ceil(seconds / ROOM_BIN_SECONDS);
  const histogram: [Float32Array, Float32Array, Float32Array] = [new Float32Array(bins), new Float32Array(bins), new Float32Array(bins)];
  const volume = 4 / 3 * Math.PI * radius ** 3;
  const tracer = createTracer(meshes);
  const { normal } = tracer;
  const seed = options.seed ?? 1;
  const { source, listener } = options;
  const [lx, ly, lz] = listener;
  const reach = c * seconds;
  const r2 = radius * radius;
  let escaped = 0;
  const last = Math.min(rays, first + count);
  for (let ray = Math.max(0, first); ray < last; ray++) {
    const rand = random(Math.imul(ray + 1, 0x9e3779b1) ^ seed);
    // Uniform direction: stratified on y (Archimedes) and azimuth.
    const y = 1 - 2 * (ray + rand()) / rays;
    const phi = 2 * Math.PI * rand();
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    let dx = ring * Math.cos(phi), dy = y, dz = ring * Math.sin(phi);
    let ox = source[0], oy = source[1], oz = source[2];
    let e0 = 1 / rays, e1 = 1 / rays, e2 = 1 / rays;
    let travelled = 0;
    for (let bounce = 0; bounce < MAX_BOUNCES && travelled < reach; bounce++) {
      const t = tracer.hit(ox, oy, oz, dx, dy, dz, reach - travelled);
      const segment = t === Infinity ? reach - travelled : t;
      // Reflected energy crossing the listening sphere (the direct sound is added apart, dry).
      if (bounce > 0) {
        const px = lx - ox, py = ly - oy, pz = lz - oz;
        const along = px * dx + py * dy + pz * dz;
        const miss = px * px + py * py + pz * pz - along * along;
        if (miss < r2) {
          const half = Math.sqrt(r2 - miss);
          const enter = Math.max(0, along - half), leave = Math.min(segment, along + half);
          if (leave > enter) {
            const bin = Math.floor((travelled + 0.5 * (enter + leave)) / c / ROOM_BIN_SECONDS);
            if (bin < bins) {
              const mid = (enter + leave) / 2, chord = (leave - enter) / volume;
              histogram[0][bin]! += e0 * Math.exp(-AIR[0] * mid) * chord;
              histogram[1][bin]! += e1 * Math.exp(-AIR[1] * mid) * chord;
              histogram[2][bin]! += e2 * Math.exp(-AIR[2] * mid) * chord;
            }
          }
        }
      }
      if (t === Infinity) {
        escaped++;
        break;
      }
      travelled += t;
      const { absorption, scattering } = tracer.material();
      e0 *= (1 - absorption[0]) * Math.exp(-AIR[0] * t);
      e1 *= (1 - absorption[1]) * Math.exp(-AIR[1] * t);
      e2 *= (1 - absorption[2]) * Math.exp(-AIR[2] * t);
      if (Math.max(e0, e1, e2) * rays < 1e-6) break;
      ox += dx * t; oy += dy * t; oz += dz * t;
      // The normal facing the incoming ray.
      let nx = normal[0]!, ny = normal[1]!, nz = normal[2]!;
      if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
      if (rand() < scattering) {
        // Lambert: cosine-weighted around the normal.
        const u = rand(), angle = 2 * Math.PI * rand();
        const s = Math.sqrt(u), h = Math.sqrt(1 - u);
        // Tangent frame: a = normalize(n × (x or y)), b = n × a.
        let ax: number, ay: number, az: number;
        if (Math.abs(nx) > 0.9) { ax = -nz; ay = 0; az = nx; } else { ax = 0; ay = nz; az = -ny; }
        const al = Math.hypot(ax, ay, az);
        ax /= al; ay /= al; az /= al;
        const bx = ny * az - nz * ay, by = nz * ax - nx * az, bz = nx * ay - ny * ax;
        const cu = s * Math.cos(angle), su = s * Math.sin(angle);
        dx = ax * cu + bx * su + nx * h;
        dy = ay * cu + by * su + ny * h;
        dz = az * cu + bz * su + nz * h;
      } else {
        const k = 2 * (nx * dx + ny * dy + nz * dz);
        dx -= k * nx; dy -= k * ny; dz -= k * nz;
      }
      // Leave the surface a little, so the next hit is not the same one.
      ox += nx * 1e-5; oy += ny * 1e-5; oz += nz * 1e-5;
    }
  }
  return { histogram, escaped };
}

/** The response of a room from its traced parts: their energy summed, the direct path and the reverberation times. */
export function roomResponse(meshes: readonly AcousticMesh[], options: RoomOptions, parts: readonly RoomRays[]): RoomResponse {
  const bins = Math.ceil((options.seconds ?? ROOM_DEFAULTS.seconds) / ROOM_BIN_SECONDS);
  const histogram: [Float32Array, Float32Array, Float32Array] = [new Float32Array(bins), new Float32Array(bins), new Float32Array(bins)];
  let escaped = 0;
  for (const part of parts) {
    escaped += part.escaped;
    for (let b = 0; b < 3; b++) for (let i = 0; i < bins; i++) histogram[b]![i]! += part.histogram[b]![i] ?? 0;
  }
  const { source, listener } = options;
  const radius = options.receiver ?? ROOM_DEFAULTS.receiver;
  const tx = listener[0] - source[0], ty = listener[1] - source[1], tz = listener[2] - source[2];
  const distance = Math.hypot(tx, ty, tz);
  const lineOfSight = distance < 1e-9 || createTracer(meshes).hit(source[0], source[1], source[2], tx / distance, ty / distance, tz / distance, distance) === Infinity;
  return {
    histogram, direct: 1 / (4 * Math.PI * Math.max(distance, radius) ** 2), lineOfSight, escaped,
    delay: distance / (options.speedOfSound ?? ROOM_DEFAULTS.speedOfSound),
    rt60: [reverberationTime(histogram[0]), reverberationTime(histogram[1]), reverberationTime(histogram[2])],
  };
}

/** Traces the room between a source and a listener, in one pass on this thread (see traceRoomInWorkers). */
export function traceRoom(meshes: readonly AcousticMesh[], options: RoomOptions): RoomResponse {
  return roomResponse(meshes, options, [traceRoomRays(meshes, options)]);
}

/** Second-order section (RBJ) applied in place. */
function biquad(data: Float32Array, kind: 'lowpass' | 'highpass' | 'bandpass', hz: number, q: number, rate: number): void {
  const w = 2 * Math.PI * hz / rate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const b = kind === 'lowpass' ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]
    : kind === 'highpass' ? [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2] : [alpha, 0, -alpha];
  const a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i]!;
    const y = (b[0]! * x + b[1]! * x1 + b[2]! * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    data[i] = y;
  }
}

/** Energy of a band filter's impulse response (to keep the energy of the impulses it shapes). */
function bandGain(kind: 'lowpass' | 'highpass' | 'bandpass', hz: number, q: number, rate: number): number {
  const impulse = new Float32Array(Math.ceil(rate * 0.1));
  impulse[0] = 1;
  biquad(impulse, kind, hz, q, rate);
  if (kind !== 'bandpass') biquad(impulse, kind, hz, q, rate);
  return impulse.reduce((sum, value) => sum + value * value, 0);
}

/**
 * Stereo impulse response of the reflections, relative to the direct sound (the dry signal), aligned
 * on its arrival. Each ear gets random-sign impulses whose density grows with time like the
 * reflections of a room (sparse, distinct early reflections; a dense tail), each impulse carrying
 * the energy of its 1 ms bin per band, band-filtered. The late histogram is smoothed over a window
 * growing with time, to hide the ray count's noise.
 */
export function roomImpulseResponse(response: RoomResponse, sampleRate: number, seed = 7): [Float32Array, Float32Array] {
  const bins = response.histogram[0].length;
  const perBin = sampleRate * ROOM_BIN_SECONDS;
  const start = Math.min(bins - 1, Math.floor(response.delay / ROOM_BIN_SECONDS));
  // Ends where the last band's energy has been collected.
  let last = start;
  for (let i = start; i < bins; i++) if (response.histogram.some(band => band[i]! > 0)) last = i;
  const length = Math.max(1, Math.ceil((last + 1 - start) * perBin));
  const smoothed = response.histogram.map(band => {
    const out = new Float64Array(bins);
    for (let i = start; i <= last; i++) {
      const half = Math.min(7, Math.floor((i - start) * ROOM_BIN_SECONDS / 0.02));
      let sum = 0;
      for (let k = i - half; k <= i + half; k++) sum += band[Math.min(bins - 1, Math.max(0, k))]!;
      out[i] = sum / (2 * half + 1) / response.direct;
    }
    return out;
  });
  const bands: Array<[('lowpass' | 'highpass' | 'bandpass'), number, number]> = [['lowpass', 500, 0.7], ['bandpass', 1000, 0.7], ['highpass', 2000, 0.7]];
  const gains = bands.map(([kind, hz, q]) => bandGain(kind, hz, q, sampleRate));
  const rand = random(seed);
  const channels: [Float32Array, Float32Array] = [new Float32Array(length), new Float32Array(length)];
  for (const channel of channels) {
    // The same impulses in every band: a reflection stays one click, coloured by the materials it met.
    const impulses = bands.map(() => new Float32Array(length));
    for (let i = start; i <= last; i++) {
      const t = (i - start) * ROOM_BIN_SECONDS;
      const count = Math.max(1, Math.min(Math.floor(perBin / 2), Math.ceil((t / 0.02) ** 2)));
      for (let k = 0; k < count; k++) {
        const at = Math.min(length - 1, Math.floor((i - start + rand()) * perBin));
        const sign = rand() < 0.5 ? -1 : 1;
        for (let b = 0; b < 3; b++) impulses[b]![at]! += sign * Math.sqrt(smoothed[b]![i]! / count / gains[b]!);
      }
    }
    bands.forEach(([kind, hz, q], b) => {
      const band = impulses[b]!;
      biquad(band, kind, hz, q, sampleRate);
      if (kind !== 'bandpass') biquad(band, kind, hz, q, sampleRate);
      for (let i = 0; i < length; i++) channel[i]! += band[i]!;
    });
  }
  return channels;
}