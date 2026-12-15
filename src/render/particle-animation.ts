import { evaluateSceneAt } from '../scene/time.ts';
import { computeWorldTransforms, IDENTITY4, multiply4, quaternion4, scaling4, translation4, type Mat4 } from '../scene/transforms.ts';
import type { SceneAsset } from '../scene/types.ts';
import type { SceneResources } from './scene-resources.ts';
import { computeParticleSamplesBatch, validateParticleSimulation, type ParticleSimulation } from './particle-compute.ts';

export interface ParticleSystemSource {
  path: string;
  settings: ParticleSimulation;
  size: number;
  trail: number;
  /** Width lost over the lifetime, from 0 (none) to 1 (vanishes at the end of its life). */
  fade: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isVector(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(component => typeof component === 'number');
}

function isSimulation(value: unknown): value is ParticleSimulation {
  if (!isRecord(value) || !isRecord(value.emission)) return false;
  const emission = (value.emission.kind === 'burst' && (value.emission.times === undefined
      || (Array.isArray(value.emission.times) && value.emission.times.every(time => typeof time === 'number'))))
    || (value.emission.kind === 'continuous' && typeof value.emission.rate === 'number');
  const sphere = value.sphere === undefined || (isRecord(value.sphere)
    && isVector(value.sphere.center) && typeof value.sphere.radius === 'number');
  return emission && sphere && (value.ground === undefined || typeof value.ground === 'number')
    && ['count', 'seed', 'lifetime', 'turbulence', 'step', 'restitution'].every(key => typeof value[key] === 'number')
    && ['origin', 'positionSpread', 'velocity', 'velocitySpread', 'gravity', 'wind'].every(key => isVector(value[key]));
}

/** Reconstructs engine-authored particle systems without interpreting arbitrary stage data as code. */
export function particleSystems(scene: SceneAsset): ParticleSystemSource[] {
  const result: ParticleSystemSource[] = [];
  for (const prim of scene.prims.values()) {
    const text = prim.attributes.get('engine:particles')?.value;
    if (text === undefined) continue;
    if (prim.typeName !== 'PointInstancer' || typeof text !== 'string') {
      throw new Error(`${prim.path}: invalid particle system metadata.`);
    }
    let data: unknown;
    try { data = JSON.parse(text); }
    catch (error) { throw new Error(`${prim.path}: invalid particle JSON: ${error instanceof Error ? error.message : String(error)}`); }
    if (!isRecord(data) || !isSimulation(data.settings) || typeof data.size !== 'number'
        || !Number.isFinite(data.size) || data.size < 0.000001 || data.size > 10000
        || (data.trail !== undefined && (typeof data.trail !== 'number' || !Number.isFinite(data.trail) || data.trail < 0 || data.trail > 10))
        || (data.fade !== undefined && (typeof data.fade !== 'number' || !Number.isFinite(data.fade) || data.fade < 0 || data.fade > 1))) {
      throw new Error(`${prim.path}: invalid particle system settings.`);
    }
    try { validateParticleSimulation(data.settings); }
    catch (error) { throw new Error(`${prim.path}: ${error instanceof Error ? error.message : String(error)}`); }
    if (data.settings.count > 512) throw new RangeError(`${prim.path}: at most 512 particle instances are supported.`);
    const positions = prim.attributes.get('positions')?.value;
    if (!Array.isArray(positions) || positions.length !== data.settings.count * 3) {
      throw new Error(`${prim.path}: particle count does not match the PointInstancer.`);
    }
    result.push({ path: prim.path, settings: data.settings, size: data.size, trail: data.trail ?? 0, fade: data.fade ?? 0 });
  }
  return result;
}

export interface ParticleAnimationState {
  transforms: Map<string, Mat4>;
  hidden: Set<string>;
}

/** Maps GPU particle positions onto the existing shared-prototype instance pipeline. */
export async function evaluateGpuParticles(
  device: GPUDevice, scene: SceneAsset, resources: SceneResources, systems: readonly ParticleSystemSource[], time: number,
): Promise<ParticleAnimationState> {
  const transforms = new Map<string, Mat4>();
  const hidden = new Set<string>();
  if (!systems.length) return { transforms, hidden };
  const started = performance.now();
  const fps = scene.stage.timeCodesPerSecond ?? scene.stage.framesPerSecond ?? 24;
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('Particle animation needs a positive timeCodesPerSecond.');
  const world = computeWorldTransforms(evaluateSceneAt(scene, time));
  const samples = await computeParticleSamplesBatch(device, systems.map(system => ({
    settings: system.settings, time: time / fps, previousTime: time / fps - system.trail,
  })));
  for (const [systemIndex, system] of systems.entries()) {
    const instances = resources.instances.filter(instance => instance.primPath === system.path && instance.instancer);
    if (new Set(instances.map(instance => instance.instancer!.index)).size !== system.settings.count
        || instances.some(instance => !instance.hasGeometry || instance.instancer!.index < 0
          || instance.instancer!.index >= system.settings.count)) {
      throw new Error(`${system.path}: particle prototypes or instances are missing.`);
    }
    const sample = samples[systemIndex]!;
    const base = world.get(system.path) ?? IDENTITY4;
    for (const instance of instances) {
      const instancer = instance.instancer!;
      const offset = instancer.index * 4;
      if (offset >= sample.positions.length) throw new Error(`${system.path}: invalid particle instance index.`);
      if (sample.positions[offset + 3] !== 1) {
        hidden.add(instance.id);
        continue;
      }
      const width = system.size * (1 - system.fade * sample.ages[instancer.index]!);
      if (width <= 0) {
        hidden.add(instance.id);
        continue;
      }
      const current = [sample.positions[offset]!, sample.positions[offset + 1]!, sample.positions[offset + 2]!];
      let center = current;
      let length = width;
      let orientation = IDENTITY4;
      if (system.trail > 0 && sample.previousPositions[offset + 3] === 1) {
        const previous = [sample.previousPositions[offset]!, sample.previousPositions[offset + 1]!, sample.previousPositions[offset + 2]!];
        const delta = current.map((component, axis) => component - previous[axis]!);
        const distance = Math.hypot(...delta);
        if (distance > 1e-8) {
          center = current.map((component, axis) => (component + previous[axis]!) / 2);
          length = Math.max(width, distance);
          const x = delta[0]! / distance, y = delta[1]! / distance, z = delta[2]! / distance;
          if (y < -0.999999) orientation = quaternion4(0, 1, 0, 0);
          else {
            const norm = Math.hypot(1 + y, z, x);
            orientation = quaternion4((1 + y) / norm, z / norm, 0, -x / norm);
          }
        }
      }
      const position = translation4(center[0]!, center[1]!, center[2]!);
      const scale = scaling4(width, length, width);
      transforms.set(instance.id, multiply4(base, multiply4(position, multiply4(orientation, multiply4(scale, instancer.relative)))));
    }
  }
  performance.measure('particles:compute', { start: started, end: performance.now(), detail: { systems: systems.length, time } });
  return { transforms, hidden };
}
