import { OrbitCamera } from './scene/orbit-camera.ts';
import { parseMaterialXXml } from './materialx/xml.ts';
import { VIEWER_RESOLUTIONS, type ViewerResolution } from './render/resolutions.ts';
import type { ViewerSnapshot } from './render/viewer.ts';
import { isStoredMaterialVariant, type StoredMaterialVariant } from './render/material-variant-snapshot.ts';
import {
  lensRequiresPathTracing, validateImageShaderSettings, validateLensSettings,
  type EnvironmentShaderSettings, type ImageShaderSettings,
} from './materialx/engine-shaders.ts';
import { PATH_TRACE_VIEWS } from './render/pathtracing/display.ts';
import {
  cameraPose, isCameraKeyframe, isCameraView, type CameraKeyframe, type CameraPose, type CameraView,
} from './scene/camera-timeline.ts';
import { validateStoredSceneGraph, type StoredSceneGraph } from './materialx/scene-graph-persistence.ts';

type SceneSnapshot = NonNullable<ViewerSnapshot['scene']>;

export interface Project {
  format: 'materialx-webgpu-project';
  version: 1 | 2;
  source?: { kind: 'script' }
    | { kind: 'gltf'; entry: string; files: Array<{ path: string; data: string }> }
    | { kind: 'external'; url: string; textureRoot?: string };
  script: string;
  sceneGraph?: StoredSceneGraph;
  stage: { usda: string; materials: Array<[string, string]> };
  overrides: Array<[string, { xml: string; materialName: string }]>;
  materials: Array<[string, StoredMaterialVariant]>;
  scene: {
    time: number; camera: CameraPose;
    cameraViews?: CameraView[];
    cameraKeyframes?: CameraKeyframe[];
    transforms: Array<[string, number[]]>;
    visibility: Array<[string, boolean]>;
    lights: Array<[string, SceneSnapshot['lights'] extends ReadonlyMap<string, infer T> ? T : never]>;
  };
  settings: ViewerSnapshot['settings'];
  shaders: { environment?: EnvironmentShaderSettings; image?: ImageShaderSettings };
  resolution: ViewerResolution;
  memoryBudget: number | null;
  objectPath: string;
}

function fail(message: string): never { throw new Error(`Projet : ${message}`); }
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function vector(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every(finite);
}
function pairs(value: unknown, check: (v: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(pair => Array.isArray(pair) && pair.length === 2
    && typeof pair[0] === 'string' && pair[0].length > 0 && check(pair[1]))
    && new Set(value.map(pair => pair[0])).size === value.length;
}
function oneOf(value: unknown, choices: readonly unknown[]): boolean { return choices.includes(value); }

function isDataUrl(value: string): boolean {
  const comma = value.indexOf(',');
  if (comma < 0 || !/^data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64$/i.test(value.slice(0, comma))) return false;
  const data = value.slice(comma + 1);
  return data.length % 4 === 0 && /^[a-z0-9+/]*={0,2}$/i.test(data);
}
function externalUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
}

