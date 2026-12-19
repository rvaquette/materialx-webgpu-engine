// Scene objects created by material scripts (`ball = new Sphere(); ball.radius = 0.5;`) and the
// USD stage they form. The stage is the scene the viewer renders and the file `save("x.usda")`
// writes: UsdGeom implicit gprims where USD has one (tessellated by src/scene/primitives.ts),
// meshes otherwise, bound to MaterialX documents written next to the layer.
import {
  primitiveMesh, type PrimitiveAxis, type PrimitiveKind, MIN_RESOLUTION, MAX_RESOLUTION,
  DEFAULT_ADAPTIVE_VERTEX_BUDGET, MAX_ADAPTIVE_VERTEX_BUDGET,
} from '../scene/primitives.ts';
import type { RawMesh } from '../geometry/prepare.ts';
import type { ScriptNodeDef, ScriptPortDef } from './script-api.ts';
import { DEFORMER_DEFAULTS, type DeformerKind } from '../scene/deformers.ts';
import { HAIR_DEFAULTS, HAIR_LIMITS } from '../scene/hair.ts';
import { DEFAULT_SDF_RESOLUTION, MAX_SDF_RESOLUTION, MIN_SDF_RESOLUTION, type SdfBounds } from '../scene/sdf.ts';
import { IMPLICIT_DEFAULTS, IMPLICIT_USD_ATTRIBUTE, type ImplicitSurfaceSettings } from '../scene/implicit.ts';

export type PrimitiveParameter =
  | 'radius' | 'minorRadius' | 'size' | 'height' | 'width' | 'length' | 'axis' | 'resolution'
  | 'maxEdgeLength' | 'maxScreenEdgeLength' | 'vertexBudget' | 'intensity' | 'exposure'
  | 'angle' | 'decayRate' | 'innerAngle' | 'outerAngle';

export interface ScriptPrimitive {
  kind: PrimitiveKind;
  /** USD schema written for it; `Mesh` stores the tessellation itself. */
  usdType: 'Sphere' | 'Cube' | 'Cylinder' | 'Cone' | 'Capsule' | 'Plane' | 'Mesh' | 'Volume'
    | 'PointLight' | 'DistantLight' | 'SpotLight' | 'SphereLight' | 'RectLight' | 'DiskLight' | 'CylinderLight' | 'DomeLight';
  doc: string;
  /** Shape parameters and their defaults (lengths in scene units). */
  defaults: Readonly<Partial<Record<PrimitiveParameter, number | PrimitiveAxis>>>;
}

/** Primitive classes of scripts, by class name. */
export const SCRIPT_PRIMITIVES: Readonly<Record<string, ScriptPrimitive>> = {
  Sphere: { kind: 'sphere', usdType: 'Sphere', doc: 'Sphère centrée sur l’origine', defaults: { radius: 0.5, resolution: 48 } },
  Cube: { kind: 'cube', usdType: 'Cube', doc: 'Cube centré sur l’origine', defaults: { size: 1, resolution: 1 } },
  Cylinder: { kind: 'cylinder', usdType: 'Cylinder', doc: 'Cylindre fermé, d’axe axis', defaults: { radius: 0.5, height: 1, axis: 'Y', resolution: 48 } },
  Cone: { kind: 'cone', usdType: 'Cone', doc: 'Cône, sommet vers +axis', defaults: { radius: 0.5, height: 1, axis: 'Y', resolution: 48 } },
  Capsule: { kind: 'capsule', usdType: 'Capsule', doc: 'Capsule : cylindre de hauteur height terminé par deux demi-sphères', defaults: { radius: 0.25, height: 0.5, axis: 'Y', resolution: 48 } },
  Torus: { kind: 'torus', usdType: 'Mesh', doc: 'Tore de rayon radius et d’épaisseur minorRadius', defaults: { radius: 0.5, minorRadius: 0.15, axis: 'Y', resolution: 48 } },
  Plane: {
    kind: 'plane', usdType: 'Plane', doc: 'Plan rectangulaire ; maxEdgeLength ou maxScreenEdgeLength adapte la grille au displacement',
    defaults: {
      width: 1, length: 1, axis: 'Y', resolution: 1,
      maxEdgeLength: 0, maxScreenEdgeLength: 0, vertexBudget: DEFAULT_ADAPTIVE_VERTEX_BUDGET,
    },
  },
  Disk: { kind: 'disk', usdType: 'Mesh', doc: 'Disque de normale axis', defaults: { radius: 0.5, axis: 'Y', resolution: 48 } },
  Volume: {
    kind: 'cube', usdType: 'Volume', doc: 'Volume procédural borné par width, height et length',
    defaults: { width: 1.2, height: 2, length: 1.2 },
  },
  PointLight: {
    kind: 'sphere', usdType: 'PointLight', doc: 'Lumière ponctuelle avec couleur, intensité, exposition et rayon',
    defaults: { radius: 0.1, intensity: 20, exposure: 0, decayRate: 2 },
  },
  DistantLight: {
    kind: 'sphere', usdType: 'DistantLight', doc: 'Lumière directionnelle à rayons parallèles, orientée par rotate',
    defaults: { intensity: 1, exposure: 0, angle: 0 },
  },
  SpotLight: {
    kind: 'sphere', usdType: 'SpotLight', doc: 'Spot orienté selon -Z, angles de cône en degrés',
    defaults: { intensity: 20, exposure: 0, decayRate: 2, innerAngle: 20, outerAngle: 35 },
  },
  SphereLight: {
    kind: 'sphere', usdType: 'SphereLight', doc: 'Source physique sphérique',
    defaults: { radius: 0.1, intensity: 20, exposure: 0 },
  },
  RectLight: {
    kind: 'plane', usdType: 'RectLight', doc: 'Source physique rectangulaire orientée selon -Z',
    defaults: { width: 1, height: 1, intensity: 20, exposure: 0 },
  },
  DiskLight: {
    kind: 'disk', usdType: 'DiskLight', doc: 'Source physique en disque orientée selon -Z',
    defaults: { radius: 0.5, intensity: 20, exposure: 0 },
  },
  CylinderLight: {
    kind: 'cylinder', usdType: 'CylinderLight', doc: 'Source physique cylindrique',
    defaults: { radius: 0.1, length: 1, intensity: 20, exposure: 0 },
  },
  DomeLight: {
    kind: 'sphere', usdType: 'DomeLight', doc: 'Environnement à radiance uniforme',
    defaults: { intensity: 1, exposure: 0 },
  },
};

