import { describe, expect, it } from 'vitest';
import { implicitLibraryWgsl, MAX_IMPLICIT_INSTANCES, prefixImplicitCode, validateImplicitCode } from '../../src/scene/implicit.ts';
import { bvhTraversalWgsl } from '../../src/render/pathtracing/bvh-wgsl.ts';
import { packPathTraceImplicits, type PathTraceImplicits, type PathTraceTransformRange } from '../../src/render/pathtracing/scene-buffers.ts';
import { multiply4, rotationAxis4, scaling4, translation4 } from '../../src/scene/transforms.ts';

describe('GPU implicit surfaces', () => {
  it('isolates top-level field declarations without renaming members or locals', () => {
    const code = `struct S { r: f32, shade: f32 };
fn r(p: vec3f) -> f32 { return length(p); } // fn sdf(
fn sdf(p: vec3f, time: f32) -> f32 { let s = S(r(p), 1.0); return s.r - time + s.shade; }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f { return n; }`;
    const prefixed = prefixImplicitCode(code, 'mxi0_');
    expect(prefixed).toContain('struct mxi0_S { r: f32, shade: f32 }');
    expect(prefixed).toContain('fn mxi0_r(p: vec3f)');
    expect(prefixed).toContain('fn mxi0_shade(p: vec3f');
    expect(prefixed).toContain('mxi0_S(mxi0_r(p), 1.0)');
    expect(prefixed).toContain('s.r - time + s.shade');
    expect(validateImplicitCode(code)).toMatchObject({ hasAttributes: false, hasShade: true, hasSky: false });
    const field = 'fn sdf(p: vec3f, time: f32) -> f32 { return length(p) - 1.0; }';
    const shaded = `${code}
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return rd; }`;
    expect(validateImplicitCode(shaded)).toMatchObject({ hasShade: true, hasSky: true });
    expect(() => validateImplicitCode(`${field}\nfn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return rd; }`)).toThrow(/requires a shade/);
    expect(() => validateImplicitCode(`${field}\nfn shade(p: vec3f) -> vec3f { return p; }`)).toThrow(/shade must be declared/);
    expect(implicitLibraryWgsl([{ code: shaded, hasAttributes: false, hasShade: true, hasSky: true }]))
      .toContain('case 0u: { return mxi0_shade(p, n, rd, t, time, uv); }');
    const library = implicitLibraryWgsl([{ code, hasAttributes: false }, { code, hasAttributes: false }]);
    expect(library).toContain('case 1u: { return mxi1_sdf(p, time); }');
  });

  it('packs world-to-object rows that map a world point back to the object', () => {
    const model = multiply4(translation4(1, 2, 3), multiply4(rotationAxis4(1, 90), scaling4(2, 2, 2)));
    const range = { firstTriangle: 0, triangleCount: 12, materialIndex: 0, instanceId: 'a', model } as PathTraceTransformRange;
    const implicit: PathTraceImplicits = {
      programs: [], time: 1.5,
      instances: [{ program: 0, range, settings: {
        code: '', bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, maxSteps: 64, precision: 0.001, stepScale: 0.5, normalEpsilon: 0.002,
      } }],
    };
    const out = new Float32Array(4 + 9 * 4);
    packPathTraceImplicits(implicit, out, 0);
    expect([...out.slice(0, 2)]).toEqual([1.5, 1]);
    const local = [0.25, -0.5, 0.75];
    const world = [0, 1, 2].map(row => model[row]! * local[0]! + model[4 + row]! * local[1]! + model[8 + row]! * local[2]! + model[12 + row]!);
    const back = [0, 1, 2].map(row => out[4 + row * 4]! * world[0]! + out[5 + row * 4]! * world[1]! + out[6 + row * 4]! * world[2]! + out[7 + row * 4]!);
    back.forEach((value, axis) => expect(value).toBeCloseTo(local[axis]!, 5));
    expect([...out.slice(4 + 24, 4 + 36)].map(value => Number(value.toFixed(4))))
      .toEqual([-1, -1, -1, 64, 1, 1, 1, 0.001, 0.5, 0.002, 0, 0]);
    // Padded world box of the rotated, scaled and moved bounds; no follow flag.
    const box = [...out.slice(16, 24)];
    [-1, 0, 1].forEach((value, axis) => expect(box[axis]).toBeCloseTo(value - 4e-4, 5));
    [3, 4, 5].forEach((value, axis) => expect(box[4 + axis]).toBeCloseTo(value + 4e-4, 5));
    expect(box[3]).toBe(0);
  });

  it('lets the BVH pick implicit candidates and marches them from a single call site', () => {
    const wgsl = bvhTraversalWgsl(false, true);
    expect(wgsl).toMatch(/if \(mx_implicit_proxy\(tri\)\) \{\s+let proxy = u32\(tris\[tri \* TRI_STRIDE \+ 10u\]\);\s+\(\*candidates\)/);
    expect(wgsl.match(/mx_implicit_hit\(/g)).toHaveLength(1);
    expect(wgsl).toContain(`array<u32, MX_IMPLICIT_WORDS>`);
    expect(wgsl).toContain(`const MX_IMPLICIT_WORDS : u32 = ${MAX_IMPLICIT_INSTANCES / 32}u;`);
  });

  it('slides a following box under the camera while the field keeps its object space', () => {
    const model = translation4(10, 0, 0);
    const range = { firstTriangle: 0, triangleCount: 12, materialIndex: 0, instanceId: 'a', model } as PathTraceTransformRange;
    const settings = { code: '', bounds: { min: [-1, -1, -1], max: [1, 1, 1] } as const, maxSteps: 64, precision: 0.001, stepScale: 1, normalEpsilon: 0.002 };
    const implicit: PathTraceImplicits = { programs: [], time: 0, instances: [{ program: 0, range, settings: { ...settings, follow: true } }] };
    const out = new Float32Array(4 + 9 * 4);
    packPathTraceImplicits(implicit, out, 0, [15, 3, -4]);
    expect([...out.slice(4, 8)]).toEqual([1, 0, 0, -10]);
    expect([...out.slice(28, 35)]).toEqual([4, -1, -5, 64, 6, 1, -3]);
    expect(out[19]).toBe(1);
    implicit.instances[0]!.settings = settings;
    packPathTraceImplicits(implicit, out, 0, [15, 3, -4]);
    expect([...out.slice(28, 35)]).toEqual([-1, -1, -1, 64, 1, 1, 1]);
  });
});