export function validateProject(project: unknown): asserts project is Project {
  if (!record(project) || project.format !== 'materialx-webgpu-project' || !oneOf(project.version, [1, 2])) fail('format ou version non pris en charge.');
  if (project.version === 1 && project.source !== undefined) fail('source incompatible avec la version 1.');
  if (project.version === 2) {
    const source = project.source;
    if (!record(source)) fail('source de scène absente.');
    if (source.kind === 'gltf') {
      if (typeof source.entry !== 'string' || !Array.isArray(source.files) || source.files.length === 0
        || !source.files.every(file => record(file) && typeof file.path === 'string'
          && !!file.path && !file.path.startsWith('/') && !file.path.includes('\\')
          && !file.path.split('/').some(part => !part || part === '.' || part === '..')
          && typeof file.data === 'string' && isDataUrl(file.data))
        || new Set(source.files.map(file => file.path)).size !== source.files.length
        || !source.files.some(file => file.path === source.entry && /\.(gltf|glb)$/i.test(file.path))) {
        fail('fichiers glTF incorporés invalides ou manquants.');
      }
    } else if (source.kind === 'external') {
      if (!externalUrl(source.url) || (source.textureRoot !== undefined && !externalUrl(source.textureRoot))) {
        fail('référence de scène externe invalide.');
      }
    } else if (source.kind !== 'script') fail('source de scène non prise en charge.');
  }
  if (typeof project.script !== 'string' || typeof project.objectPath !== 'string' || !record(project.stage)
    || typeof project.stage.usda !== 'string' || !pairs(project.stage.materials, v => typeof v === 'string')) fail('scène ou script invalide.');
  if (project.sceneGraph !== undefined) validateStoredSceneGraph(project.sceneGraph, project.script);
  const stage = project.stage as Project['stage'];
  const materialPaths = new Set(stage.materials.map(([path]) => path));
  if (stage.usda.split(/\r?\n/).some(line => {
    if (!line.includes('@')) return false;
    const ref = /^\s*prepend references = @([^@]+)@<\/MaterialX\/Materials\/[^>]+>\s*$/.exec(line);
    return !ref || !materialPaths.has(ref[1]!);
  })
    || /(?:subLayers|payload)\s*=/.test(stage.usda)) fail('dépendance USD externe non prise en charge.');
  const checkXml = (xml: string): void => {
    if (/&(?:#\d+|#x[\da-f]+|[a-z][\w.-]*);|<!DOCTYPE|<!ENTITY|<\s*(?:\w+:)?include\b|\b(?:href|file)\s*=/i.test(xml)
      || (project.version === 1 && /\btype\s*=\s*['"]filename['"]/i.test(xml))) {
      fail('textures, inclusions et autres dépendances MaterialX externes non prises en charge.');
    }
    if (project.version === 2 && /\btype\s*=\s*['"]filename['"]/i.test(xml)) {
      const doc = parseMaterialXXml(xml);
      if (doc.querySelector('parsererror')) fail('document MaterialX invalide.');
      for (const input of doc.querySelectorAll('[type="filename"][value]')) {
        const value = input.getAttribute('value');
        if (value && !isDataUrl(value)) fail(`texture non incorporée : ${value.slice(0, 120)}.`);
      }
    }
  };
  stage.materials.forEach(([, xml]) => checkXml(xml));
  if (!pairs(project.overrides, v => record(v) && typeof v.xml === 'string' && typeof v.materialName === 'string' && !!v.materialName)) fail('matériaux assignés invalides.');
  for (const [, override] of project.overrides as Project['overrides']) checkXml(override.xml);
  if (!pairs(project.materials, isStoredMaterialVariant)) fail('graphes de matériaux invalides.');
  for (const [, material] of project.materials as Project['materials']) {
    if (material.graph.nodes.some(node => typeof node.category !== 'string'
      || node.inputs.some(input => !record(input) || typeof input.type !== 'string' || !record(input.source))
      || node.inputs.some(input => input.type === 'filename' && (project.version === 1
        || (input.source.kind === 'value' && !!input.source.value && !isDataUrl(input.source.value))
        || (input.editorOriginalSource?.kind === 'value' && !!input.editorOriginalSource.value
          && !isDataUrl(input.editorOriginalSource.value))))
      || (project.version === 1 && /^(?:image|tiledimage|environment)$/i.test(node.category)))) fail('textures dans les graphes non prises en charge ou non incorporées.');
  }
  if (!record(project.scene) || !finite(project.scene.time) || !record(project.scene.camera)) fail('état de scène invalide.');
  const scene = project.scene;
  if (!isCameraView({ name: 'current', pose: scene.camera })) fail('caméra invalide.');
  if (scene.cameraViews !== undefined && (!Array.isArray(scene.cameraViews)
    || !scene.cameraViews.every(isCameraView)
    || new Set(scene.cameraViews.map(view => (view as CameraView).name)).size !== scene.cameraViews.length)) fail('vues de caméra invalides.');
  if (scene.cameraKeyframes !== undefined && (!Array.isArray(scene.cameraKeyframes)
    || !scene.cameraKeyframes.every(isCameraKeyframe)
    || (scene.cameraKeyframes as CameraKeyframe[]).some((key, index, keys) => index > 0 && keys[index - 1]!.time >= key.time))) {
    fail('animation de caméra invalide.');
  }
  if (!pairs(scene.transforms, v => vector(v, 16)) || !pairs(scene.visibility, v => typeof v === 'boolean')
    || !pairs(scene.lights, v => record(v) && Object.keys(v).every(key => {
      const x = v[key];
      return key === 'color' ? vector(x, 3) : key === 'transform' ? vector(x, 16)
        : key === 'filter' ? record(x) && oneOf(x.pattern, ['circle', 'stripes', 'grid'])
          && finite(x.scale) && x.scale >= 0.1 && x.scale <= 100
          && finite(x.rotation) && Math.abs(x.rotation) <= 180
          && finite(x.softness) && x.softness >= 0.001 && x.softness <= 0.5
        : (key === 'intensity' || key === 'exposure') && finite(x);
    }))) fail('modifications de scène invalides.');
  if (!record(project.settings) || !record(project.settings.limits)) fail('réglages invalides.');
  const s = project.settings;
  const l = s.limits as Record<string, unknown>;
  if (s.backend === 'disney') fail('le moteur Disney a été supprimé ; choisissez raster ou pathtracing dans le projet.');
  if (!oneOf(s.backend, ['raster', 'pathtracing']) || !oneOf(s.rasterQuality, ['interactive', 'reference'])
    || !oneOf(s.view, PATH_TRACE_VIEWS.map(view => view.value)) || !oneOf(s.tonemap, ['none', 'reinhard', 'acesFilmic'])
    || !['denoise', 'adaptive', 'environmentEnabled', 'paused'].every(key => typeof s[key] === 'boolean')
    || (s.depth !== undefined && (!finite(s.depth) || s.depth < 1 || s.depth > 64))
    || (s.fireflyClamp !== undefined && (!finite(s.fireflyClamp) || s.fireflyClamp < 0 || !Number.isFinite(Math.fround(s.fireflyClamp))))
    || (s.exposure !== undefined && !finite(s.exposure)) || !finite(s.temporalHistory)
    || typeof l.stopOnConvergence !== 'boolean' || !finite(l.timeBudgetSeconds) || l.timeBudgetSeconds < 0
    || !finite(l.targetRelativeError) || l.targetRelativeError <= 0) fail('réglages de rendu invalides.');
  if (!oneOf(project.resolution, VIEWER_RESOLUTIONS)) fail('résolution invalide.');
  if (project.memoryBudget !== null && (!finite(project.memoryBudget) || project.memoryBudget <= 0)) fail('budget mémoire invalide.');
  if (!record(project.shaders)) fail('shaders invalides.');
  const env = project.shaders.environment;
  const image = project.shaders.image;
  if (env !== undefined && (!record(env) || !oneOf(env.model, ['gradient', 'sky', 'studio'])
    || !['zenithColor', 'horizonColor', 'groundColor', 'sunColor', 'sunDirection'].every(key => vector(env[key], 3))
    || !['sunIntensity', 'sunAngularDiameter', 'exposure', 'rotation', 'animationSpeed'].every(key => finite(env[key])))) fail('environnement invalide.');
  if (image !== undefined && (!record(image) || !['exposure', 'contrast', 'saturation', 'vignette'].every(key => finite(image[key]))
    || (image.distortion !== undefined && !finite(image.distortion))
    || (image.chromaticAberration !== undefined && !finite(image.chromaticAberration)))) fail('post-traitement invalide.');
  if (image !== undefined) {
    try { validateImageShaderSettings(image as unknown as ImageShaderSettings); } catch { fail('post-traitement invalide.'); }
    try { validateLensSettings(image as unknown as ImageShaderSettings); } catch { fail('lentille invalide.'); }
    if (s.backend !== 'pathtracing' && lensRequiresPathTracing(image as unknown as ImageShaderSettings)) fail('lentille incompatible avec le moteur de rendu.');
  }
}

export function encodeProject(project: Project): string {
  // JSON.stringify silently loses Maps, typed arrays, non-finite numbers and runtime objects.
  const json = JSON.stringify(project, (_key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) fail('nombre non fini.');
    if (value && typeof value === 'object' && !Array.isArray(value)
      && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) fail('objet runtime non sérialisable.');
    return value;
  });
  if (json.length > 360_000_000) fail('fichier trop volumineux (limite : 360 millions de caractères).');
  validateProject(JSON.parse(json));
  return json;
}

export function decodeProject(json: string): Project {
  if (json.length > 360_000_000) fail('fichier trop volumineux (limite : 360 millions de caractères).');
  let value: unknown;
  try { value = JSON.parse(json); } catch { return fail('JSON invalide.'); }
  validateProject(value);
  return value;
}

export function projectCamera(orbit: OrbitCamera): CameraPose {
  return cameraPose(orbit);
}

export function restoreCamera(camera: CameraPose, aspect: number): OrbitCamera {
  const orbit = OrbitCamera.fromEyeTarget(camera.eye as [number, number, number], camera.target as [number, number, number],
    aspect, camera.fovY, camera.near, camera.far);
  orbit.distance = camera.distance;
  orbit.projection = camera.projection;
  return orbit;
}
