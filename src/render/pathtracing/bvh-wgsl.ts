// Shared world-space BVH traversal WGSL. Both the compute path tracer
// (compute.ts) and the hybrid traced-effects pass (src/render/hybrid/trace-pass.ts)
// emit this identical source so rays are intersected byte-for-byte the same way
// against the buffers packed by scene-buffers.ts (PT_NODE_FLOATS / PT_TRIANGLE_FLOATS).
//
// The caller must declare, before including this source:
//   @group(..) var<storage, read> nodes : array<f32>;    // packed BVH nodes
//   @group(..) var<storage, read> tris : array<f32>;      // packed triangles
//   @group(..) var<storage, read> triOrder : array<u32>;
//   const NODE_STRIDE : u32 = 12u;  // PT_NODE_FLOATS
//   const TRI_STRIDE : u32 = 19u;   // PT_TRIANGLE_FLOATS
//   const RAY_EPS : f32 = 1.0e-4;
// Binding indices are the caller's choice; only the symbol names are fixed.

import { IMPLICIT_RECORD_VEC4, MAX_IMPLICIT_INSTANCES } from '../../scene/implicit.ts';
/** Node floats per BVH node (PT_NODE_FLOATS); callers declare `NODE_STRIDE` with this value. */
export const BVH_NODE_STRIDE = 12;
/** Floats per packed triangle (PT_TRIANGLE_FLOATS); callers declare `TRI_STRIDE` with this value. */
export const BVH_TRI_STRIDE = 19;

/** Traversal + Moller-Trumbore triangle test over the packed buffers. `anyHit`
 *  returns at the first intersection (shadow/occlusion rays); otherwise the
 *  closest hit is kept. With `implicit`, triangles tagged as implicit-surface
 *  proxies (IMPLICIT_PROXY_SENTINEL in their first normal slot, instance index in the
 *  next) are not intersected: the triangle traversal flags their instance in a bitmask,
 *  so only instances whose BVH leaves the ray reaches are candidates. `traverse_min` then
 *  sphere-traces them through `mx_implicit_hit` (declared by the caller) up to the
 *  triangle hit, once the traversal stack is dead, and reports the surface point, its
 *  world normal and object-space position/gradient in the Hit. Boxes holding the ray
 *  origin, whose exit face may lie beyond the closest triangle, and following boxes,
 *  which slide away from their proxy, are added from the instance records. */
export function bvhTraversalWgsl(ranges = false, implicit = false): string {
  return /* wgsl */ `
struct Hit { t : f32, tri : u32, u : f32, v : f32, hitAny : bool${implicit
    ? ', implicitNormal : vec3f, implicitPosition : vec3f, implicitObjectNormal : vec3f' : ''} };
${implicit ? `
const MX_IMPLICIT_WORDS : u32 = ${Math.ceil(MAX_IMPLICIT_INSTANCES / 32)}u;
fn mx_implicit_proxy(tri : u32) -> bool {
  return tris[tri * TRI_STRIDE + 9u] < -1.0e29;
}
` : ''}
fn tri_vertex(tri : u32, slot : u32) -> vec3<f32> {
  let b = tri * TRI_STRIDE + slot * 3u;
  return vec3<f32>(tris[b], tris[b + 1u], tris[b + 2u]);
}

fn tri_normal(tri : u32, slot : u32) -> vec3<f32> {
  let b = tri * TRI_STRIDE + 9u + slot * 3u;
  return vec3<f32>(tris[b], tris[b + 1u], tris[b + 2u]);
}

fn tri_material(tri : u32) -> u32 {
  return u32(tris[tri * TRI_STRIDE + 18u]);
}

fn intersect_tri(tri : u32, ro : vec3<f32>, rd : vec3<f32>, tMax : f32) -> vec4<f32> {
  return intersect_tri_min(tri,ro,rd,tMax,RAY_EPS);
}
fn intersect_tri_min(tri : u32, ro : vec3<f32>, rd : vec3<f32>, tMax : f32, tMin: f32) -> vec4<f32> {
  let v0 = tri_vertex(tri, 0u);
  let v1 = tri_vertex(tri, 1u);
  let v2 = tri_vertex(tri, 2u);
  let e1 = v1 - v0;
  let e2 = v2 - v0;
  let p = cross(rd, e2);
  let det = dot(e1, p);
  if (abs(det) < 1.0e-9) { return vec4<f32>(-1.0, 0.0, 0.0, 0.0); }
  let inv = 1.0 / det;
  let tvec = ro - v0;
  let u = dot(tvec, p) * inv;
  if (u < 0.0 || u > 1.0) { return vec4<f32>(-1.0, 0.0, 0.0, 0.0); }
  let q = cross(tvec, e1);
  let vv = dot(rd, q) * inv;
  if (vv < 0.0 || u + vv > 1.0) { return vec4<f32>(-1.0, 0.0, 0.0, 0.0); }
  let t = dot(e2, q) * inv;
  if (t <= tMin || t >= tMax) { return vec4<f32>(-1.0, 0.0, 0.0, 0.0); }
  return vec4<f32>(t, u, vv, 1.0);
}

fn aabb_hit(node : u32, ro : vec3<f32>, invDir : vec3<f32>, tMax : f32) -> f32 {
  return aabb_hit_min(node,ro,invDir,tMax,RAY_EPS);
}
fn aabb_hit_min(node : u32, ro : vec3<f32>, invDir : vec3<f32>, tMax : f32, tMin: f32) -> f32 {
  let b = node * NODE_STRIDE;
  var tmin = tMin;
  var tmax = tMax;
  for (var a = 0u; a < 3u; a = a + 1u) {
    let lo = (nodes[b + a] - ro[a]) * invDir[a];
    let hi = (nodes[b + 4u + a] - ro[a]) * invDir[a];
    tmin = max(tmin, min(lo, hi));
    tmax = min(tmax, max(lo, hi));
    if (tmax < tmin) { return -1.0; }
  }
  return tmin;
}

fn traverse(ro : vec3<f32>, rd : vec3<f32>, tMax : f32, anyHit : bool) -> Hit {
  return traverse_min(ro,rd,tMax,anyHit,RAY_EPS);
}
${bvhTraverseFunction(false, implicit)}
${ranges ? bvhTraverseFunction(true) : ''}${implicit ? `
fn traverse_min(ro : vec3<f32>, rd : vec3<f32>, tMax : f32, anyHit : bool, tMin: f32) -> Hit {
  var candidates : array<u32, MX_IMPLICIT_WORDS>;
  var result = traverse_tris_min(ro, rd, tMax, anyHit, tMin, &candidates);
  if (anyHit && result.hitAny) { return result; }
  let count = u32(U.implicitHeader.y);
  // One field call site: every candidate is marched by the same loop, clipped to the closest hit so far.
  for (var word = 0u; word < MX_IMPLICIT_WORDS; word++) {
    var bits = candidates[word];
    // The BVH only reaches proxy faces the ray crosses before the closest triangle: add the
    // boxes that hold the origin (world bounds, record vec4 3/4) and the following ones (w flag).
    for (var proxy = word * 32u; proxy < min(count, word * 32u + 32u); proxy++) {
      let lo = U.implicit[proxy * ${IMPLICIT_RECORD_VEC4}u + 3u];
      let hi = U.implicit[proxy * ${IMPLICIT_RECORD_VEC4}u + 4u];
      if (lo.w > 0.5 || (all(ro >= lo.xyz) && all(ro <= hi.xyz))) { bits |= 1u << (proxy & 31u); }
    }
    loop {
      if (bits == 0u) { break; }
      let proxy = word * 32u + firstTrailingBit(bits);
      bits &= bits - 1u;
      let ih = mx_implicit_hit(proxy, ro, rd, tMin, result.t, anyHit);
      if (ih.t > 0.0) {
        result.hitAny = true;
        result.t = ih.t;
        result.tri = ih.tri;
        if (anyHit) { return result; }
        result.u = 0.0;
        result.v = 0.0;
        result.implicitNormal = ih.normal;
        result.implicitPosition = ih.position;
        result.implicitObjectNormal = ih.objectNormal;
      }
    }
  }
  return result;
}` : ''}
`;
}

