// Independent CPU analytic reference for the MaterialX BSDF/EDF/VDF closures (T041).
//
// This module re-implements, in plain TypeScript, the same physical formulas the
// WGSL lobes in src/compiler/nodes.ts evaluate (GGX/Trowbridge-Reitz microfacet,
// Smith masking-shadowing, Schlick and unpolarized conductor Fresnel, Oren-Nayar
// and Burley diffuse, Charlie sheen, wrap-diffuse subsurface, Henyey-Greenstein
// volume phase). It is a deliberately SEPARATE implementation -- it never imports
// or parses the generated WGSL -- so it can serve as a non-circular oracle for the
// device/CPU comparisons in T042/T043.
//
// Lighting semantics mirror src/gpu/exec.ts packLighting: each light carries a
// scene-convention travel direction (L = normalize(-direction)), an intensity and
// a color (radiance = color * intensity); `environment` is a constant ambient
// radiance added once per lobe.

import type { LayeredBsdfLobe, LayeredClosure } from '../../compiler/ir.ts';
import { evalWorld, fuzzDirectionalAlbedo, fuzzLobe, layeredSurfaceBsdf, lobeFromLayered, shadingFrame } from '../pathtracing/bsdf.ts';

export type Vec3 = readonly [number, number, number];

export interface ReferenceLight {
  /** Direction the light travels (scene convention); L = normalize(-direction). */
  direction: Vec3;
  color: Vec3;
  intensity: number;
}

export interface ReferenceLighting {
  /** Constant environment/ambient radiance. */
  environment: Vec3;
  lights: readonly ReferenceLight[];
}

/** Shading frame: unit normal N and unit view direction V (surface -> eye). */
export interface ShadingGeometry {
  normal: Vec3;
  view: Vec3;
}

/** A closure result: outgoing radiance `color` and reflectance/coverage `weight`. */
export interface ReferenceClosure {
  color: Vec3;
  weight: number;
}

export const MX_PI = Math.PI;

/** Rec.709-ish luminance weights used by the WGSL closure ops. */
export const LUMINANCE_WEIGHTS: Vec3 = [0.2722287, 0.6740818, 0.0536895];

/** Mirrors DEFAULT_LIGHTING in src/gpu/exec.ts. */
export function defaultLighting(): ReferenceLighting {
  return { environment: [0.03, 0.03, 0.03], lights: [{ direction: [0, 0, -1], color: [1, 1, 1], intensity: 1 }] };
}

// --- vector helpers ----------------------------------------------------------

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mulv = (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clampScalar = (x: number, lo: number, hi: number): number => Math.min(Math.max(x, lo), hi);
const clampVec = (a: Vec3, lo: number, hi: number): Vec3 => [clampScalar(a[0], lo, hi), clampScalar(a[1], lo, hi), clampScalar(a[2], lo, hi)];
const maxVec = (a: Vec3, s: number): Vec3 => [Math.max(a[0], s), Math.max(a[1], s), Math.max(a[2], s)];
const divv = (a: Vec3, b: Vec3): Vec3 => [a[0] / b[0], a[1] / b[1], a[2] / b[2]];

function normalize(v: Vec3): Vec3 {
  const len = Math.sqrt(dot(v, v));
  return len > 0 ? scale(v, 1 / len) : v;
}

export function luminance(c: Vec3): number {
  return dot(c, LUMINANCE_WEIGHTS);
}

// --- microfacet / Fresnel helpers -------------------------------------------

export function ggxNdf(NdotH: number, a: number): number {
  const a2 = a * a;
  const d = NdotH * NdotH * (a2 - 1) + 1;
  return a2 / Math.max(MX_PI * d * d, 1e-7);
}

export function smithG1(NdotX: number, a: number): number {
  const a2 = a * a;
  return (2 * NdotX) / Math.max(NdotX + Math.sqrt(a2 + (1 - a2) * NdotX * NdotX), 1e-7);
}

export function fresnelSchlick(F0: Vec3, cosTheta: number): Vec3 {
  const f = Math.pow(clampScalar(1 - cosTheta, 0, 1), 5);
  return [F0[0] + (1 - F0[0]) * f, F0[1] + (1 - F0[1]) * f, F0[2] + (1 - F0[2]) * f];
}

export function fresnelSchlickF90(F0: Vec3, F90: Vec3, cosTheta: number): Vec3 {
  const f = Math.pow(clampScalar(1 - cosTheta, 0, 1), 5);
  return [F0[0] + (F90[0] - F0[0]) * f, F0[1] + (F90[1] - F0[1]) * f, F0[2] + (F90[2] - F0[2]) * f];
}

export function fresnelConductor(n: Vec3, k: Vec3, cosTheta: number): Vec3 {
  const c = clampScalar(cosTheta, 0, 1);
  const c2 = c * c;
  const out: number[] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const n2k2 = n[i]! * n[i]! + k[i]! * k[i]!;
    const twoNc = 2 * n[i]! * c;
    const rs = (n2k2 - twoNc + c2) / (n2k2 + twoNc + c2);
    const rp = (n2k2 * c2 - twoNc + 1) / (n2k2 * c2 + twoNc + 1);
    out[i] = clampScalar(0.5 * (rs + rp), 0, 1);
  }
  return [out[0]!, out[1]!, out[2]!];
}

