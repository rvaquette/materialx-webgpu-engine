// Path tracing integrator core (plan section 9.2, T027). A unidirectional path
// tracer with next-event estimation, multiple importance sampling (MIS) and
// Russian-roulette termination with a biased 256-event SSS walk cutoff.
// The scene is accessed through an injectable SceneSampler so the transport loop
// can be driven by analytic test scenes without a GPU. This is the reference
// estimator; the compute backend mirrors its math and SSS walk budget.

import type { Vec3 } from '../../scene/transforms.ts';
import type { HomogeneousMedium } from './media.ts';
import { phaseHG, sampleHenyeyGreenstein, sampleHomogeneous } from './media.ts';
import { sampleVolumeMixture, sampleVolumeTransport, type VolumeField } from '../volume-field.ts';
import { MAX_SSS_WALK_EVENTS, sampleDavisDensity, topologyReflectionProbability } from './subsurface.ts';

export type Rng = () => number;

type V = Vec3;
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V, b: V): V => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const scale = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s];
const neg = (a: V): V => [-a[0], -a[1], -a[2]];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const maxComponent = (a: V): number => Math.max(a[0], a[1], a[2]);
const maxAbsComponent = (a: V): number => Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]));
const distanceBetween = (a: V, b: V): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * PCG32 (O'Neill 2014) mapped to [0,1). Deterministic and seedable so Monte
 * Carlo runs are reproducible for testing.
 */
export function createPcg32(seed: number): Rng {
  const mult = 6364136223846793005n;
  const inc = 1442695040888963407n;
  let state = BigInt.asUintN(64, BigInt(Math.trunc(seed)) * mult + inc);
  return () => {
    const old = state;
    state = BigInt.asUintN(64, old * mult + inc);
    const xorshifted = Number(BigInt.asUintN(32, ((old >> 18n) ^ old) >> 27n));
    const rot = Number(old >> 59n);
    const result = ((xorshifted >>> rot) | (xorshifted << ((-rot >>> 0) & 31))) >>> 0;
    return result / 4294967296;
  };
}

/** Balance heuristic weight for two sampling strategies. */
export function balanceHeuristic(nf: number, fPdf: number, ng: number, gPdf: number): number {
  const f = nf * fPdf;
  const g = ng * gPdf;
  const denom = f + g;
  return denom > 0 ? f / denom : 0;
}

/** Power heuristic (beta = 2) weight for two sampling strategies. */
export function powerHeuristic(nf: number, fPdf: number, ng: number, gPdf: number): number {
  const f = nf * fPdf;
  const g = ng * gPdf;
  const f2 = f * f;
  const denom = f2 + g * g;
  return denom > 0 ? f2 / denom : 0;
}

export interface RouletteDecision {
  survive: boolean;
  /** Throughput compensation (1/q) when surviving, else 0. */
  scale: number;
}

/**
 * Unbiased Russian-roulette decision from the current throughput. Survival
 * probability is the largest absolute throughput channel clamped to [0,0.95]; survivors
 * are scaled by 1/q so the estimator stays unbiased.
 */
export function russianRoulette(throughput: Vec3, u: number): RouletteDecision {
  const q = Math.min(maxAbsComponent(throughput), 0.95);
  if (q <= 0 || u >= q) return { survive: false, scale: 0 };
  return { survive: true, scale: 1 / q };
}

/** Online accumulator for progressive sample averaging per pixel. */
export class RadianceAccumulator {
  private sum: [number, number, number] = [0, 0, 0];
  private count = 0;

  addSample(value: Vec3): void {
    this.sum[0] += value[0];
    this.sum[1] += value[1];
    this.sum[2] += value[2];
    this.count += 1;
  }

  get samples(): number {
    return this.count;
  }

  get mean(): Vec3 {
    if (this.count === 0) return [0, 0, 0];
    return [this.sum[0] / this.count, this.sum[1] / this.count, this.sum[2] / this.count];
  }
}

export interface Ray {
  origin: Vec3;
  direction: Vec3;
  minDistance?: number;
}

export interface SurfaceHit {
  position: Vec3;
  normal: Vec3;
  geometricNormal?: Vec3;
  /** Coverage opacity, after applying alpha mode/cutoff; omitted means opaque. */
  opacity?: number;
  /** Emitted radiance if the surface is a light; omitted otherwise. */
  emission?: Vec3;
  /** Straight-through transmission, independent of emission and cutout opacity. */
  unlitTransmission?: Vec3;
  /** Homogeneous medium filling the interior side of this surface; entered on transmission. */
  interiorMedium?: HomogeneousMedium;
  interiorIor?: number;
  subsurfaceInterior?: boolean;
  subsurfaceDavisBleed?: number;
  subsurfaceMode?: 0 | 1 | 2;
  subsurfaceDomain?: number;
  subsurfaceSelective?: boolean;
  subsurfaceFollowTopology?: number;
  /** Invisible closed boundary of a pure volumeshader (no BSDF event). */
  volumeBoundary?: boolean;
  interiorField?: VolumeField;
  volumeBoundaryId?: number;
}

export interface BsdfSample {
  /** Sampled scattering direction (world space). */
  direction: Vec3;
  /** BSDF value f(wo, wi). */
  value: Vec3;
  /** Solid-angle pdf of the sampled direction. */
  pdf: number;
  /** True for delta/specular lobes; light sampling is skipped for these. */
  specular?: boolean;
  /** The sampled direction crossed the surface (refraction/transmission), toggling the active medium. */
  transmission?: boolean;
  /** Straight-through null event; does not consume a bounce or cross a medium boundary. */
  nullEvent?: boolean;
}

export interface LightSample {
  /** Direction from the shading point toward the light. */
  direction: Vec3;
  /** Incident radiance arriving along `direction`. */
  radiance: Vec3;
  /** Solid-angle pdf of having sampled this light direction. */
  pdf: number;
  /** Distance to the light, for the shadow ray. */
  distance: number;
}

export interface SceneSampler {
  intersect(ray: Ray): SurfaceHit | null;
  initialVolumeFields?(origin: Vec3): readonly { id: number; field: VolumeField }[];
  sampleSubsurface?(hit: SurfaceHit, rng: Rng, outgoing?: Vec3): { hit: SurfaceHit; weight: Vec3; outgoing?: Vec3; directLighting?: boolean } | null | undefined;
  sampleBsdf(hit: SurfaceHit, wo: Vec3, rng: Rng): BsdfSample | null;
  evalBsdf(hit: SurfaceHit, wo: Vec3, wi: Vec3): { value: Vec3; pdf: number };
  sampleLight(hit: SurfaceHit, rng: Rng): LightSample | null;
  /** Volume-measure NEE, not a solid-angle MIS strategy. */
  sampleVolumeLight?(hit: SurfaceHit, rng: Rng): LightSample | null;
  occluded(from: Vec3, direction: Vec3, distance: number): boolean;
  /** Solid-angle pdf of a BSDF ray hitting the light it landed on (for MIS). */
  lightPdf(from: SurfaceHit, wi: Vec3, lightHit: SurfaceHit): number;
  /** Radiance for rays that leave the scene; omit for a black environment. */
  environment?(direction: Vec3): Vec3;
  /** Solid-angle pdf of sampling the environment direction (for MIS). */
  environmentPdf?(direction: Vec3): number;
  /** Medium-aware transmittance along a shadow segment; enables volumetric NEE. Defaults to binary occluded(). */
  transmittance?(from: Vec3, direction: Vec3, distance: number, rng?: Rng): Vec3;
}

export interface IntegratorOptions {
  /** Bounces before Russian roulette begins; defaults to 3. */
  minBounces?: number;
  /** Safety bound only; RR is the unbiased terminator. Defaults to 10000. */
  maxBounces?: number;
  /** Medium the camera ray starts inside (e.g. an interior/underwater camera). */
  initialMedium?: HomogeneousMedium;
}

/**
 * Traces a single camera ray and returns its radiance estimate. Direct lighting
 * uses NEE weighted against BSDF sampling with the power heuristic; indirect
 * light continues by BSDF sampling and terminates via Russian roulette. When a
 * medium is active (camera-interior or entered through a transmissive surface),
 * free-flight sampling drives volumetric scattering with Henyey-Greenstein phase
 * transport; medium transitions assume locally convex interfaces.
 */
export function integratePath(
  scene: SceneSampler,
  cameraRay: Ray,
  rng: Rng,
  options: IntegratorOptions = {},
): Vec3 {
  const minBounces = options.minBounces ?? 3;
  const maxBounces = options.maxBounces ?? 10000;

  let radiance: V = [0, 0, 0];
  let beta: V = [1, 1, 1];
  let ray = cameraRay;
  let specularBounce = true;
  let bsdfPdf = 0;
  let prevHit: SurfaceHit | null = null;
  let medium: HomogeneousMedium | null = options.initialMedium ?? null;
  let field: VolumeField | undefined;
  const volumes = new Map<number | VolumeField | HomogeneousMedium, { field?: VolumeField; medium?: HomogeneousMedium }>();
  for (const volume of scene.initialVolumeFields?.(cameraRay.origin) ?? []) volumes.set(volume.id, { field: volume.field });
  let volumeEmissionNee = false;
  let interiorIor = 1;
  let subsurfaceWalk = false;
  let subsurfaceEvents = 0;
  let subsurfaceChannel: number | undefined;
  let subsurfaceMode = 2;
  let subsurfaceDomain: number | undefined;
  let subsurfaceSelective = false;
  let subsurfaceTopology = 0;
  let subsurfaceEntryNormal: Vec3 = [0, 0, 1];
  let bounces = 0;

  for (let pathStep = 0; pathStep < 65536; pathStep++) {
    if (subsurfaceWalk && subsurfaceEvents >= MAX_SSS_WALK_EVENTS) break;
    let hit = scene.intersect(ray);
    if (subsurfaceWalk && medium && subsurfaceSelective && subsurfaceDomain !== undefined) {
      for (let crossing = 0; hit && !hit.volumeBoundary && hit.subsurfaceDomain !== subsurfaceDomain && crossing < 128; crossing++) {
        hit = scene.intersect({ ...ray, minDistance: distanceBetween(ray.origin, hit.position) + 1e-6 });
      }
      if (hit && !hit.volumeBoundary && hit.subsurfaceDomain !== subsurfaceDomain) break;
    }
    const tMax = hit ? distanceBetween(ray.origin, hit.position) : Infinity;
    if (pathStep === 0 && !scene.initialVolumeFields && hit?.volumeBoundary && dot(ray.direction,hit.normal) > 0) {
      const key = hit.volumeBoundaryId ?? hit.interiorField ?? hit.interiorMedium;
      if (key !== undefined) volumes.set(key, {
        ...(hit.interiorField ? { field: hit.interiorField } : {}),
        ...(hit.interiorMedium ? { medium: hit.interiorMedium } : {}),
      });
    }

    if (medium || field || volumes.size) {
      const active = [...volumes.values()];
      if (field) active.push({ field });
      else if (medium) active.push({ medium });
      const fields = active.map(entry => entry.field ?? {
        majorant: Math.max(...entry.medium!.absorption.map((value, i) => value + entry.medium!.scattering[i]!)) * (1 + 1e-6),
        sample: () => entry.medium!,
      });
      const volumeSample = active.length > 1 ? sampleVolumeMixture(fields, ray.origin, ray.direction, tMax, rng)
        : active[0]!.field ? sampleVolumeTransport(active[0]!.field, ray.origin, ray.direction, tMax, rng) : undefined;
      const mi = volumeSample ?? sampleHomogeneous(active[0]!.medium!, tMax, rng);
      if (volumeSample && !volumeEmissionNee) radiance = add(radiance, mul(beta,volumeSample.emission));
      beta = mul(beta, mi.weight);
      const g = volumeSample?.anisotropy ?? active[0]!.medium!.anisotropy;
      if (mi.scattered) {
        if (!subsurfaceWalk && bounces >= maxBounces) break;
        const point: V = add(ray.origin, scale(ray.direction, mi.t));
        const wo = neg(ray.direction);
        const volumeNee = active.some(entry => entry.field) && !subsurfaceWalk && scene.sampleVolumeLight !== undefined;
        if (volumeNee) {
          const emitter = scene.sampleVolumeLight!({ position: point, normal: wo }, rng);
          if (emitter && emitter.pdf > 0) {
            const tr = scene.transmittance?.(point, emitter.direction, emitter.distance, rng)
              ?? (scene.occluded(point, emitter.direction, emitter.distance) ? [0, 0, 0] : [1, 1, 1]);
            const phase = phaseHG(dot(wo, emitter.direction), g);
            radiance = add(radiance, scale(mul(beta, mul(tr, emitter.radiance)), phase / emitter.pdf));
          }
        }
        if (scene.transmittance) {
          const ls = scene.sampleLight({ position: point, normal: wo }, rng);
          if (ls && ls.pdf > 0) {
            const tr = scene.transmittance(point, ls.direction, ls.distance, rng);
            if (maxAbsComponent(tr) > 0) {
              const phase = phaseHG(dot(wo, ls.direction), g);
              const contrib = scale(mul(tr, ls.radiance), phase / ls.pdf);
              radiance = add(radiance, mul(beta, contrib));
            }
          }
        }
        // Phase is importance-sampled, so f/pdf = 1 and beta is unchanged here.
        const ps = sampleHenyeyGreenstein(wo, g, rng(), rng());
        bsdfPdf = ps.pdf;
        specularBounce = false;
        volumeEmissionNee = volumeNee;
        prevHit = null;
        ray = { origin: point, direction: ps.wi, ...(active.some(entry => entry.field) ? { minDistance:1e-7 } : {}) };
        const rouletteDepth = subsurfaceWalk ? subsurfaceEvents : bounces;
        if (rouletteDepth >= minBounces && (!subsurfaceWalk || (subsurfaceEvents - minBounces) % 32 === 0)) {
          const rr = russianRoulette(beta, rng());
          if (!rr.survive) break;
          beta = scale(beta, rr.scale);
        }
        if (subsurfaceWalk) subsurfaceEvents++;
        else bounces++;
        continue;
      }
      // Reached the surface: the surface-reaching transmittance is already in mi.weight.
    }

    if (!hit) {
      if (scene.environment) {
        const env = scene.environment(ray.direction);
        if (specularBounce || !scene.environmentPdf) {
          radiance = add(radiance, mul(beta, env));
        } else {
          const w = powerHeuristic(1, bsdfPdf, 1, scene.environmentPdf(ray.direction));
          radiance = add(radiance, scale(mul(beta, env), w));
        }
      }
      break;
    }

    if (hit.volumeBoundary) {
      const origin = add(hit.position, scale(ray.direction, 1e-4));
      if (scene.initialVolumeFields) {
        volumes.clear();
        for (const volume of scene.initialVolumeFields(origin)) volumes.set(volume.id, { field: volume.field });
      } else {
        const key = hit.volumeBoundaryId ?? hit.interiorField ?? hit.interiorMedium;
        if (key !== undefined) {
          if (dot(ray.direction, hit.geometricNormal ?? hit.normal) < 0) {
            volumes.set(key, {
              ...(hit.interiorField ? { field: hit.interiorField } : {}),
              ...(hit.interiorMedium ? { medium: hit.interiorMedium } : {}),
            });
          } else volumes.delete(key);
        }
      }
      // The crossed face is RAY_EPS behind: a face just ahead must not be skipped.
      ray = { origin, direction: ray.direction, minDistance: 1e-7 };
      continue;
    }
    const boundaryNormal = hit.geometricNormal ?? hit.normal;
    const subsurfaceExit = subsurfaceWalk && !!medium && dot(ray.direction, boundaryNormal) > 0;
    if (medium && dot(ray.direction, boundaryNormal) > 0) {
      const cosine = dot(ray.direction, boundaryNormal);
      const totalInternal = interiorIor > 1 && interiorIor * interiorIor * Math.max(0, 1 - cosine * cosine) >= 1;
      const topologyProbability = subsurfaceWalk ? topologyReflectionProbability(subsurfaceEntryNormal, hit.normal, subsurfaceTopology) : 0;
      if (totalInternal || (topologyProbability > 0 && rng() < topologyProbability)) {
        const reflected = add(ray.direction, scale(boundaryNormal, -2 * cosine));
        ray = { origin: add(hit.position, scale(reflected, 1e-6)), direction: reflected, minDistance: 1e-7 };
        if (subsurfaceWalk) {
          if (subsurfaceEvents >= minBounces && (subsurfaceEvents - minBounces) % 32 === 0) {
            const roulette = russianRoulette(beta, rng());
            if (!roulette.survive) break;
            beta = scale(beta, roulette.scale);
          }
          subsurfaceEvents++;
        } else {
                if (bounces >= maxBounces) break;
          bounces++;
        }
        continue;
      }
    }
    const opacity = Math.min(Math.max(hit.opacity ?? 1, 0), 1);
    if (opacity <= 0 || (opacity < 1 && rng() >= opacity)) {
      ray = { origin: add(hit.position, scale(ray.direction, 1e-4)), direction: ray.direction };
      continue;
    }

    if (hit.emission) {
      if (specularBounce || !prevHit) {
        radiance = add(radiance, mul(beta, hit.emission));
      } else {
        const w = powerHeuristic(1, bsdfPdf, 1, scene.lightPdf(prevHit, ray.direction, hit));
        radiance = add(radiance, scale(mul(beta, hit.emission), w));
      }
    }
    if (hit.unlitTransmission) {
      beta = mul(beta, hit.unlitTransmission);
      if (maxAbsComponent(beta) === 0) break;
      ray = { origin: add(hit.position, scale(ray.direction, 1e-4)), direction: ray.direction };
      continue;
    }
    if (subsurfaceExit && subsurfaceMode === 1) break;
    if (bounces >= maxBounces) {
      const nullSample = scene.sampleBsdf(hit, neg(ray.direction), rng);
      if (!nullSample?.nullEvent || nullSample.pdf <= 0) break;
      beta = mul(beta, scale(nullSample.value, Math.abs(dot(hit.normal, nullSample.direction)) / nullSample.pdf));
      if (maxAbsComponent(beta) === 0) break;
      ray = { origin: add(hit.position, scale(nullSample.direction, 1e-4)), direction: nullSample.direction };
      continue;
    }

    let wo = neg(ray.direction);
    let directLighting = !subsurfaceExit || subsurfaceMode === 2;
    if (scene.sampleSubsurface) {
      const event = scene.sampleSubsurface(hit, rng, wo);
      if (event === null) break;
      if (event) {
        beta = mul(beta, event.weight);
        hit = event.hit;
        wo = event.outgoing ?? wo;
        directLighting = event.directLighting ?? directLighting;
      }
    }

    const ls = directLighting ? scene.sampleLight(hit, rng) : null;
    if (ls && ls.pdf > 0) {
      const tr = scene.transmittance?.(hit.position, ls.direction, ls.distance, rng)
        ?? (scene.occluded(hit.position, ls.direction, ls.distance) ? [0, 0, 0] : [1, 1, 1]);
      const { value: f, pdf: scatterPdf } = scene.evalBsdf(hit, wo, ls.direction);
      if (maxAbsComponent(f) > 0 && maxAbsComponent(tr) > 0) {
        const cosTheta = Math.abs(dot(hit.normal, ls.direction));
        const w = powerHeuristic(1, ls.pdf, 1, scatterPdf);
        const contrib = scale(mul(mul(f, ls.radiance), tr), (w * cosTheta) / ls.pdf);
        radiance = add(radiance, mul(beta, contrib));
      }
    }

    if (directLighting && scene.sampleVolumeLight) {
      const emitter = scene.sampleVolumeLight(hit, rng);
      if (emitter && emitter.pdf > 0) {
        const tr = scene.transmittance?.(hit.position, emitter.direction, emitter.distance, rng)
          ?? (scene.occluded(hit.position, emitter.direction, emitter.distance) ? [0, 0, 0] : [1, 1, 1]);
        const evaluated = scene.evalBsdf(hit, wo, emitter.direction);
        radiance = add(radiance, scale(mul(beta, mul(evaluated.value, mul(tr, emitter.radiance))),
          Math.abs(dot(hit.normal, emitter.direction)) / emitter.pdf));
      }
    }
    const bs = scene.sampleBsdf(hit, wo, rng);
    if (!bs || bs.pdf <= 0) break;
    const cosScatter = Math.abs(dot(hit.normal, bs.direction));
    beta = mul(beta, scale(bs.value, cosScatter / bs.pdf));
    if (bs.nullEvent) {
      if (maxAbsComponent(beta) === 0) break;
      ray = { origin: add(hit.position, scale(bs.direction, 1e-4)), direction: bs.direction };
      continue;
    }
    bsdfPdf = bs.pdf;
    specularBounce = !directLighting || (bs.specular ?? false);
    volumeEmissionNee = scene.sampleVolumeLight !== undefined && !specularBounce;
    prevHit = hit;
    ray = { origin: hit.position, direction: bs.direction };

    if (bs.transmission) {
      // Convex-interface assumption: entering adopts the interior medium, exiting clears it.
      const exiting = medium || field;
      medium = exiting ? null : hit.interiorMedium ?? null;
      field = exiting ? undefined : hit.interiorField;
      interiorIor = exiting ? 1 : hit.interiorIor ?? 1;
      subsurfaceWalk = !exiting && hit.subsurfaceInterior === true;
      subsurfaceMode = exiting ? 2 : hit.subsurfaceMode ?? 2;
      subsurfaceDomain = exiting ? undefined : hit.subsurfaceDomain;
      subsurfaceSelective = !exiting && hit.subsurfaceSelective === true;
      subsurfaceTopology = exiting ? 0 : hit.subsurfaceFollowTopology ?? 0;
      if (!exiting) subsurfaceEntryNormal = hit.normal;
      subsurfaceEvents = 0;
      if (subsurfaceWalk && medium && !field && maxComponent(medium.scattering) > 0) {
        if (subsurfaceChannel === undefined) {
          subsurfaceChannel = Math.min(2, Math.floor(rng() * 3));
          const weight: V = subsurfaceChannel === 0 ? [3, 0, 0] : subsurfaceChannel === 1 ? [0, 3, 0] : [0, 0, 3];
          beta = mul(beta, weight);
        }
        const absorption = medium.absorption[subsurfaceChannel]!;
        const scattering = medium.scattering[subsurfaceChannel]!;
        medium = { absorption: [absorption, absorption, absorption],
          scattering: [scattering, scattering, scattering], anisotropy: medium.anisotropy };
      }
      if (subsurfaceWalk && medium && !field && hit.subsurfaceDavisBleed !== undefined) {
        const density = sampleDavisDensity(hit.subsurfaceDavisBleed, rng);
        medium = { ...medium, absorption: scale(medium.absorption, density), scattering: scale(medium.scattering, density) };
      }
    }

    if (bounces >= minBounces) {
      const rr = russianRoulette(beta, rng());
      if (!rr.survive) break;
      beta = scale(beta, rr.scale);
    }
    bounces++;
  }

  return radiance;
}
