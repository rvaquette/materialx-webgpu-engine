import type { RawMesh } from '../geometry/prepare.ts';
import { SCRIPT_PRIMITIVES, writeStageUsda, type StageObject } from '../materialx/script-scene.ts';
import type { SceneAsset, ScenePrim } from './types.ts';
import { computeWorldTransforms, IDENTITY4, inverse4, multiply4 } from './transforms.ts';

export type SceneStructureEdit =
  | { kind: 'add'; type: string; name: string; mesh?: RawMesh; properties?: Partial<Pick<StageObject, 'parameters' | 'color' | 'translate' | 'rotate' | 'texture'>> }
  | { kind: 'remove'; path: string }
  | { kind: 'light'; path: string; input: string; value: number | string | readonly number[] };

export const LIGHT_ATTRIBUTES: Readonly<Record<string, string>> = {
  radius: 'inputs:radius', width: 'inputs:width', height: 'inputs:height', length: 'inputs:length',
  angle: 'inputs:angle', decayRate: 'inputs:decayRate',
  innerAngle: 'inputs:shaping:cone:innerAngle', outerAngle: 'inputs:shaping:cone:outerAngle',
  textureFile: 'inputs:texture:file',
  intensity: 'inputs:intensity', exposure: 'inputs:exposure', color: 'inputs:color',
};

export function sceneAdditionUsda(edit: Extract<SceneStructureEdit, { kind: 'add' }>): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(edit.name)) throw new Error('Le nom doit être un identifiant (lettres, chiffres, underscore).');
  if (!edit.mesh && !SCRIPT_PRIMITIVES[edit.type]) throw new Error(`Type d'objet inconnu : ${edit.type}.`);
  const object: StageObject = {
    name: edit.name, className: edit.type, parameters: {},
    translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], visible: true,
    ...edit.properties,
    ...(edit.mesh ? { mesh: edit.mesh } : {}),
  };
  return writeStageUsda([object], []);
}

export function mergeSceneAddition(scene: SceneAsset, addition: SceneAsset): SceneAsset {
  const prims = new Map(scene.prims);
  for (const [path, prim] of addition.prims) {
    const existing = prims.get(path);
    if (existing && path !== '/' && path !== '/World') throw new Error(`Un nœud existe déjà : ${path}.`);
    if (existing) prims.set(path, { ...existing, children: [...new Set([...existing.children, ...prim.children])] });
    else prims.set(path, prim);
  }
  return { ...scene, prims, roots: [...new Set([...scene.roots, ...addition.roots])],
    materials: [...scene.materials, ...addition.materials] };
}

export function removeScenePrim(scene: SceneAsset, path: string): SceneAsset {
  const target = scene.prims.get(path);
  if (!target || path === '/' || path === '/World') throw new Error(`Nœud non supprimable : ${path}.`);
  const removed = (candidate: string): boolean => candidate === path || candidate.startsWith(`${path}/`);
  for (const prim of scene.prims.values()) {
    if (removed(prim.path)) continue;
    if (prim.references.some(reference => !reference.assetPath && reference.primPath && removed(reference.primPath))
      || [...prim.relationships.values()].some(relationship => relationship.targets.some(removed))) {
      throw new Error(`Le nœud ${prim.path} dépend de ${path} ; retirer cette dépendance d'abord.`);
    }
  }
  const prims = new Map<string, ScenePrim>();
  for (const [key, prim] of scene.prims) {
    if (!removed(key)) prims.set(key, { ...prim, children: prim.children.filter(child => !removed(child)) });
  }
  return { ...scene, prims, roots: scene.roots.filter(root => !removed(root)),
    materials: scene.materials.filter(material => !removed(material.primPath)) };
}

export function changeSceneLight(scene: SceneAsset, edit: Extract<SceneStructureEdit, { kind: 'light' }>): SceneAsset {
  const prim = scene.prims.get(edit.path);
  const attribute = LIGHT_ATTRIBUTES[edit.input];
  if (!prim?.typeName?.endsWith('Light')) throw new Error('Entrée de lumière inconnue.');
  if (edit.input === 'transform') {
    if (!Array.isArray(edit.value) || edit.value.length !== 16 || !edit.value.every(Number.isFinite)) throw new Error('La transformation attend 16 nombres finis.');
    const parent = edit.path.slice(0, edit.path.lastIndexOf('/')) || '/';
    const matrix = multiply4(inverse4(computeWorldTransforms(scene).get(parent) ?? IDENTITY4), edit.value);
    const attributes = new Map(prim.attributes).set('xformOp:transform', { name: 'xformOp:transform', typeName: 'matrix4d', value: matrix })
      .set('xformOpOrder', { name: 'xformOpOrder', typeName: 'token[]', value: ['xformOp:transform'] });
    return { ...scene, prims: new Map(scene.prims).set(edit.path, { ...prim, attributes,
      xformOps: [{ op: 'xformOp:transform', typeName: 'matrix4d', value: matrix, invert: false }] }) };
  }
  if (!attribute) throw new Error('Entrée de lumière inconnue.');
  if (edit.input === 'textureFile') {
    if (typeof edit.value !== 'string' || !edit.value.trim()) throw new Error('Choisir un fichier HDR.');
  } else if (edit.input === 'color') {
    if (!Array.isArray(edit.value) || edit.value.length !== 3 || !edit.value.every(value => Number.isFinite(value) && value >= 0)) throw new Error('Couleur de lumière invalide.');
  } else if (typeof edit.value !== 'number' || !Number.isFinite(edit.value) || (edit.input !== 'exposure' && edit.value < 0)
    || (['radius', 'width', 'height', 'length'].includes(edit.input) && edit.value === 0)
    || (['angle', 'innerAngle', 'outerAngle'].includes(edit.input) && edit.value > 180)) {
    throw new Error('Valeur de lumière invalide.');
  }
  const attributes = new Map(prim.attributes).set(attribute, {
    name: attribute, typeName: edit.input === 'textureFile' ? 'asset' : edit.input === 'color' ? 'color3f' : 'float', value: edit.value,
  });
  return { ...scene, prims: new Map(scene.prims).set(edit.path, { ...prim, attributes }) };
}