export function isScriptLight(primitive: ScriptPrimitive | undefined): primitive is ScriptPrimitive & {
  usdType: 'PointLight' | 'DistantLight' | 'SpotLight' | 'SphereLight' | 'RectLight' | 'DiskLight' | 'CylinderLight' | 'DomeLight';
} {
  return primitive !== undefined && primitive.usdType.endsWith('Light');
}

/** Classes whose mesh is built from script data (src/scene/shape-mesh.ts), with their defaults. */
export const SHAPE_DEFAULTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  Extrusion: { shapes: [], width: 1, length: 1, depth: 0.01 },
  Tube: { points: [], radius: 0.01, resolution: 8 },
};

/** Classes accepting `translateKeyframes`, `visibilityKeyframes` and `scaleKeyframes`. */
export const TRANSLATE_KEYED: ReadonlySet<string> = new Set(['Sphere', 'PointLight', 'SphereLight']);
export const VISIBILITY_KEYED: ReadonlySet<string> = new Set(['Sphere', 'Cylinder', 'Extrusion', 'Tube', 'Volume']);
export const SCALE_KEYED: ReadonlySet<string> = new Set(['Sphere', 'Cylinder', 'Extrusion', 'Tube']);

const TRANSLATE_KEYFRAMES_DEF: ScriptPortDef = {
  name: 'translateKeyframes', type: 'array', doc: 'Translations échantillonnées : [{ time, translate }] en codes temporels USD',
};
const VISIBILITY_KEYFRAMES_DEF: ScriptPortDef = {
  name: 'visibilityKeyframes', type: 'array', doc: 'Visibilité échantillonnée : [{ time, visible }] en codes temporels USD',
};
const SCALE_KEYFRAMES_DEF: ScriptPortDef = {
  name: 'scaleKeyframes', type: 'array', doc: 'Échelle interpolée : [{ time, scale }] (3 facteurs) en codes temporels USD',
};

/** Validated copy of an `Extrusion` or `Tube` setting; the geometry itself is checked when meshed. */
export function checkShapeSetting(className: string, key: string, value: unknown): unknown {
  if (key === 'shapes' || key === 'points') {
    if (!Array.isArray(value)) throw new RangeError(`${key} must be an array.`);
    return structuredClone(value);
  }
  if (key === 'resolution') {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 3 || value > 64) {
      throw new RangeError('resolution must be an integer from 3 to 64.');
    }
    return value;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new RangeError(`${key} must be a positive number.`);
  if (!Object.hasOwn(SHAPE_DEFAULTS[className] ?? {}, key)) throw new RangeError(`${className} has no ${key}.`);
  return value;
}

