/**
 * Cloth and soft bodies simulated with Rapier, sampled into animated meshes (one sample per time code).
 * All positions are in world space; meshes are triangulated.
 */
import type { RawMesh } from '../geometry/prepare.ts';

export const PHYSICS_FPS = 24;
const SUBSTEPS = 3;
const MAX_VERTEX_SAMPLES = 4_000_000;
const MAX_SEGMENTS = 64;

type Vec3 = readonly [number, number, number];

export interface ClothBody {
  type: 'cloth';
  /** Width and depth (height when `vertical`). */
  size: readonly [number, number];
  segments: number;
  /** Centre of the flat cloth. */
  position: Vec3;
  /** Rotation around Y, in degrees. */
  rotation: number;
  /** In the XY plane (curtain, flag) instead of horizontal. */
  vertical: boolean;
  pin: 'none' | 'corners' | 'topCorners' | 'edge' | 'side';
  mass: number;
  /** 0 (supple) to 1 (stiff); undefined keeps Rapier's inextensible default. */
  stiffness?: number;
  selfContact: boolean;
  /** Side covered by one texture repetition. */
  textureSize: number;
}

export interface MeshBody {
  /** `soft`: filled volume; `balloon`: hollow skin keeping its volume. */
  type: 'soft' | 'balloon';
  mesh: RawMesh;
  mass: number;
  /** 0 (jelly) to 1 (firm). */
  stiffness: number;
  /** Cells across the largest dimension of a soft body. */
  resolution: number;
  /** Target volume of a balloon, relative to its rest volume. */
  pressure: number;
}

export type SoftBodyInput = ClothBody | MeshBody;

export type PhysicsCollider = (
  | { kind: 'ball'; center: Vec3; radius: number }
  | { kind: 'mesh'; mesh: RawMesh }
) & {
  /** Offsets added to the collider over time (time codes), linearly interpolated. */
  motion?: readonly { time: number; offset: Vec3 }[];
};

export interface SoftPhysicsOptions {
  bodies: readonly SoftBodyInput[];
  colliders: readonly PhysicsCollider[];
  /** Simulated seconds. */
  duration: number;
  floor: number | null;
  gravity: Vec3;
  /** Air velocity pushing the cloths. */
  wind: Vec3;
  signal?: AbortSignal | undefined;
}

export interface SoftPhysicsSample {
  time: number;
  mesh: RawMesh;
}

interface Topology {
  /** Triangle corners, as indices of the render vertices. */
  triangles: number[];
  /** Simulated vertex of each render vertex. */
  source: number[];
  /** Render vertices sharing a normal have the same group. */
  normalGroup: number[];
  uvs?: readonly number[] | undefined;
}

const triangulate = (mesh: RawMesh): number[] => {
  const triangles: number[] = [];
  let offset = 0;
  for (const count of mesh.faceVertexCounts) {
    for (let corner = 1; corner + 1 < count; corner++) {
      triangles.push(mesh.faceVertexIndices[offset]!, mesh.faceVertexIndices[offset + corner]!, mesh.faceVertexIndices[offset + corner + 1]!);
    }
    offset += count;
  }
  return triangles;
};

/** Merges vertices at the same position (texture seams, hard edges) for the simulation. */
function weld(mesh: RawMesh): { points: number[]; indices: number[]; source: number[] } {
  const ids = new Map<string, number>();
  const points: number[] = [], source: number[] = [];
  for (let i = 0; i < mesh.points.length; i += 3) {
    const key = [0, 1, 2].map(axis => Math.round(mesh.points[i + axis]! * 1e5)).join();
    let id = ids.get(key);
    if (id === undefined) {
      id = points.length / 3;
      ids.set(key, id);
      points.push(mesh.points[i]!, mesh.points[i + 1]!, mesh.points[i + 2]!);
    }
    source.push(id);
  }
  const indices: number[] = [];
  const triangles = triangulate(mesh);
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [source[triangles[i]!]!, source[triangles[i + 1]!]!, source[triangles[i + 2]!]!];
    if (a !== b && b !== c && a !== c) indices.push(a, b, c);
  }
  return { points, indices, source };
}

