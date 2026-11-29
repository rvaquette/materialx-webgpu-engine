import { transformPoint, type Mat4, type Vec3 } from '../../scene/transforms.ts';
import type { SceneResources } from '../scene-resources.ts';
import type { SceneDraw } from './scene-frame.ts';

export const SHADOW_SIZE = 2048;

/** Fit an orthographic light volume to visible, opaque instance bounds. */
export function shadowMatrix(resources: SceneResources, draws: readonly SceneDraw[], hidden: ReadonlySet<string>, direction: Vec3): Float32Array {
  const length = Math.hypot(...direction);
  if (!Number.isFinite(length) || length < 1e-10) throw new Error('Invalid raster shadow light direction.');
  const z = direction.map(v => v / length) as [number, number, number];
  const up: Vec3 = Math.abs(z[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const x: Vec3 = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
  const xl = Math.hypot(...x);
  const right: Vec3 = [x[0] / xl, x[1] / xl, x[2] / xl];
  const y: Vec3 = [z[1] * right[2] - z[2] * right[1], z[2] * right[0] - z[0] * right[2], z[0] * right[1] - z[1] * right[0]];
  const axes = [right, y, z];
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const draw of draws) {
    if (draw.pass !== 'opaque' || hidden.has(draw.instanceId)) continue;
    const bounds = resources.geometries.get(draw.prototypeId)?.bounds;
    if (!bounds) continue;
    for (let i = 0; i < 8; i++) {
      const p = transformPoint(draw.model, [
        i & 1 ? bounds.max[0] : bounds.min[0], i & 2 ? bounds.max[1] : bounds.min[1], i & 4 ? bounds.max[2] : bounds.min[2],
      ]);
      axes.forEach((a, k) => {
        const v = a[0] * p[0] + a[1] * p[1] + a[2] * p[2];
        min[k] = Math.min(min[k]!, v); max[k] = Math.max(max[k]!, v);
      });
    }
  }
  if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) {
    if (min[0] === Infinity) return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    throw new Error('Invalid raster shadow scene bounds.');
  }
  const span = max.map((v, i) => Math.max(v - min[i]!, 1e-3) * 1.02);
  const mid = max.map((v, i) => (v + min[i]!) * 0.5);
  const sx = 2 / span[0]!, sy = 2 / span[1]!, sz = 1 / span[2]!;
  const matrix: Mat4 = [
    right[0] * sx, y[0] * sy, z[0] * sz, 0,
    right[1] * sx, y[1] * sy, z[1] * sz, 0,
    right[2] * sx, y[2] * sy, z[2] * sz, 0,
    -mid[0]! * sx, -mid[1]! * sy, 0.5 - mid[2]! * sz, 1,
  ];
  return new Float32Array(matrix);
}

export const SHADOW_DEPTH_WGSL = `
struct Frame { model: mat4x4f };
struct Shadow { viewProj: mat4x4f, lightIndex: vec4f };
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> shadow: Shadow;
@vertex fn vs(@location(0) position: vec3f) -> @builtin(position) vec4f {
  return shadow.viewProj * frame.model * vec4f(position, 1.0);
}`;

export const SHADOW_SAMPLE_WGSL = `
struct MxShadow { viewProj: mat4x4f, lightIndex: vec4f };
@group(3) @binding(8) var<uniform> shadow: MxShadow;
@group(3) @binding(9) var shadowDepth: texture_depth_2d;
fn mx_shadow_visibility(position: vec3f) -> f32 {
  let clip = shadow.viewProj * vec4f(position, 1.0);
  let uv = vec2f(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
  if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0)) || clip.z < 0.0 || clip.z > 1.0) { return 1.0; }
  let size = vec2i(textureDimensions(shadowDepth));
  let pixel = vec2i(uv * vec2f(size));
  var visible = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let p = clamp(pixel + vec2i(x, y), vec2i(0), size - vec2i(1));
      visible += select(0.0, 1.0, clip.z - 0.0007 <= textureLoad(shadowDepth, p, 0));
    }
  }
  return visible / 9.0;
}`;