export function shapeScriptDef(className: string): ScriptNodeDef | undefined {
  if (className === 'Extrusion') {
    return {
      name: 'extrusion', category: className, className,
      doc: 'Contours plans extrudés selon +Y, par exemple les glyphes vectoriels de scoreImage(…, { vector: true }).',
      inputs: [
        { name: 'shapes', type: 'array', doc: 'Formes [[u0, v0, u1, v1, …], …] ; règle pair-impair dans chaque forme, formes superposables.' },
        { name: 'width', type: 'float', default: 1, min: 0, doc: 'Taille en x du carré unité : x = (u − ½) × width' },
        { name: 'length', type: 'float', default: 1, min: 0, doc: 'Taille en z du carré unité : z = (v − ½) × length' },
        { name: 'depth', type: 'float', default: 0.01, min: 0, doc: 'Hauteur d’extrusion selon +Y' },
        ...OBJECT_PROPERTIES, VISIBILITY_KEYFRAMES_DEF, SCALE_KEYFRAMES_DEF,
      ],
      outputs: [],
    };
  }
  if (className === 'Tube') {
    return {
      name: 'tube', category: className, className,
      doc: 'Tube ouvert autour d’une polyligne ; st.s va de 0 à 1 le long des points, st.t autour.',
      inputs: [
        { name: 'points', type: 'array', doc: 'Points [[x, y, z], …] du chemin en espace objet' },
        { name: 'radius', type: 'float', default: 0.01, min: 0, doc: 'Rayon du tube' },
        { name: 'resolution', type: 'integer', default: 8, min: 3, max: 64, doc: 'Segments autour du chemin' },
        ...OBJECT_PROPERTIES, VISIBILITY_KEYFRAMES_DEF, SCALE_KEYFRAMES_DEF,
      ],
      outputs: [],
    };
  }
  return undefined;
}

export type BooleanOperation = 'union' | 'difference' | 'intersection';

export const SCRIPT_BOOLEAN_OPERATIONS: Readonly<Record<string, BooleanOperation>> = {
  Union: 'union',
  Difference: 'difference',
  Intersection: 'intersection',
};

const PARAMETER_DOCS: Readonly<Record<PrimitiveParameter, string>> = {
  radius: 'Rayon', minorRadius: 'Rayon du tube', size: 'Longueur d’arête', height: 'Hauteur', width: 'Largeur', length: 'Longueur',
  axis: 'Axe : "X", "Y" ou "Z"', resolution: 'Segments autour de l’axe, ou subdivisions par côté',
  maxEdgeLength: 'Longueur maximale d’arête en espace objet ; 0 désactive la subdivision adaptative',
  maxScreenEdgeLength: 'Longueur maximale d’arête projetée en pixels ; 0 désactive la subdivision adaptative caméra',
  vertexBudget: 'Budget maximal de sommets pour la subdivision adaptative',
  intensity: 'Intensité photométrique de la lumière',
  exposure: 'Exposition en stops',
  angle: 'Diamètre angulaire en degrés',
  decayRate: 'Exposant de décroissance',
  innerAngle: 'Demi-angle intérieur en degrés',
  outerAngle: 'Demi-angle extérieur en degrés',
};

/** Properties shared by every primitive. */
export const OBJECT_PROPERTIES: readonly ScriptPortDef[] = [
  { name: 'translate', type: 'vector3', default: [0, 0, 0], doc: 'Position' },
  { name: 'rotate', type: 'vector3', default: [0, 0, 0], doc: 'Rotations en degrés autour de X, Y puis Z' },
  { name: 'scale', type: 'vector3', default: [1, 1, 1], doc: 'Échelle (un nombre ou trois)' },
  { name: 'visible', type: 'boolean', default: true, doc: 'Visibilité' },
  { name: 'material', type: 'material', doc: 'Matériau : surface/volume shader, nœud material ou chemin .mtlx' },
  { name: 'deform', type: 'function', doc: 'Déformation : (position, uv, normale) => [x, y, z] appliquée à chaque sommet' },
  { name: 'deformers', type: 'array', doc: 'Pile ordonnée de déformeurs en espace objet' },
];

const BOOLEAN_OBJECT_PROPERTIES = OBJECT_PROPERTIES.filter(property => !['deform', 'deformers'].includes(property.name));