export function sheenNdf(NdotH: number, r: number): number {
  const inv = 1 / Math.max(r, 1e-3);
  const sin2 = Math.max(1 - NdotH * NdotH, 0);
  return ((2 + inv) * Math.pow(sin2, inv * 0.5)) / (2 * MX_PI);
}

/** GGX specular reflection integrand F * D * G / (4 * NdotV), guarded like the WGSL. */
export function ggxReflection(F: Vec3, a: number, N: Vec3, V: Vec3, L: Vec3): Vec3 {
  const NdotL = Math.max(dot(N, L), 0);
  const NdotV = Math.max(dot(N, V), 0);
  if (NdotL <= 0 || NdotV <= 0) return [0, 0, 0];
  const H = normalize(add(L, V));
  const NdotH = Math.max(dot(N, H), 0);
  const D = ggxNdf(NdotH, a);
  const G = smithG1(NdotL, a) * smithG1(NdotV, a);
  return scale(F, (D * G) / (4 * NdotV));
}

// --- per-light accumulation --------------------------------------------------

function lightL(light: ReferenceLight): Vec3 {
  return normalize(scale(light.direction, -1));
}

function lightRadiance(light: ReferenceLight): Vec3 {
  return scale(light.color, light.intensity);
}

// --- diffuse lobes -----------------------------------------------------------

export function orenNayarDiffuse(weight: number, color: Vec3, roughness: number, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { normal: N, view: V } = geom;
  const sigma2 = clampScalar(roughness, 0, 1) * clampScalar(roughness, 0, 1);
  const A = 1 - (0.5 * sigma2) / (sigma2 + 0.33);
  const B = (0.45 * sigma2) / (sigma2 + 0.09);
  const NdotV = Math.max(dot(N, V), 1e-4);
  let acc = mulv(color, lighting.environment);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const NdotL = Math.max(dot(N, L), 0);
    if (NdotL <= 0) continue;
    const s = dot(L, V) - dot(N, L) * dot(N, V);
    const t = s > 0 ? Math.max(NdotL, NdotV) : 1;
    acc = add(acc, mulv(scale(color, ((A + (B * s) / t) * NdotL) / MX_PI), radiance));
  }
  return { color: scale(acc, weight), weight };
}

export function burleyDiffuse(weight: number, color: Vec3, roughness: number, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { normal: N, view: V } = geom;
  const NdotV = Math.max(dot(N, V), 1e-4);
  let acc = mulv(color, lighting.environment);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const NdotL = Math.max(dot(N, L), 0);
    if (NdotL <= 0) continue;
    const H = normalize(add(L, V));
    const LdotH = Math.max(dot(L, H), 0);
    const fd90 = 0.5 + 2 * roughness * LdotH * LdotH;
    const fl = Math.pow(1 - NdotL, 5);
    const fv = Math.pow(1 - NdotV, 5);
    const fd = (1 + (fd90 - 1) * fl) * (1 + (fd90 - 1) * fv);
    acc = add(acc, mulv(scale(color, (fd * NdotL) / MX_PI), radiance));
  }
  return { color: scale(acc, weight), weight };
}