function normalsOf(positions: ArrayLike<number>, topology: Topology): number[] {
  const { triangles, source, normalGroup } = topology;
  const sums = new Float64Array(source.length * 3);
  for (let i = 0; i < triangles.length; i += 3) {
    const a = source[triangles[i]!]! * 3, b = source[triangles[i + 1]!]! * 3, c = source[triangles[i + 2]!]! * 3;
    const ux = positions[b]! - positions[a]!, uy = positions[b + 1]! - positions[a + 1]!, uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!, vy = positions[c + 1]! - positions[a + 1]!, vz = positions[c + 2]! - positions[a + 2]!;
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (let corner = 0; corner < 3; corner++) {
      const group = normalGroup[triangles[i + corner]!]!;
      for (let axis = 0; axis < 3; axis++) sums[group * 3 + axis]! += normal[axis]!;
    }
  }
  return source.flatMap((_, vertex) => {
    const group = normalGroup[vertex]! * 3;
    const length = Math.hypot(sums[group]!, sums[group + 1]!, sums[group + 2]!);
    return length ? [sums[group]! / length, sums[group + 1]! / length, sums[group + 2]! / length] : [0, 1, 0];
  });
}

function sampleMesh(positions: ArrayLike<number>, topology: Topology): RawMesh {
  const round = (value: number) => Math.round(value * 1e5) / 1e5;
  return {
    points: topology.source.flatMap(id => [round(positions[id * 3]!), round(positions[id * 3 + 1]!), round(positions[id * 3 + 2]!)]),
    faceVertexCounts: Array<number>(topology.triangles.length / 3).fill(3),
    faceVertexIndices: topology.triangles,
    normals: { name: 'normals', interpolation: 'vertex', elementSize: 3, values: normalsOf(positions, topology) },
    ...(topology.uvs ? { primvars: [{ name: 'st', interpolation: 'vertex' as const, elementSize: 2, values: topology.uvs }] } : {}),
  };
}

function offsetAt(motion: NonNullable<PhysicsCollider['motion']>, time: number): Vec3 {
  const next = motion.findIndex(key => key.time >= time);
  if (next === 0) return motion[0]!.offset;
  if (next < 0) return motion.at(-1)!.offset;
  const a = motion[next - 1]!, b = motion[next]!;
  const ratio = (time - a.time) / (b.time - a.time);
  return [0, 1, 2].map(axis => a.offset[axis]! + (b.offset[axis]! - a.offset[axis]!) * ratio) as unknown as Vec3;
}

/** Natural frequency (Hz) of the constraints for a stiffness in [0, 1]. */
const frequency = (stiffness: number): number => 4 * 8 ** stiffness;