/** Script NodeDef-like description of a primitive class, for the editor (completions, hover, value helpers). */
export function primitiveScriptDef(className: string): ScriptNodeDef | undefined {
  const primitive = SCRIPT_PRIMITIVES[className];
  if (!primitive) return undefined;
  const parameters = Object.entries(primitive.defaults).map(([name, value]): ScriptPortDef => {
    const parameter = name as PrimitiveParameter;
    if (parameter === 'intensity') return { name, type: 'float', default: value, min: 0, doc: PARAMETER_DOCS.intensity };
    if (parameter === 'exposure') return { name, type: 'float', default: value, doc: PARAMETER_DOCS.exposure };
    if (parameter === 'axis') return { name, type: 'string', default: value, enum: ['X', 'Y', 'Z'], doc: PARAMETER_DOCS.axis };
    if (parameter === 'resolution') {
      return { name, type: 'integer', default: value, min: MIN_RESOLUTION[primitive.kind], max: MAX_RESOLUTION, doc: PARAMETER_DOCS.resolution };
    }
    if (parameter === 'vertexBudget') {
      return { name, type: 'integer', default: value, min: 4, max: MAX_ADAPTIVE_VERTEX_BUDGET, doc: PARAMETER_DOCS.vertexBudget };
    }
    if (parameter === 'maxEdgeLength') return { name, type: 'float', default: value, min: 0, doc: PARAMETER_DOCS.maxEdgeLength };
    if (parameter === 'maxScreenEdgeLength') return { name, type: 'float', default: value, min: 0, doc: PARAMETER_DOCS.maxScreenEdgeLength };
    return { name, type: 'float', default: value, min: 0, doc: PARAMETER_DOCS[parameter] };
  });
  const properties = isScriptLight(primitive)
    ? [...OBJECT_PROPERTIES.filter(property => ['translate', 'rotate', 'visible'].includes(property.name)),
      { name: 'color', type: 'color3', default: primitive.usdType === 'PointLight' ? [1, 0.72, 0.42] : [1, 1, 1], doc: 'Couleur émise' },
      ...(primitive.usdType === 'DomeLight' ? [{ name: 'texture', type: 'filename', doc: 'Carte HDR latlong' }] : [])]
    : primitive.usdType === 'Volume' ? BOOLEAN_OBJECT_PROPERTIES : OBJECT_PROPERTIES;
  return { name: `primitive ${className}`, category: className, className, doc: primitive.doc,
    inputs: [...parameters, ...properties,
      ...(TRANSLATE_KEYED.has(className) ? [TRANSLATE_KEYFRAMES_DEF] : []),
      ...(VISIBILITY_KEYED.has(className) ? [VISIBILITY_KEYFRAMES_DEF] : []),
      ...(SCALE_KEYED.has(className) ? [SCALE_KEYFRAMES_DEF] : [])],
    outputs: [] };
}

export function booleanScriptDef(className: string): ScriptNodeDef | undefined {
  const operation = SCRIPT_BOOLEAN_OPERATIONS[className];
  if (!operation) return undefined;
  return {
    name: `boolean ${className}`,
    category: className,
    className,
    doc: `${operation[0]!.toUpperCase()}${operation.slice(1)} de deux maillages fermés.`,
    inputs: [
      { name: 'base', type: 'object', doc: 'Opérande de base' },
      { name: 'tool', type: 'object', doc: 'Opérande outil' },
      ...BOOLEAN_OBJECT_PROPERTIES,
    ],
    outputs: [],
  };
}

export function sdfScriptDef(): ScriptNodeDef {
  return {
    name: 'implicit SDF surface',
    category: 'Sdf',
    className: 'Sdf',
    doc: 'Surface implicite extraite en maillage pour le raster et le path tracing.',
    inputs: [
      { name: 'field', type: 'function', doc: 'Fonction de distance signée personnalisée, recevant un point [x, y, z].' },
      { name: 'bounds', type: 'object', doc: 'Bornes locales { min: [x, y, z], max: [x, y, z] } requises pour extraire le maillage.' },
      { name: 'resolution', type: 'integer', default: DEFAULT_SDF_RESOLUTION, min: MIN_SDF_RESOLUTION, max: MAX_SDF_RESOLUTION,
        doc: 'Échantillons par plus grand axe du domaine ; extraction plafonnée à 250 000 triangles.' },
      ...OBJECT_PROPERTIES.filter(property => !['deform', 'deformers'].includes(property.name)),
    ],
    outputs: [],
  };
}

export function implicitSurfaceScriptDef(): ScriptNodeDef {
  return {
    name: 'GPU implicit surface',
    category: 'ImplicitSurface',
    className: 'ImplicitSurface',
    doc: 'Surface implicite animée, évaluée par sphere tracing sur GPU en raster et en path tracing.',
    inputs: [
      { name: 'sdf', type: 'string', doc: 'Code WGSL déclarant fn sdf(p: vec3f, time: f32) -> f32 ; en option attributes(p, time) -> vec4f, et en raster shade(p, n, rd, t, time, uv) -> vec3f et sky(rd, time, uv) -> vec3f.' },
      { name: 'bounds', type: 'object', doc: 'Bornes locales { min: [x, y, z], max: [x, y, z] } du domaine de marche.' },
      { name: 'maxSteps', type: 'integer', default: IMPLICIT_DEFAULTS.maxSteps, min: 1, max: 4096, doc: 'Pas de marche maximum par rayon.' },
      { name: 'precision', type: 'float', default: IMPLICIT_DEFAULTS.precision, doc: 'Tolérance de contact relative à la distance parcourue.' },
      { name: 'stepScale', type: 'float', default: IMPLICIT_DEFAULTS.stepScale, doc: 'Fraction du champ avancée par pas (< 1 pour un champ non lipschitzien).' },
      { name: 'normalEpsilon', type: 'float', default: IMPLICIT_DEFAULTS.normalEpsilon, doc: 'Décalage des sondes du gradient (normale).' },
      { name: 'follow', type: 'boolean', default: false, doc: 'Recentre la boîte de marche (X/Z objet) sous la caméra : le champ reste fixe et paraît infini.' },
      { name: 'base', type: 'object', doc: 'Maillage ancré (objet du script ou chemin d\'un objet de la scène) : ses triangles entièrement dans bounds sont remplacés par le champ, qui lit leur distance signée avec surfaceDistance(p).' },
      ...OBJECT_PROPERTIES.filter(property => !['deform', 'deformers'].includes(property.name)),
    ],
    outputs: [],
  };
}

