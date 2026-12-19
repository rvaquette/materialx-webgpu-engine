// Script objects added over a scene loaded by `scene()` (script-api `overlayStage`).
import type { SceneAsset, ScenePrim } from './types.ts';
import { computeWorldTransforms, IDENTITY4, inverse4 } from './transforms.ts';

const OVERLAY_SHARED = new Set(['/', '/World', '/World/Looks']);
const OVERLAY_COMPENSATION_OP = 'xformOp:transform:sceneOverlay';

/**
 * Adds a script's stage (`/World/<object>`, materials under `/World/Looks`) over a loaded scene.
 * `/`, `/World` and `/World/Looks` join the scene's own; a material whose prim already exists is
 * renamed; any other existing prim is an error. When the scene transforms `/World`, the overlay's
 * objects receive its inverse so that their placement stays in world space.
 */
export function mergeSceneOverlay(scene: SceneAsset, overlay: SceneAsset): SceneAsset {
  const isDome = (prim: ScenePrim): boolean => prim.typeName === 'DomeLight';
  if ([...overlay.prims.values()].some(isDome) && [...scene.prims.values()].some(isDome)) {
    throw new Error('La scène chargée a déjà un DomeLight : le script ne peut pas en ajouter un second.');
  }
  const renamed = new Map<string, string>();
  for (const path of overlay.prims.keys()) {
    if (!path.startsWith('/World/Looks/') || path.indexOf('/', '/World/Looks/'.length) >= 0 || !scene.prims.has(path)) continue;
    let candidate = '';
    for (let i = 2; !candidate || scene.prims.has(candidate) || overlay.prims.has(candidate); i++) candidate = `${path}_${i}`;
    renamed.set(path, candidate);
  }
  const rename = (path: string): string => {
    for (const [from, to] of renamed) if (path === from || path.startsWith(`${from}/`)) return to + path.slice(from.length);
    return path;
  };
  const world = scene.prims.has('/World') ? computeWorldTransforms(scene).get('/World') : undefined;
  const compensation = world && world.some((value, i) => Math.abs(value - IDENTITY4[i]!) > 1e-12) ? inverse4(world) : undefined;
  const overlayWorld = overlay.prims.get('/World');
  const prims = new Map(scene.prims);
  for (const [path, prim] of overlay.prims) {
    const target = rename(path);
    const moved: ScenePrim = {
      ...prim, path: target, name: target.slice(target.lastIndexOf('/') + 1), children: prim.children.map(rename),
      relationships: new Map([...prim.relationships].map(([name, relationship]) =>
        [name, { ...relationship, targets: relationship.targets.map(rename) }])),
      ...(prim.materialBinding ? { materialBinding: { ...prim.materialBinding, target: rename(prim.materialBinding.target) } } : {}),
      ...(compensation && overlayWorld?.children.includes(path) && path !== '/World/Looks' ? { xformOps: [
        { op: OVERLAY_COMPENSATION_OP, typeName: 'matrix4d', value: compensation, invert: false }, ...prim.xformOps,
      ] } : {}),
    };
    const existing = prims.get(target);
    if (!existing) prims.set(target, moved);
    else if (OVERLAY_SHARED.has(target)) prims.set(target, { ...existing, children: [...new Set([...existing.children, ...moved.children])] });
    else throw new Error(`Le nœud ${target} existe déjà dans la scène chargée : renommer l'objet du script.`);
  }
  return {
    ...scene, prims, roots: [...new Set([...scene.roots, ...overlay.roots])],
    materials: [...scene.materials, ...overlay.materials.map(material => ({ ...material, primPath: rename(material.primPath) }))],
  };
}