function bvhTraverseFunction(range: boolean, implicit = false): string {
  return /* wgsl */ `
fn ${range ? 'traverse_range' : implicit ? 'traverse_tris_min' : 'traverse_min'}(ro : vec3<f32>, rd : vec3<f32>, tMax : f32, anyHit : bool, tMin: f32${range ? ', firstTri: u32, endTri: u32' : ''}${implicit ? ', candidates : ptr<function, array<u32, MX_IMPLICIT_WORDS>>' : ''}) -> Hit {
  var result : Hit;
  result.t = tMax;
  result.hitAny = false;
  let invDir = vec3<f32>(1.0 / select(rd.x, 1.0e-20, rd.x == 0.0),
                         1.0 / select(rd.y, 1.0e-20, rd.y == 0.0),
                         1.0 / select(rd.z, 1.0e-20, rd.z == 0.0));
  var stack : array<u32, 64>;
  var sp = 0;
  var node = 0u;
  var closest = tMax;
  if (arrayLength(&nodes) < NODE_STRIDE || aabb_hit_min(node, ro, invDir, closest,tMin) < 0.0) { return result; }
  loop {
    let b = node * NODE_STRIDE;
    let count = u32(nodes[b + 9u]);
    if (count > 0u) {
      let start = u32(nodes[b + 8u]);
      for (var i = 0u; i < count; i = i + 1u) {
        let tri = triOrder[start + i];
${range ? '        if (tri < firstTri || tri >= endTri) { continue; }' : ''}${implicit ? `
        if (mx_implicit_proxy(tri)) {
          let proxy = u32(tris[tri * TRI_STRIDE + 10u]);
          (*candidates)[proxy >> 5u] |= 1u << (proxy & 31u);
          continue;
        }` : ''}
        let h = intersect_tri_min(tri, ro, rd, closest,tMin);
        if (h.w > 0.5) {
          if (anyHit) {
            result.hitAny = true;
            result.t = h.x;
            result.tri = tri;
            return result;
          }
          closest = h.x;
          result.t = h.x;
          result.tri = tri;
          result.u = h.y;
          result.v = h.z;
          result.hitAny = true;
        }
      }
    } else {
      let left = u32(nodes[b + 3u]);
      let right = u32(nodes[b + 7u]);
      let leftT = aabb_hit_min(left, ro, invDir, closest,tMin);
      let rightT = aabb_hit_min(right, ro, invDir, closest,tMin);
      if (leftT >= 0.0 || rightT >= 0.0) {
        if (leftT >= 0.0 && rightT >= 0.0) {
          let leftFirst = leftT <= rightT;
          stack[sp] = select(left, right, leftFirst);
          sp = sp + 1;
          node = select(right, left, leftFirst);
        } else {
          node = select(right, left, leftT >= 0.0);
        }
        continue;
      }
    }
    var found = false;
    loop {
      if (sp <= 0) { break; }
      sp = sp - 1;
      node = stack[sp];
      if (aabb_hit_min(node, ro, invDir, closest,tMin) >= 0.0) { found = true; break; }
    }
    if (!found) { break; }
  }
  return result;
}
`;
}

export const BVH_TRAVERSAL_WGSL = bvhTraversalWgsl();