export function deformerScriptDef(className: string): ScriptNodeDef | undefined {
  if (!Object.hasOwn(DEFORMER_DEFAULTS, className)) return undefined;
  const defaults = DEFORMER_DEFAULTS[className as DeformerKind];
  return {
    name: `deformer ${className}`, category: className, className,
    doc: 'Déformeur spatial en espace objet.',
    inputs: [...Object.entries(defaults).map(([name, value]): ScriptPortDef => ({
      name, type: name === 'axis' ? 'string' : ['seed', 'steps', 'samples'].includes(name) ? 'integer' : Array.isArray(value) ? 'array' : 'float',
      default: value, ...(name === 'axis' ? { enum: ['X', 'Y', 'Z'] } : {}),
    })), ...(className === 'Field' ? [{ name: 'field', type: 'object', doc: 'Sortie MaterialX vector3 ou grille NanoVDB de vitesses' }] : []),
    { name: 'keyframes', type: 'array', doc: 'Images clés : [{ time, propriété: valeur }, ...]' }],
    outputs: [],
  };
}

export function particleSystemScriptDef(className: string): ScriptNodeDef | undefined {
  if (className !== 'ParticleSystem') return undefined;
  return {
    name: 'particle system', category: className, className, doc: 'Système de particules simulé sur GPU.',
    inputs: [
      { name: 'prototype', type: 'object', doc: 'Primitive portant le matériau des particules.' },
      { name: 'preset', type: 'string', enum: ['waterfall', 'mist', 'sparks', 'rain', 'snow'] },
      { name: 'count', type: 'integer', default: 128, min: 1, max: 512 },
      { name: 'seed', type: 'integer', default: 1 },
      { name: 'emission', type: 'string', default: 'continuous', enum: ['continuous', 'burst'] },
      { name: 'bursts', type: 'array', doc: 'Instants des salves en secondes (émission "burst") ; chaque salve reçoit sa part des particules.' },
      { name: 'rate', type: 'float', default: 64, doc: 'Particules par seconde.' },
      { name: 'lifetime', type: 'float', default: 2, doc: 'Durée de vie en secondes.' },
      { name: 'origin', type: 'vector3', default: [0, 1, 0] },
      { name: 'positionSpread', type: 'vector3', default: [0, 0, 0] },
      { name: 'velocity', type: 'vector3', default: [0, 0, 0] },
      { name: 'velocitySpread', type: 'vector3', default: [0, 0, 0] },
      { name: 'gravity', type: 'vector3', default: [0, -9.8, 0] },
      { name: 'wind', type: 'vector3', default: [0, 0, 0] },
      { name: 'turbulence', type: 'float', default: 0 },
      { name: 'step', type: 'float', default: 0.02 },
      { name: 'restitution', type: 'float', default: 0.3 },
      { name: 'ground', type: 'float', doc: 'Hauteur du plan de collision ; null le désactive.' },
      { name: 'sphere', type: 'object', doc: 'Collision avec { center, radius } ; null la désactive.' },
      { name: 'collider', type: 'object', doc: 'Sphère de scène de taille uniforme utilisée comme collision.' },
      { name: 'size', type: 'float', default: 0.05 },
      { name: 'trail', type: 'float', default: 0, doc: 'Longueur temporelle de la traînée, en secondes.' },
      { name: 'fade', type: 'float', default: 0, min: 0, max: 1, doc: 'Largeur perdue au fil de la vie : 0 constante, 1 s\'éteint à la fin de la durée de vie.' },
      { name: 'duration', type: 'float', default: 72, doc: 'Fin de la timeline en codes de temps.' },
    ],
    outputs: [],
  };
}