export function translucent(weight: number, color: Vec3, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { normal: N } = geom;
  let acc = mulv(color, lighting.environment);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const NdotL = Math.max(dot(scale(N, -1), L), 0);
    acc = add(acc, mulv(scale(color, NdotL / MX_PI), radiance));
  }
  return { color: scale(acc, weight), weight };
}

// --- specular / microfacet lobes --------------------------------------------

export function dielectric(weight: number, tint: Vec3, ior: number, roughness: number, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { normal: N, view: V } = geom;
  const a = Math.max(roughness * roughness, 1e-3);
  const r = (ior - 1) / (ior + 1);
  const f0 = clampScalar(r * r, 0, 1);
  const F0: Vec3 = [f0, f0, f0];
  let acc = scale(mulv(tint, lighting.environment), f0);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const H = normalize(add(L, V));
    const VdotH = Math.max(dot(V, H), 0);
    const F = fresnelSchlick(F0, VdotH);
    acc = add(acc, mulv(mulv(tint, ggxReflection(F, a, N, V, L)), radiance));
  }
  return { color: scale(acc, weight), weight };
}

export function conductor(weight: number, ior: Vec3, extinction: Vec3, roughness: number, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { normal: N, view: V } = geom;
  const a = Math.max(roughness * roughness, 1e-3);
  let acc = mulv(fresnelConductor(ior, extinction, 1), lighting.environment);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const H = normalize(add(L, V));
    const VdotH = Math.max(dot(V, H), 0);
    const F = fresnelConductor(ior, extinction, VdotH);
    acc = add(acc, mulv(ggxReflection(F, a, N, V, L), radiance));
  }
  return { color: scale(acc, weight), weight };
}

export function generalizedSchlick(weight: number, color0: Vec3, color90: Vec3, roughness: number, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { normal: N, view: V } = geom;
  const a = Math.max(roughness * roughness, 1e-3);
  let acc = mulv(color0, lighting.environment);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const H = normalize(add(L, V));
    const VdotH = Math.max(dot(V, H), 0);
    const F = fresnelSchlickF90(color0, color90, VdotH);
    acc = add(acc, mulv(ggxReflection(F, a, N, V, L), radiance));
  }
  return { color: scale(acc, weight), weight };
}

export function sheen(weight: number, color: Vec3, roughness: number, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { normal: N, view: V } = geom;
  const r = clampScalar(roughness, 1e-3, 1);
  const NdotV = Math.max(dot(N, V), 1e-4);
  let acc = mulv(color, lighting.environment);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const NdotL = Math.max(dot(N, L), 0);
    if (NdotL <= 0) continue;
    const H = normalize(add(L, V));
    const NdotH = Math.max(dot(N, H), 0);
    const D = sheenNdf(NdotH, r);
    const vis = 1 / (4 * (NdotL + NdotV - NdotL * NdotV));
    acc = add(acc, mulv(scale(color, D * vis * NdotL), radiance));
  }
  return { color: scale(acc, weight), weight };
}

/** Wrap-diffuse raster approximation of subsurface (radius unused, as in the WGSL). */
export function subsurface(weight: number, color: Vec3, _radius: Vec3, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { normal: N } = geom;
  const wrap = 0.5;
  let acc = mulv(color, lighting.environment);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const wrapped = Math.max((dot(N, L) + wrap) / (1 + wrap), 0);
    acc = add(acc, mulv(scale(color, wrapped / MX_PI), radiance));
  }
  return { color: scale(acc, weight), weight };
}

// --- emission (EDF) ----------------------------------------------------------

export function uniformEdf(color: Vec3): ReferenceClosure {
  return { color, weight: 0 };
}

export function generalizedSchlickEdf(color0: Vec3, color90: Vec3, geom: ShadingGeometry): ReferenceClosure {
  const NdotV = clampScalar(dot(geom.normal, geom.view), 0, 1);
  const f = Math.pow(1 - NdotV, 5);
  return { color: add(color0, scale(sub(color90, color0), f)), weight: 0 };
}

// --- volume (VDF) ------------------------------------------------------------

