import { Box3, Matrix4, Ray, Vector3 } from 'three';
import { refitBvh, type Bvh } from '../geometry/bvh.ts';
import type { SceneResources } from './scene-resources.ts';

/** World-space ray through image coordinates (0 to 1 from the top-left corner): from the near plane, unit direction. */
export function viewRay(viewProj: readonly number[], x: number, y: number): { origin: number[]; direction: number[] } {
  const inverse = new Matrix4().fromArray(viewProj).invert();
  const near = new Vector3(x * 2 - 1, 1 - y * 2, 0).applyMatrix4(inverse);
  const far = new Vector3(x * 2 - 1, 1 - y * 2, 1).applyMatrix4(inverse);
  return { origin: near.toArray(), direction: far.sub(near).normalize().toArray() };
}

/** Reuses mesh BVHs, refitting a private copy only when animated positions change. */
export function createScenePicker(resources: Pick<SceneResources, 'geometries' | 'instances'>) {
  const meshes = new Map([...resources.geometries].map(([id, geometry]) => [
    id, { positions: geometry.streams.find(stream => stream.name === 'position')?.data, bvh: undefined as Bvh | undefined },
  ]));
  return (viewProj: readonly number[], x: number, y: number, hidden: ReadonlySet<string>): string | undefined => {
    const inverse = new Matrix4().fromArray(viewProj).invert();
    const near = new Vector3(x * 2 - 1, 1 - y * 2, 0).applyMatrix4(inverse);
    const far = new Vector3(x * 2 - 1, 1 - y * 2, 1).applyMatrix4(inverse);
    const ray = new Ray(near, far.clone().sub(near).normalize());
    const box = new Box3();
    const point = new Vector3();
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    let distance = near.distanceToSquared(far);
    let selected: string | undefined;
    for (const instance of resources.instances) {
      if (hidden.has(instance.id) || !instance.hasGeometry) continue;
      const geometry = resources.geometries.get(instance.prototypeId);
      const cached = meshes.get(instance.prototypeId);
      const positions = geometry?.streams.find(stream => stream.name === 'position')?.data;
      if (!geometry || !cached || !positions) continue;
      const model = new Matrix4().fromArray(instance.transform);
      if (model.determinant() === 0) continue;
      const local = ray.clone().applyMatrix4(model.clone().invert());
      box.min.fromArray(geometry.bounds.min);
      box.max.fromArray(geometry.bounds.max);
      if (!local.intersectsBox(box)) continue;
      if (cached.positions !== positions) {
        const bvh: Bvh = {
          ...geometry.blas,
          nodes: geometry.blas.nodes.map(node => ({ ...node, min: [...node.min], max: [...node.max] })),
        };
        refitBvh(bvh, positions, geometry.indices);
        cached.positions = positions;
        cached.bvh = bvh;
      }
      cached.bvh ??= geometry.blas;
      const stack = cached.bvh.nodes.length ? [0] : [];
      while (stack.length) {
        const node = cached.bvh.nodes[stack.pop()!]!;
        box.min.fromArray(node.min);
        box.max.fromArray(node.max);
        if (!local.intersectsBox(box)) continue;
        if (!node.count) {
          stack.push(node.left, node.right);
          continue;
        }
        for (let i = node.start; i < node.start + node.count; i++) {
          const triangle = cached.bvh.triangleOrder[i]! * 3;
          a.fromArray(positions, geometry.indices[triangle]! * 3);
          b.fromArray(positions, geometry.indices[triangle + 1]! * 3);
          c.fromArray(positions, geometry.indices[triangle + 2]! * 3);
          if (!local.intersectTriangle(a, b, c, false, point)) continue;
          const hitDistance = near.distanceToSquared(point.applyMatrix4(model));
          if (hitDistance < distance) {
            distance = hitDistance;
            selected = instance.primPath;
          }
        }
      }
    }
    return selected;
  };
}