export function hairSystemScriptDef(className: string): ScriptNodeDef | undefined {
  if (className !== 'HairSystem') return undefined;
  return {
    name: 'hair and fur system', category: className, className,
    doc: 'Génère un unique maillage de mèches triangulées depuis la surface d’un objet scripté.',
    inputs: [
      { name: 'emitter', type: 'object', doc: 'Primitive ou maillage scripté dont la surface émet les mèches.' },
      { name: 'density', type: 'float', default: HAIR_DEFAULTS.density, min: 0.01, max: 1_000_000, doc: 'Mèches par unité de surface.' },
      { name: 'length', type: 'float', default: HAIR_DEFAULTS.length, min: 0.0001, max: 100 },
      { name: 'thickness', type: 'float', default: HAIR_DEFAULTS.thickness, min: 0.00001, max: 10, doc: 'Diamètre à la racine.' },
      { name: 'seed', type: 'integer', default: HAIR_DEFAULTS.seed, doc: 'Graine entière pour la distribution reproductible.' },
      { name: 'orientation', type: 'vector3', default: HAIR_DEFAULTS.orientation, doc: 'Biais de direction ajouté à la normale de la surface.' },
      { name: 'comb', type: 'vector3', default: HAIR_DEFAULTS.comb, doc: 'Direction de peignage en espace objet.' },
      { name: 'curvature', type: 'float', default: HAIR_DEFAULTS.curvature, min: 0, max: 2 },
      { name: 'waviness', type: 'float', default: HAIR_DEFAULTS.waviness, min: 0, max: 1, doc: 'Amplitude des ondulations, en fraction de la longueur.' },
      { name: 'clumping', type: 'float', default: HAIR_DEFAULTS.clumping, min: 0, max: 1 },
      { name: 'segments', type: 'integer', default: HAIR_DEFAULTS.segments, min: 2, max: HAIR_LIMITS.segments },
      ...OBJECT_PROPERTIES.filter(property => !['deform', 'deformers'].includes(property.name)),
    ],
    outputs: [],
  };
}

/** One primitive of the stage, as written to USD. */
export interface StageObject {
  /** Prim name under /World. */
  name: string;
  className: string;
  parameters: Readonly<Partial<Record<PrimitiveParameter, number | PrimitiveAxis>>>;
  color?: readonly number[];
  texture?: string;
  translate: readonly number[];
  translateKeyframes?: readonly { time: number; translate: readonly number[] }[];
  visibilityKeyframes?: readonly { time: number; visible: boolean }[];
  scaleKeyframes?: readonly { time: number; scale: readonly number[] }[];
  rotate: readonly number[];
  scale: readonly number[];
  visible: boolean;
  /** Prim name of its material under /World/Looks. */
  material?: string;
  /** Script-defined SDF flag and local extraction bounds; `mesh` stores its extracted surface. */
  sdf?: boolean;
  sdfBounds?: SdfBounds;
  sdfResolution?: number;
  /** GPU sphere-traced field; `mesh` is then its bounding-box proxy. */
  implicit?: ImplicitSurfaceSettings;
  /** Tessellation replacing the shape (a deformed primitive): written as a Mesh. */
  mesh?: RawMesh;
  meshSamples?: readonly { time: number; mesh: RawMesh }[];
  deformers?: readonly import('../scene/deformers.ts').Deformer[];
  deformerBasePoints?: readonly number[];
  deformerBaseNormals?: readonly number[];
  booleanOperation?: BooleanOperation;
  base?: string;
  tool?: string;
}

export interface StageMaterial {
  /** Prim name under /World/Looks. */
  prim: string;
  /** `surfacematerial` name in the document. */
  name: string;
  /** Document path: `./name.mtlx` for documents written with the layer, or a URL. */
  assetPath: string;
}

export interface StageInstancer {
  name: string;
  prototype: StageObject;
  positions: readonly number[];
  orientations: readonly number[];
  scales: readonly number[];
  particles?: { settings: import('../render/particle-compute.ts').ParticleSimulation; size: number; trail: number; fade: number; duration: number };
}

function volumePrimitiveMesh(width: number, height: number, length: number): RawMesh {
  const min = [-width / 2, -height / 2, -length / 2];
  const max = [width / 2, height / 2, length / 2];
  const points: number[] = [];
  for (let corner = 0; corner < 8; corner++) {
    points.push(corner & 1 ? max[0]! : min[0]!, corner & 2 ? max[1]! : min[1]!, corner & 4 ? max[2]! : min[2]!);
  }
  return {
    points, faceVertexCounts: [4, 4, 4, 4, 4, 4],
    faceVertexIndices: [0, 2, 3, 1, 4, 5, 7, 6, 0, 1, 5, 4, 2, 6, 7, 3, 0, 4, 6, 2, 1, 3, 7, 5],
  };
}

const number = (value: number): string => {
  const text = String(Number(value.toPrecision(7)));
  return text === '-0' ? '0' : text;
};
const tuple = (values: readonly number[]): string => `(${values.map(number).join(', ')})`;
const tuples = (values: readonly number[], size: number): string => {
  const items: string[] = [];
  for (let i = 0; i < values.length; i += size) items.push(tuple(values.slice(i, i + size)));
  return `[${items.join(', ')}]`;
};

/** Shape of a stage object, with its defaults filled in. */
export function stageObjectShape(object: StageObject): Parameters<typeof primitiveMesh>[0] {
  const primitive = SCRIPT_PRIMITIVES[object.className]!;
  return { kind: primitive.kind, ...primitive.defaults, ...object.parameters } as Parameters<typeof primitiveMesh>[0];
}

/**
 * USDA layer of the stage. Without `transforms`, placement and visibility are left out: two
 * stages with the same such text differ only by what the viewer can change without a reload.
 */