/** Returns one animation per body, in the order of `options.bodies`. */
export async function simulateSoftBodies(options: SoftPhysicsOptions): Promise<SoftPhysicsSample[][]> {
  const { bodies, colliders, duration, floor, gravity, wind, signal } = options;
  if (!bodies.length) throw new Error('physics: bodies must list at least one cloth or soft body.');
  if (!(duration > 0 && duration <= 20)) throw new Error('physics: duration must be in ]0, 20] seconds.');
  const frames = Math.max(1, Math.round(duration * PHYSICS_FPS));

  const { default: RAPIER } = await import('@dimforge/rapier3d-simd-compat');
  await RAPIER.init();
  const vector = (v: Vec3) => ({ x: v[0], y: v[1], z: v[2] });
  const world = new RAPIER.World(vector(gravity));
  try {
    world.timestep = 1 / (PHYSICS_FPS * SUBSTEPS);
    if (floor !== null) world.createCollider(RAPIER.ColliderDesc.cuboid(100, 1, 100).setTranslation(0, floor - 1, 0));

    const moving = colliders.flatMap(collider => {
      const desc = collider.kind === 'ball'
        ? RAPIER.ColliderDesc.ball(collider.radius)
        : RAPIER.ColliderDesc.trimesh(new Float32Array(collider.mesh.points), new Uint32Array(triangulate(collider.mesh)));
      const origin: Vec3 = collider.kind === 'ball' ? collider.center : [0, 0, 0];
      const motion = collider.motion?.length ? collider.motion : undefined;
      const start = motion ? offsetAt(motion, 0) : [0, 0, 0];
      const position = { x: origin[0] + start[0]!, y: origin[1] + start[1]!, z: origin[2] + start[2]! };
      if (!motion) {
        world.createCollider(desc.setTranslation(position.x, position.y, position.z));
        return [];
      }
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(position.x, position.y, position.z));
      world.createCollider(desc, body);
      return [{ body, origin, motion }];
    });

    let vertexCount = 0;
    const soft = bodies.map((input, index) => {
      const label = `physics: bodies[${index}]`;
      let desc: InstanceType<typeof RAPIER.SoftBodyDesc> | null;
      let welded: ReturnType<typeof weld> | undefined;
      let clothUvs: number[] = [];
      if (input.type === 'cloth') {
        const { segments, size, position, vertical, rotation } = input;
        if (!Number.isInteger(segments) || segments < 2 || segments > MAX_SEGMENTS) {
          throw new Error(`${label}.segments expects an integer from 2 to ${MAX_SEGMENTS}.`);
        }
        const cos = Math.cos(rotation * Math.PI / 180), sin = Math.sin(rotation * Math.PI / 180);
        const across: Vec3 = [cos, 0, -sin];
        const along: Vec3 = vertical ? [0, -1, 0] : [sin, 0, cos];
        const origin = [0, 1, 2].map(axis => position[axis]! - across[axis]! * size[0] / 2 - along[axis]! * size[1] / 2);
        const du = across.map(value => value * size[0] / segments) as unknown as Vec3;
        const dv = along.map(value => value * size[1] / segments) as unknown as Vec3;
        desc = RAPIER.SoftBodyDesc.cloth(vector(origin as unknown as Vec3), vector(du), vector(dv), segments + 1, segments + 1)
          .setParticleRadius(Math.min(size[0], size[1]) / segments * 0.25).setSelfContacts(input.selfContact);
        if (input.stiffness !== undefined) desc.setSoftness(frequency(input.stiffness), 0.8);
        const rest = desc.particlePositions();
        // Grid coordinates (0 to 1) of each particle, from which pins and texture coordinates follow.
        const grid = Array.from({ length: rest.length / 3 }, (_, i) => [[across, size[0]], [along, size[1]]].map(([direction, extent]) =>
          [0, 1, 2].reduce((sum, axis) => sum + (rest[i * 3 + axis]! - origin[axis]!) * (direction as Vec3)[axis]!, 0) / (extent as number)));
        const low = (value: number) => value < 0.5 / segments, high = (value: number) => value > 1 - 0.5 / segments;
        const pinned = grid.flatMap(([u, v], i) => {
          const isPinned = input.pin === 'edge' ? low(v!) : input.pin === 'side' ? low(u!)
            : input.pin === 'topCorners' ? low(v!) && (low(u!) || high(u!))
              : input.pin === 'corners' && (low(u!) || high(u!)) && (low(v!) || high(v!));
          return isPinned ? [i] : [];
        });
        if (pinned.length) desc.setPinnedParticles(pinned);
        clothUvs = grid.flatMap(([u, v]) => [u! * size[0] / input.textureSize, (1 - v!) * size[1] / input.textureSize]);
      } else {
        welded = weld(input.mesh);
        const points = new Float32Array(welded.points), indices = new Uint32Array(welded.indices);
        const extent = Math.max(...[0, 1, 2].map(axis => {
          const values = welded!.points.filter((_, i) => i % 3 === axis);
          return Math.max(...values) - Math.min(...values);
        }));
        if (input.type === 'soft') {
          desc = RAPIER.SoftBodyDesc.volumetric(points, indices, extent / input.resolution, true);
          desc?.setSkinCollision(true).setSoftness(frequency(input.stiffness), 0.5);
        } else {
          desc = RAPIER.SoftBodyDesc.trimesh(points, indices);
          desc?.setVolumePreservation(true).setVolumeFactor(input.pressure).setShapeMatching(false)
            .setSoftness(frequency(input.stiffness), 0.5);
        }
        desc?.setParticleRadius(extent * 0.01);
      }
      if (!desc) throw new Error(`${label}: Rapier cannot mesh this surface; a soft body needs a closed mesh.`);
      const body = world.createSoftBody(desc.setMass(input.mass).setCanSleep(false));

      let topology: Topology;
      if (input.type === 'cloth') {
        const boundary = body.boundary();
        const triangles: number[] = [];
        // Reversed winding: the front face looks up (or towards +Z when vertical).
        for (let i = 0; i < boundary.length; i += 3) triangles.push(boundary[i]!, boundary[i + 2]!, boundary[i + 1]!);
        const source = Array.from({ length: body.numParticles() }, (_, i) => i);
        topology = { triangles, source, normalGroup: source, uvs: clothUvs };
      } else {
        const normals = input.mesh.normals?.values;
        const groups = new Map<string, number>();
        const normalGroup = welded!.source.map((id, vertex) => {
          const key = `${id}:${normals ? [0, 1, 2].map(axis => Math.round(normals[vertex * 3 + axis]! * 1e3)).join() : ''}`;
          if (!groups.has(key)) groups.set(key, vertex);
          return groups.get(key)!;
        });
        topology = {
          triangles: triangulate(input.mesh), source: welded!.source, normalGroup,
          uvs: input.mesh.primvars?.find(primvar => primvar.name === 'st')?.values,
        };
      }
      vertexCount += topology.source.length;
      const skin = Array.from({ length: body.numMeshes() }, (_, i) => i).find(i => body.isMeshSkinned(i));
      const positions = () => (skin === undefined ? body.particlePositions() : body.meshVertices(skin));
      return { input, body, topology, positions };
    });
    if (vertexCount * (frames + 1) > MAX_VERTEX_SAMPLES) {
      throw new Error(`physics: the animation exceeds ${MAX_VERTEX_SAMPLES} vertex samples; reduce the duration or the resolution.`);
    }

    const blown = wind.some(value => value !== 0) ? soft.filter(entry => entry.input.type === 'cloth') : [];
    const blow = (time: number): void => {
      for (const { body, topology } of blown) {
        const positions = body.particlePositions(), velocities = body.particleVelocities();
        const normals = normalsOf(positions, topology);
        const mass = body.mass() / body.numParticles();
        body.resetForces(true);
        for (let i = 0; i < body.numParticles(); i++) {
          const gust = 1 + 0.35 * Math.sin(3 * time + 2.1 * positions[i * 3]!) + 0.25 * Math.sin(5.3 * time + 3.4 * positions[i * 3 + 1]! + 2 * positions[i * 3 + 2]!);
          const pressure = [0, 1, 2].reduce((sum, axis) => sum + (wind[axis]! * gust - velocities[i * 3 + axis]!) * normals[i * 3 + axis]!, 0);
          body.addParticleForce(i, {
            x: normals[i * 3]! * pressure * mass * 4, y: normals[i * 3 + 1]! * pressure * mass * 4, z: normals[i * 3 + 2]! * pressure * mass * 4,
          }, true);
        }
      }
    };

    const animations = soft.map(entry => [{ time: 0, mesh: sampleMesh(entry.positions(), entry.topology) }]);
    for (let frame = 1; frame <= frames; frame++) {
      signal?.throwIfAborted();
      for (let substep = 1; substep <= SUBSTEPS; substep++) {
        const time = frame - 1 + substep / SUBSTEPS;
        for (const { body, origin, motion } of moving) {
          const offset = offsetAt(motion, time);
          body.setNextKinematicTranslation({ x: origin[0] + offset[0], y: origin[1] + offset[1], z: origin[2] + offset[2] });
        }
        blow(time / PHYSICS_FPS);
        world.step();
      }
      soft.forEach((entry, i) => {
        const positions = entry.positions();
        if (!positions.every(Number.isFinite)) throw new Error(`physics: the simulation of bodies[${i}] diverged.`);
        animations[i]!.push({ time: frame, mesh: sampleMesh(positions, entry.topology) });
      });
      // Lets the page repaint and handle a stop request during long simulations.
      if (frame % 4 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    return animations;
  } finally {
    world.free();
  }
}
