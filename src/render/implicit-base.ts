// Cuts the base meshes of anchored implicit fields (ImplicitSurfaceSettings.base) once a scene's
// resources are built: the base triangles lying entirely inside the field's bounds leave the mesh
// and are packed, in the field's object space, into the settings' `surfaceData` (scene/implicit-base.ts).

import { buildBvh, type Bvh } from '../geometry/bvh.ts';
import { packBaseSurface, type BaseTriangle } from '../scene/implicit-base.ts';
import type { ImplicitSurfaceSettings } from '../scene/implicit.ts';
import { inverse4, multiply4, transformPoint } from '../scene/transforms.ts';
import type { GeometryResource, SceneResources } from './scene-resources.ts';

function cutGeometry(geometry: GeometryResource, removed: Uint8Array): GeometryResource {
  const kept: number[] = [];
  const ordinal = new Int32Array(geometry.triangleCount).fill(-1);
  for (let tri = 0; tri < geometry.triangleCount; tri++) {
    if (removed[tri]) continue;
    ordinal[tri] = kept.length / 3;
    kept.push(geometry.indices[tri * 3]!, geometry.indices[tri * 3 + 1]!, geometry.indices[tri * 3 + 2]!);
  }
  const indices = Uint32Array.from(kept);
  const positions = geometry.streams.find(stream => stream.name === 'position')!.data;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const index of indices) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis]!, positions[index * 3 + axis]!);
      max[axis] = Math.max(max[axis]!, positions[index * 3 + axis]!);
    }
  }
  let blas: Bvh | undefined;
  return {
    prototypeId: geometry.prototypeId, primPath: geometry.primPath, streams: geometry.streams, indices,
    vertexCount: geometry.vertexCount, triangleCount: indices.length / 3,
    bounds: indices.length ? { min, max } : { min: [0, 0, 0], max: [0, 0, 0] },
    get blas() { return blas ??= buildBvh(positions, indices); },
    subsets: geometry.subsets.map(subset => ({ ...subset,
      triangles: Uint32Array.from([...subset.triangles].flatMap(tri => (ordinal[tri]! >= 0 ? [ordinal[tri]!] : []))) })),
    subdivision: geometry.subdivision, displacement: geometry.displacement,
    ...(geometry.sourcePoints ? { sourcePoints: geometry.sourcePoints } : {}),
  };
}

/** Resources whose anchored fields carry their packed base surface, with the base meshes cut. */
export function cutImplicitBases(resources: SceneResources): SceneResources {
  const anchored = [...resources.implicits ?? []].filter(([, settings]) => settings.base !== undefined);
  if (!anchored.length) return resources;
  const geometries = new Map(resources.geometries);
  const implicits = new Map<string, ImplicitSurfaceSettings>(resources.implicits!);
  for (const [path, settings] of anchored) {
    const field = resources.instances.filter(instance => instance.prototypeId === path);
    if (field.length !== 1) throw new Error(`Implicit surface ${path}: a field anchored to a base must have a single instance.`);
    const bases = resources.instances.filter(instance => instance.primPath === settings.base && instance.hasGeometry);
    if (bases.length !== 1) throw new Error(`Implicit surface ${path}: base ${settings.base} must be one mesh object of the scene.`);
    const base = bases[0]!;
    if (resources.instances.some(instance => instance !== base && instance.prototypeId === base.prototypeId)) {
      throw new Error(`Implicit surface ${path}: base ${settings.base} shares its geometry with other instances.`);
    }
    const geometry = geometries.get(base.prototypeId);
    if (!geometry) throw new Error(`Implicit surface ${path}: base ${settings.base} has no geometry.`);
    const toField = multiply4(inverse4(field[0]!.transform), base.transform);
    const inverse = inverse4(toField);
    const positions = geometry.streams.find(stream => stream.name === 'position')!.data;
    const normals = geometry.streams.find(stream => stream.name === 'normal')?.data;
    const uvs = geometry.streams.find(stream => stream.name === 'uv')?.data;
    const { min, max } = settings.bounds;
    const point = new Map<number, [number, number, number]>();
    const fieldPoint = (vertex: number): [number, number, number] => {
      let value = point.get(vertex);
      if (!value) point.set(vertex, value = transformPoint(toField, [positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!]));
      return value;
    };
    // Normals follow the inverse transpose of the base-to-field transform.
    const fieldNormal = (vertex: number): number[] => {
      if (!normals) return [0, 0, 0];
      const n = [normals[vertex * 3]!, normals[vertex * 3 + 1]!, normals[vertex * 3 + 2]!];
      const out = [0, 1, 2].map(row => inverse[row * 4]! * n[0]! + inverse[row * 4 + 1]! * n[1]! + inverse[row * 4 + 2]! * n[2]!);
      const length = Math.hypot(...out) || 1;
      return out.map(value => value / length);
    };
    const removed = new Uint8Array(geometry.triangleCount);
    const triangle = (tri: number): BaseTriangle => {
      const corners = [0, 1, 2].map(corner => geometry.indices[tri * 3 + corner]!);
      return {
        positions: corners.flatMap(fieldPoint), normals: corners.flatMap(fieldNormal),
        uvs: corners.flatMap(vertex => (uvs ? [uvs[vertex * 2]!, uvs[vertex * 2 + 1]!] : [0, 0])),
      };
    };
    for (let tri = 0; tri < geometry.triangleCount; tri++) {
      const points = [0, 1, 2].map(corner => fieldPoint(geometry.indices[tri * 3 + corner]!));
      if (points.every(p => p.every((value, axis) => value >= min[axis]! && value <= max[axis]!))) removed[tri] = 1;
    }
    const triangles: BaseTriangle[] = [];
    for (let tri = 0; tri < geometry.triangleCount; tri++) if (removed[tri]) triangles.push(triangle(tri));
    if (!triangles.length) throw new Error(`Implicit surface ${path}: no triangle of ${settings.base} lies entirely inside its bounds.`);
    // The ring of kept triangles around the cut also joins the field, so the field's open border
    // (pulled back by the margin) lies under mesh triangles: no crack, no grazing hit on an edge.
    const key = (vertex: number): string => fieldPoint(vertex).map(value => Math.round(value * 1e7)).join(',');
    const cutVertices = new Set<string>();
    for (let tri = 0; tri < geometry.triangleCount; tri++) {
      if (removed[tri]) for (let corner = 0; corner < 3; corner++) cutVertices.add(key(geometry.indices[tri * 3 + corner]!));
    }
    const edges: number[] = [];
    for (let tri = 0; tri < geometry.triangleCount; tri++) {
      if (removed[tri] || ![0, 1, 2].some(corner => cutVertices.has(key(geometry.indices[tri * 3 + corner]!)))) continue;
      const ring = triangle(tri);
      triangles.push(ring);
      const p = ring.positions;
      edges.push(Math.min(...[[0, 3], [3, 6], [6, 0]].map(([i, j]) => Math.hypot(p[i!]! - p[j!]!, p[i! + 1]! - p[j! + 1]!, p[i! + 2]! - p[j! + 2]!))));
    }
    edges.sort((a, b) => a - b);
    const margin = edges.length ? 0.5 * edges[edges.length >> 1]! : 0;
    geometries.set(base.prototypeId, cutGeometry(geometry, removed));
    implicits.set(path, { ...settings, surfaceData: packBaseSurface(triangles, margin) });
  }
  return { ...resources, geometries, implicits };
}