/** Raster single-scattering approximation of a volume at unit optical depth. */
export function anisotropicVdf(absorption: Vec3, scattering: Vec3, anisotropy: number, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const { view: V } = geom;
  const extinction = maxVec(add(absorption, scattering), 1e-4);
  const albedo = clampVec(divv(scattering, extinction), 0, 1);
  const g = clampScalar(anisotropy, -0.99, 0.99);
  const g2 = g * g;
  let acc = mulv(albedo, lighting.environment);
  for (const light of lighting.lights) {
    const L = lightL(light);
    const radiance = lightRadiance(light);
    const cosTheta = dot(scale(L, -1), V);
    const denom = Math.pow(Math.max(1 + g2 - 2 * g * cosTheta, 1e-4), 1.5);
    const phase = (1 - g2) / (4 * MX_PI * denom);
    acc = add(acc, mulv(scale(albedo, phase), radiance));
  }
  return { color: acc, weight: clampScalar(luminance(albedo), 0, 1) };
}

// --- energetic composition (mirrors the CLOSURE_PRELUDE ops, T040) -----------

export function closureZero(): ReferenceClosure {
  return { color: [0, 0, 0], weight: 0 };
}

export function closureAdd(a: ReferenceClosure, b: ReferenceClosure): ReferenceClosure {
  return { color: add(a.color, b.color), weight: Math.min(a.weight + b.weight, 1) };
}

export function closureMul(a: ReferenceClosure, w: Vec3): ReferenceClosure {
  return { color: mulv(a.color, w), weight: a.weight * clampScalar(luminance(w), 0, 1) };
}

export function closureMix(a: ReferenceClosure, b: ReferenceClosure, t: number): ReferenceClosure {
  return { color: add(scale(a.color, 1 - t), scale(b.color, t)), weight: a.weight * (1 - t) + b.weight * t };
}

export function layer(top: ReferenceClosure, base: ReferenceClosure): ReferenceClosure {
  const t = clampScalar(top.weight, 0, 1);
  return { color: add(top.color, scale(base.color, 1 - t)), weight: t + base.weight * (1 - t) };
}

// --- surface composition (T043) ----------------------------------------------
//
// Canonical surface model shared by the MaterialX surface nodedefs
// (standard_surface, open_pbr_surface, disney_principled, gltf_pbr,
// UsdPreviewSurface). Each nodedef maps its family-specific inputs to the seven
// canonical parameters produced by scripts/build-scene-materials.mjs, so a single
// analytic composition of the already-validated per-lobe closures (T041/T042)
// serves as the reference for every PBR family. The composition is deliberately
// explicit -- a metallic workflow (F0 = baseColor through a generalized-Schlick
// lobe) layered under a dielectric specular over a diffuse / transmission /
// subsurface base -- and it mirrors exactly the WGSL surface graph assembled by
// tests/fixtures/node-ir.ts buildSurfaceIr. The two sides therefore share only the
// material model; the lobe and composition math are implemented independently (TS
// here, WGSL there), so a device read-back of the composed surface is a genuine,
// non-circular numeric check of the whole surface graph. mx_surface(bsdf, edf,
// opacity) carries the opacity as the closure weight, so the surface color is the
// composed bsdf radiance and the weight is the opacity (1 here).

export interface CanonicalSurfaceParams {
  readonly baseColor: Vec3;
  readonly metalness: number;
  readonly roughness: number;
  readonly transmission: number;
  readonly subsurface: number;
  readonly ior: number;
  readonly specular: number;
}

export function evaluateSurface(
  params: CanonicalSurfaceParams,
  geom: ShadingGeometry,
  lighting: ReferenceLighting,
): ReferenceClosure {
  const white: Vec3 = [1, 1, 1];
  const diffuseWeight = (1 - params.metalness) * (1 - params.transmission);
  const diffuse = burleyDiffuse(diffuseWeight, params.baseColor, params.roughness, geom, lighting);
  const trans = translucent(params.transmission, params.baseColor, geom, lighting);
  const subs = subsurface(params.subsurface, params.baseColor, white, geom, lighting);
  const spec = dielectric(params.specular, white, params.ior, params.roughness, geom, lighting);
  const metal = generalizedSchlick(params.metalness, params.baseColor, white, params.roughness, geom, lighting);

  const base1 = closureMix(diffuse, trans, params.transmission);
  const base2 = closureMix(base1, subs, params.subsurface);
  const dielectricSurface = layer(spec, base2);
  const bsdf = closureMix(dielectricSurface, metal, params.metalness);
  // mx_surface(bsdf, edf = 0, opacity = 1): color = bsdf.color, weight = opacity.
  return { color: bsdf.color, weight: 1 };
}