export function writeStageUsda(objects: readonly StageObject[], materials: readonly StageMaterial[], options: { transforms?: boolean; instancers?: readonly StageInstancer[] } = {}): string {
  const transforms = options.transforms ?? true;
  const lines = [
    '#usda 1.0',
    '(',
    '    defaultPrim = "World"',
    '    metersPerUnit = 1',
    '    upAxis = "Y"',
    '    doc = "Scene created by a MaterialX script"',
    ')',
    '',
    'def Xform "World"',
    '{',
  ];
  if (materials.length) {
    lines.push('    def Scope "Looks"', '    {');
    for (const material of materials) {
      lines.push(
        `        def Material "${material.prim}" (`,
        `            prepend references = @${material.assetPath}@</MaterialX/Materials/${material.name}>`,
        '        )',
        '        {',
        '        }',
      );
    }
    lines.push('    }');
  }
  for (const object of objects) {
    const primitive = SCRIPT_PRIMITIVES[object.className];
    const volume = primitive?.usdType === 'Volume';
    const light = isScriptLight(primitive);
    const shape = primitive && !volume && !light ? stageObjectShape(object) : undefined;
    const mesh = object.mesh ?? (volume
      ? volumePrimitiveMesh(
        Number(object.parameters.width ?? primitive.defaults.width),
        Number(object.parameters.height ?? primitive.defaults.height),
        Number(object.parameters.length ?? primitive.defaults.length),
      )
      : primitive?.usdType === 'Mesh' && shape ? primitiveMesh(shape) : undefined);
    if (!primitive && !object.booleanOperation && !mesh) throw new Error(`Unknown scripted stage object "${object.className}".`);
    if (object.booleanOperation && !mesh) throw new Error(`Boolean object "${object.name}" has not been evaluated.`);
    const usdType = mesh ? 'Mesh' : primitive!.usdType;
    lines.push('', `    def ${usdType} "${object.name}"${object.material ? ' (' : ''}`);
    if (object.material) lines.push('        prepend apiSchemas = ["MaterialBindingAPI"]', '    )');
    lines.push('    {');
    const body: string[] = [];
    if (mesh) {
      body.push(
        `custom token engine:primitive = "${volume ? 'volume' : object.implicit ? 'implicit' : object.sdf ? 'sdf' : shape?.kind ??
          (object.booleanOperation ? 'boolean' : object.className === 'HairSystem' ? 'hair'
            : Object.hasOwn(SHAPE_DEFAULTS, object.className) ? object.className.toLowerCase() : 'importedMesh')}"`,
        ...(shape ? Object.entries(shape).filter(([name]) => name !== 'kind')
          .map(([name, value]) => typeof value === 'number'
            ? `custom ${name === 'resolution' || name === 'vertexBudget' ? 'int' : 'double'} engine:primitive:${name} = ${number(value)}`
            : `custom token engine:primitive:${name} = "${value}"`) : []),
        'uniform token subdivisionScheme = "none"',
        `int[] faceVertexCounts = [${mesh.faceVertexCounts.join(', ')}]`,
        `int[] faceVertexIndices = [${mesh.faceVertexIndices.join(', ')}]`,
        `point3f[] points = ${tuples(mesh.points, 3)}`,
      );
      if (object.sdfBounds) body.push(`custom string engine:sdfBounds = ${JSON.stringify(JSON.stringify(object.sdfBounds))}`);
      if (object.implicit) body.push(`custom string ${IMPLICIT_USD_ATTRIBUTE} = ${JSON.stringify(JSON.stringify(object.implicit))}`);
      if (object.deformers?.length) body.push(`custom string engine:deformers = ${JSON.stringify(JSON.stringify(object.deformers))}`);
      if (object.deformerBasePoints) body.push(`custom point3f[] engine:deformerBasePoints = ${tuples(object.deformerBasePoints, 3)}`);
      if (object.deformerBaseNormals) body.push(`custom normal3f[] engine:deformerBaseNormals = ${tuples(object.deformerBaseNormals, 3)}`);
      if (object.meshSamples?.length) {
        body.push('point3f[] points.timeSamples = {',
          ...object.meshSamples.map(sample => `    ${String(sample.time)}: ${tuples(sample.mesh.points, 3)},`), '}');
        body.push('normal3f[] normals.timeSamples = {',
          ...object.meshSamples.map(sample => {
            if (!sample.mesh.normals) throw new Error(`Missing animated normals on ${object.name}.`);
            return `    ${String(sample.time)}: ${tuples(sample.mesh.normals.values, 3)},`;
          }), '}');
      }
      if (mesh.normals) body.push(`normal3f[] normals = ${tuples(mesh.normals.values, 3)} (`, '    interpolation = "vertex"', ')');
      const st = mesh.primvars?.find(attribute => attribute.name === 'st');
      if (st) body.push(`texCoord2f[] primvars:st = ${tuples(st.values, 2)} (`, '    interpolation = "vertex"', ')');
    } else {
      if (light) {
        body.push(
          `color3f inputs:color = ${tuple(object.color ?? (primitive.usdType === 'PointLight' ? [1, 0.72, 0.42] : [1, 1, 1]))}`,
          `float inputs:intensity = ${number(Number(object.parameters.intensity ?? primitive.defaults.intensity))}`,
          `float inputs:exposure = ${number(Number(object.parameters.exposure ?? primitive.defaults.exposure))}`,
          ...(object.texture ? [`asset inputs:texture:file = @${object.texture}@`] : []),
          ...Object.entries({ ...primitive.defaults, ...object.parameters })
            .filter(([name]) => !['intensity', 'exposure'].includes(name))
            .map(([name, value]) => `float inputs:${name === 'innerAngle' || name === 'outerAngle'
              ? `shaping:cone:${name}` : name} = ${number(Number(value))}`),
        );
      } else {
        for (const [name, value] of Object.entries(shape ?? {})) {
          if (name === 'kind') continue;
          if (name === 'axis') body.push(`uniform token axis = "${value}"`);
          else if (name === 'resolution') body.push(`custom int engine:resolution = ${value}`);
          else if (name === 'maxEdgeLength') body.push(`custom double engine:maxEdgeLength = ${number(value as number)}`);
          else if (name === 'maxScreenEdgeLength') body.push(`custom double engine:maxScreenEdgeLength = ${number(value as number)}`);
          else if (name === 'vertexBudget') body.push(`custom int engine:vertexBudget = ${value}`);
          else body.push(`double ${name} = ${number(value as number)}`);
        }
      }
    }
    if (transforms) {
      const ops: string[] = [];
      if (object.translate.some(value => value !== 0) || object.translateKeyframes?.length) {
        body.push(`double3 xformOp:translate = ${tuple(object.translate)}`);
        if (object.translateKeyframes?.length) {
          body.push('double3 xformOp:translate.timeSamples = {',
            ...object.translateKeyframes.map(frame => `    ${String(frame.time)}: ${tuple(frame.translate)},`), '}');
        }
        ops.push('xformOp:translate');
      }
      // rotate = [x, y, z] turns about X, then Y, then Z: the op order lists Z first.
      for (const [axis, index] of [['Z', 2], ['Y', 1], ['X', 0]] as const) {
        if (object.rotate[index] === 0) continue;
        body.push(`float xformOp:rotate${axis} = ${number(object.rotate[index]!)}`);
        ops.push(`xformOp:rotate${axis}`);
      }
      if (object.scale.some(value => value !== 1) || object.scaleKeyframes?.length) {
        body.push(`float3 xformOp:scale = ${tuple(object.scale)}`);
        if (object.scaleKeyframes?.length) {
          body.push('float3 xformOp:scale.timeSamples = {',
            ...object.scaleKeyframes.map(frame => `    ${String(frame.time)}: ${tuple(frame.scale)},`), '}');
        }
        ops.push('xformOp:scale');
      }
      if (ops.length) body.push(`uniform token[] xformOpOrder = [${ops.map(op => `"${op}"`).join(', ')}]`);
      if (!object.visible) body.push('token visibility = "invisible"');
      if (object.visibilityKeyframes?.length) {
        body.push('token visibility.timeSamples = {',
          ...object.visibilityKeyframes.map(frame => `    ${String(frame.time)}: "${frame.visible ? 'inherited' : 'invisible'}",`), '}');
      }
    }
    if (object.material) body.push(`rel material:binding = </World/Looks/${object.material}>`);
    lines.push(...body.map(line => `        ${line}`), '    }');
  }
  for (const instancer of options.instancers ?? []) {
    const prototype = writeStageUsda([instancer.prototype], [], { transforms: false });
    const body = prototype.slice(prototype.indexOf('def Xform "World"\n{') + 'def Xform "World"\n{'.length, prototype.lastIndexOf('\n}'));
    lines.push(
      '', `    def PointInstancer "${instancer.name}"`, '    {',
      `        rel prototypes = [</World/${instancer.name}/Prototype>]`,
      `        int[] protoIndices = [${Array(instancer.positions.length / 3).fill(0).join(', ')}]`,
      `        point3f[] positions = ${tuples(instancer.positions, 3)}`,
      `        quath[] orientations = ${tuples(instancer.orientations, 4)}`,
      `        float3[] scales = ${tuples(instancer.scales, 3)}`,
      ...(instancer.particles ? [
        `        custom string engine:particles = ${JSON.stringify(JSON.stringify({ settings: instancer.particles.settings, size: instancer.particles.size, trail: instancer.particles.trail, fade: instancer.particles.fade }))}`,
        `        custom float engine:particleClock.timeSamples = { 0: 0, ${number(instancer.particles.duration)}: ${number(instancer.particles.duration)} }`,
      ] : []),
      ...body.replace(`"${instancer.prototype.name}"`, '"Prototype"').split('\n').filter(Boolean).map(line => `    ${line}`),
      '    }',
    );
  }
  lines.push('}', '');
  return lines.join('\n');
}