// --- layered-closure direct evaluation (plan section 9.6, T054) --------------
//
// Raster/CPU direct-light evaluation of a lowered LayeredClosure (src/compiler/
// ir.ts). This is the raster counterpart of the path-tracer stack sampler
// (layeredSurfaceBsdf in src/render/pathtracing/bsdf.ts): both consume the SAME
// closure contract so the IR becomes the single shading source for both backends
// (Strategy 2). The stack is additive -- each lobe's weighted direct response is
// summed via closureAdd -- which is the direct-light form of the path tracer's
// one-sample MIS stack; the mix/layer composition of evaluateSurface is the
// legacy seven-parameter path and is kept separate. Coat and sheen are evaluated
// as additive layers over the base stack when present; thin film is carried but
// not yet applied (its Fresnel modulation lands in T056), and subsurface reuses
// the wrap-diffuse approximation.

function evalLayeredLobe(lobe: LayeredBsdfLobe, geom: ShadingGeometry, lighting: ReferenceLighting): ReferenceClosure {
  const white: Vec3 = [1, 1, 1];
  const roughness = lobe.roughness ?? 0;
  switch (lobe.kind) {
    case 'translucent':
    case 'chiang_hair': {
      if (lobe.kind === 'translucent' && !lobe.thinWalled) {
        return translucent(lobe.weight, lobe.color, geom, lighting);
      }
      const bsdf = lobeFromLayered(lobe)!;
      const n = normalize(geom.normal);
      const view = normalize(geom.view);
      const [t, b] = shadingFrame(n);
      const wo: Vec3 = [dot(view, t), dot(view, b), dot(view, n)];
      let state = 0x12345678;
      const random = () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) / 4294967296;
      };
      let response: Vec3 = [0, 0, 0];
      for (let i = 0; i < 256; i++) {
        const sample = bsdf.sample(wo, random);
        if (sample && sample.pdf > 0) {
          response = add(response, scale(mulv(sample.value, lighting.environment), Math.abs(sample.wi[2]) / (256 * sample.pdf)));
        }
      }
      for (const light of lighting.lights) {
        const wi = normalize(scale(light.direction, -1));
        response = add(response, scale(mulv(evalWorld(bsdf, n, view, wi).value, light.color), light.intensity * Math.abs(dot(n, wi))));
      }
      return { color: scale(response, lobe.weight), weight: lobe.weight };
    }
    case 'oren_nayar_diffuse':
      return orenNayarDiffuse(lobe.weight, lobe.color, roughness, geom, lighting);
    case 'burley_diffuse':
      return burleyDiffuse(lobe.weight, lobe.color, roughness, geom, lighting);
    case 'dielectric_reflection':
      return dielectric(lobe.weight, lobe.color, lobe.ior ?? 1.5, roughness, geom, lighting);
    case 'dielectric_transmission':
      // Raster direct light sees refraction via screen-space transmission, not
      // this additive stack; approximate the back-lit response as translucent.
      return translucent(lobe.weight, lobe.color, geom, lighting);
    case 'conductor':
      return generalizedSchlick(lobe.weight, lobe.color, white, roughness, geom, lighting);
    case 'generalized_schlick':
      return generalizedSchlick(lobe.weight, lobe.color, lobe.color90 ?? lobe.color, roughness, geom, lighting);
    case 'sheen':
      return sheen(lobe.weight, lobe.color, Math.max(roughness, 1e-3), geom, lighting);
    case 'subsurface':
      return subsurface(lobe.weight, lobe.color, white, geom, lighting);
  }
}

export function evaluateLayeredSurface(
  closure: LayeredClosure,
  geom: ShadingGeometry,
  lighting: ReferenceLighting,
): ReferenceClosure {
  if (closure.mix) {
    const { foreground, background, weight } = closure.mix;
    const fg = evaluateLayeredSurface(foreground, geom, lighting);
    const bg = evaluateLayeredSurface(background, geom, lighting);
    return { color: add(scale(bg.color, 1 - weight), scale(fg.color, weight)),
      weight: clampScalar(closure.opacity, 0, 1) };
  }
  let acc = closureZero();
  for (const lobe of closure.lobes) {
    if (lobe.weight <= 0) continue;
    acc = closureAdd(acc, evalLayeredLobe(lobe, geom, lighting));
  }
  if (closure.coat && closure.coat.weight > 0) {
    const coat = dielectric(closure.coat.weight, closure.coat.color, closure.coat.ior, closure.coat.roughness, geom, lighting);
    acc = layer(coat, acc);
  }
  if (closure.sheen && closure.sheen.weight > 0) {
    const s = sheen(closure.sheen.weight, closure.sheen.color, Math.max(closure.sheen.roughness, 1e-3), geom, lighting);
    acc = layer(s, acc);
  }
  if (closure.fuzz && closure.fuzz.weight > 0) {
    const fuzz = closure.fuzz;
    const n = normalize(geom.normal);
    const v = normalize(geom.view);
    const weight = clampScalar(fuzz.weight, 0, 1);
    const coverage = weight * fuzzDirectionalAlbedo(Math.max(dot(n, v), 0), fuzz.roughness);
    const top = fuzzLobe(fuzz.color, fuzz.roughness);
    let response = scale(mulv(fuzz.color, lighting.environment), coverage);
    for (const light of lighting.lights) {
      const wi = normalize(scale(light.direction, -1));
      const ev = evalWorld(top, n, v, wi);
      response = add(response, scale(mulv(ev.value, light.color), weight * light.intensity * Math.max(dot(n, wi), 0)));
    }
    acc = { color: add(response, scale(acc.color, 1 - coverage)), weight: coverage + acc.weight * (1 - coverage) };
  }
  let color = acc.color;
  if (closure.emission) color = add(color, closure.emission);
  // mx_surface(bsdf, edf, opacity): color = composed radiance, weight = opacity.
  return { color, weight: clampScalar(closure.opacity, 0, 1) };
}

// --- shared-IR direct-light oracle (T059a) -----------------------------------
//
// Faithful CPU oracle of the direct-light term BOTH backends evaluate on the
// device through the shared WGSL closure assembler mx_closure_eval (closure-
// library.ts, T056h): the raster forward fragment (ir-forward.ts) and the path-
// tracer megakernel (compute.ts) build a LayeredClosure and shade it with one
// delta light plus one constant-environment sample. Unlike evaluateLayeredSurface
// above -- an additive raster approximation that predates thin film, anisotropy
// and the coat attenuation model -- this mirror reuses layeredSurfaceBsdf
// (src/render/pathtracing/bsdf.ts), the TS transcription of the same closure
// library, so coat, sheen, fuzz, anisotropy and thin film are applied EXACTLY as
// the device shader applies them. It is therefore the device-comparison oracle
// for every bxdf family, a lama_* assembly and an arbitrary surface nodegraph in
// T059c/d. It stays an independent implementation: it never parses the generated
// WGSL, only the shared closure contract. The formula mirrors the harness term:
//   radiance = sum_lights f(wo,wi) * (color*intensity) * max(dot(N,wiWorld),0)
//            + f(wo,+Z) * environment * PI   (one-sample constant-env estimate)
//            + emission.
export function referenceClosureDirect(
  closure: LayeredClosure,
  geom: ShadingGeometry,
  lighting: ReferenceLighting,
): ReferenceClosure {
  const bsdf = layeredSurfaceBsdf(closure);
  const n = normalize(geom.normal);
  const v = normalize(geom.view);
  let color: Vec3 = [0, 0, 0];
  for (const light of lighting.lights) {
    const toLight = normalize(scale(light.direction, -1));
    const ev = evalWorld(bsdf, n, v, toLight);
    const cosL = Math.max(dot(n, toLight), 0);
    const radiance = scale(light.color, light.intensity);
    color = add(color, scale(mulv(ev.value, radiance), cosL));
  }
  // Constant environment: one sample along the normal (wi = local +Z, so wiWorld
  // = N), scaled by PI -- the single-sample estimate of the cosine-weighted
  // hemisphere integral the forward fragment and harness both use.
  const evEnv = evalWorld(bsdf, n, v, n);
  color = add(color, scale(mulv(evEnv.value, lighting.environment), MX_PI));
  if (closure.emission) color = add(color, closure.emission);
  return { color, weight: clampScalar(closure.opacity, 0, 1) };
}
