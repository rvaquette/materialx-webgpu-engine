// MaterialX material scripting: a minimal JavaScript syntax mapped 1:1 to a
// MaterialX document.
//
//   img = new Image();
//   img.file = "textures/wood.jpg";
//   s = new StandardSurface();
//   s.base_color = img.out;
//
// Node types are not hard-coded: `new Image()` looks up the `image` NodeDefs of
// the loaded MaterialX libraries when it runs, and its inputs/outputs come from
// the selected NodeDef. Polymorphic nodes take an optional output type or
// NodeDef name: `new Mix("float")`, `new Mix("ND_mix_color3_color3")`.
// A `surfacematerial` is added on export when the script defines none.

import { parse as parseJavaScript, type Node as AcornNode } from 'acorn';
import { MATERIALX_DEFAULT_LIBRARY_FILES } from './libraries.ts';
import { ENGINE_PRESET_LIBRARY_XML } from './engine-presets.ts';
import type { MidiFile } from '../music/midi.ts';
import {
  DEFAULT_ENVIRONMENT_SHADER, ENGINE_SHADER_LIBRARY_XML, validateImageShaderSettings, validateLensSettings,
  type EnvironmentShaderSettings, type ImageShaderSettings, type LightFilterSettings,
} from './engine-shaders.ts';
import { MATERIALX_CLOCK_INPUT, type ResolvedGraph } from './graph.ts';
import { compileDeformerField, type FieldSource } from './deformer-field.ts';
import { loadNanoVdbVector, type NanoVdbVectorGrid } from '../assets/nanovdb.ts';
import { customAovView, type CustomAovKind, type PathTraceView } from '../render/pathtracing/display.ts';
import {
  OBJECT_PROPERTIES, SCRIPT_BOOLEAN_OPERATIONS, SCRIPT_PRIMITIVES, SHAPE_DEFAULTS, TRANSLATE_KEYED, VISIBILITY_KEYED, SCALE_KEYED,
  checkShapeSetting, isScriptLight, stageObjectShape, writeStageUsda,
  type BooleanOperation, type PrimitiveParameter, type StageInstancer, type StageMaterial, type StageObject,
} from './script-scene.ts';
import { extrusionMesh, tubeMesh, type ExtrusionSettings, type TubeSettings } from '../scene/shape-mesh.ts';
import { VIEWER_RESOLUTIONS } from '../render/resolutions.ts';
import { checkPrimitiveShape, deformMesh, primitiveMesh, type PrimitiveAxis, type PrimitiveShape, type VertexDeformer } from '../scene/primitives.ts';
import { DEFORMER_DEFAULTS, deformerAtTime, deformerKeyframes, deformPosition, validateDeformer, type Deformer, type DeformerKind } from '../scene/deformers.ts';
import type { RawMesh } from '../geometry/prepare.ts';
import type { ViewClickEvent, ViewKeyEvent } from '../scene/orbit-camera.ts';
import { booleanMesh, transformRawMesh } from '../scene/boolean.ts';
import { transformPoint } from '../scene/transforms.ts';
import { validateParticleSimulation, type ParticleSimulation } from '../render/particle-compute.ts';
import { createHairMesh, HAIR_DEFAULTS, validateHairSettings, type HairSettings } from '../scene/hair.ts';
import {
  MAX_SOUND_EMITTERS, SOUND_SHADER_DEFAULTS, SOUND_SHADER_PROPERTIES, validateSoundShader, validateSoundShaderProperty,
  type SoundEmitterKey, type SoundShaderDefinition, type SoundShaderInput, type SoundShaderProperty, type SoundVector,
} from '../music/sound-shader.ts';
import {
  AUDIO_ANALYSIS_RATE, AUDIO_BANDS, audioAnalysisFrames, audioAnalysisSeconds, audioFrequency, audioLevelAt, audioSpectrumAt,
  type SoundAnalysis,
} from '../music/sound-analysis.ts';
import { ROOM_BANDS_HZ, ROOM_DEFAULTS, type RoomResponse } from '../music/room-acoustics.ts';
import {
  MAX_SOUND_IMPACT_SOURCES, SOUND_MATERIAL_NAMES, soundMaterial, soundMaterialName, validateSoundMaterial,
  type SoundMaterial, type SoundMaterialName,
} from '../music/sound-impact.ts';
import {
  DEFAULT_SDF_RESOLUTION, MAX_SDF_RESOLUTION, MIN_SDF_RESOLUTION, sdfToMesh, validateSdfBounds,
  type SdfBounds, type SdfDistanceFunction,
} from '../scene/sdf.ts';
import {
  IMPLICIT_DEFAULTS, implicitProxyMesh, validateImplicitCode, validateImplicitSettings, type ImplicitSurfaceSettings,
} from '../scene/implicit.ts';
import {
  SIMULATION_DEFAULTS, simulationKey, validateSimulationProperty, validateSimulationSettings, type SimulationInput,
} from '../scene/simulation.ts';

const IMPLICIT_SETTING_PROPERTIES = ['maxSteps', 'precision', 'stepScale', 'normalEpsilon', 'follow'] as const;

export type ScriptValue = number | boolean | string | readonly number[];

export interface ScriptPortDef {
  name: string;
  type: string;
  default?: ScriptValue;
  defaultGeomProp?: string;
  unit?: string;
  unitType?: string;
  colorSpace?: string;
  doc?: string;
  /** Allowed values of string inputs. */
  enum?: readonly string[];
  /** UI range from `uimin`/`uisoftmin` and `uimax`/`uisoftmax`. */
  min?: number;
  max?: number;
}

export interface ScriptNodeDef {
  /** NodeDef name, e.g. `ND_mix_color3`. */
  name: string;
  /** MaterialX node category, e.g. `mix`. */
  category: string;
  /** Class name used in scripts, e.g. `Mix`. */
  className: string;
  doc?: string;
  inputs: readonly ScriptPortDef[];
  outputs: readonly ScriptPortDef[];
}

/** MaterialX node type of a node instance: its output type, or `multioutput`. */
export function nodeType(def: ScriptNodeDef): string {
  return def.outputs.length === 1 ? def.outputs[0]!.type : 'multioutput';
}

/** `standard_surface` → `StandardSurface`; already capitalized categories are kept. */
export function scriptClassName(category: string): string {
  if (/^[A-Z]/.test(category)) return category.replace(/[^\w$]/g, '_');
  return category.split(/[_\W]+/).filter(Boolean).map(part => part[0]!.toUpperCase() + part.slice(1)).join('');
}

export class ScriptError extends Error {
  constructor(message: string, readonly line?: number) {
    super(message);
    this.name = 'ScriptError';
  }
}

const VECTOR_SIZE: Readonly<Record<string, number>> = {
  vector2: 2, color3: 3, vector3: 3, color4: 4, vector4: 4, matrix33: 9, matrix44: 16,
};
type DensityPoint = { world: readonly number[]; object: readonly number[] };
type DensityFunction = (point: DensityPoint) => number;
const compileDensity = (root: ScriptNode, output: string): DensityFunction => {
  const visiting = new Set<ScriptNode>();
  type Eval = (point: DensityPoint) => ScriptValue;
  const compile = (node: ScriptNode, outputName: string): Eval => {
    if (visiting.has(node)) throw new ScriptError('Scatter density graph contains a cycle.');
    visiting.add(node);
    const input = (name: string): Eval => {
      const assigned = node.inputs.get(name);
      if (assigned && 'node' in assigned) return compile(assigned.node, assigned.output);
      const value = assigned?.value ?? inputDef(node, name).default;
      if (value === undefined) throw new ScriptError(`${node.name}.${name} has no default value.`);
      return () => value;
    };
    const scalar = (name: string): DensityFunction => {
      const evaluate = input(name);
      return point => {
        const value = evaluate(point);
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new ScriptError(`${node.name}.${name} must evaluate to a finite float.`);
        return value;
      };
    };
    let evaluate: Eval;
    const category = node.def.category;
    if (category === 'position' && nodeType(node.def) === 'vector3' && outputName === 'out') {
      const space = input('space');
      const value = space({ world: [0, 0, 0], object: [0, 0, 0] });
      if (value !== 'world' && value !== 'object') throw new ScriptError('Scatter density position supports only object and world space.');
      evaluate = point => point[value];
    } else if (category === 'separate3' && ['outx', 'outy', 'outz'].includes(outputName) &&
        node.def.inputs.find(port => port.name === 'in')?.type === 'vector3') {
      const source = input('in'), index = ['outx', 'outy', 'outz'].indexOf(outputName);
      evaluate = point => {
        const value = source(point);
        if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) throw new ScriptError('Scatter density separate3 expects a finite vector3.');
        return value[index]!;
      };
    } else if (nodeType(node.def) === 'float' && outputName === 'out' && category === 'constant') {
      evaluate = scalar('value');
    } else if (nodeType(node.def) === 'float' && outputName === 'out' && ['add', 'subtract', 'multiply', 'divide', 'min', 'max'].includes(category)) {
      const a = scalar('in1'), b = scalar('in2');
      evaluate = point => {
        const x = a(point), y = b(point);
        switch (category) {
          case 'add': return x + y;
          case 'subtract': return x - y;
          case 'multiply': return x * y;
          case 'divide': return x / y;
          case 'min': return Math.min(x, y);
          default: return Math.max(x, y);
        }
      };
    } else if (nodeType(node.def) === 'float' && outputName === 'out' && category === 'clamp') {
      const value = scalar('in'), low = scalar('low'), high = scalar('high');
      evaluate = point => Math.min(high(point), Math.max(low(point), value(point)));
    } else {
      throw new ScriptError(`Scatter density graph does not support ${node.def.name}.${outputName}.`);
    }
    visiting.delete(node);
    return evaluate;
  };
  const evaluate = compile(root, output);
  return point => {
    const value = evaluate(point);
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
      throw new ScriptError('Scatter density must evaluate to a finite float in [0, 100].');
    }
    return value;
  };
};

const VALUE_TYPES = new Set(['float', 'integer', 'boolean', 'string', 'filename', ...Object.keys(VECTOR_SIZE)]);

/** Whether inputs of `type` accept literal values (closures and shaders only accept connections). */
export function acceptsValue(type: string): boolean {
  return VALUE_TYPES.has(type);
}

/** Convert a script value to an input type; numbers broadcast to vectors and colors. */
export function coerceValue(value: unknown, type: string, label: string): ScriptValue {
  const size = VECTOR_SIZE[type];
  if (size) {
    if (typeof value === 'number' && Number.isFinite(value)) return new Array<number>(size).fill(value);
    if (Array.isArray(value) && value.length === size && value.every(v => typeof v === 'number' && Number.isFinite(v))) {
      return [...value] as number[];
    }
    throw new ScriptError(`${label} expects ${type}: a number or an array of ${size} numbers.`);
  }
  switch (type) {
    case 'float':
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      break;
    case 'integer':
      if (typeof value === 'number' && Number.isInteger(value)) return value;
      break;
    case 'boolean':
      if (typeof value === 'boolean') return value;
      break;
    case 'string':
    case 'filename':
      if (typeof value === 'string') return value;
      break;
    default:
      throw new ScriptError(`${label} (${type}) only accepts a connection, e.g. ${label} = node.out.`);
  }
  throw new ScriptError(`${label} expects ${type === 'filename' ? 'a string' : `a ${type}`}.`);
}

function parseValue(text: string, type: string, label: string): ScriptValue {
  if (VECTOR_SIZE[type]) {
    const components = text.split(',').map(part => Number(part.trim()));
    // A single component is broadcast, as for numbers assigned in scripts.
    return coerceValue(components.length === 1 ? components[0] : components, type, label);
  }
  if (type === 'float' || type === 'integer') return coerceValue(text.trim() === '' ? NaN : Number(text), type, label);
  if (type === 'boolean') return coerceValue(text === 'true' ? true : text === 'false' ? false : text, type, label);
  return coerceValue(text, type, label);
}

// ---------------------------------------------------------------------------
// Minimal XML reader (elements and attributes) shared by NodeDef and document parsing.

interface XmlElement {
  tag: string;
  attributes: Map<string, string>;
  children: XmlElement[];
}

const unescapeXml = (text: string): string => text
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function parseXml(xml: string): XmlElement {
  const root: XmlElement = { tag: '#document', attributes: new Map(), children: [] };
  const stack = [root];
  const body = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  for (const match of body.matchAll(/<\s*(\/)?\s*([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/)?\s*>/g)) {
    const [, closing, tag, attributeText, selfClosing] = match;
    if (closing) {
      if (stack.length < 2 || stack.at(-1)!.tag !== tag) throw new ScriptError(`Invalid XML: unexpected </${tag}>.`);
      stack.pop();
      continue;
    }
    const attributes = new Map<string, string>();
    for (const [, key, double, single] of (attributeText ?? '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attributes.set(key!, unescapeXml(double ?? single ?? ''));
    }
    const element: XmlElement = { tag: tag!, attributes, children: [] };
    stack.at(-1)!.children.push(element);
    if (!selfClosing) stack.push(element);
  }
  if (stack.length !== 1) throw new ScriptError(`Invalid XML: <${stack.at(-1)!.tag}> is not closed.`);
  return root;
}

function materialxRoot(xml: string): XmlElement {
  const root = parseXml(xml).children.find(element => element.tag.toLowerCase() === 'materialx');
  if (!root) throw new ScriptError('Not a MaterialX document: <materialx> root is missing.');
  return root;
}

function serializeXml(element: XmlElement, indent = ''): string {
  const attributes = [...element.attributes].map(([key, value]) => ` ${key}="${escapeXml(value)}"`).join('');
  if (!element.children.length) return `${indent}<${element.tag}${attributes} />`;
  return [
    `${indent}<${element.tag}${attributes}>`,
    ...element.children.map(child => serializeXml(child, `${indent}  `)),
    `${indent}</${element.tag}>`,
  ].join('\n');
}

async function fetchTextOrThrow(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response.text();
}

/**
 * Replace the `<xi:include>` elements of a MaterialX document by the elements of the included
 * documents (recursively, each document once). Included `fileprefix`es become absolute so their
 * textures still resolve against the included file's directory.
 */
export async function inlineIncludes(
  xml: string, baseUrl: string, fetchText: (url: string) => Promise<string> = fetchTextOrThrow,
): Promise<string> {
  if (!/<xi:include\b/.test(xml)) return xml;
  const root = materialxRoot(xml);
  const visited = new Set<string>([new URL(baseUrl).href]);
  const absolutePrefixes = (element: XmlElement, directory: string): XmlElement => {
    const attributes = new Map(element.attributes);
    const prefix = attributes.get('fileprefix');
    if (prefix !== undefined) attributes.set('fileprefix', new URL(prefix, directory).href);
    return { ...element, attributes, children: element.children.map(child => absolutePrefixes(child, directory)) };
  };
  const expand = async (element: XmlElement, base: string): Promise<XmlElement[]> => {
    const children: XmlElement[] = [];
    for (const child of element.children) {
      if (child.tag !== 'xi:include') {
        children.push(child);
        continue;
      }
      const href = child.attributes.get('href');
      if (!href) throw new ScriptError('<xi:include> has no href.');
      const url = new URL(href, base).href;
      // MaterialX reads a document once; this also stops include cycles.
      if (visited.has(url)) continue;
      visited.add(url);
      const included = materialxRoot(await fetchText(url));
      const directory = new URL('.', url).href;
      const inherited = new URL(included.attributes.get('fileprefix') ?? '', directory).href;
      for (const element of await expand(included, url)) {
        const absolute = absolutePrefixes(element, directory);
        if (!absolute.attributes.has('fileprefix') && element.tag !== 'xi:include') absolute.attributes.set('fileprefix', inherited);
        children.push(absolute);
      }
    }
    return children;
  };
  const inlined: XmlElement = { ...root, attributes: new Map(root.attributes), children: await expand(root, baseUrl) };
  inlined.attributes.delete('xmlns:xi');
  return `<?xml version="1.0"?>\n${serializeXml(inlined)}\n`;
}

// ---------------------------------------------------------------------------
// NodeDef library

/** Output types tried, in order, when a polymorphic node is created without a type. */
const TYPE_PREFERENCE = ['color3', 'float', 'vector3', 'color4', 'vector2', 'vector4', 'integer', 'boolean'];

export class ScriptLibrary {
  readonly #byCategory = new Map<string, ScriptNodeDef[]>();
  readonly #byClass = new Map<string, string>();
  readonly #byName = new Map<string, ScriptNodeDef>();

  /**
   * `defs` are the selectable variants; `versions` are older NodeDef versions, only resolved by
   * explicit NodeDef name (e.g. documents pinning `ND_standard_surface_surfaceshader_100`).
   */
  constructor(defs: Iterable<ScriptNodeDef>, versions: Iterable<ScriptNodeDef> = []) {
    for (const def of versions) this.#byName.set(def.name, def);
    for (const def of defs) {
      this.#byName.set(def.name, def);
      const variants = this.#byCategory.get(def.category) ?? [];
      variants.push(def);
      this.#byCategory.set(def.category, variants);
      if (!this.#byClass.has(def.className)) this.#byClass.set(def.className, def.category);
    }
    const rank = (def: ScriptNodeDef): number => {
      const index = TYPE_PREFERENCE.indexOf(nodeType(def));
      return index < 0 ? TYPE_PREFERENCE.length : index;
    };
    for (const variants of this.#byCategory.values()) {
      variants.sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name));
    }
  }

  /** Script class names, sorted. */
  get classNames(): string[] {
    return [...this.#byClass.keys()].sort((a, b) => a.localeCompare(b));
  }

  /** All NodeDefs addressable by name, including older versions. */
  get namedDefinitions(): readonly ScriptNodeDef[] {
    return [...this.#byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Category for a script class name (`Mix`). */
  categoryOf(className: string): string | undefined {
    return this.#byClass.get(className);
  }

  variants(category: string): readonly ScriptNodeDef[] {
    return this.#byCategory.get(category) ?? [];
  }

  /** NodeDef for `category`: by NodeDef name, by output type, or the preferred variant. */
  resolve(category: string, variant?: string): ScriptNodeDef {
    const variants = this.variants(category);
    if (!variants.length) throw new ScriptError(`Unknown node type "${category}".`);
    if (variant === undefined) return variants[0]!;
    const named = this.#byName.get(variant);
    const def = variant.startsWith('ND_')
      ? (named?.category === category ? named : undefined)
      : variants.find(candidate => nodeType(candidate) === variant);
    if (!def) {
      const types = [...new Set(variants.map(nodeType))].join(', ');
      throw new ScriptError(`${scriptClassName(category)} has no variant "${variant}". Types: ${types}.`);
    }
    return def;
  }

  /** Argument for `new Class(...)` that selects `def`, or `undefined` for the preferred variant. */
  variantArgument(def: ScriptNodeDef): string | undefined {
    const variants = this.variants(def.category);
    if (variants[0] === def) return undefined;
    return variants.find(candidate => nodeType(candidate) === nodeType(def)) === def ? nodeType(def) : def.name;
  }

  /** Script constructor argument for `def`: a primitive or boolean operator of the same class name
   *  (`Volume`, `Difference`) only builds the MaterialX node when given its type, so the preferred
   *  variant is named too. */
  constructorArgument(def: ScriptNodeDef): string | undefined {
    return this.variantArgument(def) ?? (Object.hasOwn(SCRIPT_PRIMITIVES, def.className)
      || Object.hasOwn(SCRIPT_BOOLEAN_OPERATIONS, def.className) ? nodeType(def) : undefined);
  }

  /** Read every `<nodedef>` of MaterialX library documents, resolving `inherit` and versions. */
  static fromXml(texts: Iterable<string>): ScriptLibrary {
    const elements = new Map<string, XmlElement>();
    for (const text of texts) {
      for (const element of materialxRoot(text).children) {
        const name = element.attributes.get('name');
        if (element.tag === 'nodedef' && name && element.attributes.get('node')) elements.set(name, element);
      }
    }
    const { defs, versions } = readNodeDefs(elements);
    return new ScriptLibrary(defs, versions);
  }
}

/** ScriptNodeDefs of `<nodedef>` elements by name, resolving `inherit`; older versions are returned apart. */
function readNodeDefs(elements: ReadonlyMap<string, XmlElement>): { defs: ScriptNodeDef[]; versions: ScriptNodeDef[] } {
  const ports = (element: XmlElement, tag: 'input' | 'output', seen = new Set<string>()): Map<string, ScriptPortDef> => {
    const parentName = element.attributes.get('inherit');
    const parent = parentName && !seen.has(parentName) ? elements.get(parentName) : undefined;
    const result = parent ? ports(parent, tag, new Set([...seen, parentName!])) : new Map<string, ScriptPortDef>();
    for (const child of element.children) {
      const name = child.attributes.get('name');
      const type = child.attributes.get('type');
      if (child.tag !== tag || !name || !type) continue;
      const port: ScriptPortDef = { name, type };
      const defaultGeomProp = child.attributes.get('defaultgeomprop');
      const unit = child.attributes.get('unit');
      const unitType = child.attributes.get('unittype');
      const colorSpace = child.attributes.get('colorspace');
      if (defaultGeomProp !== undefined) port.defaultGeomProp = defaultGeomProp;
      if (unit !== undefined) port.unit = unit;
      if (unitType !== undefined) port.unitType = unitType;
      if (colorSpace !== undefined) port.colorSpace = colorSpace;
      const value = child.attributes.get(tag === 'input' ? 'value' : 'default');
      if (value !== undefined && acceptsValue(type)) {
        try { port.default = parseValue(value, type, name); } catch { /* keep the port without a default */ }
      }
      const doc = child.attributes.get('doc');
      if (doc) port.doc = doc;
      const options = child.attributes.get('enum');
      if (options && (type === 'string' || type === 'filename')) port.enum = options.split(',').map(option => option.trim());
      const min = Number(child.attributes.get('uimin') ?? child.attributes.get('uisoftmin') ?? NaN);
      const max = Number(child.attributes.get('uimax') ?? child.attributes.get('uisoftmax') ?? NaN);
      if (Number.isFinite(min)) port.min = min;
      if (Number.isFinite(max)) port.max = max;
      result.set(name, port);
    }
    return result;
  };
  // Keep only the default version when a node declares several versions.
  const defaults = new Set<string>();
  for (const element of elements.values()) {
    if (element.attributes.get('isdefaultversion') === 'true') defaults.add(element.attributes.get('node')!);
  }
  const defs: ScriptNodeDef[] = [];
  const versions: ScriptNodeDef[] = [];
  const nodeDoc = (element: XmlElement, seen = new Set<string>()): string | undefined => {
    const own = element.attributes.get('doc');
    if (own) return own;
    const parentName = element.attributes.get('inherit');
    if (!parentName || seen.has(parentName)) return undefined;
    const parent = elements.get(parentName);
    return parent ? nodeDoc(parent, new Set([...seen, parentName])) : undefined;
  };
  for (const [name, element] of elements) {
    const category = element.attributes.get('node')!;
    const outputs = [...ports(element, 'output').values()];
    const legacyType = element.attributes.get('type');
    if (!outputs.length && legacyType) outputs.push({ name: 'out', type: legacyType });
    if (!outputs.length) continue;
    const doc = nodeDoc(element);
    const def: ScriptNodeDef = {
      name, category, className: scriptClassName(category),
      inputs: [...ports(element, 'input').values()], outputs,
      ...(doc ? { doc } : {}),
    };
    const olderVersion = defaults.has(category) && element.attributes.has('version') &&
      element.attributes.get('isdefaultversion') !== 'true';
    (olderVersion ? versions : defs).push(def);
  }
  return { defs, versions };
}

/** Library documents containing NodeDefs (targets and nodegraph implementations are skipped). */
export const SCRIPT_LIBRARY_FILES: readonly string[] = MATERIALX_DEFAULT_LIBRARY_FILES
  .filter(file => !file.startsWith('targets/') && !file.endsWith('_ng.mtlx'));

/** Fetch the MaterialX libraries under `rootUrl` and read their NodeDefs. */
export async function loadScriptLibrary(
  rootUrl: string, fetchText: (url: string) => Promise<string> = fetchTextOrThrow,
): Promise<ScriptLibrary> {
  const base = rootUrl.replace(/\/+$/, '');
  return ScriptLibrary.fromXml([
    ...await Promise.all(SCRIPT_LIBRARY_FILES.map(file => fetchText(`${base}/${file}`))),
    ENGINE_SHADER_LIBRARY_XML,
  ]);
}

// ---------------------------------------------------------------------------
// Graph

export interface ScriptNode {
  name: string;
  def: ScriptNodeDef;
  /** Assigned inputs in assignment order. */
  inputs: Map<string, ScriptInput>;
  /** MaterialX `colorspace` attribute, e.g. `srgb_texture` for color textures. */
  colorspace?: string;
  /** Script line that created the node, when it comes from `runScript`. */
  line?: number;
}

export type ScriptInput = { value: ScriptValue } | { node: ScriptNode; output: string };

export interface ScriptGraph {
  nodes: ScriptNode[];
}

/** Standard MaterialX color spaces, offered for the `colorspace` node attribute. */
export const MATERIALX_COLORSPACES: readonly string[] = [
  'srgb_texture', 'lin_rec709', 'g22_rec709', 'gamma22', 'g18_rec709', 'acescg', 'lin_ap1', 'g22_ap1', 'g18_ap1',
  'lin_srgb', 'adobergb', 'lin_adobergb', 'srgb_displayp3', 'lin_displayp3',
  'lin_ap0_scene', 'lin_rec2020_scene', 'lin_ciexyzd65_scene', 'srgb_ap1_scene', 'data',
];

/** Whether `name` is the node's `colorspace` attribute rather than one of its inputs. */
export function isColorspaceAttribute(def: ScriptNodeDef, name: string): boolean {
  return name === 'colorspace' && !def.inputs.some(port => port.name === name);
}

function inputDef(node: ScriptNode, name: string): ScriptPortDef {
  const input = node.def.inputs.find(port => port.name === name);
  if (!input) {
    throw new ScriptError(`${node.def.className} (${node.def.name}) has no input "${name}". Inputs: ${node.def.inputs.map(port => port.name).join(', ')}.`);
  }
  return input;
}

const OUTPUT = Symbol('scriptOutput');
interface OutputRef { readonly [OUTPUT]: { node: ScriptNode; output: ScriptPortDef } }
/** A comparison involving node outputs, turned into a node where it is used. */
const COMPARISON = Symbol('scriptComparison');
interface Comparison { readonly [COMPARISON]: { operator: string; left: unknown; right: unknown } }

function outputRef(node: ScriptNode, output: ScriptPortDef): OutputRef {
  const ref = { [OUTPUT]: { node, output }, toString: () => `${node.name}.${output.name}` };
  // Assigning a property of an output would otherwise be silently ignored.
  return new Proxy(ref, {
    set: (_target, key) => {
      throw new ScriptError(`${node.name}.${output.name} is a node output: "${String(key)}" must be set on ${node.name} itself.`);
    },
  }) as OutputRef;
}

function connect(node: ScriptNode, name: string, source: ScriptNode, output: ScriptPortDef): void {
  const input = inputDef(node, name);
  if (output.type !== input.type) {
    throw new ScriptError(`${node.name}.${name} expects ${input.type} but ${source.name}.${output.name} is ${output.type}.`);
  }
  node.inputs.set(name, { node: source, output: output.name });
}

/** Line of the failing statement in a script run by `runScript`, when the engine reports it. */
function errorLine(error: unknown): number | undefined {
  const match = /<anonymous>:(\d+):\d+/.exec(error instanceof Error ? error.stack ?? '' : '');
  // `new Function` adds two header lines and the `with` wrapper one more.
  return match ? Math.max(1, Number(match[1]) - 3) : undefined;
}

type AstNode = AcornNode & Record<string, unknown>;
const isAstNode = (value: unknown): value is AstNode =>
  typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string' &&
  typeof (value as { start?: unknown }).start === 'number';
const ARITHMETIC = new Set(['+', '-', '*', '/', '%', '**']);
const COMPARISONS = new Set(['>', '>=', '<', '<=', '==', '===', '!=', '!==']);

/**
 * Rewrite a script for `runScript`: arithmetic operators become `__mx.op(...)` calls (which build
 * math nodes when an operand is a node output) and `const`/`let`/`var` are dropped so assignments
 * name their nodes. Lines are preserved, so error lines still match the source.
 *
 * `instrument` prefixes each statement of a statement list with `__mx.line(n);` (current line,
 * stop requests), or with `await __mx.step(n);` where `await` is allowed, so a debugger can pause.
 */
export function transformScript(code: string, instrument?: 'line' | 'step'): string {
  let program: AstNode;
  try {
    program = parseJavaScript(code, {
      ecmaVersion: 'latest', sourceType: 'script', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, locations: true,
    }) as unknown as AstNode;
  } catch (error) {
    const line = (error as { loc?: { line?: number } }).loc?.line;
    throw new ScriptError(`Syntax error: ${error instanceof Error ? error.message.replace(/ \(\d+:\d+\)$/, '') : String(error)}`, line);
  }
  const loopHeads = new Set<unknown>();
  const statementTests = new Set<unknown>();
  const children = (node: AstNode): AstNode[] => Object.entries(node)
    .filter(([key]) => key !== 'loc')
    .flatMap(([, value]) => Array.isArray(value) ? value.filter(isAstNode) : isAstNode(value) ? [value] : [])
    .sort((a, b) => a.start - b.start);
  const containsAwait = (node: AstNode): boolean => node.type === 'AwaitExpression' ||
    (!/Function/.test(node.type) && children(node).some(containsAwait));
  const emitFrom = (node: AstNode, start: number): string => {
    let text = '';
    let position = start;
    for (const child of children(node)) {
      if (child.start < start) continue;
      text += code.slice(position, child.start) + emit(child);
      position = child.end;
    }
    return text + code.slice(position, node.end);
  };
  const statements = new Set<unknown>();
  // Whether the innermost function may `await` (the script body runs as an async function).
  const asyncContext: boolean[] = [true];
  const emit = (node: AstNode): string => {
    let prefix = '';
    if (statements.delete(node)) {
      const line = (node['loc'] as { start: { line: number } }).start.line;
      prefix = instrument === 'step' && asyncContext.at(-1) ? `await __mx.step(${line});` : `__mx.line(${line});`;
    }
    if (instrument) {
      const list = node.type === 'SwitchCase' ? node['consequent'] : ['Program', 'BlockStatement', 'StaticBlock'].includes(node.type) ? node['body'] : undefined;
      if (Array.isArray(list)) for (const statement of list) statements.add(statement);
    }
    const isFunction = /Function/.test(node.type);
    if (isFunction) asyncContext.push(node['async'] === true);
    try {
      return prefix + emitNode(node);
    } finally {
      if (isFunction) asyncContext.pop();
    }
  };
  const emitNode = (node: AstNode): string => {
    if (statementTests.delete(node)) return `__mx.test(${emit(node)})`;
    // `{ name }`: key and value share one source span, which must be emitted once.
    if (node.type === 'Property' && node['shorthand']) return code.slice(node.start, node.end);
    const operator = node['operator'] as string | undefined;
    if (node.type === 'BinaryExpression' && ARITHMETIC.has(operator!)) {
      return `__mx.op(${JSON.stringify(operator)}, ${emit(node['left'] as AstNode)}, ${emit(node['right'] as AstNode)})`;
    }
    if (node.type === 'BinaryExpression' && COMPARISONS.has(operator!)) {
      return `__mx.cmp(${JSON.stringify(operator!.replace(/^(==|!=)=$/, '$1'))}, ${emit(node['left'] as AstNode)}, ${emit(node['right'] as AstNode)})`;
    }
    if (node.type === 'UnaryExpression' && operator === '-') return `__mx.neg(${emit(node['argument'] as AstNode)})`;
    if (node.type === 'UnaryExpression' && operator === '!') return `__mx.not(${emit(node['argument'] as AstNode)})`;
    // Branches become thunks so plain values keep JavaScript's lazy evaluation; `await` cannot cross them.
    if (node.type === 'LogicalExpression' && (operator === '&&' || operator === '||') && !containsAwait(node['right'] as AstNode)) {
      return `__mx.${operator === '&&' ? 'and' : 'or'}(${emit(node['left'] as AstNode)}, () => (${emit(node['right'] as AstNode)}))`;
    }
    if (node.type === 'ConditionalExpression' && !containsAwait(node['consequent'] as AstNode) && !containsAwait(node['alternate'] as AstNode)) {
      return `__mx.cond(${emit(node['test'] as AstNode)}, () => (${emit(node['consequent'] as AstNode)}), () => (${emit(node['alternate'] as AstNode)}))`;
    }
    if (node.type === 'AssignmentExpression' && operator !== '=' && ARITHMETIC.has(operator!.slice(0, -1))) {
      const target = emit(node['left'] as AstNode);
      return `${target} = __mx.op(${JSON.stringify(operator!.slice(0, -1))}, ${target}, ${emit(node['right'] as AstNode)})`;
    }
    // Statement conditions are evaluated while the script runs: reject per-pixel values there.
    if (['IfStatement', 'WhileStatement', 'DoWhileStatement', 'ForStatement'].includes(node.type) && isAstNode(node['test'])) {
      statementTests.add(node['test']);
    }
    if (node.type === 'ForStatement') loopHeads.add(node['init']);
    if (node.type === 'ForInStatement' || node.type === 'ForOfStatement') loopHeads.add(node['left']);
    const declarations = node['declarations'] as AstNode[] | undefined;
    if (node.type === 'VariableDeclaration' && !loopHeads.has(node) &&
        declarations!.every(declarator => declarator['init'] && (declarator['id'] as AstNode).type === 'Identifier')) {
      return emitFrom(node, declarations![0]!.start);
    }
    return emitFrom(node, node.start);
  };
  return emit(program);
}

const OPERATOR_NODES: Readonly<Record<string, string>> = {
  '+': 'add', '-': 'subtract', '*': 'multiply', '/': 'divide', '%': 'modulo', '**': 'power',
};
const COMMUTATIVE = new Set(['add', 'multiply', 'min', 'max']);
/** `Math` functions that build MaterialX nodes when an argument is a node output. */
export const MATH_NODES: Readonly<Record<string, string>> = {
  sin: 'sin', cos: 'cos', tan: 'tan', asin: 'asin', acos: 'acos', atan2: 'atan2', abs: 'absval', floor: 'floor',
  ceil: 'ceil', round: 'round', sqrt: 'sqrt', exp: 'exp', log: 'ln', pow: 'power', min: 'min', max: 'max', sign: 'sign',
};

/** Path-tracing views selectable with `render.view` (src/render/pathtracing/display.ts). */
export const RENDER_VIEWS = ['beauty', 'albedo', 'normal', 'depth', 'variance', 'emission', 'transmission'] as const;

export interface RenderSetting {
  doc: string;
  values?: readonly (string | number)[];
  kind?: 'boolean' | 'number' | 'integer';
  min?: number;
  max?: number;
}

/** Render settings scripts can read and write through `render.<name>`, with their allowed values. */
export const RENDER_SETTINGS: Readonly<Record<string, RenderSetting>> = {
  backend: { doc: 'Moteur de rendu', values: ['raster', 'pathtracing'] },
  // Read on access: a module-load reference is undefined when static chunks initialize in a cycle.
  resolution: { doc: 'Résolution du rendu', get values() { return VIEWER_RESOLUTIONS; } },
  depth: { doc: 'Profondeur du path tracing (0 à 64)', kind: 'integer', min: 0, max: 64 },
  quality: { doc: 'Qualité raster', values: ['interactive', 'reference'] },
  environment: { doc: 'Éclairage par l’environnement', kind: 'boolean' },
  denoise: { doc: 'Débruitage du path tracing', kind: 'boolean' },
  exposure: { doc: 'Exposition (EV)', kind: 'number' },
  tonemap: { doc: 'Tonemapping', values: ['none', 'reinhard', 'acesFilmic'] },
  view: { doc: 'Affichage du path tracing (rendu final ou AOV)', values: RENDER_VIEWS },
  adaptive: { doc: 'Échantillonnage adaptatif', kind: 'boolean' },
  noiseTarget: { doc: 'Cible de bruit relative (0,005 à 0,25)', kind: 'number', min: 0.005, max: 0.25 },
  stopOnConvergence: { doc: 'Arrêt automatique à la cible de bruit', kind: 'boolean' },
  timeBudget: { doc: 'Budget de temps actif en secondes (0 : illimité)', kind: 'number', min: 0 },
  paused: { doc: 'Pause de l’accumulation', kind: 'boolean' },
  compare: { doc: 'Comparaison brut/débruité (en pause, débruitage actif)', kind: 'boolean' },
  temporalHistory: { doc: 'Échantillons gardés après un changement dynamique (0 : relance)', kind: 'integer', min: 0 },
  memoryBudget: { doc: 'Budget mémoire GPU en Mio (0 : sans budget)', kind: 'number', min: 0 },
};

function checkRenderSetting(name: string, value: unknown): void {
  const setting = RENDER_SETTINGS[name];
  if (!setting) throw new ScriptError(`Unknown render setting "${name}". Settings: ${Object.keys(RENDER_SETTINGS).join(', ')}.`);
  const numeric = setting.kind === 'number' || setting.kind === 'integer';
  const valid = setting.values ? setting.values.includes(value as string | number)
    : setting.kind === 'boolean' ? typeof value === 'boolean'
      : typeof value === 'number' && Number.isFinite(value) && (setting.kind !== 'integer' || Number.isInteger(value)) &&
        (setting.min === undefined || value >= setting.min) && (setting.max === undefined || value <= setting.max);
  if (!valid) {
    const range = setting.min !== undefined && setting.max !== undefined ? ` from ${setting.min} to ${setting.max}`
      : setting.min !== undefined ? ` >= ${setting.min}` : '';
    const expected = setting.values ? setting.values.map(option => JSON.stringify(option)).join(', ')
      : numeric ? `${setting.kind === 'integer' ? 'an integer' : 'a number'}${range}` : `a ${setting.kind}`;
    throw new ScriptError(`render.${name} expects ${expected}.`);
  }
}

function finiteNumbers(value: unknown, length: number | undefined, label: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || (length !== undefined && value.length !== length) ||
      !value.every(component => typeof component === 'number' && Number.isFinite(component))) {
    throw new ScriptError(`${label} expects ${length === undefined ? 'an array of' : length} finite numbers.`);
  }
  return [...value as number[]];
}

function objectPath(signature: string, value: unknown): string {
  if (typeof value !== 'string' || !value) throw new ScriptError(`${signature} expects a scene path.`);
  return value;
}

function lightChanges(value: unknown): ScriptLightChanges {
  if (typeof value !== 'object' || value === null) throw new ScriptError('setLight(light, changes) expects { intensity, exposure, color, transform, filter }.');
  const { intensity, exposure, color, transform, filter, ...extra } = value as Record<string, unknown>;
  if (Object.keys(extra).length) throw new ScriptError(`setLight: unknown fields ${Object.keys(extra).join(', ')}. Fields: intensity, exposure, color, transform, filter.`);
  const scalar = (name: string, number: unknown): number => {
    if (typeof number !== 'number' || !Number.isFinite(number)) throw new ScriptError(`setLight ${name} expects a finite number.`);
    return number;
  };
  return {
    ...(intensity !== undefined ? { intensity: scalar('intensity', intensity) } : {}),
    ...(exposure !== undefined ? { exposure: scalar('exposure', exposure) } : {}),
    ...(color !== undefined ? { color: finiteNumbers(color, 3, 'setLight color') } : {}),
    ...(transform !== undefined ? { transform: finiteNumbers(transform, 16, 'setLight transform') } : {}),
    ...(filter !== undefined ? { filter: parseLightFilterSettings(filter, 'setLight filter') } : {}),
  };
}

function parseLightFilterSettings(value: unknown, label: string): LightFilterSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ScriptError(`${label} expects { pattern, scale, rotation, softness }.`);
  }
  const filter = value as Record<string, unknown>;
  if (Object.keys(filter).some(key => !['pattern', 'scale', 'rotation', 'softness'].includes(key))) {
    throw new ScriptError(`${label} accepts only pattern, scale, rotation and softness.`);
  }
  if (filter.pattern !== 'circle' && filter.pattern !== 'stripes' && filter.pattern !== 'grid') {
    throw new ScriptError(`${label}.pattern expects "circle", "stripes" or "grid".`);
  }
  const number = (key: 'scale' | 'rotation' | 'softness'): number => {
    const component = filter[key];
    if (typeof component !== 'number' || !Number.isFinite(component)) throw new ScriptError(`${label}.${key} expects a finite number.`);
    return component;
  };
  const result: LightFilterSettings = {
    pattern: filter.pattern, scale: number('scale'), rotation: number('rotation'), softness: number('softness'),
  };
  if (result.scale < 0.1 || result.scale > 100 || Math.abs(result.rotation) > 180 || result.softness < 0.001 || result.softness > 0.5) {
    throw new ScriptError(`${label} values are outside the NodeDef ranges.`);
  }
  return result;
}

/**
 * Column-major 4x4 matrix of `{ translate, rotate, scale }`: scale, then rotations about X, Y
 * and Z in degrees, then translation.
 */
export function transformMatrix(spec: unknown): number[] {
  if (typeof spec !== 'object' || spec === null) throw new ScriptError('transform({ translate, rotate, scale }) expects an object.');
  const { translate, rotate, scale, ...extra } = spec as Record<string, unknown>;
  if (Object.keys(extra).length) throw new ScriptError(`transform: unknown fields ${Object.keys(extra).join(', ')}. Fields: translate, rotate, scale.`);
  const [tx, ty, tz] = translate === undefined ? [0, 0, 0] : finiteNumbers(translate, 3, 'transform translate');
  const [ax, ay, az] = (rotate === undefined ? [0, 0, 0] : finiteNumbers(rotate, 3, 'transform rotate')).map(degrees => degrees * Math.PI / 180);
  const [sx, sy, sz] = scale === undefined ? [1, 1, 1]
    : typeof scale === 'number' ? finiteNumbers([scale, scale, scale], 3, 'transform scale') : finiteNumbers(scale, 3, 'transform scale');
  const [cx, cy, cz] = [Math.cos(ax!), Math.cos(ay!), Math.cos(az!)];
  const [nx, ny, nz] = [Math.sin(ax!), Math.sin(ay!), Math.sin(az!)];
  // R = Rz * Ry * Rx, columns scaled by S.
  return [
    cy * cz * sx!, cy * nz * sx!, 0 - ny * sx!, 0,
    (nx * ny * cz - cx * nz) * sy!, (nx * ny * nz + cx * cz) * sy!, nx * cy * sy!, 0,
    (cx * ny * cz + nx * nz) * sz!, (cx * ny * nz - nx * cz) * sz!, cx * cy * sz!, 0,
    tx!, ty!, tz!, 1,
  ];
}

/** Path-tracing progress and resources reported by `stats()`. */
export interface ScriptStats {
  backend: string;
  /** Backend actually drawing the frames (raster after a fallback). */
  drawnBy: string;
  fallback?: string;
  pathTracer: string;
  samples: number;
  adaptive: boolean;
  paused: boolean;
  elapsed?: number;
  stopReason?: string;
  samplesPerSecond?: number;
  noise?: number;
  maxNoise?: number;
  variance?: number;
  remaining?: number;
  budgetRemaining?: number;
  time: number;
  warnings: number;
  gpuMemory: { total: number; peak: number; textures: number; buffers: number; budget?: number; textureLimit: number };
}

export interface ScriptLightChanges {
  intensity?: number;
  exposure?: number;
  color?: readonly number[];
  transform?: readonly number[];
  filter?: LightFilterSettings;
}

/** Scene of the script's primitives (see `ScriptHost.loadStage`). */
export interface ScriptStage {
  usda: string;
  materials: ReadonlyMap<string, string>;
}

export interface ScriptVideoOptions {
  start: number;
  end: number;
  fps: number;
  samples: number;
  shutter?: { open: number; close: number; steps?: number };
  /** Path tracing: runs the neural denoiser on every frame before encoding. */
  denoise?: boolean;
}

/** Viewer operations available to scripts; without a host, `runScript` only validates them. */
export interface ScriptHost {
  loadScene(entry: string): Promise<void>;
  /**
   * Show the scene built by the script's primitives: a USDA layer and the MaterialX documents it
   * references, by asset path (documents referenced by URL may be absent and are then fetched).
   */
  loadStage(stage: ScriptStage, source?: { script: string; firstLoad: boolean }): Promise<void>;
  /** Replace the current scripted stage while preserving interactive viewer state. */
  updateStage(stage: ScriptStage): Promise<void>;
  /**
   * Show the script's primitives over the scene loaded by `loadScene` (replacing the previous ones;
   * undefined removes them). Without it, primitives created after `scene()` are an error.
   */
  overlayStage?(stage: ScriptStage | undefined): Promise<void>;
  /** Changes whenever the viewer replaces its scene independently of a parameter edit. */
  sceneRevision(): number;
  objects(): readonly string[];
  renderSettings(): Readonly<Record<string, unknown>>;
  setRenderSetting(name: string, value: unknown): Promise<void>;
  setEnvironmentShader(settings: EnvironmentShaderSettings): Promise<void>;
  setImageShader(settings: ImageShaderSettings): Promise<void>;
  setPathTracingView(view: PathTraceView): Promise<void>;
  /** Bind a MaterialX document (generated `xml`, or a document `url`) to an object. */
  assignMaterial(objectPath: string, material: { xml: string } | { url: string }): Promise<void>;
  /** Restart rendering; with `samples`, resolve once that many samples are accumulated. Returns the sample count. */
  render(samples?: number): Promise<number>;
  /** Save the displayed render as a PNG image. */
  saveImage(name: string): Promise<void>;
  /** Save a text document (e.g. a MaterialX file). */
  saveText(name: string, text: string): Promise<void>;
  /** Material of an object as resolved by the engine. */
  objectMaterial(objectPath: string): { graph: ResolvedGraph; name: string } | undefined;
  /** Progress of the current render (queries answer during validation too); undefined before the viewer is ready. */
  stats(): ScriptStats | undefined;
  /** Resolve once the path tracer stops on convergence or on its time budget. */
  waitForStop(timeoutSeconds: number): Promise<void>;
  /** Render `samples` path-traced samples, spread over a shutter interval when given, and save them as a PNG. */
  capture(name: string, options: { samples: number; shutter?: { open: number; close: number; steps?: number }; denoise?: boolean }): Promise<void>;
  /** Play a sound shader on the animation timeline (undefined removes it); rejects WGSL that does not compile. */
  setSoundtrack?(sound: SoundShaderDefinition | undefined): Promise<void>;
  /** Level and spectrum of a sound shader (sound-analysis.ts), rendered on the viewer's GPU. */
  analyzeSound?(sound: SoundShaderDefinition): Promise<SoundAnalysis>;
  /** Room acoustics of the scene's visible meshes (room-acoustics.ts); positions default to the camera's eye and 1 m before it. */
  roomAcoustics?(options: { source?: SoundVector; listener?: SoundVector; rays?: number; speedOfSound?: number }): Promise<RoomResponse>;
  /** Render a time interval to a single encoded video. */
  video(name: string, options: ScriptVideoOptions, signal?: AbortSignal): Promise<void>;
  /** Save the selected path-tracing AOV as a 32-bit float PFM. */
  saveAov(name: string): Promise<void>;
  /** Save the diagnostics journal as JSON. */
  saveDiagnostics(name: string): Promise<void>;
  diagnostics(): readonly { level: string; code?: string; message: string }[];
  capabilities(): unknown;
  timeline(): { start: number; end: number; fps: number } | undefined;
  time(): number;
  setTime(time: number): Promise<void>;
  setTransform(objectPath: string, matrix?: readonly number[]): Promise<void>;
  setVisibility(objectPath: string, visible?: boolean): Promise<void>;
  lights(): readonly { path: string; type: string }[];
  setLight(lightPath: string, changes?: ScriptLightChanges): Promise<void>;
  /** Move a procedural filter between lights without resetting their other edits. */
  moveLightFilter(from: string, to: string, settings: LightFilterSettings): Promise<void>;
  /** Field of view in degrees (vertical). */
  setCamera(camera: {
    eye: readonly number[]; target: readonly number[]; fov?: number; near?: number; far?: number;
    distance?: number; projection?: 'perspective' | 'orthographic';
  }): Promise<void>;
  sceneCameras?(): readonly { path: string; projection: 'perspective' | 'orthographic' }[];
  selectSceneCamera?(path: string): Promise<void>;
  cameraViews?(): readonly { name: string }[];
  saveCameraView?(name: string): Promise<void>;
  goToCameraView?(name: string, durationSeconds?: number): Promise<void>;
  addCameraKeyframe?(time: number): Promise<void>;
  removeCameraKeyframe?(time: number): Promise<void>;
  setCameraTime?(time: number): Promise<void>;
  /** Live inputs (gridInput) of the running simulation `key` (simulationKey), without a rebuild. */
  setSimulationInputs?(key: string, values: readonly number[]): Promise<void>;
  variants(): readonly { path: string; set: string; variants: readonly string[]; selection?: string }[];
  setVariant(path: string, set: string, variant: string): Promise<void>;
  materialParameters(objectPath: string): readonly { id: string; label: string; type: string; value: readonly number[]; min?: readonly number[]; max?: readonly number[] }[];
  setMaterialParameters(objectPath: string, values: ReadonlyMap<string, readonly number[]>): Promise<void>;
  /** Current viewpoint (fov in degrees). */
  camera?(): ScriptCameraPose | undefined;
  /**
   * Interactive viewers: once the script body ends, call `session.frame` every animation frame (never
   * overlapping) and route view keys to `session.key` until `signal` aborts; rejects when a frame fails.
   * Clicks over the view go to `session.click` and the buttons of `scriptButtons` to `session.button`.
   */
  interact?(session: ScriptInteraction, signal: AbortSignal): Promise<void>;
  /** Shows the script's buttons (`addButton`) over the view, in order; an empty list removes them. */
  scriptButtons?(buttons: readonly ScriptButton[]): void;
  /** Shows the script's floating texts (`addText`) over the view, in order; an empty list removes them. */
  scriptTexts?(texts: readonly string[]): void;
  log?(message: string): void;
}

/** A button of `addButton` (`active` shows it pressed) or a drop-down list of `addChoice` (`choices`, `value`). */
export interface ScriptButton {
  id: number;
  label: string;
  active: boolean;
  choices?: readonly string[];
  value?: string;
}

export interface ScriptCameraPose {
  eye: number[];
  target: number[];
  fov: number;
  near: number;
  far: number;
  distance: number;
  projection: 'perspective' | 'orthographic';
}

/** Live callbacks registered by `onFrame` / `onKey` / `onClick` / `addButton`. */
export interface ScriptInteraction {
  /** `keys`: physical codes (KeyboardEvent.code) held over the view. */
  frame(seconds: number, keys: ReadonlySet<string>): Promise<void>;
  /** True when a handler called `preventDefault()`: the viewer's fly mode then ignores the key. */
  key(event: ViewKeyEvent): boolean;
  /** A click (press and release without dragging) over the view. */
  click(event: ViewClickEvent): void;
  /** A press on the button `id` of `ScriptHost.scriptButtons`, or the `value` chosen in its drop-down list. */
  button(id: number, value?: string): void;
}

export interface RunScriptOptions {
  host?: ScriptHost;
  /** Command-line values (`npm run script -- --arg name=value`), read by scripts as `args`. */
  args?: Readonly<Record<string, string>> | undefined;
  /** Validate viewer operations without performing them; the host still answers queries (objects, materials). */
  dryRun?: boolean;
  /** Base of relative scene, document and texture URLs (the page by default). */
  baseUrl?: string;
  /** `fileprefix` of documents generated for `assign`. */
  filePrefix?: string;
  /** Resolve packaged scene assets without changing unrelated URLs. */
  resolveAssetUrl?: (url: string) => string;
  fetchText?: (url: string) => Promise<string>;
  /** Aborting stops the script before its next statement and rejects pending viewer operations. */
  signal?: AbortSignal;
  /** Execution observer: current line, and pauses for a debugger. */
  hooks?: ScriptRunHooks;
}

/** A script variable as shown by a debugger. */
export interface ScriptVariable {
  name: string;
  value: string;
}

export interface ScriptRunHooks {
  /**
   * Called before each statement. With `pausable`, the statements of the script body and of its
   * async functions wait for a returned promise, which is how a debugger pauses.
   */
  beforeLine(line: number, variables: () => ScriptVariable[]): void | Promise<void>;
  pausable?: boolean;
}

/** Running time after which a validation (dry run) is considered an infinite loop. */
export const DRY_RUN_TIME_LIMIT_MS = 2000;

export interface ScriptRun extends ScriptGraph {
  /** Number of viewer operations (`scene`, `assign`, `render`, `save`, settings) the script requested. */
  viewerCommands: number;
  /** Messages written with `log(...)`. */
  logs: string[];
  /** Inputs explicitly declared by the script, in declaration order. */
  parameters(): readonly ScriptExposedParameter[];
  /** Apply one declared input without executing the script again. */
  setParameter(id: string, value: unknown): Promise<void>;
}

export interface ScriptExposedParameter {
  id: string;
  label: string;
  node: string;
  input: string;
  type: string;
  value: ScriptValue;
  enum?: readonly string[];
  min?: number;
  max?: number;
}

export const SCRIPT_GLOBALS: ReadonlySet<string> = new Set(['__mx', 'Math', 'scene', 'objects', 'render', 'assign', 'load', 'loadScriptModule', 'save', 'log', 'check', 'node', 'material',
  'stats', 'converge', 'capture', 'video', 'importMesh', 'loadVelocityField', 'diagnostics', 'capabilities', 'timeline', 'time', 'setTime', 'transform', 'setTransform',
  'setVisibility', 'lights', 'setLight', 'setCamera', 'sceneCameras', 'selectSceneCamera', 'cameraViews', 'saveCameraView',
  'goToCameraView', 'addCameraKeyframe', 'removeCameraKeyframe', 'setCameraTime', 'variants', 'setVariant', 'materialParameters', 'setMaterialParameters',
  'environment', 'postprocess', 'aov', 'lightFilter', 'scatter', 'expose', 'scoreImage', 'soundtrack', 'soundAnalysis', 'roomAcoustics', 'cameraPose', 'onFrame', 'onKey',
  'onClick', 'addButton', 'addChoice', 'addText', 'args', 'physics']);
/** Globals that are also natural node or variable names: assigning them shadows the global. */
const SHADOWABLE_GLOBALS = new Set(['material', 'node', 'time', 'transform', 'capture', 'args', 'physics']);
// eslint-disable-next-line @typescript-eslint/no-empty-function
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...args: string[]) => (scope: object) => Promise<unknown>;

/**
 * Execute a material script, creating nodes from `library` as they are instantiated. Arithmetic on
 * node outputs and `Math` functions build math nodes; `scene`, `render`, `assign` and `load` drive
 * the viewer through `options.host`.
 */
export async function runScript(code: string, library: ScriptLibrary, options: RunScriptOptions = {}): Promise<ScriptRun> {
  const graph: ScriptRun = { nodes: [], viewerCommands: 0, logs: [],
    parameters: () => exposedParameters(), setParameter: (id, value) => updateExposedParameter(id, value) };
  const { signal, hooks } = options;
  let currentLine = 0;
  let steps = 0;
  const started = performance.now();
  const stopped = (): ScriptError => new ScriptError('Script stopped.', currentLine || undefined);
  let abortion: Promise<never> | undefined;
  /** `promise`, rejected as soon as the script is stopped. */
  const abortable = <T>(promise: PromiseLike<T>): Promise<T> => {
    if (!signal) return Promise.resolve(promise);
    abortion ??= new Promise<never>((_, reject) => {
      if (signal.aborted) reject(stopped());
      else signal.addEventListener('abort', () => reject(stopped()), { once: true });
    });
    abortion.catch(() => {});
    return Promise.race([promise, abortion]);
  };
  // Queries (objects, renderSettings, objectMaterial) use the host even in dry runs; actions do not.
  const queries = options.host;
  const host = options.dryRun || !options.host ? undefined : !signal ? options.host : new Proxy(options.host, {
    get: (target, key) => {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (signal.aborted) throw stopped();
        const result = (value as (...values: unknown[]) => unknown).apply(target, args);
        return result && typeof (result as PromiseLike<unknown>).then === 'function' ? abortable(result as PromiseLike<unknown>) : result;
      };
    },
  });
  const baseUrl = options.baseUrl ?? (typeof document === 'undefined' ? 'http://localhost/' : document.baseURI);
  const resolveAsset = (value: string): string => options.resolveAssetUrl?.(value) ?? value;
  const resolveUrl = (value: string): string => new URL(resolveAsset(value), baseUrl).href;
  const xmlOptions: ToXmlOptions = {
    ...(options.filePrefix ? { filePrefix: options.filePrefix } : {}),
    ...(options.resolveAssetUrl ? { resolveAssetUrl: options.resolveAssetUrl } : {}),
  };
  const fetchText = options.fetchText ?? fetchTextOrThrow;
  const handles = new WeakMap<object, ScriptNode>();
  const handlesByNode = new Map<ScriptNode, object>();
  const nodeOf = (value: unknown): ScriptNode | undefined =>
    typeof value === 'object' && value !== null ? handles.get(value) : undefined;
  const pending = new Set<ScriptNode>();
  const used = new Set<string>();
  type ExposedEntry = { node: ScriptNode; port: ScriptPortDef; label?: string };
  const exposed: ExposedEntry[] = [];
  const bindings = new Map<string, {
    root: ScriptNode; apply: (target: ScriptHost, entry: ExposedEntry, value: ScriptValue, previous?: ScriptInput) => Promise<void>;
  }>();
  let boundSceneRevision: number | undefined;

  const nameNode = (node: ScriptNode, name: string): void => {
    let unique = name;
    for (let i = 2; used.has(unique); i++) unique = `${name}_${i}`;
    used.add(unique);
    node.name = unique;
    pending.delete(node);
  };

  /** The output a value designates: an output reference, a single-output node, or a comparison (as a boolean node). */
  const sourceOf = (value: unknown): { node: ScriptNode; output: ScriptPortDef } | undefined => {
    const ref = (value as Partial<OutputRef> | null)?.[OUTPUT];
    if (ref) return ref;
    const comparison = comparisonOf(value);
    if (comparison) return materialize(comparison)[OUTPUT];
    const node = nodeOf(value);
    if (!node) return undefined;
    if (node.def.outputs.length !== 1) {
      throw new ScriptError(`${node.name} has several outputs; use ${node.name}.${node.def.outputs[0]!.name} or another output.`);
    }
    return { node, output: node.def.outputs[0]! };
  };

  const assign = (node: ScriptNode, name: string, value: unknown): void => {
    const source = sourceOf(value);
    if (source) return connect(node, name, source.node, source.output);
    const input = inputDef(node, name);
    node.inputs.set(name, { value: coerceValue(value, input.type, `${node.name}.${name}`) });
  };

  const handleFor = (node: ScriptNode): object => {
    const existing = handlesByNode.get(node);
    if (existing) return existing;
    const def = node.def;
    const handle: object = new Proxy(Object.create(null) as object, {
      get: (_target, key) => {
        // `then` is probed when a handle is returned from an async function (e.g. load()).
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (key === 'toString') return () => node.name;
        if (isColorspaceAttribute(def, key)) return node.colorspace;
        const output = def.outputs.find(port => port.name === key);
        if (output && !def.inputs.some(port => port.name === key)) return outputRef(node, output);
        const input = node.inputs.get(inputDef(node, key).name);
        if (!input) return undefined;
        if ('node' in input) return outputRef(input.node, input.node.def.outputs.find(port => port.name === input.output)!);
        return input.value;
      },
      set: (_target, key, value) => {
        if (typeof key !== 'string') return false;
        if (isColorspaceAttribute(def, key)) {
          if (typeof value !== 'string') throw new ScriptError(`${node.name}.colorspace expects a color space name.`);
          node.colorspace = value;
          return true;
        }
        if (def.outputs.some(port => port.name === key) && !def.inputs.some(port => port.name === key)) {
          throw new ScriptError(`${node.name}.${key} is an output and cannot be assigned.`);
        }
        assign(node, key, value);
        if (materialNodeUsedByStage(node) || [...fieldSources].some(([handle, source]) =>
          liveObjects().some(object => object.deformers?.includes(handle)) && upstream(source.node).includes(node))) stageDirty = true;
        return true;
      },
    });
    handles.set(handle, node);
    handlesByNode.set(node, handle);
    return handle;
  };

  const createNode = (def: ScriptNodeDef): ScriptNode => {
    const node: ScriptNode = { name: def.category, def, inputs: new Map(), ...(currentLine ? { line: currentLine } : {}) };
    graph.nodes.push(node);
    pending.add(node);
    return node;
  };

  // --- Math nodes -----------------------------------------------------------
  const isNodeValue = (value: unknown): boolean => comparisonOf(value) !== undefined || sourceOf(value) !== undefined;

  // --- Conditions -------------------------------------------------------------
  const comparisonOf = (value: unknown): Comparison[typeof COMPARISON] | undefined =>
    (value as Partial<Comparison> | null)?.[COMPARISON];
  const materialized = new Map<Comparison[typeof COMPARISON], OutputRef>();
  /** A comparison as its boolean node output, created now so nodes follow the reading order. */
  const asValue = (value: unknown): unknown => {
    const comparison = comparisonOf(value);
    return comparison ? materialize(comparison) : value;
  };
  /** A comparison used as a value becomes a boolean node (once). */
  const materialize = (comparison: Comparison[typeof COMPARISON]): OutputRef => {
    let ref = materialized.get(comparison);
    if (ref) return ref;
    const { operator, left, right } = comparison;
    ref = operator === '>' ? conditionalNode('ifgreater', left, right)
      : operator === '<' ? conditionalNode('ifgreater', right, left)
        : operator === '>=' ? conditionalNode('ifgreatereq', left, right)
          : operator === '<=' ? conditionalNode('ifgreatereq', right, left)
            : operator === '==' ? conditionalNode('ifequal', left, right)
              : logicNode('not', [conditionalNode('ifequal', left, right)]);
    materialized.set(comparison, ref);
    return ref;
  };
  const scalarType = (value: unknown): string | undefined => {
    const ref = (value as Partial<OutputRef> | null)?.[OUTPUT] ?? (nodeOf(value) || comparisonOf(value) ? sourceOf(value) : undefined);
    if (ref) return ref.output.type;
    return typeof value === 'number' ? 'float' : typeof value === 'boolean' ? 'boolean' : undefined;
  };
  /** ifgreater/ifgreatereq/ifequal comparing `value1` with `value2`; without branches it outputs a boolean. */
  const conditionalNode = (category: string, value1: unknown, value2: unknown, branches?: [unknown, unknown]): OutputRef => {
    const valueTypes = [value1, value2].map(scalarType);
    const nodeValueType = [value1, value2].map(value => isNodeValue(value) ? scalarType(value) : undefined).find(Boolean);
    const valueType = nodeValueType ?? valueTypes.find(Boolean);
    if (!valueType || !['float', 'integer', 'boolean'].includes(valueType)) {
      throw new ScriptError(`Comparisons apply to float, integer or boolean values, not ${valueType ?? 'this value'}.`);
    }
    let outputType = 'boolean';
    if (branches) {
      const branchNodeType = branches.map(branch => sourceOf(branch)?.output.type).find(Boolean);
      outputType = branchNodeType ?? branches.map(branch => literalType(branch)).find(type => type && type !== 'float') ??
        branches.map(branch => literalType(branch)).find(Boolean) ?? '';
      if (!outputType) throw new ScriptError('condition ? a : b selects numbers, arrays or node outputs.');
    }
    const portType = (def: ScriptNodeDef, name: string): string | undefined => def.inputs.find(port => port.name === name)?.type;
    const def = library.variants(category).find(candidate => nodeType(candidate) === outputType &&
      portType(candidate, 'value1') === valueType && (!branches || portType(candidate, 'in1') === outputType));
    if (!def) throw new ScriptError(`No ${category} NodeDef compares ${valueType} values to select ${outputType}.`);
    const node = createNode(def);
    assign(node, 'value1', value1);
    assign(node, 'value2', value2);
    if (branches) {
      assign(node, 'in1', branches[0]);
      assign(node, 'in2', branches[1]);
    }
    return outputRef(node, def.outputs[0]!);
  };
  const logicNode = (category: string, args: unknown[]): OutputRef => {
    const def = library.variants(category)[0];
    if (!def) throw new ScriptError(`The MaterialX library has no "${category}" node.`);
    const node = createNode(def);
    args.forEach((value, i) => assign(node, def.inputs[i]!.name, value));
    return outputRef(node, def.outputs[0]!);
  };
  const literalType = (value: unknown, preferred?: string): string | undefined => {
    if (typeof value === 'number') return 'float';
    if (!Array.isArray(value) || !value.every(component => typeof component === 'number')) return undefined;
    const size = value.length;
    if (preferred && VECTOR_SIZE[preferred] === size) return preferred;
    return size === 2 ? 'vector2' : size === 3 ? 'color3' : size === 4 ? 'color4' : undefined;
  };
  const mathNode = (category: string, args: unknown[]): OutputRef => {
    if (!library.variants(category).length) throw new ScriptError(`The MaterialX library has no "${category}" node.`);
    if ((category === 'min' || category === 'max') && args.length > 2) {
      return args.slice(1).reduce<OutputRef>((left, right) => mathNode(category, [left, right]), mathNode(category, args.slice(0, 2)));
    }
    const nodeTypes = args.map(arg => sourceOf(arg)?.output.type);
    const target = nodeTypes.find(type => type && type !== 'float') ??
      args.map(arg => literalType(arg)).find(type => type && type !== 'float') ?? 'float';
    const types = args.map((arg, i) => nodeTypes[i] ?? literalType(arg, target));
    if (types.some(type => !type)) throw new ScriptError(`${category} only combines numbers, arrays and node outputs.`);
    const accepts = (port: ScriptPortDef | undefined, i: number): boolean => !!port &&
      (port.type === types[i] || (nodeTypes[i] === undefined && (types[i] === 'float' || port.type === target) && VECTOR_SIZE[port.type] !== undefined && literalType(args[i], port.type) === port.type) ||
        (nodeTypes[i] === undefined && types[i] === 'float' && (port.type === 'float' || VECTOR_SIZE[port.type] !== undefined)));
    const find = (values: unknown[]): ScriptNodeDef | undefined => library.variants(category)
      .filter(def => nodeType(def) === target && def.inputs.length >= values.length)
      .find(def => values.every((_, i) => {
        const port = def.inputs[i];
        return nodeTypes[i] !== undefined ? port?.type === nodeTypes[i] : accepts(port, i);
      }));
    let values = args;
    let def = find(values);
    if (!def && COMMUTATIVE.has(category) && args.length === 2) {
      // Same operation with operands exchanged (e.g. a float times a color uses ND_multiply_color3FA).
      const swap = (): void => {
        values = [values[1], values[0]];
        [nodeTypes[0], nodeTypes[1]] = [nodeTypes[1], nodeTypes[0]];
        [types[0], types[1]] = [types[1], types[0]];
      };
      swap();
      def = find(values);
      if (!def) swap();
    }
    if (!def) {
      // A float node output used with vectors goes through a convert node.
      values = values.map((value, i) => {
        if (nodeTypes[i] !== 'float' || target === 'float') return value;
        const convert = library.variants('convert').find(candidate => nodeType(candidate) === target && candidate.inputs[0]?.type === 'float');
        if (!convert) return value;
        const node = createNode(convert);
        assign(node, convert.inputs[0]!.name, value);
        nodeTypes[i] = target;
        types[i] = target;
        return outputRef(node, convert.outputs[0]!);
      });
      def = find(values);
    }
    if (!def) throw new ScriptError(`No ${category} NodeDef combines ${types.join(' and ')}.`);
    const node = createNode(def);
    values.forEach((value, i) => assign(node, def!.inputs[i]!.name, value));
    return outputRef(node, def.outputs[0]!);
  };
  const componentwise = (a: unknown, b: unknown, apply: (x: number, y: number) => number): unknown => {
    if (Array.isArray(a) || Array.isArray(b)) {
      const size = Array.isArray(a) ? a.length : (b as unknown[]).length;
      if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) throw new ScriptError('Arrays of different sizes cannot be combined.');
      return Array.from({ length: size }, (_, i) =>
        apply(Array.isArray(a) ? a[i] as number : a as number, Array.isArray(b) ? b[i] as number : b as number));
    }
    return apply(a as number, b as number);
  };
  const arithmetic: Record<string, (x: number, y: number) => number> = {
    '+': (x, y) => x + y, '-': (x, y) => x - y, '*': (x, y) => x * y, '/': (x, y) => x / y, '%': (x, y) => x % y, '**': (x, y) => x ** y,
  };
  const describeValue = (value: unknown): string => {
    const node = nodeOf(value);
    if (node) return `${node.name} : ${node.def.category} → ${nodeType(node.def)}`;
    const object = objectOf(value);
    if (object) return `${pathOf(object)} : ${object.className}${object.removed ? ' (removed)' : ''}`;
    const ref = (value as Partial<OutputRef> | null)?.[OUTPUT];
    if (ref) return `${ref.node.name}.${ref.output.name} : ${ref.output.type}`;
    if (comparisonOf(value)) return 'per-pixel condition';
    if (typeof value === 'function') return 'function';
    if (typeof value === 'string') return JSON.stringify(value);
    if (value === undefined || typeof value !== 'object') return String(value);
    try {
      const text = JSON.stringify(value);
      return text.length > 200 ? `${text.slice(0, 199)}…` : text;
    } catch {
      return Object.prototype.toString.call(value);
    }
  };
  const inspect = (): ScriptVariable[] => [...variables].map(([name, value]) => ({ name, value: describeValue(value) }));
  const enter = (line: number): void | Promise<void> => {
    currentLine = line;
    if (options.dryRun && (++steps & 1023) === 0 && performance.now() - started > DRY_RUN_TIME_LIMIT_MS) {
      throw new ScriptError(`Validation stopped after ${DRY_RUN_TIME_LIMIT_MS / 1000} s: infinite loop?`, line);
    }
    if (signal?.aborted) throw stopped();
    return hooks?.beforeLine(line, inspect);
  };
  const mx = {
    line: (line: number): void => {
      const pause = enter(line);
      if (pause) pause.catch(() => {});
    },
    step: async (line: number): Promise<void> => {
      const pause = enter(line);
      if (!pause) return;
      await abortable(pause);
      if (signal?.aborted) throw stopped();
    },
    op: (operator: string, a: unknown, b: unknown): unknown => {
      if (isNodeValue(a) || isNodeValue(b)) return mathNode(OPERATOR_NODES[operator]!, [a, b]);
      if (operator === '+' && (typeof a === 'string' || typeof b === 'string')) return String(a) + String(b);
      if (Array.isArray(a) || Array.isArray(b)) return componentwise(a, b, arithmetic[operator]!);
      return arithmetic[operator]!(a as number, b as number);
    },
    neg: (a: unknown): unknown => {
      if (isNodeValue(a)) return mathNode('multiply', [a, -1]);
      return Array.isArray(a) ? a.map(component => -component) : -(a as number);
    },
    cmp: (operator: string, left: unknown, right: unknown): unknown => {
      if (isNodeValue(left) || isNodeValue(right)) {
        const comparison: Comparison = Object.freeze({ [COMPARISON]: { operator, left, right } });
        return comparison;
      }
      const [a, b] = [left as number, right as number];
      switch (operator) {
        case '>': return a > b;
        case '>=': return a >= b;
        case '<': return a < b;
        case '<=': return a <= b;
        case '==': return a === b;
        default: return a !== b;
      }
    },
    cond: (test: unknown, consequent: () => unknown, alternate: () => unknown): unknown => {
      const comparison = comparisonOf(test);
      if (comparison) {
        const { operator, left, right } = comparison;
        const [a, b] = [consequent(), alternate()];
        // ifgreater/ifgreatereq/ifequal output in1 when value1 >, >= or == value2, else in2.
        if (operator === '>') return conditionalNode('ifgreater', left, right, [a, b]);
        if (operator === '<') return conditionalNode('ifgreater', right, left, [a, b]);
        if (operator === '>=') return conditionalNode('ifgreatereq', left, right, [a, b]);
        if (operator === '<=') return conditionalNode('ifgreatereq', right, left, [a, b]);
        return conditionalNode('ifequal', left, right, operator === '==' ? [a, b] : [b, a]);
      }
      const source = sourceOf(test);
      if (source) {
        if (source.output.type !== 'boolean') {
          throw new ScriptError(`condition ? a : b needs a comparison or a boolean output, not ${source.output.type}.`);
        }
        return conditionalNode('ifequal', test, true, [consequent(), alternate()]);
      }
      return test ? consequent() : alternate();
    },
    and: (left: unknown, right: () => unknown): unknown => isNodeValue(left) ? logicNode('and', [asValue(left), right()]) : left && right(),
    or: (left: unknown, right: () => unknown): unknown => isNodeValue(left) ? logicNode('or', [asValue(left), right()]) : left || right(),
    not: (value: unknown): unknown => isNodeValue(value) ? logicNode('not', [value]) : !value,
    test: (value: unknown): unknown => {
      if (comparisonOf(value) || nodeOf(value) || (value as Partial<OutputRef> | null)?.[OUTPUT]) {
        throw new ScriptError('A condition on node outputs is evaluated per pixel: use condition ? a : b instead of if, while or for.');
      }
      return value;
    },
  };
  const math = new Proxy(Math, {
    get: (target, key) => {
      const value = Reflect.get(target, key) as unknown;
      const category = typeof key === 'string' ? MATH_NODES[key] : undefined;
      if (!category || typeof value !== 'function') return value;
      return (...args: unknown[]) => args.some(isNodeValue) ? mathNode(category, args) : (value as (...values: unknown[]) => unknown)(...args);
    },
  });

  // --- Viewer -----------------------------------------------------------------
  let queue: Promise<void> = Promise.resolve();
  // Interactive callbacks (onFrame / onKey / onClick / addButton), run by the host after the script body.
  const frameHandlers: Array<(frame: unknown) => unknown> = [];
  const keyHandlers: Array<(event: unknown) => unknown> = [];
  const clickHandlers: Array<(event: unknown) => unknown> = [];
  const buttons: Array<ScriptButton & { handler: (...args: unknown[]) => unknown; handle: object }> = [];
  let buttonCount = 0;
  const showButtons = (): void => {
    if (!options.dryRun) {
      options.host?.scriptButtons?.(buttons.map(({ id, label, active, choices, value }) =>
        ({ id, label, active, ...(choices ? { choices: [...choices], value: value! } : {}) })));
    }
  };
  const texts: Array<{ text: string }> = [];
  const controlLabel = (signature: string, value: unknown): string => {
    if (typeof value !== 'string' || !value.trim()) throw new ScriptError(`${signature} expects a non-empty label.`);
    return value;
  };
  // `label` and `remove()` of the handles returned by addButton / addChoice.
  const controlProperties = (signature: string, control: (typeof buttons)[number]): PropertyDescriptorMap => ({
    label: { enumerable: true, get: () => control.label, set: (value: unknown) => { control.label = controlLabel(signature, value); showButtons(); } },
    remove: { value: (): void => {
      const index = buttons.indexOf(control);
      if (index >= 0) { buttons.splice(index, 1); showButtons(); }
    } },
  });
  const showTexts = (): void => {
    if (!options.dryRun) options.host?.scriptTexts?.(texts.map(entry => entry.text));
  };
  // The previous run's floating texts stay over the view until this run.
  showTexts();
  const settings = new Map<string, unknown>();
  const command = (): void => {
    flushStage();
    graph.viewerCommands++;
  };
  // A dry run does not load the scene requested by `scene()`: scene queries then answer as for an empty scene.
  let sceneRequested = false;
  const sceneQueries = (): ScriptHost | undefined => (host || !sceneRequested ? queries : undefined);
  let scriptedTime: number | undefined;
  /** Sound given to `soundtrack()` by this run: loading a scene removes the soundtrack, so it is given again afterwards. */
  let runSoundtrack: SoundShaderDefinition | undefined;
  /**
   * Queue a viewer action after the previous ones; awaiting it is optional. A failure the script
   * does not await stops the following viewer commands; an awaited one is the script's to handle.
   */
  const action = (run: (target: ScriptHost) => Promise<void>): PromiseLike<void> => {
    command();
    let observed = false;
    const next = queue.then(() => (host ? run(host) : undefined));
    queue = next.catch((error: unknown) => { if (!observed) throw error; });
    // A plain thenable: `await` calls its `then`, which tells whether the script observes the result.
    return {
      then: (onFulfilled, onRejected) => {
        observed = true;
        return next.then(onFulfilled, onRejected);
      },
    };
  };
  const terminalNode = (value: unknown, type: string, label: string): ScriptNode => {
    const source = sourceOf(value);
    if (!source || source.output.type !== type) {
      throw new ScriptError(`${label} expects an ${type} output.`);
    }
    return source.node;
  };
  const terminalInput = (node: ScriptNode, name: string): ScriptValue => {
    const assigned = node.inputs.get(name);
    if (assigned && 'node' in assigned) {
      throw new ScriptError(`${node.name}.${name}: connected inputs are not supported by this procedural shader yet; use literal values.`);
    }
    const value = assigned?.value ?? inputDef(node, name).default;
    if (value === undefined) throw new ScriptError(`${node.name}.${name} has no default value.`);
    return value;
  };
  const terminalFloat = (node: ScriptNode, name: string): number => {
    const value = terminalInput(node, name);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new ScriptError(`${node.name}.${name} expects a finite number.`);
    return value;
  };
  const terminalBoolean = (node: ScriptNode, name: string): boolean => {
    const value = terminalInput(node, name);
    if (typeof value !== 'boolean') throw new ScriptError(`${node.name}.${name} expects a boolean.`);
    return value;
  };
  const terminalColor = (node: ScriptNode, name: string): [number, number, number] => {
    const value = terminalInput(node, name);
    if (!Array.isArray(value) || value.length !== 3 || !value.every(component => typeof component === 'number' && Number.isFinite(component))) {
      throw new ScriptError(`${node.name}.${name} expects 3 finite numbers.`);
    }
    return [value[0]!, value[1]!, value[2]!];
  };
  const environmentShaderSettings = (value: unknown): EnvironmentShaderSettings => {
    const node = terminalNode(value, 'engine_environment_shader', 'environment(shader)');
    const model = terminalInput(node, 'model');
    if (model !== 'gradient' && model !== 'sky' && model !== 'studio') {
      throw new ScriptError(`${node.name}.model expects "gradient", "sky" or "studio".`);
    }
    const direction = terminalColor(node, 'sunDirection');
    return {
      ...DEFAULT_ENVIRONMENT_SHADER,
      model,
      zenithColor: terminalColor(node, 'zenithColor'),
      horizonColor: terminalColor(node, 'horizonColor'),
      groundColor: terminalColor(node, 'groundColor'),
      sunColor: terminalColor(node, 'sunColor'),
      sunDirection: direction,
      sunIntensity: terminalFloat(node, 'sunIntensity'),
      sunAngularDiameter: terminalFloat(node, 'sunAngularDiameter'),
      exposure: terminalFloat(node, 'exposure'),
      rotation: terminalFloat(node, 'rotation'),
      animationSpeed: terminalFloat(node, 'animationSpeed'),
    };
  };
  const imageShaderSettings = (value: unknown): ImageShaderSettings => {
    const node = terminalNode(value, 'engine_image_shader', 'postprocess(shader)');
    const settings: ImageShaderSettings = {
      exposure: terminalFloat(node, 'exposure'),
      contrast: terminalFloat(node, 'contrast'),
      saturation: terminalFloat(node, 'saturation'),
      vignette: terminalFloat(node, 'vignette'),
      distortion: terminalFloat(node, 'distortion'),
      chromaticAberration: terminalFloat(node, 'chromaticAberration'),
      toon: terminalBoolean(node, 'toon'),
      toonLevels: terminalFloat(node, 'toonLevels'),
      outlineStrength: terminalFloat(node, 'outlineStrength'),
      outlineThreshold: terminalFloat(node, 'outlineThreshold'),
    };
    if (node.def.category === 'image_shader' || node.def.category === 'lens_shader') {
      settings.bloomStrength = terminalFloat(node, 'bloomStrength');
      settings.bloomThreshold = terminalFloat(node, 'bloomThreshold');
    }
    if (node.def.category === 'lens_shader') {
      const projection = terminalInput(node, 'projection');
      if (projection !== 'perspective' && projection !== 'fisheye' && projection !== 'equirectangular') {
        throw new ScriptError(`${node.name}.projection expects perspective, fisheye or equirectangular.`);
      }
      settings.projection = projection;
      settings.apertureRadius = terminalFloat(node, 'apertureRadius');
      settings.focusDistance = terminalFloat(node, 'focusDistance');
      settings.bokehBlades = terminalFloat(node, 'bokehBlades');
      settings.bokehRotation = terminalFloat(node, 'bokehRotation');
      try { validateLensSettings(settings); } catch (error) { throw new ScriptError(String(error)); }
    }
    try { validateImageShaderSettings(settings); } catch (error) { throw new ScriptError(String(error)); }
    return settings;
  };
  const aovView = (value: unknown): PathTraceView => {
    const node = terminalNode(value, 'engine_aov_shader', 'aov(shader)');
    if (node.def.category === 'custom_aov_shader') {
      const name = terminalInput(node, 'name');
      const source = terminalInput(node, 'source');
      if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name)) {
        throw new ScriptError(`${node.name}.name must be an identifier of at most 64 ASCII characters.`);
      }
      if (source !== 'position' && source !== 'scalar' && source !== 'material_id' && source !== 'material_mask') {
        throw new ScriptError(`${node.name}.source expects position, scalar, material_id or material_mask.`);
      }
      for (const field of ['position', 'scalar', 'materialId']) {
        if (node.inputs.has(field) && field !== (source === 'material_mask' ? 'materialId' : source)) {
          throw new ScriptError(`${node.name}.${field} is not used by source ${source}.`);
        }
      }
      const position = (candidate: ScriptNode, output: string): void => {
        if (candidate.def.category !== 'position' || nodeType(candidate.def) !== 'vector3' || output !== 'out'
          || terminalInput(candidate, 'space') !== 'world') {
          throw new ScriptError('Custom AOV position only supports Position("vector3") in world space.');
        }
      };
      let kind: CustomAovKind;
      let parameter = 0;
      if (source === 'position') {
        const input = node.inputs.get('position');
        if (!input || !('node' in input)) throw new ScriptError(`${node.name}.position must connect a world-space Position output.`);
        position(input.node, input.output);
        kind = 'position';
      } else if (source === 'scalar') {
        const input = node.inputs.get('scalar');
        if (!input || !('node' in input)) {
          parameter = terminalFloat(node, 'scalar');
          kind = 'constant';
        } else if (input.node.def.category === 'constant' && nodeType(input.node.def) === 'float' && input.output === 'out') {
          parameter = terminalFloat(input.node, 'value');
          kind = 'constant';
        } else if (input.node.def.category === 'separate3'
          && input.node.def.inputs.find(port => port.name === 'in')?.type === 'vector3'
          && ['outx', 'outy', 'outz'].includes(input.output)) {
          const vector = input.node.inputs.get('in');
          if (!vector || !('node' in vector)) throw new ScriptError('Custom AOV separate3 must connect a world-space Position.');
          position(vector.node, vector.output);
          kind = ({ outx: 'x', outy: 'y', outz: 'z' } as const)[input.output as 'outx' | 'outy' | 'outz'];
        } else {
          throw new ScriptError(`Custom AOV does not support ${input.node.def.name}.${input.output}.`);
        }
      } else {
        kind = source;
        if (source === 'material_mask') {
          parameter = terminalFloat(node, 'materialId');
          if (!Number.isInteger(parameter) || parameter < 0 || parameter > 16777215) {
            throw new ScriptError(`${node.name}.materialId expects an integer from 0 to 16777215.`);
          }
        }
      }
      if (!Number.isFinite(Math.fround(parameter))) throw new ScriptError('Custom AOV value must fit in float32.');
      return customAovView({ name, kind, parameter });
    }
    if (node.def.category !== 'aov_shader') throw new ScriptError(`Unsupported AOV shader ${node.def.name}.`);
    const view = terminalInput(node, 'view');
    if (typeof view !== 'string' || !['albedo', 'normal', 'depth', 'variance', 'emission', 'transmission'].includes(view)) {
      throw new ScriptError(`${node.name}.view expects albedo, normal, depth, variance, emission or transmission.`);
    }
    return view as PathTraceView;
  };
  const lightFilterShader = (value: unknown): { lightPath: string; settings: LightFilterSettings } => {
    const node = terminalNode(value, 'engine_light_filter_shader', 'lightFilter(shader)');
    const lightPath = terminalInput(node, 'lightPath');
    if (typeof lightPath !== 'string' || !lightPath) throw new ScriptError(`${node.name}.lightPath expects a scene path.`);
    const settings = parseLightFilterSettings({
      pattern: terminalInput(node, 'pattern'),
      scale: terminalFloat(node, 'scale'),
      rotation: terminalFloat(node, 'rotation'),
      softness: terminalFloat(node, 'softness'),
    }, node.name);
    return { lightPath, settings };
  };
  const scatterShaderSettings = (value: unknown): {
    surfacePath: string; prototypePath: string; density: number | DensityFunction; seed: number; scale: number; hidePrototype: boolean;
  } => {
    const node = terminalNode(value, 'engine_scatter_shader', 'scatter(shader)');
    const path = (name: string): string => {
      const input = terminalInput(node, name);
      if (typeof input !== 'string' || !input) throw new ScriptError(`${node.name}.${name} expects a scene path.`);
      return input;
    };
    const seed = terminalInput(node, 'seed');
    const hidePrototype = terminalInput(node, 'hidePrototype');
    if (typeof seed !== 'number' || !Number.isInteger(seed)) throw new ScriptError(`${node.name}.seed expects an integer.`);
    if (typeof hidePrototype !== 'boolean') throw new ScriptError(`${node.name}.hidePrototype expects a boolean.`);
    const densityInput = node.inputs.get('density');
    const density = densityInput && 'node' in densityInput ? compileDensity(densityInput.node, densityInput.output) : terminalFloat(node, 'density');
    const scale = terminalFloat(node, 'scale');
    if ((typeof density === 'number' && (density < 0 || density > 100)) || scale < 0.01 || scale > 10) {
      throw new ScriptError(`${node.name} density or scale is outside its NodeDef range.`);
    }
    return { surfacePath: path('surfacePath'), prototypePath: path('prototypePath'), density, seed, scale, hidePrototype };
  };
  const upstream = (root: ScriptNode): ScriptNode[] => {
    const seen = new Set<ScriptNode>();
    const visit = (node: ScriptNode): void => {
      if (seen.has(node)) return;
      seen.add(node);
      for (const input of node.inputs.values()) if ('node' in input) visit(input.node);
    };
    visit(root);
    return graph.nodes.filter(node => seen.has(node));
  };
  const exposedParameters = (): ScriptExposedParameter[] => exposed.map(({ node, port, label }, index) => {
    const assigned = node.inputs.get(port.name);
    if (assigned && 'node' in assigned) throw new ScriptError(`${node.name}.${port.name} is connected and cannot be exposed.`);
    const value = assigned?.value ?? port.default;
    if (value === undefined) throw new ScriptError(`${node.name}.${port.name} has no literal value or default.`);
    return {
      id: String(index), label: label ?? `${node.name}.${port.name}`, node: node.name, input: port.name,
      type: port.type, value: Array.isArray(value) ? [...value] : value,
      ...(port.enum ? { enum: port.enum } : {}), ...(port.min !== undefined ? { min: port.min } : {}),
      ...(port.max !== undefined ? { max: port.max } : {}),
    };
  });
  const updateExposedParameter = async (id: string, value: unknown): Promise<void> => {
    const index = Number(id);
    if (!Number.isInteger(index) || String(index) !== id || !exposed[index]) throw new ScriptError(`Unknown exposed parameter: ${id}.`);
    const entry = exposed[index]!;
    const current = entry.node.inputs.get(entry.port.name);
    if (current && 'node' in current) throw new ScriptError(`${entry.node.name}.${entry.port.name} is connected and cannot be edited.`);
    const next = coerceValue(value, entry.port.type, `${entry.node.name}.${entry.port.name}`);
    if (entry.port.enum && (typeof next !== 'string' || !entry.port.enum.includes(next))) {
      throw new ScriptError(`${entry.node.name}.${entry.port.name} expects one of: ${entry.port.enum.join(', ')}.`);
    }
    entry.node.inputs.set(entry.port.name, { value: next });
    try {
      const target = options.dryRun ? undefined : options.host;
      if (!target) return;
      if (boundSceneRevision !== target.sceneRevision()) {
        throw new ScriptError('The scene changed since the script ran; execute it again before editing its parameters.');
      }
      const paths = new Set(target.objects());
      const actions = [...bindings.values()].filter(binding => upstream(binding.root).includes(entry.node));
      let applied = actions.length;
      const scatters = scatterBindings.filter(binding => upstream(binding.root).includes(entry.node));
      if (scatters.length) {
        await updateScatters(target, scatters);
        applied += scatters.length;
      }
      for (const binding of actions) await binding.apply(target, entry, next, current);
      for (const object of liveObjects()) {
        if (!object.material || typeof object.material === 'string') continue;
        const source = sourceOf(object.material);
        const path = pathOf(object);
        if (!source || !upstream(source.node).includes(entry.node) || bindings.has(`material:${path}`)) continue;
        if (!paths.has(path)) throw new ScriptError(`Object ${path} is no longer available for the exposed parameter.`);
        await updateMaterialInput(target, path, object.material, entry, next, current);
        applied++;
      }
      if ([...fieldSources].some(([handle, source]) =>
        liveObjects().some(object => object.deformers?.includes(handle)) && upstream(source.node).includes(entry.node))) {
        stageDirty = true;
        flushStage();
        try {
          await queue;
        } catch (error) {
          queue = Promise.resolve();
          throw error;
        }
        boundSceneRevision = target.sceneRevision();
        applied++;
      }
      if (!applied && graph.viewerCommands) throw new ScriptError(`${entry.node.name}.${entry.port.name} is not bound to an active shader.`);
    } catch (error) {
      if (current) entry.node.inputs.set(entry.port.name, current);
      else entry.node.inputs.delete(entry.port.name);
      throw error;
    }
  };
  const materialDocument = (material: unknown, allowVolume = false): { xml: string } | { url: string } => {
    if (typeof material === 'string') return { url: resolveUrl(material) };
    const source = sourceOf(material);
    if (!source || !['surfaceshader', 'material', ...(allowVolume ? ['volumeshader'] : [])].includes(source.output.type)) {
      throw new ScriptError('assign(object, material) expects a surface shader, a material node or a .mtlx path.');
    }
    const nodes = upstream(source.node);
    for (const node of nodes) if (pending.has(node)) nameNode(node, node.def.category);
    return { xml: toXml({ nodes }, library, xmlOptions) };
  };
  const updateMaterialInput = async (
    target: ScriptHost, path: string, material: unknown, entry: ExposedEntry, value: ScriptValue,
    previous?: ScriptInput,
  ): Promise<void> => {
    const source = sourceOf(material);
    if (!source) throw new ScriptError(`No material bound to ${path}.`);
    const surfaceInput = source.node.inputs.get('surfaceshader');
    const surface = source.output.type === 'surfaceshader' ? source.node
      : surfaceInput && 'node' in surfaceInput ? surfaceInput.node : undefined;
    const id = surface === entry.node ? `surface:${entry.port.name}` : JSON.stringify([entry.node.name, entry.port.name]);
    const numeric = typeof value === 'boolean' ? [value ? 1 : 0]
      : typeof value === 'number' ? [value] : Array.isArray(value) ? [...value] : undefined;
    const parameter = numeric && target.materialParameters(path).find(candidate => candidate.id === id && candidate.type === entry.port.type);
    if (parameter && numeric) {
      await target.setMaterialParameters(path, new Map([[id, numeric]]));
      return;
    }
    const current = target.objectMaterial(path);
    if (!current) {
      await target.assignMaterial(path, materialDocument(material, true));
      return;
    }
    const graph = fromResolvedGraph(current.graph, library, current.name);
    if (ENGINE_PRESET_CATEGORIES.has(entry.node.def.category)) {
      const nextDocument = materialDocument(material, true);
      if (!('xml' in nextDocument)) throw new ScriptError(`No editable preset document for ${path}.`);
      if (previous) entry.node.inputs.set(entry.port.name, previous);
      else entry.node.inputs.delete(entry.port.name);
      let oldDocument: { xml: string } | { url: string };
      try { oldDocument = materialDocument(material, true); }
      finally { entry.node.inputs.set(entry.port.name, { value }); }
      if (!('xml' in oldDocument)) throw new ScriptError(`No editable preset document for ${path}.`);
      const before = fromXml(oldDocument.xml, library);
      const after = fromXml(nextDocument.xml, library);
      for (const updated of after.nodes) {
        const old = before.nodes.find(node => node.name === updated.name && node.def.name === updated.def.name);
        if (!old) throw new ScriptError(`Preset graph changed unexpectedly on ${path}.`);
        for (const [name, input] of updated.inputs) {
          const prior = old.inputs.get(name);
          if (!prior || 'node' in prior || 'node' in input) {
            if (prior && 'node' in prior && 'node' in input
              && prior.node.name === input.node.name && prior.output === input.output) continue;
            throw new ScriptError(`Preset input ${updated.name}.${name} cannot be updated safely on ${path}.`);
          }
          if (JSON.stringify(prior.value) === JSON.stringify(input.value)) continue;
          const matches = graph.nodes.filter(node => node.name === updated.name && node.def.name === updated.def.name);
          if (matches.length !== 1) throw new ScriptError(`Preset node ${updated.name} no longer identifies a node on ${path}.`);
          const existing = matches[0]!.inputs.get(name);
          if (existing && 'node' in existing) throw new ScriptError(`Preset input ${updated.name}.${name} is now connected on ${path}.`);
          matches[0]!.inputs.set(name, { value: input.value });
        }
      }
      await target.assignMaterial(path, { xml: toXml(graph, library, xmlOptions) });
      return;
    }
    const matches = graph.nodes.filter(node => node.name === entry.node.name && node.def.name === entry.node.def.name);
    if (matches.length !== 1) throw new ScriptError(`${entry.node.name}.${entry.port.name} no longer identifies a node on ${path}.`);
    const node = matches[0]!;
    const input = node.inputs.get(entry.port.name);
    if (input && 'node' in input) throw new ScriptError(`${entry.node.name}.${entry.port.name} is now connected on ${path}.`);
    node.inputs.set(entry.port.name, { value });
    await target.assignMaterial(path, { xml: toXml(graph, library, xmlOptions) });
  };

  // --- Scripted stage: primitives -----------------------------------------------
  interface ScriptObject {
    className: string;
    name?: string;
    operation?: BooleanOperation;
    base?: ScriptObject;
    tool?: ScriptObject;
    parameters: Partial<Record<PrimitiveParameter, number | PrimitiveAxis>>;
    color?: number[];
    texture?: string;
    translate: number[];
    translateKeyframes?: { time: number; translate: number[] }[];
    visibilityKeyframes?: { time: number; visible: boolean }[];
    scaleKeyframes?: { time: number; scale: number[] }[];
    rotate: number[];
    scale: number[];
    visible: boolean;
    material?: unknown;
    baseMesh?: RawMesh;
    /** Precomputed animation (`physics`): one mesh per time code. */
    baked?: readonly { time: number; mesh: RawMesh }[];
    /** `Extrusion` / `Tube` parameters; their mesh is rebuilt lazily into `baseMesh`. */
    shapeSettings?: Record<string, unknown>;
    emitter?: ScriptObject;
    hairSettings?: HairSettings;
    deform?: VertexDeformer;
    deformers?: object[];
    sdfField?: SdfDistanceFunction;
    sdfBounds?: SdfBounds;
    sdfResolution?: number;
    /** `ImplicitSurface` settings; validated when the stage is built. */
    implicitSettings?: Partial<ImplicitSurfaceSettings>;
    /** `Simulation` handle read by an `ImplicitSurface`. */
    implicitSimulation?: object;
    /** `SoundShader` handle whose analysis an `ImplicitSurface` reads. */
    implicitSound?: object;
    /** Mesh an `ImplicitSurface` is anchored to: a scripted object or the path of a scene object. */
    implicitBase?: ScriptObject | string;
    removed: boolean;
  }
  interface StageSnapshot {
    objects: StageObject[];
    instancers: StageInstancer[];
    /** Documents written with the layer, by material prim name. */
    documents: Map<string, { name: string; xml: string }>;
    /** Documents referenced by URL, by material prim name. */
    urls: Map<string, string>;
  }
  interface BuiltStage extends ScriptStage {
    structure: string;
    placements: Map<string, string>;
  }
  const stageObjects: ScriptObject[] = [];
  const stageInstancers: Array<{ name: string; prototype: ScriptObject; positions: number[]; orientations: number[]; scales: number[] }> = [];
  interface ScriptParticles {
    name: string;
    prototype?: ScriptObject;
    collider?: ScriptObject;
    settings: ParticleSimulation;
    rate: number;
    size: number;
    trail: number;
    fade: number;
    duration: number;
    preset?: string;
    removed: boolean;
  }
  const stageParticles: ScriptParticles[] = [];
  const particleHandles = new WeakMap<object, ScriptParticles>();
  interface ScatterBinding {
    root: ScriptNode;
    shader: unknown;
    index: number;
    prototype: ScriptObject;
    hidePrototype: boolean;
  }
  const scatterBindings: ScatterBinding[] = [];
  const scatterVisibility = new Map<ScriptObject, boolean>();
  const objectHandles = new WeakMap<object, ScriptObject>();
  const objectReferences = new WeakMap<ScriptObject, object>();
  const deformers = new WeakMap<object, Deformer>();
  /** `Simulation` handles and their (possibly incomplete) settings, validated when the stage is built. */
  const simulationDrafts = new WeakMap<object, Partial<SimulationInput>>();
  /** `SoundShader` handles and their properties, validated by soundtrack(). */
  const soundDrafts = new WeakMap<object, SoundShaderInput>();
  /** A particle system's simulation, its sphere taken from its collider (the stage's copy when building it). */
  const particleSettingsOf = (particle: ScriptParticles,
    collider: { className: string; translate: readonly number[]; scale: readonly number[]; parameters: ScriptObject['parameters']; removed?: boolean } | undefined = particle.collider): ParticleSimulation => {
    const settings = structuredClone(particle.settings);
    if (particle.collider) {
      if (!collider || collider.removed || collider.className !== 'Sphere' || collider.scale.some(value => value <= 0 || value !== collider.scale[0])) {
        throw new ScriptError(`${particle.name}: collider must be a live uniformly scaled Sphere.`);
      }
      const center = collider.translate;
      settings.sphere = { center: [center[0]!, center[1]!, center[2]!],
        radius: Number(collider.parameters.radius ?? SCRIPT_PRIMITIVES.Sphere!.defaults.radius) * collider.scale[0]! };
    }
    try { validateParticleSimulation(settings); }
    catch (error) { throw new ScriptError(`${particle.name}: ${error instanceof Error ? error.message : String(error)}`); }
    return settings;
  };
  /** Size across of a scripted object (its largest dimension, scaled), for the pitch of its impacts. */
  const objectSize = (object: ScriptObject): number => {
    const parameters = object.parameters as Record<string, unknown>;
    const radius = Number(parameters.radius ?? SCRIPT_PRIMITIVES[object.className]?.defaults.radius ?? NaN);
    const extents = ['width', 'length', 'height', 'size', 'depth'].map(key => Number(parameters[key] ?? SCRIPT_PRIMITIVES[object.className]?.defaults[key as PrimitiveParameter] ?? NaN));
    const size = Math.max(...[2 * radius, ...extents].filter(Number.isFinite), 0) || 1;
    return size * Math.max(...object.scale.map(Math.abs));
  };
  /** The MaterialX surface inputs that tell an object's sound material (default inputs when unset or connected). */
  const surfaceOf = (object: ScriptObject): Parameters<typeof soundMaterialName>[0] => {
    const node = sourceOf(object.material)?.node;
    if (!node) return {};
    const read = (...names: string[]): unknown => {
      for (const name of names) {
        if (!node.def.inputs.some(port => port.name === name)) continue;
        const assigned = node.inputs.get(name);
        return assigned && 'value' in assigned ? assigned.value : inputDef(node, name).default;
      }
      return undefined;
    };
    const number = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);
    const color = read('base_color');
    return {
      metalness: number(read('metalness', 'base_metalness')), transmission: number(read('transmission', 'transmission_weight')),
      roughness: number(read('specular_roughness', 'roughness')), ...(Array.isArray(color) ? { color: color as number[] } : {}),
    };
  };
  /** A struck surface's sound: a preset name, a scripted object (its MaterialX surface and size) or { modes, noise }. */
  const soundMaterialOf = (value: unknown, label: string, size: number): SoundMaterial => {
    if (typeof value === 'string') {
      if (!(SOUND_MATERIAL_NAMES as readonly string[]).includes(value)) throw new ScriptError(`${label}: unknown material "${value}"; use ${SOUND_MATERIAL_NAMES.join(', ')}.`);
      return soundMaterial(value as SoundMaterialName, size);
    }
    const object = objectOf(value);
    if (object) return soundMaterial(soundMaterialName(surfaceOf(object)), objectSize(object));
    try { return validateSoundMaterial(value, label); }
    catch (error) { throw new ScriptError(`${error instanceof Error ? error.message : String(error)}`); }
  };
  /** `SoundShader.impacts` as written, resolved with the current particle systems and surfaces. */
  const soundImpactsOf = (sources: unknown[]): unknown[] => sources.map((source, i) => {
    const { particles, ground, sphere, minSpeed, speedScale, hits, material } = source as Record<string, unknown>;
    // Hits given by the script: the struck surface is `material`.
    if (hits !== undefined) {
      if (material === undefined) throw new ScriptError(`SoundShader.impacts[${i}] with hits needs a material.`);
      return { hits, ground: soundMaterialOf(material, `SoundShader.impacts[${i}].material`, 1), ...(minSpeed === undefined ? {} : { minSpeed }),
        ...(speedScale === undefined ? {} : { speedScale }) };
    }
    const system = typeof particles === 'object' && particles !== null ? particleHandles.get(particles) : undefined;
    if (!system || system.removed) throw new ScriptError(`SoundShader.impacts[${i}].particles expects a live ParticleSystem.`);
    const settings = particleSettingsOf(system);
    return {
      particles: settings,
      ...(ground === undefined ? {} : { ground: soundMaterialOf(ground, `SoundShader.impacts[${i}].ground`, 1) }),
      ...(sphere === undefined ? {} : { sphere: soundMaterialOf(sphere, `SoundShader.impacts[${i}].sphere`, 2 * (settings.sphere?.radius ?? 0.5)) }),
      ...(minSpeed === undefined ? {} : { minSpeed }), ...(speedScale === undefined ? {} : { speedScale }),
    };
  });
  /** `SoundShader.impacts` as written (particle system handles, material names or objects). */
  const soundImpactSources = new WeakMap<object, unknown[]>();
  /** `SoundShader.emitters` as written: scripted objects or fixed [x, y, z] positions. */
  const soundEmitters = new WeakMap<object, unknown[]>();
  /** `SoundShader.room` whose source or listener is a scripted object. */
  const soundRooms = new WeakMap<object, Record<string, unknown>>();
  /** `SoundShader.room` with its scripted objects replaced by their current position. */
  const soundRoomOf = (room: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(room).map(([name, item]) => {
    const object = objectHandles.get(item as object);
    if (object?.removed) throw new ScriptError(`SoundShader.room.${name}: the scene object was removed.`);
    return [name, object ? [...object.translate] : item];
  }));
  /** A sound's properties, its emitters resolved to trajectories (seconds) from their current placement. */
  const soundInputOf = (handle: object): SoundShaderInput => {
    const emitters = soundEmitters.get(handle);
    const impacts = soundImpactSources.get(handle);
    const room = soundRooms.get(handle);
    const draft = {
      ...soundDrafts.get(handle)!, ...(impacts?.length ? { impacts: soundImpactsOf(impacts) } : {}),
      ...(room ? { room: soundRoomOf(room) } : {}),
    };
    if (!emitters?.length) return draft;
    return {
      ...draft,
      emitters: emitters.map((emitter, index): SoundEmitterKey[] => {
        const object = objectHandles.get(emitter as object);
        if (!object) return [{ time: 0, position: [...emitter as number[]] as SoundVector }];
        if (object.removed) throw new ScriptError(`SoundShader.emitters[${index}]: the scene object was removed.`);
        // Script keyframes are USD time codes, 24 per second.
        if (object.translateKeyframes?.length) {
          return object.translateKeyframes.map(key => ({ time: key.time / 24, position: [...key.translate] as SoundVector }));
        }
        return [{ time: 0, position: [...object.translate] as SoundVector }];
      }),
    };
  };
  /** `SoundShader` handle linked to a `Simulation` handle (its `sound` property). */
  const simulationSounds = new WeakMap<object, object>();
  /** A simulation's settings as written, with its linked sound's properties. */
  const simulationInput = (handle: object): Partial<SimulationInput> => {
    const sound = simulationSounds.get(handle);
    return { ...simulationDrafts.get(handle), ...(sound ? { sound: soundInputOf(sound) } : {}) };
  };
  /** The value of a `sound` property: a SoundShader handle, or null/undefined to unlink. */
  const soundHandle = (label: string, value: unknown): object | undefined => {
    if (value === null || value === undefined) return undefined;
    if (typeof value !== 'object' || !soundDrafts.has(value)) throw new ScriptError(`${label} expects a SoundShader (or null).`);
    return value;
  };
  const fieldSources = new Map<object, FieldSource>();
  const velocityFields = new WeakMap<object, { handle: object; grid: NanoVdbVectorGrid; url: string }>();
  const velocitySources = new Map<object, { handle: object; grid: NanoVdbVectorGrid; url: string }>();
  const objectNames = new Set<string>(['Looks']);
  /** `surfacematerial` names given to surface shaders bound to primitives (stable across syncs). */
  const shaderMaterials = new Map<ScriptNode, string>();
  const urlDocuments = new Map<string, Promise<{ name: string; text: string; url: string }>>();
  let stageDirty = false;
  let synced: BuiltStage | undefined;
  const objectOf = (value: unknown): ScriptObject | undefined =>
    typeof value === 'object' && value !== null ? objectHandles.get(value) : undefined;
  const liveObjects = (): ScriptObject[] => stageObjects.filter(object => !object.removed);
  const materialNodeUsedByStage = (node: ScriptNode): boolean =>
    liveObjects().some(object => {
      const material = sourceOf(object.material);
      return material !== undefined && upstream(material.node).includes(node);
    });
  const nameObject = (object: ScriptObject, name: string): void => {
    const base = name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(?=\d|$)/, '_');
    let unique = base;
    for (let i = 2; objectNames.has(unique); i++) unique = `${base}_${i}`;
    objectNames.add(unique);
    object.name = unique;
  };
  const pathOf = (object: ScriptObject): string => {
    if (object.name === undefined) nameObject(object, object.className.toLowerCase());
    return `/World/${object.name!}`;
  };
  const deformScriptMesh = (object: ScriptObject, mesh: RawMesh, time?: number): RawMesh => {
    if (!object.deform && !object.deformers?.length) return mesh;
    const fields = new Map<Deformer, (position: readonly number[]) => readonly number[]>();
    const stack = (object.deformers ?? []).map(handle => {
      const settings = deformers.get(handle)!;
      const evaluated = time === undefined ? settings : deformerAtTime(settings, time);
      if (settings.kind === 'Field') {
        const source = fieldSources.get(handle);
        const velocity = velocitySources.get(handle);
        if (source) {
          const field = compileDeformerField(source);
          fields.set(evaluated, point => field.sample(point, time ?? 0));
        } else if (velocity) fields.set(evaluated, point => velocity.grid.sample(point));
        else throw new ScriptError('Field.field must reference a MaterialX vector3 output or a NanoVDB velocity field.');
      }
      return evaluated;
    });
    return deformMesh(mesh, (position, uv, normal) =>
      deformPosition(object.deform ? object.deform(position, uv, normal) : position, stack,
        (deformer, point) => fields.get(deformer)!(point)), object.baseMesh !== undefined);
  };
  /**
   * A material document given by URL: `doc.mtlx#name` picks the material `name`, otherwise its first
   * `surfacematerial` (or other `material` node, e.g. LamaSurface). `url` is the document without fragment.
   */
  const urlDocument = (url: string): Promise<{ name: string; text: string; url: string }> => {
    let document = urlDocuments.get(url);
    if (!document) {
      const hash = url.indexOf('#');
      const file = hash < 0 ? url : url.slice(0, hash);
      const wanted = hash < 0 ? '' : decodeURIComponent(url.slice(hash + 1));
      document = fetchText(file).then(text => {
        const materials = [...text.matchAll(/<(\w+)\b[^>]*?\bname="([^"]+)"[^>]*?\btype="material"|<surfacematerial\b[^>]*?\bname="([^"]+)"/g)]
          .map(match => match[3] ?? match[2]!);
        const name = wanted ? materials.find(candidate => candidate === wanted) : materials[0];
        if (!name) throw new ScriptError(wanted ? `${file} has no material "${wanted}".` : `${file} has no surfacematerial.`);
        return { name, text, url: file };
      });
      document.catch(() => {});
      urlDocuments.set(url, document);
    }
    return document;
  };
  /** The stage as it is now: materials are generated from their current node values. */
  const snapshotStage = (): StageSnapshot => {
    const documents = new Map<string, { name: string; xml: string }>();
    const urls = new Map<string, string>();
    const prims = new Map<unknown, string>();
    const primNames = new Set<string>();
    const primFor = (key: unknown, name: string): string => {
      let prim = prims.get(key);
      if (prim) return prim;
      const base = name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(?=\d|$)/, '_');
      prim = base;
      for (let i = 2; primNames.has(prim); i++) prim = `${base}_${i}`;
      primNames.add(prim);
      prims.set(key, prim);
      return prim;
    };
    const materialOf = (material: unknown): string | undefined => {
      if (material === undefined) return undefined;
      if (typeof material === 'string') {
        const prim = prims.get(material);
        if (prim) return prim;
        const created = primFor(material, decodeURIComponent(material.split('#')[1] ?? '')
          || material.split('#')[0]!.split(/[\\/]/).at(-1)!.replace(/\.mtlx$/i, '') || 'material');
        urls.set(created, material);
        return created;
      }
      const source = sourceOf(material)!;
      const existing = prims.get(source.node);
      if (existing) return existing;
      const nodes = upstream(source.node);
      for (const node of nodes) if (pending.has(node)) nameNode(node, node.def.category);
      let materialNode = source.node;
      if (['surfaceshader', 'displacementshader', 'volumeshader'].includes(source.output.type)) {
        const materialCategory = 'surfacematerial';
        const materialDefinition = library.variants(materialCategory).find(definition =>
          definition.inputs.some(port => port.name === source.output.type && port.type === source.output.type) &&
          definition.outputs.some(port => port.type === 'material'));
        if (!materialDefinition) {
          throw new ScriptError(`No ${materialCategory} NodeDef can bind a ${source.output.type}.`);
        }
        let name = shaderMaterials.get(source.node);
        if (!name) {
          name = `${source.node.name}_material`;
          for (let i = 2; used.has(name); i++) name = `${source.node.name}_material_${i}`;
          used.add(name);
          shaderMaterials.set(source.node, name);
        }
        materialNode = { name, def: materialDefinition, inputs: new Map() };
        for (const type of ['surfaceshader', 'displacementshader', 'volumeshader']) {
          if (materialDefinition.inputs.some(port => port.name === type && port.type === type)) {
            const output = source.node.def.outputs.find(port => port.type === type);
            if (output) connect(materialNode, type, source.node, output);
          }
        }
        nodes.push(materialNode);
      }
      const prim = primFor(source.node, materialNode.name);
      documents.set(prim, { name: materialNode.name, xml: toXml({ nodes }, library, xmlOptions) });
      return prim;
    };
    const activeObjects = liveObjects();
    const activeSet = new Set(activeObjects);
    const operands = new Set<ScriptObject>();
    for (const object of activeObjects) {
      if (!object.operation) continue;
      for (const [name, operand] of [['base', object.base], ['tool', object.tool]] as const) {
        if (!operand) throw new ScriptError(`${object.name ?? object.className}.${name} must reference a scripted scene object.`);
        if (!activeSet.has(operand)) throw new ScriptError(`${object.name ?? object.className}.${name} references a removed scene object.`);
        if (operand.translateKeyframes?.length || operand.visibilityKeyframes?.length || operand.scaleKeyframes?.length) {
          throw new ScriptError(`${object.name ?? object.className}.${name} cannot use animated translation or visibility.`);
        }
        operands.add(operand);
      }
    }
    const objects = activeObjects.map((object): StageObject => {
      pathOf(object);
      const material = operands.has(object) ? undefined : materialOf(object.material);
      let mesh: RawMesh | undefined = object.baseMesh;
      let meshSamples: StageObject['meshSamples'];
      let deformerBasePoints: StageObject['deformerBasePoints'];
      let deformerBaseNormals: StageObject['deformerBaseNormals'];
      if (object.className === 'Sdf') {
        if (!object.sdfField) throw new ScriptError(`${object.name!}.field must be a distance function.`);
        if (!object.sdfBounds) throw new ScriptError(`${object.name!}.bounds must define the finite extraction domain.`);
        try {
          mesh = sdfToMesh(object.sdfField, object.sdfBounds, object.sdfResolution ?? DEFAULT_SDF_RESOLUTION);
        } catch (error) {
          throw new ScriptError(`${object.name!}.field: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      let implicit: ImplicitSurfaceSettings | undefined;
      if (object.className === 'ImplicitSurface') {
        if (!object.implicitSettings?.code) throw new ScriptError(`${object.name!}.sdf must define fn sdf(p: vec3f, time: f32) -> f32.`);
        if (!object.implicitSettings.bounds) throw new ScriptError(`${object.name!}.bounds must define the finite marching domain.`);
        try {
          const draft = object.implicitSimulation && simulationInput(object.implicitSimulation);
          const sound = object.implicitSound && soundInputOf(object.implicitSound);
          const anchor = object.implicitBase;
          if (typeof anchor === 'object' && (anchor.removed || !activeSet.has(anchor))) throw new ScriptError('base references a removed scene object.');
          const base = typeof anchor === 'object' ? pathOf(anchor) : anchor;
          implicit = validateImplicitSettings({ ...object.implicitSettings, ...(draft ? { simulation: draft } : {}), ...(sound ? { sound } : {}),
            ...(base ? { base } : {}) });
        } catch (error) {
          throw new ScriptError(`${object.name!}: ${error instanceof Error ? error.message : String(error)}`);
        }
        mesh = implicitProxyMesh(implicit.bounds);
      }
      if (object.hairSettings) {
        const emitter = object.emitter;
        if (!emitter || emitter.removed || emitter.operation) {
          throw new ScriptError(`${object.name!}.emitter must reference a live, non-boolean scripted surface.`);
        }
        if (emitter.translateKeyframes?.length || emitter.visibilityKeyframes?.length || emitter.scaleKeyframes?.length) {
          throw new ScriptError(`${object.name!}.emitter cannot use animated translation or visibility.`);
        }
        const emitterPrimitive = SCRIPT_PRIMITIVES[emitter.className];
        if ((!emitterPrimitive && !emitter.baseMesh) || emitterPrimitive?.usdType === 'Volume' || isScriptLight(emitterPrimitive)) {
          throw new ScriptError(`${object.name!}.emitter must be renderable surface geometry.`);
        }
        if (object.material === undefined) throw new ScriptError(`${object.name!}.material must bind a MaterialX surface.`);
        try {
          const base = emitter.baseMesh ?? primitiveMesh(stageObjectShape({
            name: emitter.name ?? emitter.className, className: emitter.className, parameters: emitter.parameters,
            translate: [], rotate: [], scale: [], visible: true,
          }));
          const deformed = deformScriptMesh(emitter, base);
          const generated = createHairMesh(deformed, object.hairSettings).mesh;
          mesh = transformRawMesh(generated, transformMatrix({
            translate: emitter.translate, rotate: emitter.rotate, scale: emitter.scale,
          }));
        } catch (error) {
          throw new ScriptError(`${object.name!}.hair: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (object.baked) {
        if (object.deform || object.deformers?.length) throw new ScriptError(`${object.name!}: physics objects cannot be deformed.`);
        meshSamples = object.baked;
      }
      if (object.deform || object.deformers?.length) {
        try {
          const base = object.baseMesh ?? primitiveMesh(stageObjectShape({
            name: object.name!, className: object.className, parameters: object.parameters,
            translate: [], rotate: [], scale: [], visible: true,
          }));
          if (!object.deform && object.deformers?.length) {
            deformerBasePoints = base.points;
            deformerBaseNormals = base.normals?.values;
          }
          const times = [...new Set((object.deformers ?? []).flatMap(handle => {
            const settings = deformers.get(handle)!;
            const keys = (settings.keyframes ?? []).map(frame => frame.time);
            if (settings.kind !== 'Field') return keys;
            const source = fieldSources.get(handle);
            if (!source && velocitySources.has(handle)) return keys;
            if (!source) throw new ScriptError('Field.field must reference a MaterialX vector3 output or a NanoVDB velocity field.');
            if (!compileDeformerField(source).animated) return keys;
            return [...keys, ...Array.from({ length: settings.samples! }, (_, i) =>
              settings.start! + (settings.end! - settings.start!) * i / (settings.samples! - 1))];
          }))].sort((a, b) => a - b);
          if (times.length && base.points.length / 3 * times.length > 4_000_000) {
            throw new RangeError('Animated deformation exceeds the 4,000,000 vertex-sample limit.');
          }
          if (times.length) {
            meshSamples = times.map(time => ({ time, mesh: deformScriptMesh(object, base, time) }));
            mesh = meshSamples[0]!.mesh;
          } else mesh = deformScriptMesh(object, base);
        } catch (error) {
          throw new ScriptError(`${object.name!}.deform: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return {
        name: object.name!, className: object.className, parameters: { ...object.parameters },
        ...(object.color ? { color: [...object.color] } : {}),
        ...(object.texture ? { texture: object.texture } : {}),
        ...(object.className === 'Sdf' ? {
          sdf: true, sdfBounds: object.sdfBounds, sdfResolution: object.sdfResolution ?? DEFAULT_SDF_RESOLUTION,
        } : {}),
        ...(implicit ? { implicit } : {}),
        translate: [...object.translate], rotate: [...object.rotate], scale: [...object.scale], visible: object.visible && !operands.has(object),
        ...(object.translateKeyframes?.length ? { translateKeyframes: object.translateKeyframes.map(frame => ({
          time: frame.time, translate: [...frame.translate],
        })) } : {}),
        ...(object.visibilityKeyframes?.length ? { visibilityKeyframes: object.visibilityKeyframes.map(frame => ({ ...frame })) } : {}),
        ...(object.scaleKeyframes?.length ? { scaleKeyframes: object.scaleKeyframes.map(frame => ({ time: frame.time, scale: [...frame.scale] })) } : {}),
        ...(object.operation ? {
          booleanOperation: object.operation,
          base: pathOf(object.base!),
          tool: pathOf(object.tool!),
        } : {}),
        ...(material ? { material } : {}), ...(mesh ? { mesh } : {}),
        ...(meshSamples ? { meshSamples } : {}),
        ...(deformerBasePoints ? { deformerBasePoints } : {}),
        ...(deformerBaseNormals ? { deformerBaseNormals } : {}),
        ...(object.deformers?.length ? { deformers: object.deformers.map(handle => ({
          ...deformers.get(handle)!,
          ...(fieldSources.has(handle) ? { fieldGraph: compileDeformerField(fieldSources.get(handle)!).metadata } : {}),
          ...(velocitySources.has(handle) ? { fieldGrid: {
            url: velocitySources.get(handle)!.url, name: velocitySources.get(handle)!.grid.name,
            type: velocitySources.get(handle)!.grid.valueType,
          } } : {}),
        })) } : {}),
      };
    });
    const byObject = new Map(activeObjects.map((object, index) => [object, objects[index]!]));
    const instancers: StageInstancer[] = stageInstancers.map(instancer => {
      const prototype = byObject.get(instancer.prototype);
      if (!prototype) throw new ScriptError(`Scatter prototype for ${instancer.name} was removed.`);
      if (operands.has(instancer.prototype)) throw new ScriptError(`Scatter prototype for ${instancer.name} is a boolean operand.`);
      if (prototype.translateKeyframes?.length || prototype.visibilityKeyframes?.length || prototype.scaleKeyframes?.length) {
        throw new ScriptError(`Scatter prototype for ${instancer.name} cannot use animated translation or visibility.`);
      }
      return { ...instancer, prototype };
    });
    for (const particle of stageParticles.filter(system => !system.removed)) {
      const prototype = particle.prototype && byObject.get(particle.prototype);
      if (!prototype || operands.has(particle.prototype!)) throw new ScriptError(`${particle.name}: prototype must be a live non-boolean scene object.`);
      if (prototype.translateKeyframes?.length || prototype.visibilityKeyframes?.length || prototype.scaleKeyframes?.length) {
        throw new ScriptError(`${particle.name}: prototype cannot use animated translation or visibility.`);
      }
      if (SCRIPT_PRIMITIVES[prototype.className]?.usdType === 'Volume' || isScriptLight(SCRIPT_PRIMITIVES[prototype.className])) {
        throw new ScriptError(`${particle.name}: prototype must be renderable surface geometry.`);
      }
      if (particle.settings.count > 512) throw new ScriptError(`${particle.name}: at most 512 particle instances are supported.`);
      if (!(Number.isFinite(particle.size) && particle.size >= 0.000001 && particle.size <= 10000)
          || !(Number.isFinite(particle.trail) && particle.trail >= 0 && particle.trail <= 10)
          || !(Number.isFinite(particle.fade) && particle.fade >= 0 && particle.fade <= 1)
          || !(Number.isFinite(particle.duration) && particle.duration > 0 && particle.duration <= 2400000)) {
        throw new ScriptError(`${particle.name}: invalid size, trail, fade or duration.`);
      }
      const settings = particleSettingsOf(particle, byObject.get(particle.collider!));
      prototype.visible = false;
      instancers.push({
        name: particle.name, prototype,
        positions: Array(particle.settings.count * 3).fill(0),
        orientations: Array.from({ length: particle.settings.count }, () => [1, 0, 0, 0]).flat(),
        scales: Array(particle.settings.count * 3).fill(1),
        particles: { settings, size: particle.size, trail: particle.trail, fade: particle.fade, duration: particle.duration },
      });
    }
    return { objects, instancers, documents, urls };
  };
  /** USDA layer, documents and the facts that tell a reload from a placement change. */
  const buildStage = async (snapshot: StageSnapshot): Promise<BuiltStage & { written: Map<string, string> }> => {
    const objectsByPath = new Map(snapshot.objects.map(object => [`/World/${object.name}`, object]));
    const localMeshes = new Map<string, Promise<RawMesh>>();
    const worldMeshes = new Map<string, Promise<RawMesh>>();
    const evaluating = new Set<string>();
    const localMesh = (object: StageObject): Promise<RawMesh> => {
      const path = `/World/${object.name}`;
      if (evaluating.has(path)) throw new ScriptError(`Boolean operation cycle includes ${path}.`);
      const cached = localMeshes.get(path);
      if (cached) return cached;
      evaluating.add(path);
      const pending = (async (): Promise<RawMesh> => {
        try {
          if (!object.booleanOperation) {
            if (object.implicit) throw new ScriptError(`${path} is a GPU implicit surface and cannot be a boolean operand.`);
            if (object.className === 'Sdf') {
              if (!object.mesh) throw new ScriptError(`${path} has no extracted SDF mesh.`);
              return object.mesh;
            }
            if ((!SCRIPT_PRIMITIVES[object.className] && !object.mesh) ||
                SCRIPT_PRIMITIVES[object.className]!.usdType === 'Volume' || isScriptLight(SCRIPT_PRIMITIVES[object.className])) {
              throw new ScriptError(`Unknown boolean operand "${path}".`);
            }
            return object.mesh ?? primitiveMesh(stageObjectShape(object));
          }
          const base = object.base ? objectsByPath.get(object.base) : undefined;
          const tool = object.tool ? objectsByPath.get(object.tool) : undefined;
          if (!base || !tool) throw new ScriptError(`${path} has a missing or removed boolean operand.`);
          return await booleanMesh(object.booleanOperation, await worldMesh(base), await worldMesh(tool));
        } finally {
          evaluating.delete(path);
        }
      })();
      localMeshes.set(path, pending);
      return pending;
    };
    const worldMesh = (object: StageObject): Promise<RawMesh> => {
      const path = `/World/${object.name}`;
      const cached = worldMeshes.get(path);
      if (cached) return cached;
      const pending = localMesh(object).then(mesh => transformRawMesh(mesh,
        transformMatrix({ translate: object.translate, rotate: object.rotate, scale: object.scale })));
      worldMeshes.set(path, pending);
      return pending;
    };
    for (const object of snapshot.objects) {
      if (!object.booleanOperation) continue;
      try {
        object.mesh = await localMesh(object);
      } catch (error) {
        throw new ScriptError(`${object.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const materials: StageMaterial[] = [];
    const texts = new Map<string, string>();
    const written = new Map<string, string>();
    for (const [prim, { name, xml }] of snapshot.documents) {
      const assetPath = `./${prim}.mtlx`;
      materials.push({ prim, name, assetPath });
      texts.set(assetPath, xml);
      written.set(`${prim}.mtlx`, xml);
    }
    for (const [prim, url] of snapshot.urls) {
      const { name, text, url: file } = await urlDocument(url);
      materials.push({ prim, name, assetPath: file });
      texts.set(file, text);
    }
    const usda = writeStageUsda(snapshot.objects, materials, { instancers: snapshot.instancers });
    const structure = `${writeStageUsda(snapshot.objects, materials, { transforms: false, instancers: snapshot.instancers })}\n${[...texts].map(([path, text]) => `${path}\n${text}`).join('\n')}\n${JSON.stringify(snapshot.objects.map(object => [object.translateKeyframes ?? null, object.visibilityKeyframes ?? null, object.scaleKeyframes ?? null]))}`;
    const placements = new Map(snapshot.objects.map(object => [`/World/${object.name}`,
      JSON.stringify([object.translate, object.rotate, object.scale, object.visible])]));
    return { usda, materials: texts, structure, placements, written };
  };
  /** True for the paths of the objects created since `scene()` (removed ones included). */
  const scriptOwned = (path: string): boolean => [...stageObjects, ...stageInstancers, ...stageParticles]
    .some(({ name }) => name !== undefined && (path === `/World/${name}` || path.startsWith(`/World/${name}/`)));
  /** After `scene()`, the script's objects are added over the loaded scene instead of replacing it. */
  const sendStage = async (target: ScriptHost, stage: ScriptStage | undefined, firstLoad: boolean): Promise<void> => {
    if (sceneRequested) {
      if (!target.overlayStage) throw new ScriptError('This viewer cannot add scripted objects to a scene loaded by scene().');
      await target.overlayStage(stage);
      for (const key of bindings.keys()) if (key.startsWith('material:') && scriptOwned(key.slice('material:'.length))) bindings.delete(key);
      return;
    }
    await target.loadStage(stage!, { script: code, firstLoad });
    for (const key of bindings.keys()) if (key.startsWith('material:')) bindings.delete(key);
  };
  /** Sends pending scripted scene changes to the viewer: placements only when nothing else changed. */
  const flushStage = (): void => {
    if (!stageDirty) return;
    stageDirty = false;
    if (!liveObjects().length) {
      if (synced && sceneRequested) {
        graph.viewerCommands++;
        synced = undefined;
        const target = host;
        if (target) queue = queue.then(() => sendStage(target, undefined, false));
        return;
      }
      if (synced) throw new ScriptError('Every scripted scene object was removed: the scene needs at least one.');
      return;
    }
    graph.viewerCommands++;
    // Validation runs skip the snapshot: it would run deform functions on every vertex.
    if (!host) return;
    const snapshot = snapshotStage();
    const target = host;
    const sound = runSoundtrack;
    queue = queue.then(async () => {
      const built = await buildStage(snapshot);
      const animatedPlacementChanged = snapshot.objects.some(object => (object.translateKeyframes?.length || object.visibilityKeyframes?.length || object.scaleKeyframes?.length)
        && synced?.placements.get(`/World/${object.name}`) !== built.placements.get(`/World/${object.name}`));
      if (synced?.structure === built.structure && !animatedPlacementChanged) {
        for (const object of snapshot.objects) {
          const path = `/World/${object.name}`;
          if (synced.placements.get(path) === built.placements.get(path)) continue;
          await target.setTransform(path, transformMatrix({ translate: object.translate, rotate: object.rotate, scale: object.scale }));
          await target.setVisibility(path, object.visible);
        }
      } else {
        await sendStage(target, { usda: built.usda, materials: built.materials }, !synced);
        if (sound && !sceneRequested) await target.setSoundtrack?.(sound);
      }
      synced = built;
    });
  };
  /** `scene()` replaces the scripted scene: its objects can no longer be changed. */
  const discardStage = (): void => {
    for (const object of stageObjects) object.removed = true;
    stageObjects.length = 0;
    stageInstancers.length = 0;
    for (const particle of stageParticles) particle.removed = true;
    stageParticles.length = 0;
    stageDirty = false;
    synced = undefined;
    scatterBindings.length = 0;
    scatterVisibility.clear();
    for (const key of bindings.keys()) if (key.startsWith('material:')) bindings.delete(key);
  };
  const checkMaterial = (value: unknown, label: string): unknown => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string' && value) return resolveUrl(value);
    const node = nodeOf(value);
    if (node && node.def.outputs.length > 1) {
      const output = node.def.outputs.find(port => ['surfaceshader', 'volumeshader', 'material'].includes(port.type));
      if (!output) throw new ScriptError(`${label} expects a surface shader, a volume shader, a material node or a .mtlx path.`);
      return outputRef(node, output);
    }
    const source = sourceOf(value);
    if (!source || !['surfaceshader', 'volumeshader', 'material'].includes(source.output.type)) {
      throw new ScriptError(`${label} expects a surface shader, a volume shader, a material node or a .mtlx path.`);
    }
    return value;
  };
  const objectHandle = (object: ScriptObject): object => {
    const primitive = SCRIPT_PRIMITIVES[object.className];
    const volume = primitive?.usdType === 'Volume';
    const light = isScriptLight(primitive);
    const isHair = object.hairSettings !== undefined;
    const isSdf = object.className === 'Sdf';
    const isImplicit = object.className === 'ImplicitSurface';
    const isShape = Object.hasOwn(SHAPE_DEFAULTS, object.className);
    const parameters = primitive ? Object.keys(primitive.defaults) as PrimitiveParameter[] : [];
    const objectProperties = light
      ? OBJECT_PROPERTIES.filter(property => ['translate', 'rotate', 'visible'].includes(property.name))
      : OBJECT_PROPERTIES.filter(property => (!object.operation && !volume && !isHair) || !['deform', 'deformers'].includes(property.name));
    const properties = [
      ...(object.operation ? ['base', 'tool'] : []),
      ...(isHair ? ['emitter', ...Object.keys(HAIR_DEFAULTS)] : []),
      ...(isSdf ? ['field', 'bounds', 'resolution'] : []),
      ...(isImplicit ? ['sdf', 'bounds', ...IMPLICIT_SETTING_PROPERTIES, 'simulation', 'sound'] : []),
      ...parameters,
      ...objectProperties
        .filter(property => !(isSdf || isImplicit) || !['deform', 'deformers'].includes(property.name))
        .map(property => property.name),
      ...(isShape ? Object.keys(SHAPE_DEFAULTS[object.className]!) : []),
      ...(TRANSLATE_KEYED.has(object.className) ? ['translateKeyframes'] : []),
      ...(VISIBILITY_KEYED.has(object.className) ? ['visibilityKeyframes'] : []),
      ...(SCALE_KEYED.has(object.className) ? ['scaleKeyframes'] : []),
      ...(light ? ['color'] : []),
    ];
    const label = (key: string): string => `${object.name ?? object.className}.${key}`;
    const unknown = (key: string): ScriptError =>
      new ScriptError(`${object.className} has no property "${key}". Properties: ${properties.join(', ')}, path; method: remove().`);
    const handle: object = new Proxy(Object.create(null) as object, {
      get: (_target, key) => {
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (key === 'toString') return () => pathOf(object);
        if (key === 'path') return pathOf(object);
        if (key === 'remove') {
          return (): void => {
            if (object.removed) return;
            object.removed = true;
            stageObjects.splice(stageObjects.indexOf(object), 1);
            stageDirty = true;
          };
        }
        if (object.operation && (key === 'base' || key === 'tool')) {
          const operand = object[key];
          return operand ? objectReferences.get(operand) : undefined;
        }
        if (isHair && key === 'emitter') return object.emitter && objectReferences.get(object.emitter);
        if (isHair && key in HAIR_DEFAULTS) {
          const value = object.hairSettings![key as keyof HairSettings];
          return Array.isArray(value) ? [...value] : value;
        }
        if (isSdf && key === 'field') return object.sdfField;
        if (isSdf && key === 'bounds') {
          return object.sdfBounds && { min: [...object.sdfBounds.min], max: [...object.sdfBounds.max] };
        }
        if (isSdf && key === 'resolution') return object.sdfResolution ?? DEFAULT_SDF_RESOLUTION;
        if (isImplicit && key === 'sdf') return object.implicitSettings?.code;
        if (isImplicit && key === 'simulation') return object.implicitSimulation ?? null;
        if (isImplicit && key === 'sound') return object.implicitSound ?? null;
        if (isImplicit && key === 'base') {
          const base = object.implicitBase;
          return typeof base === 'string' ? base : base ? objectReferences.get(base) ?? null : null;
        }
        if (isImplicit && key === 'bounds') {
          const bounds = object.implicitSettings?.bounds;
          return bounds && { min: [...bounds.min], max: [...bounds.max] };
        }
        if (isImplicit && (IMPLICIT_SETTING_PROPERTIES as readonly string[]).includes(key)) {
          const name = key as typeof IMPLICIT_SETTING_PROPERTIES[number];
          return object.implicitSettings?.[name] ?? IMPLICIT_DEFAULTS[name];
        }
        if (primitive && (parameters as string[]).includes(key)) return object.parameters[key as PrimitiveParameter] ?? primitive.defaults[key as PrimitiveParameter];
        if (light && key === 'color') return [...(object.color ?? (primitive.usdType === 'PointLight' ? [1, 0.72, 0.42] : [1, 1, 1]))];
        if (primitive?.usdType === 'DomeLight' && key === 'texture') return object.texture ?? '';
        if (key === 'translate' || key === 'rotate' || key === 'scale') return [...object[key]];
        if (isShape && Object.hasOwn(SHAPE_DEFAULTS[object.className]!, key)) return structuredClone(object.shapeSettings![key]);
        if (key === 'translateKeyframes' && TRANSLATE_KEYED.has(object.className)) {
          return (object.translateKeyframes ?? []).map(frame => ({ time: frame.time, translate: [...frame.translate] }));
        }
        if (key === 'visibilityKeyframes' && VISIBILITY_KEYED.has(object.className)) {
          return (object.visibilityKeyframes ?? []).map(frame => ({ ...frame }));
        }
        if (key === 'scaleKeyframes' && SCALE_KEYED.has(object.className)) {
          return (object.scaleKeyframes ?? []).map(frame => ({ time: frame.time, scale: [...frame.scale] }));
        }
        if (key === 'visible') return object.visible;
        if (key === 'material') return object.material;
        if (key === 'deform' && !object.operation && !volume && !light && !isSdf && !isImplicit) return object.deform;
        if (key === 'deformers' && !object.operation && !volume && !light && !isSdf && !isImplicit) return [...object.deformers ?? []];
        throw unknown(key);
      },
      set: (_target, key, value) => {
        if (typeof key !== 'string') return false;
        if (object.removed) throw new ScriptError(`${label(key)}: the scene object was removed.`);
        if (isImplicit && key === 'simulation') {
          if (value !== null && value !== undefined && !(typeof value === 'object' && simulationDrafts.has(value))) {
            throw new ScriptError(`${label(key)} expects a Simulation (or null).`);
          }
          if (value === null || value === undefined) delete object.implicitSimulation;
          else object.implicitSimulation = value;
          stageDirty = true;
          return true;
        }
        if (isImplicit && key === 'sound') {
          const sound = soundHandle(label(key), value);
          if (sound) object.implicitSound = sound;
          else delete object.implicitSound;
          stageDirty = true;
          return true;
        }
        if (isImplicit && key === 'base') {
          if (value === null || value === undefined) delete object.implicitBase;
          else if (typeof value === 'string') {
            if (!/^\/[^/]/.test(value)) throw new ScriptError(`${label(key)} expects a scripted mesh object or the absolute path of a scene object.`);
            object.implicitBase = value;
          } else {
            const target = objectOf(value);
            if (!target || target === object) throw new ScriptError(`${label(key)} expects a scripted mesh object or the absolute path of a scene object.`);
            object.implicitBase = target;
          }
          stageDirty = true;
          return true;
        }
        if (isImplicit && (key === 'sdf' || key === 'bounds' || (IMPLICIT_SETTING_PROPERTIES as readonly string[]).includes(key))) {
          const settings = { ...object.implicitSettings };
          try {
            if (key === 'sdf') settings.code = validateImplicitCode(value).code;
            else if (key === 'bounds') settings.bounds = validateSdfBounds(value);
            else {
              const { [key as typeof IMPLICIT_SETTING_PROPERTIES[number]]: checked } = validateImplicitSettings({
                code: 'fn sdf(p: vec3f, time: f32) -> f32 { return 1.0; }',
                bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, [key]: value,
              });
              (settings as Record<string, unknown>)[key] = checked;
            }
          } catch (error) {
            throw new ScriptError(`${label(key)}: ${error instanceof Error ? error.message : String(error)}`);
          }
          object.implicitSettings = settings;
        } else if (isSdf && key === 'field') {
          if (typeof value !== 'function') throw new ScriptError(`${label(key)} expects a function from a point to a signed distance.`);
          object.sdfField = value as SdfDistanceFunction;
        } else if (isSdf && key === 'bounds') {
          try { object.sdfBounds = validateSdfBounds(value); } catch (error) {
            throw new ScriptError(`${label(key)}: ${error instanceof Error ? error.message : String(error)}`);
          }
        } else if (isSdf && key === 'resolution') {
          if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_SDF_RESOLUTION || value > MAX_SDF_RESOLUTION) {
            throw new ScriptError(`${label(key)} must be an integer from ${MIN_SDF_RESOLUTION} to ${MAX_SDF_RESOLUTION}.`);
          }
          object.sdfResolution = value;
        } else if ((key === 'base' || key === 'tool') && object.operation) {
          const operand = objectOf(value);
          if (!operand) throw new ScriptError(`${label(key)} expects a scripted scene object.`);
          if (SCRIPT_PRIMITIVES[operand.className]?.usdType === 'Volume' || isScriptLight(SCRIPT_PRIMITIVES[operand.className])) {
            throw new ScriptError(`${label(key)} cannot reference a Volume, PointLight or DistantLight.`);
          }
          object[key] = operand;
        } else if (isHair && key === 'emitter') {
          const emitter = objectOf(value);
          if (!emitter || emitter === object || emitter.removed || emitter.operation) {
            throw new ScriptError(`${label(key)} expects a live non-boolean scripted surface object.`);
          }
          const emitterPrimitive = SCRIPT_PRIMITIVES[emitter.className];
          if ((!emitterPrimitive && !emitter.baseMesh) || emitterPrimitive?.usdType === 'Volume' || isScriptLight(emitterPrimitive)) {
            throw new ScriptError(`${label(key)} expects renderable surface geometry.`);
          }
          object.emitter = emitter;
        } else if (isHair && key in HAIR_DEFAULTS) {
          const setting = key as keyof HairSettings;
          let parsed: number | number[];
          if (setting === 'orientation' || setting === 'comb') parsed = finiteNumbers(value, 3, label(key));
          else if (typeof value === 'number' && Number.isFinite(value)) parsed = value;
          else throw new ScriptError(`${label(key)} expects a finite number.`);
          const candidate = { ...object.hairSettings!, [setting]: parsed };
          try { validateHairSettings(candidate); } catch (error) {
            throw new ScriptError(`${label(key)}: ${error instanceof Error ? error.message : String(error)}`);
          }
          object.hairSettings = candidate;
        } else if (primitive && (parameters as string[]).includes(key)) {
          const parameter = key as PrimitiveParameter;
          if (volume) {
            if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
              throw new ScriptError(`${label(key)} must be a positive finite number.`);
            }
            object.parameters[parameter] = value;
            stageDirty = true;
            return true;
          }
          if (light) {
            if (typeof value !== 'number' || !Number.isFinite(value) ||
                (['radius', 'width', 'height', 'length'].includes(parameter) && value <= 0) ||
                (parameter !== 'exposure' && value < 0) ||
                (['angle', 'innerAngle', 'outerAngle'].includes(parameter) && value > 180)) {
              const condition = parameter === 'radius' ? 'a positive finite number' :
                parameter === 'intensity' ? 'a non-negative finite number' : 'a finite number';
              throw new ScriptError(`${label(key)} must be ${condition}.`);
            }
            object.parameters[parameter] = value;
            stageDirty = true;
            return true;
          }
          const shape = { kind: primitive.kind, ...primitive.defaults, ...object.parameters, [parameter]: value } as PrimitiveShape;
          try { checkPrimitiveShape(shape); } catch (error) {
            throw new ScriptError(`${label(key)}: ${error instanceof Error ? error.message : String(error)}`);
          }
          object.parameters[parameter] = value as number | PrimitiveAxis;
        } else if (isShape && Object.hasOwn(SHAPE_DEFAULTS[object.className]!, key)) {
          try {
            object.shapeSettings![key] = checkShapeSetting(object.className, key, value);
          } catch (error) {
            throw new ScriptError(`${label(key)}: ${error instanceof Error ? error.message : String(error)}`);
          }
          shapeMeshes.delete(object);
        } else if ((key === 'translateKeyframes' && TRANSLATE_KEYED.has(object.className))
          || (key === 'visibilityKeyframes' && VISIBILITY_KEYED.has(object.className))
          || (key === 'scaleKeyframes' && SCALE_KEYED.has(object.className))) {
          if (!Array.isArray(value) || (value.length !== 0 && (value.length < 2 || value.length > 10000))) {
            throw new ScriptError(`${label(key)} expects an empty array or 2 to 10000 keyframes.`);
          }
          const frames = value.map((frame: unknown, index: number) => {
            if (typeof frame !== 'object' || frame === null || Array.isArray(frame)) {
              throw new ScriptError(`${label(key)}[${index}] expects an object.`);
            }
            const { time, ...extra } = frame as Record<string, unknown>;
            if (Object.keys(extra).length !== 1 || typeof time !== 'number' || !Number.isFinite(time)) {
              throw new ScriptError(`${label(key)}[${index}] expects a finite time and one value.`);
            }
            if (key === 'translateKeyframes') {
              if (!Object.hasOwn(extra, 'translate')) throw new ScriptError(`${label(key)}[${index}] expects translate.`);
              return { time, translate: finiteNumbers(extra.translate, 3, `${label(key)}[${index}].translate`) };
            }
            if (key === 'scaleKeyframes') {
              if (!Object.hasOwn(extra, 'scale')) throw new ScriptError(`${label(key)}[${index}] expects scale.`);
              const scale = typeof extra.scale === 'number' ? [extra.scale, extra.scale, extra.scale] : extra.scale;
              return { time, scale: finiteNumbers(scale, 3, `${label(key)}[${index}].scale`) };
            }
            if (typeof extra.visible !== 'boolean') throw new ScriptError(`${label(key)}[${index}] expects visible as a boolean.`);
            return { time, visible: extra.visible };
          });
          if (frames.some((frame, index) => index > 0 && frame.time <= frames[index - 1]!.time)) {
            throw new ScriptError(`${label(key)} times must be strictly increasing.`);
          }
          if (key === 'translateKeyframes') {
            object.translateKeyframes = frames.map(frame => {
              if (!('translate' in frame)) throw new ScriptError(`${label(key)} expects translations.`);
              return { time: frame.time, translate: frame.translate };
            });
          } else if (key === 'scaleKeyframes') {
            object.scaleKeyframes = frames.map(frame => {
              if (!('scale' in frame)) throw new ScriptError(`${label(key)} expects scales.`);
              return { time: frame.time, scale: frame.scale };
            });
          } else {
            object.visibilityKeyframes = frames.map(frame => {
              if (!('visible' in frame)) throw new ScriptError(`${label(key)} expects visibility values.`);
              return { time: frame.time, visible: frame.visible };
            });
          }
        } else if (key === 'translate' || key === 'rotate') {
          object[key] = finiteNumbers(value, 3, label(key));
        } else if (key === 'scale') {
          object.scale = typeof value === 'number' ? finiteNumbers([value, value, value], 3, label(key)) : finiteNumbers(value, 3, label(key));
        } else if (key === 'visible') {
          if (typeof value !== 'boolean') throw new ScriptError(`${label(key)} expects a boolean.`);
          object.visible = value;
          if (scatterVisibility.has(object)) scatterVisibility.set(object, value);
        } else if (primitive?.usdType === 'DomeLight' && key === 'texture') {
          if (typeof value !== 'string' || !value || /[@\r\n]/.test(value)) throw new ScriptError(`${label(key)} expects a texture path.`);
          // Relative paths follow the page like other script assets, not the generated USD layer.
          object.texture = resolveUrl(value);
        } else if (light && key === 'color') {
          const color = finiteNumbers(value, 3, label(key));
          if (color.some(component => component < 0)) throw new ScriptError(`${label(key)} components must be non-negative.`);
          object.color = color;
        } else if (key === 'material') {
          object.material = checkMaterial(value, label(key));
        } else if (key === 'deform' && !object.operation && !volume && !light && !isSdf && !isImplicit) {
          if (value !== undefined && value !== null && typeof value !== 'function') {
            throw new ScriptError(`${label(key)} expects a function (position, uv, normal) => [x, y, z].`);
          }
          if (typeof value === 'function') object.deform = value as VertexDeformer;
          else delete object.deform;
        } else if (key === 'deformers' && !object.operation && !volume && !light && !isSdf && !isImplicit) {
          if (!Array.isArray(value) || value.some(item => typeof item !== 'object' || item === null || !deformers.has(item))) {
            throw new ScriptError(`${label(key)} expects an array of deformers.`);
          }
          object.deformers = [...value];
        } else if (key === 'path' || key === 'remove') {
          throw new ScriptError(`${label(key)} cannot be assigned.`);
        } else {
          throw unknown(key);
        }
        stageDirty = true;
        return true;
      },
    });
    objectHandles.set(handle, object);
    objectReferences.set(object, handle);
    return handle;
  };
  const shadowed = new Set<string>();
  const createPrimitive = (className: string, init: unknown): object => {
    if (library.categoryOf(className) !== undefined && !shadowed.has(className)) {
      shadowed.add(className);
      (viewer['log'] as (text: string) => void)(`Warning: the ${className} primitive hides the MaterialX node of the same class name.`);
    }
    const object: ScriptObject = { className, parameters: {}, translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], visible: true, removed: false };
    stageObjects.push(object);
    stageDirty = true;
    const handle = objectHandle(object);
    if (init !== undefined) {
      if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError(`new ${className}(properties) expects an object.`);
      for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
    }
    return handle;
  };
  const shapeMeshes = new WeakMap<ScriptObject, RawMesh>();
  const createShape = (className: string, init: unknown): object => {
    const object: ScriptObject = {
      className, parameters: {}, translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], visible: true, removed: false,
      shapeSettings: structuredClone({ ...SHAPE_DEFAULTS[className]! }),
    };
    Object.defineProperty(object, 'baseMesh', {
      get: (): RawMesh => {
        let mesh = shapeMeshes.get(object);
        if (!mesh) {
          const settings = object.shapeSettings!;
          try {
            mesh = className === 'Extrusion'
              ? extrusionMesh(settings as unknown as ExtrusionSettings)
              : tubeMesh(settings as unknown as TubeSettings);
          } catch (error) {
            throw new ScriptError(`${object.name ?? className}: ${error instanceof Error ? error.message : String(error)}`);
          }
          shapeMeshes.set(object, mesh);
        }
        return mesh;
      },
    });
    stageObjects.push(object);
    stageDirty = true;
    const handle = objectHandle(object);
    if (init !== undefined) {
      if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError(`new ${className}(properties) expects an object.`);
      for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
    }
    return handle;
  };
  const createSdf = (init: unknown, className: 'Sdf' | 'ImplicitSurface' = 'Sdf'): object => {
    const object: ScriptObject = {
      className, parameters: {}, translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1],
      visible: true, ...(className === 'Sdf' ? { sdfResolution: DEFAULT_SDF_RESOLUTION } : { implicitSettings: {} }), removed: false,
    };
    stageObjects.push(object);
    stageDirty = true;
    const handle = objectHandle(object);
    if (init !== undefined) {
      if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError(`new ${className}(properties) expects an object.`);
      for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
    }
    return handle;
  };
  const scatterScriptObjects = (settings: {
    surfacePath: string; prototypePath: string; density: number | DensityFunction; seed: number; scale: number; hidePrototype: boolean;
  }, replaceIndex?: number): number => {
    const objectAt = (path: string): ScriptObject | undefined =>
      liveObjects().find(object => pathOf(object) === path);
    const surface = objectAt(settings.surfacePath);
    const prototype = objectAt(settings.prototypePath);
    if (!surface || !prototype) throw new ScriptError('Scatter surfacePath and prototypePath must reference live scripted objects.');
    if (surface === prototype) throw new ScriptError('Scatter requires distinct surface and prototype objects.');
    if (surface.operation || prototype.operation || !SCRIPT_PRIMITIVES[surface.className] || !SCRIPT_PRIMITIVES[prototype.className] ||
        SCRIPT_PRIMITIVES[surface.className]!.usdType === 'Volume' || isScriptLight(SCRIPT_PRIMITIVES[surface.className]) ||
        SCRIPT_PRIMITIVES[prototype.className]!.usdType === 'Volume' || isScriptLight(SCRIPT_PRIMITIVES[prototype.className])) {
      throw new ScriptError('Scatter currently accepts scripted primitives, not boolean or imported objects.');
    }

    const surfaceMesh = primitiveMesh(stageObjectShape({
      name: surface.name ?? surface.className, className: surface.className, parameters: surface.parameters,
      translate: surface.translate, rotate: surface.rotate, scale: surface.scale, visible: surface.visible,
    }));
    const mesh = deformScriptMesh(surface, surfaceMesh);
    const matrix = transformMatrix({ translate: surface.translate, rotate: surface.rotate, scale: surface.scale });
    const vertices = Array.from({ length: mesh.points.length / 3 }, (_, index) =>
      transformPoint(matrix, [mesh.points[index * 3]!, mesh.points[index * 3 + 1]!, mesh.points[index * 3 + 2]!]));
    const triangles: Array<{ a: number; b: number; c: number; area: number; cumulative: number }> = [];
    let totalArea = 0;
    let offset = 0;
    for (const count of mesh.faceVertexCounts) {
      const first = mesh.faceVertexIndices[offset]!;
      for (let i = 1; i + 1 < count; i++) {
        const b = mesh.faceVertexIndices[offset + i]!;
        const c = mesh.faceVertexIndices[offset + i + 1]!;
        const aPoint = vertices[first]!, bPoint = vertices[b]!, cPoint = vertices[c]!;
        const ab: [number, number, number] = [bPoint[0] - aPoint[0], bPoint[1] - aPoint[1], bPoint[2] - aPoint[2]];
        const ac: [number, number, number] = [cPoint[0] - aPoint[0], cPoint[1] - aPoint[1], cPoint[2] - aPoint[2]];
        const cross: [number, number, number] = [
          ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0],
        ];
        const area = Math.hypot(...cross) * 0.5;
        if (area > 0) {
          totalArea += area;
          triangles.push({ a: first, b, c, area, cumulative: totalArea });
        }
      }
      offset += count;
    }
    if (!(totalArea > 0) || !Number.isFinite(totalArea)) throw new ScriptError('Scatter surface has no finite area.');
    const candidates = Math.round(totalArea * (typeof settings.density === 'number' ? settings.density : 100));
    if (typeof settings.density === 'number' && candidates > 5_000) throw new ScriptError(`Scatter would create ${candidates} instances; the limit is 5000.`);
    if (candidates > 1_000_000) throw new ScriptError('Scatter density graph exceeds the 1000000 candidate limit.');
    let state = settings.seed >>> 0;
    const random = (): number => {
      state = (state + 0x6D2B79F5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
    const positions: number[] = [], orientations: number[] = [], scales: number[] = [];
    for (let i = 0; i < candidates; i++) {
      const choice = random() * totalArea;
      let low = 0, high = triangles.length - 1;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (choice < triangles[middle]!.cumulative) high = middle;
        else low = middle + 1;
      }
      const triangle = triangles[low]!;
      const root = Math.sqrt(random());
      const second = random();
      const wa = 1 - root, wb = root * (1 - second), wc = root * second;
      const a = vertices[triangle.a]!, b = vertices[triangle.b]!, c = vertices[triangle.c]!;
      const position = [0, 1, 2].map(axis => a[axis]! * wa + b[axis]! * wb + c[axis]! * wc);
      if (typeof settings.density === 'function') {
        const object = [0, 1, 2].map(axis => mesh.points[triangle.a * 3 + axis]! * wa +
          mesh.points[triangle.b * 3 + axis]! * wb + mesh.points[triangle.c * 3 + axis]! * wc);
        if (random() * 100 >= settings.density({ world: position, object })) continue;
      }
      const rotation = [...prototype.rotate];
      rotation[1] = rotation[1]! + random() * 360;
      const [x, y, z] = rotation.map(angle => angle * Math.PI / 360);
      const [cx, cy, cz] = [Math.cos(x!), Math.cos(y!), Math.cos(z!)];
      const [sx, sy, sz] = [Math.sin(x!), Math.sin(y!), Math.sin(z!)];
      positions.push(...position);
      orientations.push(cz * cy * cx + sz * sy * sx, cz * cy * sx - sz * sy * cx,
        cz * sy * cx + sz * cy * sx, sz * cy * cx - cz * sy * sx);
      scales.push(...prototype.scale.map(component => component * settings.scale));
      if (positions.length / 3 > 5_000) throw new ScriptError('Scatter would create more than 5000 instances.');
    }
    let name = replaceIndex === undefined ? 'scatter' : stageInstancers[replaceIndex]?.name;
    if (!name) throw new ScriptError('The scatter instance is no longer available.');
    if (replaceIndex === undefined) {
      for (let i = 2; objectNames.has(name); i++) name = `scatter_${i}`;
      objectNames.add(name);
      stageInstancers.push({ name, prototype, positions, orientations, scales });
    } else {
      stageInstancers[replaceIndex] = { name, prototype, positions, orientations, scales };
    }
    stageDirty = true;
    if (replaceIndex === undefined && settings.hidePrototype) {
      prototype.visible = false;
      stageDirty = true;
    }
    return positions.length / 3;
  };
  const updateScatters = async (target: ScriptHost, affected: readonly ScatterBinding[]): Promise<void> => {
    const previousInstancers = [...stageInstancers];
    const previousVisibility = new Map(stageObjects.map(object => [object, object.visible]));
    const previousBases = new Map(scatterVisibility);
    const previousBindings = affected.map(binding => ({ binding, prototype: binding.prototype, hidePrototype: binding.hidePrototype }));
    const previousDirty = stageDirty;
    try {
      for (const binding of affected) {
        const settings = scatterShaderSettings(binding.shader);
        const prototype = liveObjects().find(object => pathOf(object) === settings.prototypePath);
        if (!prototype) throw new ScriptError('Scatter prototypePath must reference a live scripted object.');
        if (!scatterVisibility.has(prototype)) scatterVisibility.set(prototype, prototype.visible);
        scatterScriptObjects(settings, binding.index);
        binding.prototype = prototype;
        binding.hidePrototype = settings.hidePrototype;
      }
      for (const [object, visible] of scatterVisibility) {
        object.visible = visible && !scatterBindings.some(binding => binding.prototype === object && binding.hidePrototype);
      }
      const built = await buildStage(snapshotStage());
      if (sceneRequested) await sendStage(target, { usda: built.usda, materials: built.materials }, false);
      else await target.updateStage({ usda: built.usda, materials: built.materials });
      synced = built;
      stageDirty = false;
    } catch (error) {
      stageInstancers.splice(0, stageInstancers.length, ...previousInstancers);
      for (const [object, visible] of previousVisibility) object.visible = visible;
      scatterVisibility.clear();
      for (const [object, visible] of previousBases) scatterVisibility.set(object, visible);
      for (const previous of previousBindings) {
        previous.binding.prototype = previous.prototype;
        previous.binding.hidePrototype = previous.hidePrototype;
      }
      stageDirty = previousDirty;
      throw error;
    }
  };
  const createBooleanOperation = (className: string, init: unknown): object => {
    const operation = SCRIPT_BOOLEAN_OPERATIONS[className]!;
    if (library.categoryOf(className) !== undefined && !shadowed.has(className)) {
      shadowed.add(className);
      (viewer['log'] as (text: string) => void)(`Warning: the ${className} boolean operator hides the MaterialX node of the same class name.`);
    }
    const object: ScriptObject = {
      className, operation, parameters: {}, translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], visible: true, removed: false,
    };
    stageObjects.push(object);
    stageDirty = true;
    const handle = objectHandle(object);
    if (init !== undefined) {
      if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError(`new ${className}(properties) expects an object.`);
      for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
    }
    return handle;
  };
  const renderFunction = new Proxy(async function render(samples?: unknown): Promise<number> {
    if (samples !== undefined && !(Number.isInteger(samples) && (samples as number) > 0)) {
      throw new ScriptError('render(samples) expects a positive integer.');
    }
    command();
    await queue;
    return host ? host.render(samples as number | undefined) : 0;
  }, {
    get: (target, key) => {
      if (typeof key !== 'string' || !(key in RENDER_SETTINGS)) return Reflect.get(target, key) as unknown;
      return settings.has(key) ? settings.get(key) : queries?.renderSettings()[key];
    },
    set: (_target, key, value) => {
      if (typeof key !== 'string') return false;
      checkRenderSetting(key, value);
      settings.set(key, value);
      command();
      if (host) queue = queue.then(() => host.setRenderSetting(key, value));
      return true;
    },
  });
  /** Add nodes read from a document or an object material to the script; returns the material handle. */
  const importNodes = (nodes: readonly ScriptNode[], label: string): object => {
    for (const node of nodes) {
      nameNode(node, node.name);
      if (currentLine) node.line = currentLine;
      graph.nodes.push(node);
    }
    const material = nodes.find(node => nodeType(node.def) === 'material') ??
      [...nodes].reverse().find(node => node.def.outputs.some(port => port.type === 'surfaceshader' || port.type === 'volumeshader'));
    if (!material) throw new ScriptError(`${label} has no surface material.`);
    return handleFor(material);
  };
  const viewer: Record<string, unknown> = {
    scoreImage: async (url: unknown, scoreOptions?: unknown): Promise<import('../music/score-image.ts').ScoreImage> => {
      if (typeof url !== 'string' || !/\.(?:musicxml|mxl)(?:[?#]|$)/i.test(url)) {
        throw new ScriptError('scoreImage(url) expects a .musicxml or .mxl URL.');
      }
      if (scoreOptions !== undefined && (typeof scoreOptions !== 'object' || scoreOptions === null || Array.isArray(scoreOptions))) {
        throw new ScriptError('scoreImage options must be { animation?: boolean, excerptSeconds?: number, excerptMeasures?: number, vector?: boolean, paperTexture?: string, midi?: string }.');
      }
      const { animation = false, excerptSeconds, excerptMeasures, vector = false, paperTexture, midi, ...extra } = (scoreOptions ?? {}) as Record<string, unknown>;
      if (Object.keys(extra).length || typeof animation !== 'boolean' || typeof vector !== 'boolean'
        || (excerptSeconds !== undefined && (typeof excerptSeconds !== 'number' || !Number.isFinite(excerptSeconds)
          || excerptSeconds <= 0 || excerptSeconds > 180))
        || (excerptMeasures !== undefined && (typeof excerptMeasures !== 'number' || !Number.isInteger(excerptMeasures)
          || excerptMeasures < 1))
        || (paperTexture !== undefined && (typeof paperTexture !== 'string'
          || !/\.(?:png|jpe?g|webp)(?:[?#]|$)/i.test(paperTexture)))
        || (midi !== undefined && (typeof midi !== 'string' || !/\.(?:mid|midi)(?:[?#]|$)/i.test(midi)))) {
        throw new ScriptError('scoreImage options must be { animation?: boolean, excerptSeconds?: number, excerptMeasures?: integer, vector?: boolean, paperTexture?: image URL, midi?: MIDI URL }.');
      }
      if (excerptSeconds !== undefined && !animation) {
        throw new ScriptError('scoreImage excerptSeconds requires animation: true.');
      }
      if (excerptMeasures !== undefined && (!animation || excerptSeconds !== undefined)) {
        throw new ScriptError('scoreImage excerptMeasures requires animation: true and excludes excerptSeconds.');
      }
      if (vector && !animation) {
        throw new ScriptError('scoreImage vector requires animation: true.');
      }
      if (paperTexture !== undefined && !animation) {
        throw new ScriptError('scoreImage paperTexture requires animation: true.');
      }
      if (midi !== undefined && !animation) {
        throw new ScriptError('scoreImage midi requires animation: true.');
      }
      if (options.dryRun) return { image: '', width: 1024, height: 512,
        ...(animation ? { animation: { tempo: 120, tempoDefault: true, staffLines: [], notes: [], ...(vector ? { glyphs: [] } : {}) } } : {}) };
      const response = await fetch(resolveUrl(url), { ...(signal ? { signal } : {}) });
      if (!response.ok) throw new ScriptError(`HTTP ${response.status}: ${url}`);
      const [{ decodeMxlMusicXml, renderScoreImage }, { parseMidiFile }] = await Promise.all([
        import('../music/score-image.ts'), import('../music/midi.ts'),
      ]);
      const xml = /\.mxl(?:[?#]|$)/i.test(url)
        ? decodeMxlMusicXml(new Uint8Array(await response.arrayBuffer()))
        : await response.text();
      let midiFile: MidiFile | undefined;
      if (typeof midi === 'string') {
        const midiResponse = await fetch(resolveUrl(midi), { ...(signal ? { signal } : {}) });
        if (!midiResponse.ok) throw new ScriptError(`HTTP ${midiResponse.status}: ${midi}`);
        midiFile = parseMidiFile(new Uint8Array(await midiResponse.arrayBuffer()));
      }
      return renderScoreImage(xml, animation, {
        ...(excerptSeconds === undefined ? {} : { excerptSeconds }),
        ...(excerptMeasures === undefined ? {} : { excerptMeasures }),
        ...(vector ? { vector: true } : {}),
        ...(paperTexture === undefined ? {} : { paperTextureUrl: resolveUrl(paperTexture) }),
        ...(midiFile === undefined ? {} : { midi: midiFile }),
      });
    },
    soundtrack: (sound: unknown): PromiseLike<void> => {
      if (sound === null) {
        runSoundtrack = undefined;
        return action(target => target.setSoundtrack?.(undefined) ?? Promise.resolve());
      }
      const draft = typeof sound === 'object' && soundDrafts.has(sound as object) ? soundInputOf(sound as object) : undefined;
      if (!draft) throw new ScriptError('soundtrack(sound) expects a SoundShader (or null to remove the sound).');
      let definition: SoundShaderDefinition;
      try {
        definition = validateSoundShader(draft);
      } catch (error) {
        throw new ScriptError(`SoundShader: ${error instanceof Error ? error.message : String(error)}`);
      }
      runSoundtrack = definition;
      return action(target => target.setSoundtrack?.(definition) ?? Promise.resolve());
    },
    soundAnalysis: async (sound: unknown): Promise<object> => {
      const draft = typeof sound === 'object' && sound !== null && soundDrafts.has(sound) ? soundInputOf(sound) : undefined;
      if (!draft) throw new ScriptError('soundAnalysis(sound) expects a SoundShader.');
      let definition: SoundShaderDefinition;
      try {
        definition = validateSoundShader(draft);
      } catch (error) {
        throw new ScriptError(`SoundShader: ${error instanceof Error ? error.message : String(error)}`);
      }
      let analysis: SoundAnalysis;
      if (options.dryRun) analysis = { frames: 0, data: new Float32Array(0) };
      else {
        if (!options.host?.analyzeSound) throw new ScriptError('soundAnalysis needs a viewer with a GPU.');
        try {
          analysis = await options.host.analyzeSound(definition);
        } catch (error) {
          throw new ScriptError(`soundAnalysis: ${error instanceof Error ? error.message : String(error)}`);
        }
        signal?.throwIfAborted();
      }
      const time = (name: string, value: unknown): number => {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new ScriptError(`analysis.${name} expects a time in seconds.`);
        return value;
      };
      const position = (name: string, value: unknown): number => {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new ScriptError(`analysis.${name} expects a spectrum position from 0 to 1.`);
        return value;
      };
      return Object.freeze({
        rate: AUDIO_ANALYSIS_RATE,
        bands: AUDIO_BANDS,
        frames: audioAnalysisFrames(definition),
        duration: audioAnalysisSeconds(definition),
        level: (t: unknown): number => audioLevelAt(analysis, time('level(t)', t)),
        spectrum: (t: unknown, x: unknown): number => audioSpectrumAt(analysis, time('spectrum(t, x)', t), position('spectrum(t, x)', x)),
        frequency: (x: unknown): number => audioFrequency(position('frequency(x)', x)),
        toString: () => 'SoundAnalysis',
      });
    },
    roomAcoustics: async (settings?: unknown): Promise<object> => {
      if (settings !== undefined && (typeof settings !== 'object' || settings === null || Array.isArray(settings))) {
        throw new ScriptError('roomAcoustics({ source, listener, rays, speedOfSound }) expects an object.');
      }
      const { source, listener, rays, speedOfSound, ...rest } = (settings ?? {}) as Record<string, unknown>;
      const extra = Object.keys(rest)[0];
      if (extra) throw new ScriptError(`roomAcoustics has no setting "${extra}" (source, listener, rays, speedOfSound).`);
      const point = (name: string, value: unknown): SoundVector | undefined => {
        if (value === undefined) return undefined;
        const object = objectHandles.get(value as object);
        if (object && !object.removed) return [...object.translate] as SoundVector;
        if (Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item))) {
          return [...value] as SoundVector;
        }
        throw new ScriptError(`roomAcoustics: ${name} expects a scene object or [x, y, z].`);
      };
      if (rays !== undefined && (typeof rays !== 'number' || !Number.isInteger(rays) || rays < 100 || rays > 100_000)) {
        throw new ScriptError('roomAcoustics: rays must be an integer from 100 to 100000.');
      }
      if (speedOfSound !== undefined && (typeof speedOfSound !== 'number' || !Number.isFinite(speedOfSound) || speedOfSound <= 0)) {
        throw new ScriptError('roomAcoustics: speedOfSound must be a positive number of scene units per second.');
      }
      const request = {
        ...(source === undefined ? {} : { source: point('source', source)! }), ...(listener === undefined ? {} : { listener: point('listener', listener)! }),
        ...(rays === undefined ? {} : { rays }), ...(speedOfSound === undefined ? {} : { speedOfSound }),
      };
      let response: RoomResponse | undefined;
      if (!options.dryRun) {
        if (!options.host?.roomAcoustics) throw new ScriptError('roomAcoustics needs a viewer.');
        // After the scene built so far is in the viewer.
        await action(async target => {
          try {
            response = await target.roomAcoustics!(request);
          } catch (error) {
            throw new ScriptError(`roomAcoustics: ${error instanceof Error ? error.message : String(error)}`);
          }
        });
        signal?.throwIfAborted();
      }
      return Object.freeze({
        bands: [...ROOM_BANDS_HZ],
        rt60: response ? [...response.rt60] : [0, 0, 0],
        lineOfSight: response?.lineOfSight ?? true,
        escaped: response?.escaped ?? 0,
        rays: request.rays ?? ROOM_DEFAULTS.rays,
        toString: () => 'RoomAcoustics',
      });
    },
    loadVelocityField: async (url: unknown, gridName?: unknown): Promise<object> => {
      if (typeof url !== 'string' || !url || !/\.nvdb(?:\.gz)?(?:[?#]|$)/i.test(url)) {
        throw new ScriptError('loadVelocityField(url, gridName?) expects a .nvdb or .nvdb.gz URL.');
      }
      if (gridName !== undefined && (typeof gridName !== 'string' || !gridName)) {
        throw new ScriptError('loadVelocityField gridName must be a non-empty string.');
      }
      let grid: NanoVdbVectorGrid;
      if (options.dryRun) {
        grid = { name: gridName ?? '', valueType: 'vec3f', gridClass: 0, background: [0, 0, 0], sample: () => [0, 0, 0] };
      } else {
        grid = await loadNanoVdbVector(resolveUrl(url), gridName, signal);
      }
      signal?.throwIfAborted();
      const handle = Object.freeze({});
      velocityFields.set(handle, { handle, grid, url: resolveAsset(url) });
      return handle;
    },
    importMesh: async (url: unknown, primPath: unknown, settings?: unknown): Promise<object> => {
      if (typeof url !== 'string' || !url || !(/\.((usda)|(obj))(?:[?#]|$)/i.test(url) || url.startsWith('data:model/obj;base64,'))) {
        throw new ScriptError('importMesh(url, primPath) expects a .usda or .obj URL.');
      }
      if (typeof primPath !== 'string' || !primPath.startsWith('/') || primPath === '/') {
        throw new ScriptError('importMesh(url, primPath) expects an absolute USD mesh prim path.');
      }
      // Optional refinement: { maxEdgeLength, within: { min, max } } (object space of the mesh).
      let refine: { maxEdgeLength: number; within?: { min: [number, number, number]; max: [number, number, number] } } | undefined;
      if (settings !== undefined) {
        const { maxEdgeLength, within, ...rest } = (typeof settings === 'object' && settings !== null && !Array.isArray(settings)
          ? settings : { invalid: true }) as Record<string, unknown>;
        const extra = Object.keys(rest)[0];
        if (extra) throw new ScriptError(`importMesh(url, primPath, { maxEdgeLength, within }) has no setting "${extra}".`);
        if (typeof maxEdgeLength !== 'number' || !Number.isFinite(maxEdgeLength) || maxEdgeLength <= 0) {
          throw new ScriptError('importMesh: maxEdgeLength must be a positive number (mesh units).');
        }
        let box: { min: [number, number, number]; max: [number, number, number] } | undefined;
        if (within !== undefined) {
          const { min, max } = (typeof within === 'object' && within !== null ? within : {}) as Record<string, unknown>;
          const vector = (value: unknown): value is [number, number, number] =>
            Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
          if (!vector(min) || !vector(max) || min.some((value, axis) => value > max[axis]!)) {
            throw new ScriptError('importMesh: within expects { min: [x, y, z], max: [x, y, z] } with min <= max.');
          }
          box = { min: [...min], max: [...max] };
        }
        refine = { maxEdgeLength, ...(box ? { within: box } : {}) };
      }
      let mesh: RawMesh;
      if (options.dryRun) {
        mesh = { points: [0, 0, 0, 1, 0, 0, 0, 1, 0], faceVertexCounts: [3], faceVertexIndices: [0, 1, 2] };
      } else if (/\.obj(?:[?#]|$)/i.test(url) || url.startsWith('data:model/obj;base64,')) {
        const { loadExternalMesh, weldRawMesh } = await import('../geometry/external-mesh.ts');
        const entry = url.startsWith('data:') ? url : resolveUrl(url);
        mesh = await loadExternalMesh(url.startsWith('data:') ? 'inline.obj' : entry, undefined,
          diagnostic => {
            graph.logs.push(diagnostic.message);
            if (options.host?.log) options.host.log(diagnostic.message);
            else console.warn(diagnostic.message);
          }, async uri => {
            const response = await fetch(url.startsWith('data:') ? entry : uri, { ...(signal ? { signal } : {}) });
            if (!response.ok) throw new ScriptError(`HTTP ${response.status}: ${uri}`);
            return response.arrayBuffer();
          });
        mesh = weldRawMesh(mesh);
      } else {
        const [{ importUsdStage }, { meshSourceFromScene }, { prepareMesh }] = await Promise.all([
          import('../usd/importer.ts'), import('../render/usd-scene-assets.ts'), import('../geometry/prepare.ts'),
        ]);
        const entry = resolveUrl(url);
        const failures: string[] = [];
        const scene = await importUsdStage(entry, {
          reader: { read: async uri => {
            if (!/\.usda(?:[?#]|$)/i.test(uri)) throw new ScriptError(`importMesh requires USDA text layers: ${uri}.`);
            return fetchText(uri);
          } },
          resolveArcs: true,
          sink: diagnostic => {
            if (diagnostic.level !== 'info') failures.push(diagnostic.message);
          },
        });
        if (failures.length) throw new ScriptError(`importMesh: ${failures.join('; ')}`);
        const prim = scene.prims.get(primPath);
        if (!prim || prim.typeName !== 'Mesh') throw new ScriptError(`importMesh: ${primPath} is not a USD Mesh.`);
        const scheme = prim.mesh?.subdivisionScheme ?? prim.attributes.get('subdivisionScheme')?.value;
        if (scheme !== 'none') throw new ScriptError('importMesh requires subdivisionScheme = "none"; subdivided cages are not supported.');
        const holes = prim.attributes.get('holeIndices')?.value;
        if ((Array.isArray(holes) && holes.length > 0) || prim.children.some(path => scene.prims.get(path)?.typeName === 'GeomSubset')) {
          throw new ScriptError('importMesh does not support holes or GeomSubsets.');
        }
        const unsupported = prim.mesh?.primvars.filter(primvar => !['st', 'st:indices'].includes(primvar.name)) ?? [];
        if (unsupported.length) throw new ScriptError(`importMesh does not support primvars: ${unsupported.map(primvar => primvar.name).join(', ')}.`);
        if (['points', 'normals', 'normals:indices', 'holeIndices', 'faceVertexCounts', 'faceVertexIndices', 'primvars:st', 'primvars:st:indices']
          .some(name => prim.attributes.get(name)?.timeSamples?.length)) {
          throw new ScriptError('importMesh requires static source geometry.');
        }
        const source = meshSourceFromScene(scene).meshFor(primPath);
        if (!source) throw new ScriptError(`importMesh: ${primPath} has no mesh geometry.`);
        const prepared = prepareMesh(source, { sink: diagnostic => {
          if (diagnostic.level !== 'info') failures.push(diagnostic.message);
        } });
        if (failures.length) throw new ScriptError(`importMesh: ${failures.join('; ')}`);
        const indices = Array.from(prepared.indices);
        if (!indices.length) throw new ScriptError(`importMesh: ${primPath} has no triangles.`);
        mesh = {
          points: Array.from(prepared.positions), faceVertexCounts: Array(indices.length / 3).fill(3), faceVertexIndices: indices,
          normals: { name: 'normals', interpolation: 'vertex', values: Array.from(prepared.normals), elementSize: 3 },
          ...(prepared.uvs ? { primvars: [{ name: 'st', interpolation: 'vertex', values: Array.from(prepared.uvs), elementSize: 2 }] } : {}),
        };
      }
      signal?.throwIfAborted();
      if (refine && !options.dryRun) {
        const { refineRawMesh } = await import('../geometry/refine.ts');
        try {
          mesh = refineRawMesh(mesh, refine);
        } catch (error) {
          throw new ScriptError(`importMesh: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const object: ScriptObject = { className: 'ImportedMesh', baseMesh: mesh, parameters: {}, translate: [0, 0, 0],
        rotate: [0, 0, 0], scale: [1, 1, 1], visible: true, removed: false };
      stageObjects.push(object);
      stageDirty = true;
      return objectHandle(object);
    },
    physics: async (settings: unknown): Promise<object[]> => {
      const { PHYSICS_FPS, simulateSoftBodies } = await import('../scene/soft-physics.ts');
      const record = (value: unknown, label: string, keys: readonly string[]): Record<string, unknown> => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ScriptError(`${label} expects an object.`);
        const extra = Object.keys(value).find(key => !keys.includes(key));
        if (extra) throw new ScriptError(`${label} has no setting "${extra}" (expected ${keys.join(', ')}).`);
        return value as Record<string, unknown>;
      };
      const numberIn = (value: unknown, label: string, min: number, max: number): number => {
        if (typeof value !== 'number' || !(value >= min && value <= max)) throw new ScriptError(`${label} expects a number from ${min} to ${max}.`);
        return value;
      };
      const vector = (value: unknown, label: string): [number, number, number] =>
        finiteNumbers(value, 3, label) as [number, number, number];
      const input = record(settings, 'physics(settings)', ['bodies', 'colliders', 'duration', 'floor', 'gravity', 'wind']);
      if (!Array.isArray(input.bodies) || !input.bodies.length) throw new ScriptError('physics: bodies expects a non-empty array.');
      if (input.colliders !== undefined && !Array.isArray(input.colliders)) throw new ScriptError('physics: colliders expects an array of scene objects.');

      const sceneObject = (value: unknown, label: string): ScriptObject => {
        const object = objectOf(value);
        const primitive = object && SCRIPT_PRIMITIVES[object.className];
        if (!object || object.removed || object.operation || object.baked || object.deform || object.deformers?.length || object.emitter
          || (!object.baseMesh && !primitive) || primitive?.usdType === 'Volume' || isScriptLight(primitive)) {
          throw new ScriptError(`${label} expects a plain scripted surface (primitive or imported mesh).`);
        }
        return object;
      };
      const localMeshOf = (object: ScriptObject): RawMesh => object.baseMesh ?? primitiveMesh(stageObjectShape({
        name: object.name ?? object.className, className: object.className, parameters: object.parameters,
        translate: [], rotate: [], scale: [], visible: true,
      }));
      const worldMeshOf = (object: ScriptObject): RawMesh => transformRawMesh(localMeshOf(object),
        transformMatrix({ translate: object.translate, rotate: object.rotate, scale: object.scale }));

      const colliders = ((input.colliders ?? []) as unknown[]).map((value, i) => {
        const object = sceneObject(value, `physics: colliders[${i}]`);
        const motion = object.translateKeyframes?.map(frame => ({
          time: frame.time, offset: frame.translate.map((component, axis) => component - object.translate[axis]!) as [number, number, number],
        }));
        const radius = object.className === 'Sphere' && object.scale.every(component => component === object.scale[0])
          ? Number(object.parameters.radius ?? SCRIPT_PRIMITIVES.Sphere!.defaults.radius) * object.scale[0]! : undefined;
        return radius === undefined
          ? { kind: 'mesh' as const, mesh: worldMeshOf(object), ...(motion ? { motion } : {}) }
          : { kind: 'ball' as const, center: [...object.translate] as [number, number, number], radius, ...(motion ? { motion } : {}) };
      });

      const replaced: Array<ScriptObject | undefined> = [];
      const bodies = [];
      for (const [i, value] of (input.bodies as unknown[]).entries()) {
        const label = `physics: bodies[${i}]`;
        const type = (value as { type?: unknown } | null)?.type ?? 'soft';
        if (type === 'cloth') {
          const body = record(value, label, ['type', 'size', 'segments', 'position', 'rotation', 'vertical', 'pin', 'mass', 'stiffness', 'selfContact', 'textureSize']);
          const size = typeof body.size === 'number' ? [body.size, body.size] : finiteNumbers(body.size ?? [2, 2], 2, `${label}.size`);
          if (size.some(side => !(side! > 0))) throw new ScriptError(`${label}.size must be positive.`);
          const pin = body.pin ?? 'none';
          if (pin !== 'none' && pin !== 'corners' && pin !== 'topCorners' && pin !== 'edge' && pin !== 'side') {
            throw new ScriptError(`${label}.pin expects "none", "corners", "topCorners", "edge" or "side".`);
          }
          replaced.push(undefined);
          bodies.push({
            type: 'cloth' as const, size: size as [number, number], pin: pin as 'none' | 'corners' | 'topCorners' | 'edge' | 'side',
            segments: numberIn(body.segments ?? 24, `${label}.segments`, 2, 64),
            position: vector(body.position ?? [0, 2, 0], `${label}.position`),
            rotation: numberIn(body.rotation ?? 0, `${label}.rotation`, -360, 360),
            vertical: body.vertical === true, selfContact: body.selfContact !== false,
            mass: numberIn(body.mass ?? 0.5, `${label}.mass`, 0.001, 1000),
            ...(body.stiffness === undefined ? {} : { stiffness: numberIn(body.stiffness, `${label}.stiffness`, 0, 1) }),
            textureSize: numberIn(body.textureSize ?? 1, `${label}.textureSize`, 0.001, 1000),
          });
          continue;
        }
        if (type !== 'soft' && type !== 'balloon') throw new ScriptError(`${label}.type expects "cloth", "soft" or "balloon".`);
        const body = record(value, label, ['type', 'object', 'mass', 'stiffness', 'resolution', 'pressure']);
        const object = sceneObject(body.object, `${label}.object`);
        if (object.translateKeyframes?.length || object.scaleKeyframes?.length || object.visibilityKeyframes?.length) {
          throw new ScriptError(`${label}.object cannot be animated.`);
        }
        if (replaced.includes(object)) throw new ScriptError(`${label}.object is already used by another body.`);
        replaced.push(object);
        let mesh = worldMeshOf(object);
        const extent = [0, 1, 2].map(axis => {
          const values = mesh.points.filter((_, index) => index % 3 === axis);
          return values.reduce((a, b) => Math.max(a, b), -Infinity) - values.reduce((a, b) => Math.min(a, b), Infinity);
        });
        // Coarse faces are split so that they can bend.
        const { refineRawMesh } = await import('../geometry/refine.ts');
        mesh = refineRawMesh(mesh, { maxEdgeLength: Math.max(...extent) / 12 });
        bodies.push({
          type: type as 'soft' | 'balloon', mesh,
          mass: numberIn(body.mass ?? (type === 'soft' ? 1 : 0.5), `${label}.mass`, 0.001, 1000),
          stiffness: numberIn(body.stiffness ?? 0.5, `${label}.stiffness`, 0, 1),
          resolution: numberIn(body.resolution ?? 6, `${label}.resolution`, 2, 16),
          pressure: numberIn(body.pressure ?? 1, `${label}.pressure`, 0.1, 3),
        });
      }

      let animations;
      try {
        animations = await simulateSoftBodies({
          bodies, colliders, signal,
          // Validation only checks that the bodies can be built.
          duration: options.dryRun ? 1 / PHYSICS_FPS : numberIn(input.duration ?? 3, 'physics: duration', 1 / PHYSICS_FPS, 20),
          floor: input.floor === undefined ? 0 : input.floor === null ? null : numberIn(input.floor, 'physics: floor', -10000, 10000),
          gravity: vector(input.gravity ?? [0, -9.81, 0], 'physics: gravity'),
          wind: vector(input.wind ?? [0, 0, 0], 'physics: wind'),
        });
      } catch (error) {
        if (error instanceof ScriptError) throw error;
        signal?.throwIfAborted();
        throw new ScriptError(error instanceof Error ? error.message : String(error));
      }
      signal?.throwIfAborted();
      return animations.map((baked, i) => {
        const source = replaced[i];
        if (source) source.removed = true;
        const object: ScriptObject = {
          className: 'ImportedMesh', baseMesh: baked[0]!.mesh, baked, parameters: {}, translate: [0, 0, 0],
          rotate: [0, 0, 0], scale: [1, 1, 1], visible: source?.visible ?? true, removed: false,
          ...(source?.material !== undefined ? { material: source.material } : {}),
          ...(source?.color ? { color: [...source.color] } : {}),
        };
        stageObjects.push(object);
        stageDirty = true;
        return objectHandle(object);
      });
    },
    expose: (value: unknown, name: unknown, label?: unknown): void => {
      const node = nodeOf(value);
      if (!node || typeof name !== 'string' || (label !== undefined && typeof label !== 'string')) {
        throw new ScriptError('expose(node, input, label?) expects a node, an input name and an optional label.');
      }
      const port = inputDef(node, name);
      if (!acceptsValue(port.type)) throw new ScriptError(`${node.name}.${port.name} cannot hold a literal value.`);
      if (exposed.some(entry => entry.node === node && entry.port.name === port.name)) {
        throw new ScriptError(`${node.name}.${port.name} is already exposed.`);
      }
      const input = node.inputs.get(port.name);
      if (input && 'node' in input) throw new ScriptError(`${node.name}.${port.name} is connected and cannot be exposed.`);
      if (!input && port.default === undefined) throw new ScriptError(`${node.name}.${port.name} has no literal value or default.`);
      exposed.push({ node, port, ...(typeof label === 'string' ? { label } : {}) });
    },
    environment: (shader: unknown): PromiseLike<void> => {
      const settings = environmentShaderSettings(shader);
      const root = terminalNode(shader, 'engine_environment_shader', 'environment(shader)');
      return action(async target => {
        await target.setEnvironmentShader(settings);
        bindings.set('environment', { root, apply: t => t.setEnvironmentShader(environmentShaderSettings(shader)) });
      });
    },
    postprocess: (shader: unknown): PromiseLike<void> => {
      const settings = imageShaderSettings(shader);
      const root = terminalNode(shader, 'engine_image_shader', 'postprocess(shader)');
      return action(async target => {
        await target.setImageShader(settings);
        bindings.set('postprocess', { root, apply: t => t.setImageShader(imageShaderSettings(shader)) });
      });
    },
    aov: (shader: unknown): PromiseLike<void> => {
      const view = aovView(shader);
      const root = terminalNode(shader, 'engine_aov_shader', 'aov(shader)');
      return action(async target => {
        await target.setPathTracingView(view);
        bindings.set('aov', { root, apply: t => t.setPathTracingView(aovView(shader)) });
      });
    },
    lightFilter: (shader: unknown): PromiseLike<void> => {
      const { lightPath, settings } = lightFilterShader(shader);
      const root = terminalNode(shader, 'engine_light_filter_shader', 'lightFilter(shader)');
      return action(async target => {
        await target.setLight(lightPath, { filter: settings });
        let currentPath = lightPath;
        const binding = { root, apply: async (t: ScriptHost): Promise<void> => {
          const next = lightFilterShader(shader);
          if (next.lightPath === currentPath) {
            await t.setLight(currentPath, { filter: next.settings });
            return;
          }
          const occupied = bindings.get(`filter:${next.lightPath}`);
          if (occupied && occupied !== binding) throw new ScriptError(`A scripted light filter already targets ${next.lightPath}.`);
          await t.moveLightFilter(currentPath, next.lightPath, next.settings);
          bindings.delete(`filter:${currentPath}`);
          currentPath = next.lightPath;
          bindings.set(`filter:${currentPath}`, binding);
        } };
        bindings.set(`filter:${currentPath}`, binding);
      });
    },
    scatter: (shader: unknown): number => {
      const settings = scatterShaderSettings(shader);
      const prototype = liveObjects().find(object => pathOf(object) === settings.prototypePath);
      const visible = prototype?.visible;
      const index = stageInstancers.length;
      const count = scatterScriptObjects(settings);
      const actual = stageInstancers[index]!.prototype;
      if (!scatterVisibility.has(actual)) scatterVisibility.set(actual, visible ?? actual.visible);
      scatterBindings.push({ root: terminalNode(shader, 'engine_scatter_shader', 'scatter(shader)'), shader, index,
        prototype: actual, hidePrototype: settings.hidePrototype });
      command();
      return count;
    },
    scene: async (entry: unknown): Promise<void> => {
      if (typeof entry !== 'string' || !entry) throw new ScriptError('scene(entry) expects a scene path.');
      discardStage();
      command();
      sceneRequested = true;
      scriptedTime = undefined;
      const sound = runSoundtrack;
      await queue;
      await host?.loadScene(resolveAsset(entry));
      if (sound) await host?.setSoundtrack?.(sound);
      for (const key of bindings.keys()) if (key.startsWith('material:')) bindings.delete(key);
      // Objects created next join this scene under /World: their names avoid its own.
      for (const path of [...host?.objects() ?? [], ...(host?.lights() ?? []).map(light => light.path),
        ...(host?.sceneCameras?.() ?? []).map(camera => camera.path)]) {
        const name = /^\/World\/([^/]+)/.exec(path)?.[1];
        if (name) objectNames.add(name);
      }
    },
    objects: (): string[] => {
      const live = liveObjects();
      if (sceneRequested) {
        return [...new Set([...(sceneQueries()?.objects() ?? []).filter(path => !scriptOwned(path)), ...live.map(pathOf)])];
      }
      return live.length ? live.map(pathOf) : [...sceneQueries()?.objects() ?? []];
    },
    render: renderFunction,
    assign: async (object: unknown, material: unknown): Promise<void> => {
      if (typeof object !== 'string' || !object) throw new ScriptError('assign(object, material) expects an object path.');
      const document = materialDocument(material);
      command();
      await queue;
      await host?.assignMaterial(object, document);
      const source = sourceOf(material);
      if (source && host) bindings.set(`material:${object}`, {
        root: source.node, apply: (target, entry, value, previous) => updateMaterialInput(target, object, material, entry, value, previous),
      });
      else bindings.delete(`material:${object}`);
    },
    load: async (path: unknown): Promise<object> => {
      if (typeof path !== 'string' || !path) throw new ScriptError('load(path) expects a .mtlx path.');
      const url = resolveUrl(path);
      const loaded = fromXml(await inlineIncludes(await fetchText(url), url, fetchText), library);
      for (const node of loaded.nodes) {
        for (const [name, input] of node.inputs) {
          if ('value' in input && typeof input.value === 'string' && input.value && inputDef(node, name).type === 'filename' &&
              !isAbsoluteFile(input.value)) {
            node.inputs.set(name, { value: new URL(input.value, url).href });
          }
        }
      }
      return importNodes(loaded.nodes, path);
    },
    material: (object: unknown): object => {
      if (typeof object !== 'string' || !object) throw new ScriptError('material(object) expects an object path.');
      if (options.dryRun && sceneRequested) {
        // The scene requested by scene() is not loaded while validating: stand in with a default material.
        const shader = createNode(library.resolve('standard_surface'));
        nameNode(shader, 'surface');
        const stand = createNode(library.resolve('surfacematerial'));
        nameNode(stand, 'material');
        assign(stand, 'surfaceshader', outputRef(shader, shader.def.outputs[0]!));
        return handleFor(stand);
      }
      if (!queries) throw new ScriptError('material(object) needs the viewer.');
      const current = queries.objectMaterial(object);
      if (!current) throw new ScriptError(`${object} has no MaterialX material.`);
      return importNodes(fromResolvedGraph(current.graph, library, current.name).nodes, object);
    },
    node: (name: unknown): object => {
      const node = graph.nodes.find(candidate => candidate.name === name && !pending.has(candidate));
      if (!node) {
        const names = graph.nodes.filter(candidate => !pending.has(candidate)).map(candidate => candidate.name);
        throw new ScriptError(`No node named "${String(name)}". Nodes: ${names.join(', ') || 'none'}.`);
      }
      return handleFor(node);
    },
    save: async (name: unknown, material?: unknown): Promise<void> => {
      if (typeof name !== 'string' || !name || /(^|[\\/])\.\.([\\/]|$)/.test(name)) {
        throw new ScriptError('save(name) expects a file name, e.g. save("render.png") or save("material.mtlx", surface).');
      }
      if (/\.usda$/i.test(name) && material === undefined) {
        if (!liveObjects().length) throw new ScriptError('save(".usda") writes the scene of the script\'s primitives: create one first.');
        command();
        const snapshot = snapshotStage();
        await queue;
        if (!host) return;
        // Documents are written next to the layer, which references them as ./<material>.mtlx.
        const directory = /^(.*[\\/])/.exec(name)?.[1] ?? '';
        const built = await buildStage(snapshot);
        await host.saveText(name, built.usda);
        for (const [file, xml] of built.written) await host.saveText(directory + file, xml);
        return;
      }
      const document = material === undefined ? undefined : materialDocument(material);
      if (document && !('xml' in document)) throw new ScriptError('save(name, material) expects a material of the script.');
      if (!document && !/\.(png|pfm|json)$/i.test(name)) {
        throw new ScriptError('save(name) writes the render (.png), the selected AOV (.pfm), the diagnostics (.json) or the scripted scene (.usda).');
      }
      command();
      await queue;
      if (document) await host?.saveText(name, document.xml);
      else if (/\.pfm$/i.test(name)) await host?.saveAov(name);
      else if (/\.json$/i.test(name)) await host?.saveDiagnostics(name);
      else await host?.saveImage(name);
    },
    stats: (): ScriptStats => {
      const stats = queries?.stats();
      const backend = String(settings.get('backend') ?? 'raster');
      return stats ? { ...stats, gpuMemory: { ...stats.gpuMemory } } : {
        backend, drawnBy: backend, pathTracer: 'idle',
        samples: 0, adaptive: false, paused: false, time: scriptedTime ?? 0, warnings: 0,
        gpuMemory: { total: 0, peak: 0, textures: 0, buffers: 0, textureLimit: 0 },
      };
    },
    converge: async (timeout: unknown = 600): Promise<ScriptStats> => {
      if (typeof timeout !== 'number' || !(timeout > 0)) throw new ScriptError('converge(seconds) expects a positive time limit.');
      command();
      await queue;
      await host?.waitForStop(timeout);
      return (viewer['stats'] as () => ScriptStats)();
    },
    capture: async (name: unknown, options: unknown): Promise<void> => {
      if (typeof name !== 'string' || !/\.png$/i.test(name) || /(^|[\\/])\.\.([\\/]|$)/.test(name)) {
        throw new ScriptError('capture(name, { samples }) expects a .png file name.');
      }
      const { samples, shutter, steps, denoise = false, ...extra } = (options ?? {}) as Record<string, unknown>;
      if (Object.keys(extra).length) throw new ScriptError(`capture: unknown options ${Object.keys(extra).join(', ')}. Options: samples, shutter, steps, denoise.`);
      if (typeof denoise !== 'boolean') throw new ScriptError('capture denoise expects a boolean.');
      if (!(Number.isInteger(samples) && (samples as number) > 0)) throw new ScriptError('capture(name, { samples }) expects a positive integer of samples.');
      let interval: { open: number; close: number; steps?: number } | undefined;
      if (shutter !== undefined) {
        const [open, close] = finiteNumbers(shutter, 2, 'capture shutter');
        if (close! < open!) throw new ScriptError('capture shutter expects [open, close] with open <= close.');
        if (steps !== undefined && !(Number.isInteger(steps) && (steps as number) > 0)) throw new ScriptError('capture steps expects a positive integer.');
        interval = { open: open!, close: close!, ...(steps !== undefined ? { steps: steps as number } : {}) };
      } else if (steps !== undefined) throw new ScriptError('capture steps needs a shutter.');
      command();
      await queue;
      await host?.capture(name, { samples: samples as number, ...(interval ? { shutter: interval } : {}), ...(denoise ? { denoise } : {}) });
    },
    video: async (name: unknown, options: unknown): Promise<void> => {
      if (typeof name !== 'string' || !/\.(mp4|webm)$/i.test(name) || /(^|[\\/])\.\.([\\/]|$)/.test(name)) {
        throw new ScriptError('video(name, options) expects an .mp4 or .webm file name.');
      }
      if (typeof options !== 'object' || options === null || Array.isArray(options)) {
        throw new ScriptError('video(name, options) expects an options object with start and end.');
      }
      const { start, end, fps = 24, samples = 1, shutter, steps, denoise = false, ...extra } = options as Record<string, unknown>;
      if (Object.keys(extra).length) throw new ScriptError(`video: unknown options ${Object.keys(extra).join(', ')}.`);
      if (typeof denoise !== 'boolean') throw new ScriptError('video denoise expects a boolean.');
      if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        throw new ScriptError('video start and end must be finite time codes with start < end.');
      }
      if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0 || fps > 120) throw new ScriptError('video fps must be greater than 0 and at most 120.');
      if (typeof samples !== 'number' || !Number.isSafeInteger(samples) || samples < 1) throw new ScriptError('video samples must be a positive integer.');
      let interval: ScriptVideoOptions['shutter'];
      if (shutter !== undefined) {
        const [open, close] = finiteNumbers(shutter, 2, 'video shutter');
        if (close! < open!) throw new ScriptError('video shutter expects [open, close] with open <= close.');
        if (steps !== undefined && !(Number.isSafeInteger(steps) && (steps as number) > 0)) throw new ScriptError('video steps expects a positive integer.');
        interval = { open: open!, close: close!, ...(steps !== undefined ? { steps: steps as number } : {}) };
      } else if (steps !== undefined) throw new ScriptError('video steps needs a shutter.');
      command();
      await queue;
      await host?.video(name, { start, end, fps, samples, ...(interval ? { shutter: interval } : {}), ...(denoise ? { denoise } : {}) }, signal);
    },
    diagnostics: (): { level: string; code?: string; message: string }[] =>
      (queries?.diagnostics() ?? []).map(record => ({ ...record })),
    capabilities: (): unknown => queries?.capabilities(),
    timeline: (): { start: number; end: number; fps: number } | undefined => {
      const timeline = sceneQueries()?.timeline();
      return timeline ? { ...timeline } : undefined;
    },
    time: (): number => scriptedTime ?? sceneQueries()?.time() ?? 0,
    setTime: (time: unknown): PromiseLike<void> => {
      if (typeof time !== 'number' || !Number.isFinite(time)) throw new ScriptError('setTime(time) expects a finite time code.');
      scriptedTime = time;
      return action(target => target.setTime(time));
    },
    transform: (spec: unknown): number[] => transformMatrix(spec),
    setTransform: (object: unknown, matrix?: unknown): PromiseLike<void> => {
      const path = objectPath('setTransform(object, matrix)', object);
      const values = matrix === undefined ? undefined : finiteNumbers(matrix, 16, 'setTransform matrix');
      return action(target => target.setTransform(path, values));
    },
    setVisibility: (object: unknown, visible?: unknown): PromiseLike<void> => {
      const path = objectPath('setVisibility(object, visible)', object);
      if (visible !== undefined && typeof visible !== 'boolean') throw new ScriptError('setVisibility(object, visible) expects a boolean.');
      return action(target => target.setVisibility(path, visible));
    },
    lights: (): { path: string; type: string }[] => (sceneQueries()?.lights() ?? []).map(light => ({ ...light })),
    setLight: (light: unknown, changes?: unknown): PromiseLike<void> => {
      const path = objectPath('setLight(light, changes)', light);
      const parsed = changes === undefined ? undefined : lightChanges(changes);
      return action(target => target.setLight(path, parsed));
    },
    setCamera: (camera: unknown): PromiseLike<void> => {
      const { eye, target: aim, fov, near, far, distance, projection, ...extra } = (camera ?? {}) as Record<string, unknown>;
      if (Object.keys(extra).length) throw new ScriptError(`setCamera: unknown fields ${Object.keys(extra).join(', ')}. Fields: eye, target, fov, near, far, distance, projection.`);
      if (fov !== undefined && !(typeof fov === 'number' && fov > 0 && fov < 180)) throw new ScriptError('setCamera fov expects degrees in (0, 180).');
      if (near !== undefined && !(typeof near === 'number' && Number.isFinite(near) && near > 0)) throw new ScriptError('setCamera near expects a positive finite number.');
      if (far !== undefined && !(typeof far === 'number' && Number.isFinite(far) && far > (typeof near === 'number' ? near : 0))) throw new ScriptError('setCamera far expects a finite number larger than near.');
      if (distance !== undefined && !(typeof distance === 'number' && Number.isFinite(distance) && distance > 0)) throw new ScriptError('setCamera distance expects a positive finite number.');
      if (projection !== undefined && projection !== 'perspective' && projection !== 'orthographic') {
        throw new ScriptError('setCamera projection expects "perspective" or "orthographic".');
      }
      const placed = { eye: finiteNumbers(eye, 3, 'setCamera eye'), target: finiteNumbers(aim, 3, 'setCamera target'),
        ...(fov !== undefined ? { fov: fov as number } : {}),
        ...(near !== undefined ? { near: near as number } : {}), ...(far !== undefined ? { far: far as number } : {}),
        ...(distance !== undefined ? { distance: distance as number } : {}),
        ...(projection !== undefined ? { projection: projection as 'perspective' | 'orthographic' } : {}) };
      return action(target => target.setCamera(placed));
    },
    cameraPose: (): ScriptCameraPose | undefined => {
      const pose = sceneQueries()?.camera?.();
      return pose && { ...pose, eye: [...pose.eye], target: [...pose.target] };
    },
    onFrame: (handler: unknown): void => {
      if (typeof handler !== 'function') throw new ScriptError('onFrame(handler) expects a function receiving { dt, elapsed, keys }.');
      frameHandlers.push(handler as (frame: unknown) => unknown);
    },
    onKey: (handler: unknown): void => {
      if (typeof handler !== 'function') throw new ScriptError('onKey(handler) expects a function receiving a key event.');
      keyHandlers.push(handler as (event: unknown) => unknown);
    },
    onClick: (handler: unknown): void => {
      if (typeof handler !== 'function') throw new ScriptError('onClick(handler) expects a function receiving a click event.');
      clickHandlers.push(handler as (event: unknown) => unknown);
    },
    addButton: (label: unknown, handler: unknown): object => {
      if (typeof handler !== 'function') throw new ScriptError('addButton(label, handler) expects a function called on each press.');
      const button = { id: ++buttonCount, label: controlLabel('addButton(label, handler)', label), active: false,
        handler: handler as (...args: unknown[]) => unknown, handle: {} };
      Object.defineProperties(button.handle, {
        ...controlProperties('addButton(label, handler)', button),
        active: { enumerable: true, get: () => button.active, set: (value: unknown) => { button.active = value === true; showButtons(); } },
      });
      buttons.push(button);
      showButtons();
      return button.handle;
    },
    addChoice: (label: unknown, choices: unknown, handler: unknown): object => {
      const signature = 'addChoice(label, choices, handler)';
      if (!Array.isArray(choices) || choices.length === 0 || !choices.every(choice => typeof choice === 'string' && choice !== '')) {
        throw new ScriptError(`${signature} expects a non-empty array of non-empty strings.`);
      }
      if (new Set(choices).size !== choices.length) throw new ScriptError(`${signature} expects distinct choices.`);
      if (typeof handler !== 'function') throw new ScriptError(`${signature} expects a function receiving the chosen value.`);
      const list = [...choices] as string[];
      const choice = { id: ++buttonCount, label: controlLabel(signature, label), active: false, choices: list, value: list[0]!,
        handler: handler as (...args: unknown[]) => unknown, handle: {} };
      Object.defineProperties(choice.handle, {
        ...controlProperties(signature, choice),
        choices: { enumerable: true, get: () => [...list] },
        value: { enumerable: true, get: () => choice.value, set: (value: unknown) => {
          if (typeof value !== 'string' || !list.includes(value)) throw new ScriptError(`${signature}: value must be one of ${list.join(', ')}.`);
          choice.value = value;
          showButtons();
        } },
      });
      buttons.push(choice);
      showButtons();
      return choice.handle;
    },
    addText: (text: unknown): object => {
      const checkText = (value: unknown): string => {
        if (typeof value !== 'string') throw new ScriptError('addText(text) expects a string.');
        return value;
      };
      const entry = { text: checkText(text) };
      const handle = {};
      Object.defineProperties(handle, {
        text: { enumerable: true, get: () => entry.text, set: (value: unknown) => { entry.text = checkText(value); showTexts(); } },
        remove: { value: (): void => {
          const index = texts.indexOf(entry);
          if (index >= 0) { texts.splice(index, 1); showTexts(); }
        } },
      });
      texts.push(entry);
      showTexts();
      return handle;
    },
    sceneCameras: () => (sceneQueries()?.sceneCameras?.() ?? []).map(camera => ({ ...camera })),
    selectSceneCamera: (path: unknown): PromiseLike<void> => {
      if (typeof path !== 'string' || !path) throw new ScriptError('selectSceneCamera(path) expects a camera prim path.');
      return action(target => target.selectSceneCamera?.(path) ?? Promise.resolve());
    },
    cameraViews: () => (sceneQueries()?.cameraViews?.() ?? []).map(view => ({ ...view })),
    saveCameraView: (name: unknown): PromiseLike<void> => {
      if (typeof name !== 'string' || !name.trim()) throw new ScriptError('saveCameraView(name) expects a non-empty name.');
      return action(target => target.saveCameraView?.(name) ?? Promise.resolve());
    },
    goToCameraView: (name: unknown, durationSeconds: unknown = 0): PromiseLike<void> => {
      if (typeof name !== 'string' || !name.trim()) throw new ScriptError('goToCameraView(name) expects a non-empty name.');
      if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds < 0 || durationSeconds > 30) {
        throw new ScriptError('goToCameraView duration must be in [0, 30] seconds.');
      }
      return action(target => target.goToCameraView?.(name, durationSeconds) ?? Promise.resolve());
    },
    addCameraKeyframe: (time: unknown): PromiseLike<void> => {
      if (typeof time !== 'number' || !Number.isFinite(time)) throw new ScriptError('addCameraKeyframe(time) expects a finite time.');
      return action(target => target.addCameraKeyframe?.(time) ?? Promise.resolve());
    },
    removeCameraKeyframe: (time: unknown): PromiseLike<void> => {
      if (typeof time !== 'number' || !Number.isFinite(time)) throw new ScriptError('removeCameraKeyframe(time) expects a finite time.');
      return action(target => target.removeCameraKeyframe?.(time) ?? Promise.resolve());
    },
    setCameraTime: (time: unknown): PromiseLike<void> => {
      if (typeof time !== 'number' || !Number.isFinite(time)) throw new ScriptError('setCameraTime(time) expects a finite time.');
      return action(target => target.setCameraTime?.(time) ?? Promise.resolve());
    },
    variants: (): { path: string; set: string; variants: string[]; selection?: string }[] =>
      (sceneQueries()?.variants() ?? []).map(set => ({ ...set, variants: [...set.variants] })),
    setVariant: (path: unknown, set: unknown, variant: unknown): PromiseLike<void> => {
      if (typeof path !== 'string' || typeof set !== 'string' || typeof variant !== 'string' || !path || !set || !variant) {
        throw new ScriptError('setVariant(path, set, variant) expects three names.');
      }
      return action(target => target.setVariant(path, set, variant));
    },
    materialParameters: (object: unknown) => {
      const path = objectPath('materialParameters(object)', object);
      return (sceneQueries()?.materialParameters(path) ?? []).map(parameter => ({ ...parameter, value: [...parameter.value] }));
    },
    setMaterialParameters: (object: unknown, values: unknown): PromiseLike<void> => {
      const path = objectPath('setMaterialParameters(object, values)', object);
      if (typeof values !== 'object' || values === null || Array.isArray(values)) {
        throw new ScriptError('setMaterialParameters(object, values) expects { id: value }.');
      }
      const changes = new Map(Object.entries(values).map(([id, value]): [string, number[]] => [id,
        typeof value === 'boolean' ? [value ? 1 : 0] : typeof value === 'number' ? finiteNumbers([value], 1, `parameter ${id}`)
          : finiteNumbers(value, undefined, `parameter ${id}`)]));
      return action(target => target.setMaterialParameters(path, changes));
    },
    log: (...values: unknown[]): void => {
      const message = values.map(value => typeof value === 'string' ? value
        : (value as Partial<OutputRef> | null)?.[OUTPUT] || nodeOf(value) || objectOf(value) ? String(value) : JSON.stringify(value)).join(' ');
      graph.logs.push(message);
      queries?.log?.(message);
    },
    // Validation runs (dry runs) do not load scenes: their checks would be meaningless.
    check: (condition: unknown, message: unknown): void => {
      if (typeof message !== 'string' || !message) throw new ScriptError('check(condition, message) expects a message.');
      if (options.dryRun) return;
      if (!condition) throw new ScriptError(`Check failed: ${message}`);
      (viewer['log'] as (text: string) => void)(`OK  ${message}`);
    },
  };

  // --- Scope ------------------------------------------------------------------
  const classes = new Map<string, unknown>();
  const classFor = (identifier: string): unknown => {
    if (classes.has(identifier)) return classes.get(identifier);
    if (identifier === 'HairSystem') {
      const create = function (this: unknown, init?: unknown): object {
        if (!new.target) throw new ScriptError('Use "new HairSystem()".');
        const object: ScriptObject = {
          className: identifier, parameters: {}, translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1],
          visible: true, removed: false, hairSettings: structuredClone(HAIR_DEFAULTS),
        };
        stageObjects.push(object);
        stageDirty = true;
        const handle = objectHandle(object);
        if (init !== undefined) {
          if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError('new HairSystem(properties) expects an object.');
          for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
        }
        return handle;
      };
      classes.set(identifier, create);
      return create;
    }
    if (identifier === 'Simulation') {
      const create = function (this: unknown, init?: unknown): object {
        if (!new.target) throw new ScriptError('Use "new Simulation()".');
        const draft: Partial<SimulationInput> = { rate: SIMULATION_DEFAULTS.rate };
        const properties: readonly (keyof SimulationInput)[] = ['code', 'passes', 'width', 'height', 'rate', 'inputs', 'stateless', 'sound'];
        const handle: object = new Proxy(Object.create(null) as object, {
          get: (_target, key) => {
            if (typeof key !== 'string' || key === 'then') return undefined;
            if (key === 'toString') return () => 'Simulation';
            if (!(properties as readonly string[]).includes(key)) {
              throw new ScriptError(`Simulation has no property "${key}". Properties: ${properties.join(', ')}.`);
            }
            if (key === 'sound') return simulationSounds.get(handle) ?? null;
            const value = draft[key as keyof SimulationInput];
            return Array.isArray(value) ? structuredClone(value) : value;
          },
          set: (_target, key, value) => {
            if (typeof key !== 'string' || !(properties as readonly string[]).includes(key)) {
              throw new ScriptError(`Simulation has no editable property "${String(key)}". Properties: ${properties.join(', ')}.`);
            }
            const name = key as keyof SimulationInput;
            if (name === 'sound') {
              const sound = soundHandle('Simulation.sound', value);
              if (sound) simulationSounds.set(handle, sound);
              else simulationSounds.delete(handle);
              if (liveObjects().some(object => object.implicitSimulation === handle)) stageDirty = true;
              return true;
            }
            try {
              (draft as Record<string, unknown>)[name] = validateSimulationProperty(name, value);
            } catch (error) {
              throw new ScriptError(`Simulation.${key}: ${error instanceof Error ? error.message : String(error)}`);
            }
            if (!liveObjects().some(object => object.implicitSimulation === handle)) return true;
            if (name !== 'inputs') {
              stageDirty = true;
              return true;
            }
            // Live inputs reach the running simulation without rebuilding the scene.
            let simulationId: string;
            try { simulationId = simulationKey(validateSimulationSettings(simulationInput(handle))); } catch { return true; }
            const values = [...draft.inputs!];
            void action(target => target.setSimulationInputs?.(simulationId, values) ?? Promise.resolve());
            return true;
          },
        });
        simulationDrafts.set(handle, draft);
        if (init !== undefined) {
          if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError('new Simulation(properties) expects an object.');
          for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
        }
        return handle;
      };
      classes.set(identifier, create);
      return create;
    }
    if (identifier === 'SoundShader') {
      const create = function (this: unknown, init?: unknown): object {
        if (!new.target) throw new ScriptError('Use "new SoundShader()".');
        const draft: SoundShaderInput = {};
        const properties: readonly string[] = SOUND_SHADER_PROPERTIES;
        const handle: object = new Proxy(Object.create(null) as object, {
          get: (_target, key) => {
            if (typeof key !== 'string' || key === 'then') return undefined;
            if (key === 'toString') return () => 'SoundShader';
            if (!properties.includes(key)) throw new ScriptError(`SoundShader has no property "${key}". Properties: ${properties.join(', ')}.`);
            if (key === 'emitters') return [...soundEmitters.get(handle) ?? []];
            if (key === 'impacts') return [...soundImpactSources.get(handle) ?? []];
            if (key === 'room') return soundRooms.has(handle) ? { ...soundRooms.get(handle) } : structuredClone(draft.room) ?? false;
            const value = draft[key as SoundShaderProperty] ?? (SOUND_SHADER_DEFAULTS as Record<string, unknown>)[key];
            return Array.isArray(value) ? structuredClone(value) : value;
          },
          set: (_target, key, value) => {
            if (typeof key !== 'string' || !properties.includes(key)) {
              throw new ScriptError(`SoundShader has no editable property "${String(key)}". Properties: ${properties.join(', ')}.`);
            }
            if (key === 'emitters') {
              if (!Array.isArray(value) || value.length > MAX_SOUND_EMITTERS || !value.every(item => objectHandles.has(item as object)
                || (Array.isArray(item) && item.length === 3 && item.every(component => typeof component === 'number' && Number.isFinite(component))))) {
                throw new ScriptError(`SoundShader.emitters expects at most ${MAX_SOUND_EMITTERS} scene objects or [x, y, z] positions.`);
              }
              soundEmitters.set(handle, value.map(item => (Array.isArray(item) ? [...item] : item)));
            } else if (key === 'impacts') {
              if (!Array.isArray(value) || value.length > MAX_SOUND_IMPACT_SOURCES
                || !value.every(item => typeof item === 'object' && item !== null && !Array.isArray(item))) {
                throw new ScriptError(`SoundShader.impacts expects at most ${MAX_SOUND_IMPACT_SOURCES} sources { particles, ground, sphere } or { hits, material }.`);
              }
              soundImpactSources.set(handle, value.map(item => ({ ...item as object })));
            } else if (key === 'room' && typeof value === 'object' && value !== null
              && ['source', 'listener'].some(name => objectHandles.has((value as Record<string, unknown>)[name] as object))) {
              // Scripted objects as source or listener: placed where they stand when the sound is used.
              const placeholder = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, objectHandles.has(item as object) ? [0, 0, 0] : item]));
              try {
                validateSoundShaderProperty('room', placeholder);
              } catch (error) {
                throw new ScriptError(`SoundShader.room: ${error instanceof Error ? error.message : String(error)}`);
              }
              soundRooms.set(handle, { ...value as object });
              delete draft.room;
            } else {
              try {
                (draft as Record<string, unknown>)[key] = validateSoundShaderProperty(key as SoundShaderProperty, value);
              } catch (error) {
                throw new ScriptError(`SoundShader.${key}: ${error instanceof Error ? error.message : String(error)}`);
              }
              if (key === 'room') soundRooms.delete(handle);
            }
            // Fields and simulations reading its analysis are rebuilt with the new sound.
            if (liveObjects().some(object => object.implicitSound === handle
              || (object.implicitSimulation && simulationSounds.get(object.implicitSimulation) === handle))) stageDirty = true;
            return true;
          },
        });
        soundDrafts.set(handle, draft);
        if (init !== undefined) {
          if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError('new SoundShader(properties) expects an object.');
          for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
        }
        return handle;
      };
      classes.set(identifier, create);
      return create;
    }
    if (identifier === 'ParticleSystem') {
      const create = function (this: unknown, init?: unknown): object {
        if (!new.target) throw new ScriptError('Use "new ParticleSystem()".');
        let name = 'particles';
        for (let i = 2; objectNames.has(name); i++) name = `particles_${i}`;
        objectNames.add(name);
        const system: ScriptParticles = {
          name, rate: 64, size: 0.05, trail: 0, fade: 0, duration: 72, removed: false,
          settings: {
            count: 128, seed: 1, emission: { kind: 'continuous', rate: 64 }, lifetime: 2,
            origin: [0, 1, 0], positionSpread: [0, 0, 0], velocity: [0, 0, 0], velocitySpread: [0, 0, 0],
            gravity: [0, -9.8, 0], wind: [0, 0, 0], turbulence: 0, step: 0.02, restitution: 0.3,
          },
        };
        const handle = new Proxy(Object.create(null) as object, {
          get: (_target, key) => {
            if (key === 'path') return `/World/${system.name}`;
            if (key === 'remove') return () => { system.removed = true; stageDirty = true; };
            if (key === 'prototype') return system.prototype && objectReferences.get(system.prototype);
            if (key === 'collider') return system.collider && objectReferences.get(system.collider);
            if (key === 'preset') return system.preset;
            if (key === 'rate' || key === 'size' || key === 'trail' || key === 'fade' || key === 'duration') return system[key];
            if (key === 'emission') return system.settings.emission.kind;
            if (key === 'bursts') return system.settings.emission.kind === 'burst' ? [...system.settings.emission.times ?? []] : [];
            if (key === 'sphere') return system.settings.sphere && structuredClone(system.settings.sphere);
            if (typeof key !== 'string' || !(key in system.settings)) return undefined;
            const value = system.settings[key as keyof ParticleSimulation];
            return Array.isArray(value) ? [...value] : value;
          },
          set: (_target, key, value) => {
            if (system.removed) throw new ScriptError('This particle system was removed.');
            if (key === 'prototype') {
              const prototype = objectOf(value);
              if (!prototype || prototype.removed) throw new ScriptError('ParticleSystem.prototype expects a live scene object.');
              system.prototype = prototype;
            } else if (key === 'collider') {
              if (value === null || value === undefined) delete system.collider;
              else {
                const collider = objectOf(value);
                if (!collider || collider.removed) throw new ScriptError('ParticleSystem.collider expects a live Sphere or null.');
                system.collider = collider;
              }
            } else if (key === 'preset') {
              const presets = {
                waterfall: { origin: [0, 2, 0], positionSpread: [0.7, 0, 0.2], velocity: [0, -1, 0], velocitySpread: [0.35, 0.2, 0.35], gravity: [0, -9.8, 0], wind: [0, 0, 0], turbulence: 0.4, size: 0.06, trail: 0 },
                mist: { origin: [0, 0.1, 0], positionSpread: [0.6, 0, 0.2], velocity: [0, 2, 0], velocitySpread: [1.5, 1, 1.5], gravity: [0, -4, 0], wind: [0, 0, 0], turbulence: 0.7, size: 0.025, trail: 0 },
                sparks: { origin: [0, 0.1, 0], positionSpread: [0.05, 0, 0.05], velocity: [0, 5, 0], velocitySpread: [2, 1.5, 2], gravity: [0, -9.8, 0], wind: [0, 0, 0], turbulence: 0.3, size: 0.025, trail: 0.12 },
                rain: { origin: [0, 3, 0], positionSpread: [2, 0, 2], velocity: [0, -4, 0], velocitySpread: [0.3, 0.5, 0.3], gravity: [0, -9.8, 0], wind: [0, 0, 0], turbulence: 0.2, size: 0.03, trail: 0.04 },
                snow: { origin: [0, 3, 0], positionSpread: [2, 0, 2], velocity: [0, -0.5, 0], velocitySpread: [0.2, 0.2, 0.2], gravity: [0, -0.4, 0], wind: [0.2, 0, 0], turbulence: 0.5, size: 0.06, trail: 0 },
              };
              if (typeof value !== 'string' || !Object.hasOwn(presets, value)) throw new ScriptError('ParticleSystem.preset expects waterfall, mist, sparks, rain or snow.');
              const preset = presets[value as keyof typeof presets];
              const { size, trail, ...forces } = preset;
              Object.assign(system.settings, structuredClone(forces));
              system.size = size;
              system.trail = trail;
              system.preset = value;
            } else if (key === 'emission') {
              if (value !== 'continuous' && value !== 'burst') throw new ScriptError('ParticleSystem.emission expects "continuous" or "burst".');
              system.settings.emission = value === 'burst' ? { kind: 'burst' } : { kind: 'continuous', rate: system.rate };
            } else if (key === 'bursts') {
              if (!Array.isArray(value) || value.length > 512) throw new ScriptError('ParticleSystem.bursts expects an array of at most 512 times in seconds.');
              const times = finiteNumbers(value, value.length, 'ParticleSystem.bursts');
              system.settings.emission = times.length ? { kind: 'burst', times } : { kind: 'burst' };
            } else if (key === 'rate' || key === 'size' || key === 'trail' || key === 'fade' || key === 'duration') {
              if (typeof value !== 'number' || !Number.isFinite(value)) throw new ScriptError(`ParticleSystem.${key} expects a finite number.`);
              system[key] = value;
              if (key === 'rate' && system.settings.emission.kind === 'continuous') system.settings.emission = { kind: 'continuous', rate: value };
            } else if (typeof key === 'string' && ['origin', 'positionSpread', 'velocity', 'velocitySpread', 'gravity', 'wind'].includes(key)) {
              const vector = finiteNumbers(value, 3, `ParticleSystem.${key}`);
              Object.assign(system.settings, { [key]: vector });
            } else if (key === 'ground') {
              if (value === null || value === undefined) delete system.settings.ground;
              else if (typeof value === 'number' && Number.isFinite(value)) system.settings.ground = value;
              else throw new ScriptError('ParticleSystem.ground expects a finite height or null.');
            } else if (key === 'sphere') {
              if (value === null || value === undefined) delete system.settings.sphere;
              else if (typeof value === 'object' && !Array.isArray(value)
                  && 'center' in value && 'radius' in value && typeof value.radius === 'number') {
                const center = finiteNumbers(value.center, 3, 'ParticleSystem.sphere.center');
                system.settings.sphere = { center: [center[0]!, center[1]!, center[2]!], radius: value.radius };
              } else throw new ScriptError('ParticleSystem.sphere expects { center, radius } or null.');
            } else if (typeof key === 'string' && ['count', 'seed', 'lifetime', 'turbulence', 'step', 'restitution'].includes(key)) {
              if (typeof value !== 'number' || !Number.isFinite(value)) throw new ScriptError(`ParticleSystem.${key} expects a finite number.`);
              Object.assign(system.settings, { [key]: value });
            } else throw new ScriptError(`ParticleSystem has no editable property "${String(key)}".`);
            stageDirty = true;
            return true;
          },
        });
        stageParticles.push(system);
        particleHandles.set(handle, system);
        stageDirty = true;
        if (init !== undefined) {
          if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError('new ParticleSystem(properties) expects an object.');
          for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
        }
        return handle;
      };
      classes.set(identifier, create);
      return create;
    }
    if (Object.hasOwn(DEFORMER_DEFAULTS, identifier)) {
      const kind = identifier as DeformerKind;
      const create = function (this: unknown, init?: unknown): object {
        if (!new.target) throw new ScriptError(`Use "new ${identifier}()".`);
        if (library.categoryOf(identifier) !== undefined && !shadowed.has(identifier)) {
          shadowed.add(identifier);
          (viewer['log'] as (text: string) => void)(`Warning: the ${identifier} deformer hides the MaterialX node of the same class name.`);
        }
        const settings: Deformer = { kind, ...DEFORMER_DEFAULTS[kind] };
        const handle = new Proxy(Object.create(null) as object, {
          get: (_target, key) => {
            if (typeof key !== 'string') return undefined;
            if (kind === 'Field' && key === 'field') {
              const source = fieldSources.get(handle);
              return source ? outputRef(source.node, source.output) : velocitySources.get(handle)?.handle;
            }
            if (key === 'keyframes') return settings.keyframes?.map(frame => ({
              time: frame.time,
              ...Object.fromEntries(Object.entries(frame.values).map(([name, value]) => [name, Array.isArray(value) ? [...value] : value])),
            })) ?? [];
            if (!(key in settings)) return undefined;
            const value = settings[key as keyof Deformer];
            return Array.isArray(value) ? [...value] : value;
          },
          set: (_target, key, value) => {
            if (kind === 'Field' && key === 'field') {
              const velocity = typeof value === 'object' && value !== null ? velocityFields.get(value) : undefined;
              const source = sourceOf(value);
              if (!velocity && (!source || source.output.type !== 'vector3')) {
                throw new ScriptError('Field.field expects a MaterialX vector3 output or a NanoVDB velocity field.');
              }
              fieldSources.delete(handle);
              velocitySources.delete(handle);
              if (velocity) velocitySources.set(handle, velocity);
              else fieldSources.set(handle, source!);
              if (stageObjects.some(object => object.deformers?.includes(handle) && !object.removed)) stageDirty = true;
              return true;
            }
            if (typeof key !== 'string' || key === 'kind' || (key !== 'keyframes' && !Object.hasOwn(DEFORMER_DEFAULTS[kind], key))) {
              throw new ScriptError(`${kind} has no editable property "${String(key)}".`);
            }
            try {
              if (key === 'keyframes') settings.keyframes = deformerKeyframes(settings, value);
              else {
                const candidate = { ...settings, [key]: Array.isArray(value) ? [...value] : value };
                validateDeformer(candidate);
                Object.assign(settings, candidate);
              }
            } catch (error) {
              throw new ScriptError(error instanceof Error ? error.message : String(error));
            }
            if (stageObjects.some(object => object.deformers?.includes(handle) && !object.removed)) stageDirty = true;
            return true;
          },
        });
        deformers.set(handle, settings);
        if (init !== undefined) {
          if (typeof init !== 'object' || init === null || Array.isArray(init)) throw new ScriptError(`new ${kind}(properties) expects an object.`);
          for (const [key, value] of Object.entries(init)) (handle as Record<string, unknown>)[key] = value;
        }
        return handle;
      };
      classes.set(identifier, create);
      return create;
    }
    if (Object.hasOwn(SCRIPT_PRIMITIVES, identifier)) {
      const category = library.categoryOf(identifier);
      const primitive = function (this: unknown, properties?: unknown): object {
        if (!new.target) throw new ScriptError(`Use "new ${identifier}()".`);
        // A type name selects the MaterialX node this primitive hides (`new Volume("material")`).
        if (typeof properties === 'string' && category !== undefined) return handleFor(createNode(library.resolve(category, properties)));
        return createPrimitive(identifier, properties);
      };
      classes.set(identifier, primitive);
      return primitive;
    }
    if (identifier === 'Sdf' || identifier === 'ImplicitSurface') {
      const create = function (this: unknown, properties?: unknown): object {
        if (!new.target) throw new ScriptError(`Use "new ${identifier}()".`);
        return createSdf(properties, identifier);
      };
      classes.set(identifier, create);
      return create;
    }
    if (Object.hasOwn(SHAPE_DEFAULTS, identifier)) {
      const create = function (this: unknown, properties?: unknown): object {
        if (!new.target) throw new ScriptError(`Use "new ${identifier}()".`);
        return createShape(identifier, properties);
      };
      classes.set(identifier, create);
      return create;
    }
    if (Object.hasOwn(SCRIPT_BOOLEAN_OPERATIONS, identifier)) {
      const category = library.categoryOf(identifier);
      const boolean = function (this: unknown, properties?: unknown): object {
        if (!new.target) throw new ScriptError(`Use "new ${identifier}()".`);
        // A type name selects the MaterialX node this operator hides (`new Difference("color3")`).
        if (typeof properties === 'string' && category !== undefined) return handleFor(createNode(library.resolve(category, properties)));
        return createBooleanOperation(identifier, properties);
      };
      classes.set(identifier, boolean);
      return boolean;
    }
    const category = library.categoryOf(identifier);
    const create = category === undefined ? undefined : function (this: unknown, variant?: unknown): object {
      if (!new.target) throw new ScriptError(`Use "new ${identifier}()".`);
      if (variant !== undefined && typeof variant !== 'string') throw new ScriptError(`new ${identifier}(type) expects a type name.`);
      return handleFor(createNode(library.resolve(category, variant)));
    };
    classes.set(identifier, create);
    return create;
  };

  const variables = new Map<string, unknown>();
  const moduleMx = {
    ...mx,
    line: (): void => {
      if (signal?.aborted) throw stopped();
      if (options.dryRun && (++steps & 1023) === 0 && performance.now() - started > DRY_RUN_TIME_LIMIT_MS) {
        throw new ScriptError(`Validation stopped after ${DRY_RUN_TIME_LIMIT_MS / 1000} s: infinite loop?`);
      }
    },
  };
  const scriptArgs = Object.freeze({ ...options.args });
  const makeScope = (
    localVariables: Map<string, unknown>,
    moduleLoader: (path: unknown) => Promise<unknown>,
    moduleScope = false,
  ): object => new Proxy(Object.create(null) as object, {
    has: (_target, key) => typeof key === 'string' &&
      (localVariables.has(key) || SCRIPT_GLOBALS.has(key) || classFor(key) !== undefined || !(key in globalThis)),
    get: (_target, key) => {
      if (typeof key !== 'string') return undefined;
      if (key === Symbol.unscopables as unknown) return undefined;
      if (localVariables.has(key)) return localVariables.get(key);
      if (key === '__mx') return moduleScope ? moduleMx : mx;
      if (key === 'Math') return math;
      if (key === 'loadScriptModule') return moduleLoader;
      if (key === 'args') return scriptArgs;
      if (key in viewer) return viewer[key];
      const create = classFor(key);
      if (create) return create;
      throw new ScriptError(`${key} is not defined.`);
    },
    set: (_target, key, value) => {
      if (typeof key !== 'string') return false;
      // `material`, `node`... are also the natural names of nodes; assigning them shadows the functions.
      if (SCRIPT_GLOBALS.has(key) && !SHADOWABLE_GLOBALS.has(key)) throw new ScriptError(`${key} is reserved by material scripts.`);
      if (classFor(key)) {
        const type = key === 'HairSystem' ? 'hair system' : Object.hasOwn(SCRIPT_PRIMITIVES, key) ? 'primitive'
          : Object.hasOwn(SCRIPT_BOOLEAN_OPERATIONS, key) ? 'boolean operator'
            : Object.hasOwn(DEFORMER_DEFAULTS, key) ? 'deformer' : 'node';
        throw new ScriptError(`${key} is a ${type} type and cannot be reassigned.`);
      }
      localVariables.set(key, value);
      const node = nodeOf(value) ?? (value as Partial<OutputRef> | null)?.[OUTPUT]?.node;
      if (node && pending.has(node)) nameNode(node, key);
      const object = objectOf(value);
      if (object && object.name === undefined) nameObject(object, key);
      return true;
    },
  });

  const loadScriptModule = async (
    path: unknown, parentUrl: string, ancestors: readonly string[], nested = false,
  ): Promise<unknown> => {
    if (typeof path !== 'string' || !path.trim()) throw new ScriptError('loadScriptModule(path) expects a non-empty URL.');
    const url = new URL(resolveAsset(nested ? new URL(path, parentUrl).href : path), parentUrl).href;
    if (ancestors.includes(url)) throw new ScriptError(`Circular script module import: ${[...ancestors, url].join(' -> ')}`);
    let active = true;
    try {
      const source = await abortable(fetchText(url));
      const body = transformScript(source, 'line');
      const runModule = new AsyncFunction('scope', `with (scope) {\n${body}\n}`);
      const moduleScope = makeScope(new Map(), child => loadScriptModule(child, url, active ? [...ancestors, url] : [], true), true);
      const exports = await abortable(runModule(moduleScope));
      if (!exports || typeof exports !== 'object' || Array.isArray(exports)) {
        throw new ScriptError('A script module must return an object.');
      }
      return exports;
    } catch (error) {
      if (signal?.aborted) throw stopped();
      const location = error instanceof ScriptError && error.message.startsWith('Syntax error:') && error.line !== undefined
        ? `:${error.line}` : '';
      throw new ScriptError(`Script module ${url}${location}: ${error instanceof Error ? error.message : String(error)}`, currentLine || undefined);
    } finally {
      active = false;
    }
  };
  const scope = makeScope(variables, path => loadScriptModule(path, baseUrl, []));
  const body = transformScript(code, hooks?.pausable ? 'step' : 'line');
  let run: (scope: object) => Promise<unknown>;
  try {
    run = new AsyncFunction('scope', `with (scope) {\n${body}\n}`);
  } catch (error) {
    throw new ScriptError(`Syntax error: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    if (signal?.aborted) throw stopped();
    const running = run(scope);
    // A stopped script may still reject later; that rejection is already reported.
    running.catch(() => {});
    await abortable(running);
    // Primitive changes after the last viewer command are shown once the script ends.
    flushStage();
    await abortable(queue);
    const interact = options.host?.interact;
    const interactive = frameHandlers.length || keyHandlers.length || clickHandlers.length || buttons.length;
    if (interactive && interact && signal && !options.dryRun && !signal.aborted) {
      options.host!.log?.('Script interactif : onFrame/onKey/onClick/addButton actifs jusqu’à l’arrêt du script.');
      let keyFailure: unknown;
      let elapsed = 0;
      const settle = (result: unknown): void => {
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          (result as PromiseLike<unknown>).then(undefined, (error: unknown) => { keyFailure ??= error; });
        }
      };
      const dispatch = (handlers: ReadonlyArray<(event: unknown) => unknown>, event: unknown): void => {
        for (const handler of handlers) {
          try { settle(handler(event)); } catch (error) { keyFailure ??= error; }
        }
      };
      try {
        await interact.call(options.host, {
          frame: async (seconds, keys) => {
            if (keyFailure !== undefined) throw keyFailure;
            // The previous frame's commands are done: time() reads the viewer again (timeline playback, scrubbing).
            scriptedTime = undefined;
            elapsed += seconds;
            for (const handler of frameHandlers) await handler({ dt: seconds, elapsed, keys: new Set(keys) });
            flushStage();
            await abortable(queue);
          },
          key: event => {
            let consumed = false;
            dispatch(keyHandlers, { ...event, preventDefault: () => { consumed = true; } });
            return consumed;
          },
          click: event => {
            dispatch(clickHandlers, { ...event, ray: { origin: [...event.ray.origin], direction: [...event.ray.direction] } });
          },
          button: (id, value) => {
            const control = buttons.find(candidate => candidate.id === id);
            if (!control) return;
            if (!control.choices) {
              dispatch([control.handler], control.handle);
            } else if (value !== undefined && control.choices.includes(value)) {
              control.value = value;
              dispatch([event => control.handler(event, control.handle)], value);
            }
          },
        }, signal);
      } catch (error) {
        // Stopping the script ends the session; only a failing callback is an error.
        if (!signal.aborted) throw error;
      }
    }
  } catch (error) {
    if (error instanceof ScriptError && error.line !== undefined) throw error;
    throw new ScriptError(error instanceof Error ? error.message : String(error), errorLine(error) ?? (currentLine || undefined));
  } finally {
    // The buttons belong to the run: they disappear with it (texts stay until the next run).
    if (buttons.length) {
      buttons.length = 0;
      showButtons();
    }
  }
  for (const node of [...pending]) nameNode(node, node.def.category);
  exposedParameters();
  // Unwrapped: an interactive session ends by aborting the signal, which the host proxy rejects.
  boundSceneRevision = host ? options.host!.sceneRevision() : undefined;
  return graph;
}

// ---------------------------------------------------------------------------
// XML and script generation

const formatNumber = (value: number): string => String(Number(value.toPrecision(6)));

function formatXmlValue(value: ScriptValue): string {
  if (Array.isArray(value)) return value.map(formatNumber).join(', ');
  if (typeof value === 'number') return formatNumber(value);
  return String(value);
}

/** Nodes with a `surfacematerial` bound to the last surface shader when none exists. */
function withMaterial(graph: ScriptGraph, library: ScriptLibrary): ScriptNode[] {
  if (graph.nodes.some(node => node.def.outputs.some(port => port.type === 'material'))) return graph.nodes;
  const shader = [...graph.nodes].reverse().find(node =>
    node.def.outputs.some(port => port.type === 'surfaceshader' || port.type === 'volumeshader'));
  if (!shader) return graph.nodes;
  const shaderType = shader.def.outputs.some(port => port.type === 'surfaceshader' || port.type === 'displacementshader')
    ? 'surfaceshader' : 'volumeshader';
  const category = 'surfacematerial';
  const definition = library.variants(category).find(candidate =>
    candidate.inputs.some(port => port.name === shaderType && port.type === shaderType) &&
    candidate.outputs.some(port => port.type === 'material'));
  if (!definition) return graph.nodes;
  const names = new Set(graph.nodes.map(node => node.name));
  let name = 'material';
  for (let i = 2; names.has(name); i++) name = `material_${i}`;
  const material: ScriptNode = { name, def: definition, inputs: new Map() };
  for (const type of ['surfaceshader', 'displacementshader', 'volumeshader']) {
    if (definition.inputs.some(port => port.name === type && port.type === type)) {
      const output = shader.def.outputs.find(port => port.type === type);
      if (output) connect(material, type, shader, output);
    }
  }
  return [...graph.nodes, material];
}

export interface ToXmlOptions {
  /** Prefix for relative texture paths (MaterialX `fileprefix`). */
  filePrefix?: string;
  /** Map packaged filename inputs when producing a document for execution. */
  resolveAssetUrl?: (url: string) => string;
}

function writeXml(graph: ScriptGraph, library: ScriptLibrary, options: ToXmlOptions = {}): string {
  const prefix = options.filePrefix ? ` fileprefix="${escapeXml(options.filePrefix)}"` : '';
  const lines = ['<?xml version="1.0"?>', `<materialx version="1.39"${prefix}>`];
  for (const node of withMaterial(graph, library)) {
    const preferred = library.variantArgument(node.def) === undefined && nodeType(node.def) !== 'multioutput';
    // The engine (like MaterialX getColorSpace) reads the color space declared on the file input itself.
    const fileInputs = [...node.inputs].filter(([name, input]) => 'value' in input && inputDef(node, name).type === 'filename');
    const colorspace = node.colorspace ? ` colorspace="${escapeXml(node.colorspace)}"` : '';
    const open = `  <${node.def.category} name="${escapeXml(node.name)}" type="${nodeType(node.def)}"${preferred ? '' : ` nodedef="${node.def.name}"`}${fileInputs.length ? '' : colorspace}`;
    if (!node.inputs.size) {
      lines.push(`${open} />`);
      continue;
    }
    lines.push(`${open}>`);
    for (const [name, input] of node.inputs) {
      const type = inputDef(node, name).type;
      const source = 'node' in input
        ? `nodename="${escapeXml(input.node.name)}"${input.node.def.outputs.length > 1 ? ` output="${input.output}"` : ''}`
        : `value="${escapeXml(formatXmlValue(type === 'filename' && typeof input.value === 'string' && input.value
          ? options.resolveAssetUrl?.(input.value) ?? input.value : input.value))}"${type === 'filename' ? colorspace : ''}`;
      lines.push(`    <input name="${name}" type="${type}" ${source} />`);
    }
    lines.push(`  </${node.def.category}>`);
  }
  lines.push('</materialx>', '');
  return lines.join('\n');
}

const ENGINE_PRESET_CATEGORIES = new Set([
  'water', 'water_caustics', 'lava', 'fire', 'smoke', 'clouds', 'ice', 'mud', 'wet_sand',
]);

export function toXml(graph: ScriptGraph, library: ScriptLibrary, options: ToXmlOptions = {}): string {
  if (!graph.nodes.some(node => ENGINE_PRESET_CATEGORIES.has(node.def.category))) return writeXml(graph, library, options);
  const source = writeXml(graph, library, options);
  const rootStart = source.indexOf('<materialx');
  const bodyStart = source.indexOf('>', rootStart) + 1;
  const bodyEnd = source.lastIndexOf('</materialx>');
  const body = source.slice(bodyStart, bodyEnd);
  const prefix = options.filePrefix ? ` fileprefix="${escapeXml(options.filePrefix)}"` : '';
  const definitions = `<materialx version="1.39"${prefix}>${ENGINE_PRESET_LIBRARY_XML}${body}</materialx>`;
  return writeXml(fromXml(definitions, library), library, options);
}

/** NodeDef of a node: its explicit NodeDef when the library has it, else the variant matching its type and inputs. */
function matchNodeDef(
  library: ScriptLibrary, category: string, type: string | undefined, inputs: readonly { name: string; type?: string | undefined }[],
  explicit: string | undefined, label: string,
): ScriptNodeDef {
  if (explicit) {
    try { return library.resolve(category, explicit); } catch { /* engine-specific NodeDef: match below */ }
  }
  const variants = library.variants(category);
  if (!variants.length) throw new ScriptError(`Unknown node type <${category}>.`);
  const matches = variants.filter(def => (!type || nodeType(def) === type) && inputs.every((input) => {
    const port = def.inputs.find(candidate => candidate.name === input.name);
    return port && (!input.type || port.type === input.type);
  }));
  if (!matches.length) throw new ScriptError(`No ${category} NodeDef matches node "${label}".`);
  return matches[0]!;
}

/** NodeDef of a document node: explicit `nodedef`, else the variant matching its type and input types. */
function documentNodeDef(element: XmlElement, library: ScriptLibrary): ScriptNodeDef {
  const explicit = element.attributes.get('nodedef');
  if (explicit) return library.resolve(element.tag, explicit);
  const inputs = element.children.filter(child => child.tag === 'input')
    .map(child => ({ name: child.attributes.get('name') ?? '', type: child.attributes.get('type') }));
  return matchNodeDef(library, element.tag, element.attributes.get('type'), inputs, undefined, element.attributes.get('name') ?? '');
}

/** MaterialX elements that do not describe shading nodes (geometry bindings, layout, metadata). */
const IGNORED_ELEMENTS = new Set([
  'look', 'lookgroup', 'materialassign', 'collection', 'geominfo', 'geomprop', 'propertyset', 'propertysetassign',
  'variantset', 'variantassign', 'visibility', 'backdrop', 'token', 'unitdef', 'unittypedef', 'typedef',
  'attributedef', 'targetdef', 'nodedef', 'implementation',
]);

/** A `<materialx>` document or `<nodegraph>`: the naming scope of nodes, outputs and interface inputs. */
interface DocumentScope {
  path: string;
  parent?: DocumentScope;
  filePrefix: string;
  nodes: Map<string, ScriptNode>;
  graphs: Map<string, DocumentScope>;
  outputs: Map<string, XmlElement>;
  interface: Map<string, XmlElement>;
}

type ResolvedSource = { value: string; filePrefix: string } | { node: ScriptNode; output: ScriptPortDef };

const isAbsoluteFile = (file: string): boolean => /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(file);

/**
 * Read a MaterialX document whose nodes are defined by `library` or by the document's own NodeDefs.
 * Node graphs are flattened: their nodes join the script, graph outputs connect to the node behind
 * them, and interface inputs are replaced by the value or connection they receive. A node of a
 * document NodeDef is replaced by the nodes of its nodegraph implementation, fed by the node's
 * inputs or the NodeDef defaults. `<xi:include>` must be inlined first (`inlineIncludes`).
 */
export function fromXml(xml: string, library: ScriptLibrary): ScriptGraph {
  const graph: ScriptGraph = { nodes: [] };
  const pending: Array<{ node: ScriptNode; element: XmlElement; scope: DocumentScope; localName: string }> = [];
  const prefixOf = (element: XmlElement, inherited: string): string => element.attributes.get('fileprefix') ?? inherited;
  const root = materialxRoot(xml);

  // Document NodeDefs, by category, and their nodegraph implementations.
  const nodeDefElements = new Map<string, XmlElement>();
  const implementations = new Map<string, XmlElement>();
  for (const child of root.children) {
    const name = child.attributes.get('name');
    if (child.tag === 'nodedef' && name && child.attributes.get('node')) nodeDefElements.set(name, child);
    const implemented = child.attributes.get('nodedef');
    if (child.tag === 'nodegraph' && implemented) implementations.set(implemented, child);
  }
  const customDefs = readNodeDefs(nodeDefElements);
  const custom = new Map<string, ScriptNodeDef[]>();
  for (const def of [...customDefs.defs, ...customDefs.versions]) custom.set(def.category, [...(custom.get(def.category) ?? []), def]);
  const customDef = (element: XmlElement): ScriptNodeDef | undefined => {
    const candidates = custom.get(element.tag);
    if (!candidates) return undefined;
    const explicit = element.attributes.get('nodedef');
    const type = element.attributes.get('type');
    return explicit ? candidates.find(def => def.name === explicit)
      : candidates.find(def => !type || nodeType(def) === type) ?? candidates[0];
  };

  const newScope = (name: string, parent: DocumentScope, filePrefix: string): DocumentScope => ({
    path: parent.path ? `${parent.path}_${name}` : name, parent, filePrefix,
    nodes: new Map(), graphs: new Map(), outputs: new Map(), interface: new Map(),
  });
  const collect = (element: XmlElement, scope: DocumentScope, expanding: readonly string[]): void => {
    for (const child of element.children) {
      const name = child.attributes.get('name');
      if (IGNORED_ELEMENTS.has(child.tag)) continue;
      if (child.tag === 'xi:include') {
        throw new ScriptError(`<xi:include href="${child.attributes.get('href') ?? ''}"> must be inlined before reading the document.`);
      }
      if (!name) throw new ScriptError(`<${child.tag}> has no name.`);
      if (child.tag === 'output') {
        scope.outputs.set(name, child);
      } else if (child.tag === 'input') {
        if (!scope.parent) throw new ScriptError(`Document-level <input> "${name}" is not supported.`);
        scope.interface.set(name, child);
      } else if (child.tag === 'nodegraph') {
        // NodeDef implementations are expanded where their nodes are used.
        if (child.attributes.has('nodedef')) continue;
        if (scope.graphs.has(name) || scope.nodes.has(name)) throw new ScriptError(`Duplicate name "${name}".`);
        const graphScope = newScope(name, scope, prefixOf(child, scope.filePrefix));
        scope.graphs.set(name, graphScope);
        collect(child, graphScope, expanding);
      } else if (customDef(child) && !customDef(child)!.outputs.some(port => port.type === 'material')) {
        if (scope.nodes.has(name) || scope.graphs.has(name)) throw new ScriptError(`Duplicate node name "${name}".`);
        const def = customDef(child)!;
        if (expanding.includes(def.name)) throw new ScriptError(`NodeDef "${def.name}" is implemented recursively.`);
        const implementation = implementations.get(def.name);
        if (!implementation) throw new ScriptError(`NodeDef "${def.name}" has no nodegraph implementation in the document.`);
        const instance = newScope(name, scope, prefixOf(child, scope.filePrefix));
        scope.graphs.set(name, instance);
        collect(implementation, instance, [...expanding, def.name]);
        for (const input of child.children.filter(element => element.tag === 'input')) {
          const inputName = input.attributes.get('name') ?? '';
          if (!def.inputs.some(port => port.name === inputName)) {
            throw new ScriptError(`${def.category} (${def.name}) has no input "${inputName}".`);
          }
        }
        for (const port of def.inputs) {
          const authored = child.children.find(input => input.tag === 'input' && input.attributes.get('name') === port.name);
          const declared = new Map([['name', port.name], ['type', port.type]]);
          if (port.default !== undefined) declared.set('value', formatXmlValue(port.default));
          // Without a usable default, the implementation node keeps its own default.
          instance.interface.set(port.name, authored ?? { tag: 'input', children: [], attributes: declared });
        }
      } else {
        if (scope.nodes.has(name) || scope.graphs.has(name)) throw new ScriptError(`Duplicate node name "${name}".`);
        const node: ScriptNode = { name, def: documentNodeDef(child, library), inputs: new Map() };
        const colorspace = child.attributes.get('colorspace');
        if (colorspace) node.colorspace = colorspace;
        scope.nodes.set(name, node);
        graph.nodes.push(node);
        pending.push({ node, element: child, scope, localName: name });
      }
    }
  };
  const document: DocumentScope = {
    path: '', filePrefix: prefixOf(root, ''), nodes: new Map(), graphs: new Map(), outputs: new Map(), interface: new Map(),
  };
  collect(root, document, []);

  // Flattened nodes keep their name unless another node already uses it.
  const used = new Set(pending.filter(item => !item.scope.parent).map(item => item.localName));
  for (const { node, scope, localName } of pending) {
    if (!scope.parent) continue;
    let name = used.has(localName) ? `${scope.path}_${localName}` : localName;
    const base = name;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    node.name = name;
  }

  const describe = (scope: DocumentScope, name: string): string => scope.path ? `${scope.path}/${name}` : name;
  const graphOutput = (scope: DocumentScope, graphName: string, outputName: string | undefined, label: string): ResolvedSource | undefined => {
    const target = scope.graphs.get(graphName);
    if (!target) throw new ScriptError(`${label} references unknown node graph "${graphName}".`);
    const outputs = [...target.outputs.values()];
    const output = outputName !== undefined ? target.outputs.get(outputName) : outputs.length === 1 ? outputs[0] : undefined;
    if (!output) throw new ScriptError(`${label} references unknown output "${graphName}.${outputName ?? ''}".`);
    return resolve(output, target, label);
  };
  // Source of an input or output element in `scope`: a value, a node output, or nothing (NodeDef default).
  const resolve = (element: XmlElement, scope: DocumentScope, label: string): ResolvedSource | undefined => {
    const attributes = element.attributes;
    const nodeName = attributes.get('nodename');
    const graphName = attributes.get('nodegraph');
    const interfaceName = attributes.get('interfacename');
    if (nodeName !== undefined) {
      const node = scope.nodes.get(nodeName);
      if (node) {
        const outputName = attributes.get('output');
        const output = outputName ? node.def.outputs.find(port => port.name === outputName) : node.def.outputs[0];
        if (!output) throw new ScriptError(`${label} references unknown output "${nodeName}.${outputName ?? ''}".`);
        return { node, output };
      }
      // MaterialX 1.38 documents reference sibling node graphs through `nodename`.
      if (scope.graphs.has(nodeName)) return graphOutput(scope, nodeName, attributes.get('output'), label);
      throw new ScriptError(`${label} references unknown node "${describe(scope, nodeName)}".`);
    }
    if (graphName !== undefined) return graphOutput(scope, graphName, attributes.get('output'), label);
    if (interfaceName !== undefined) {
      const input = scope.interface.get(interfaceName);
      if (!input || !scope.parent) throw new ScriptError(`${label} references unknown interface input "${describe(scope, interfaceName)}".`);
      const value = input.attributes.get('value');
      if (value !== undefined && !input.attributes.has('nodename') && !input.attributes.has('nodegraph') && !input.attributes.has('interfacename')) {
        return { value, filePrefix: prefixOf(input, scope.filePrefix) };
      }
      return resolve(input, scope.parent, label);
    }
    const value = attributes.get('value');
    if (value === undefined) return undefined;
    return { value, filePrefix: prefixOf(element, scope.filePrefix) };
  };

  for (const { node, element, scope } of pending) {
    const nodePrefix = prefixOf(element, scope.filePrefix);
    for (const child of element.children) {
      // Multi-output nodes may declare their outputs; connections name them explicitly.
      if (child.tag === 'output') continue;
      if (child.tag !== 'input') throw new ScriptError(`<${child.tag}> in ${node.name} is not supported by material scripts.`);
      const inputName = child.attributes.get('name') ?? '';
      const input = inputDef(node, inputName);
      const label = `${node.name}.${inputName}`;
      const source = resolve(child, { ...scope, filePrefix: nodePrefix }, label);
      if (!source) continue;
      if ('node' in source) {
        connect(node, inputName, source.node, source.output);
        continue;
      }
      // An empty value on a shader or closure input only declares it, unconnected.
      if (!acceptsValue(input.type) && source.value === '') continue;
      let value = parseValue(source.value, input.type, label);
      if (input.type === 'filename' && typeof value === 'string' && value && !isAbsoluteFile(value)) value = source.filePrefix + value;
      node.inputs.set(inputName, { value });
      const colorspace = child.attributes.get('colorspace');
      // A texture's color space travels with the image node in scripts.
      if (colorspace && input.type === 'filename' && !node.colorspace) node.colorspace = colorspace;
    }
  }
  return graph;
}

/**
 * Script graph of a material as resolved by the engine (`MaterialResource.surfaceGraph`): node graphs
 * are already flattened, texture paths are absolute and edited parameters hold their current value.
 * A `surfacematerial` named `materialName` binds the graph terminals.
 */
export function fromResolvedGraph(resolved: ResolvedGraph, library: ScriptLibrary, materialName = 'material'): ScriptGraph {
  if (resolved.lamaSurface) throw new ScriptError('LamaSurface materials cannot be converted to a script.');
  const graph: ScriptGraph = { nodes: [] };
  const byId = new Map<string, ScriptNode>();
  const leaf = (id: string): string => id.split('/').filter(Boolean).at(-1) ?? id;
  const leafCounts = new Map<string, number>();
  for (const id of resolved.nodes.keys()) leafCounts.set(leaf(id), (leafCounts.get(leaf(id)) ?? 0) + 1);
  const used = new Set<string>();
  const unique = (raw: string): string => {
    const base = raw.replace(/[^\w]/g, '_') || 'node';
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    return name;
  };
  for (const [id, node] of resolved.nodes) {
    // Engine-materialized defaults do not identify the authored NodeDef variant.
    const authored = node.inputs.filter(input => !(input.name === MATERIALX_CLOCK_INPUT && ['time', 'frame'].includes(node.category))
      && !input.defaulted && (input.source.kind === 'value' || input.source.kind === 'connection'));
    const def = matchNodeDef(library, node.category, node.type,
      authored.map(input => ({ name: input.name, type: input.type })), node.nodeDef?.name, id);
    const name = unique(leafCounts.get(leaf(id))! > 1 ? id.replace(/^\/+/, '') : leaf(id));
    const scriptNode: ScriptNode = { name, def, inputs: new Map() };
    byId.set(id, scriptNode);
    graph.nodes.push(scriptNode);
  }
  for (const [id, node] of resolved.nodes) {
    const scriptNode = byId.get(id)!;
    for (const input of node.inputs) {
      if (input.name === MATERIALX_CLOCK_INPUT && ['time', 'frame'].includes(node.category)) continue;
      const label = `${scriptNode.name}.${input.name}`;
      const source = input.source;
      if (source.kind === 'connection') {
        const upstream = byId.get(source.nodeId);
        if (!upstream) throw new ScriptError(`${label} references unknown node "${source.nodeId}".`);
        const output = source.output ? upstream.def.outputs.find(port => port.name === source.output) : upstream.def.outputs[0];
        if (!output) throw new ScriptError(`${label} references unknown output "${upstream.name}.${source.output ?? ''}".`);
        connect(scriptNode, input.name, upstream, output);
      } else if (source.kind === 'value' && !input.defaulted) {
        const type = inputDef(scriptNode, input.name).type;
        if (!acceptsValue(type) && source.value === '') continue;
        scriptNode.inputs.set(input.name, { value: parseValue(source.value, type, label) });
        if (input.colorSpace && type === 'filename' && !scriptNode.colorspace) scriptNode.colorspace = input.colorSpace;
      }
    }
  }
  const terminals = resolved.terminals.filter(terminal => terminal.nodeId);
  if (terminals.length && library.variants('surfacematerial').length) {
    const def = library.variants('surfacematerial').find(candidate =>
      terminals.every(terminal => candidate.inputs.some(port => port.name === terminal.name)));
    if (!def) throw new ScriptError('Material terminals cannot be bound by a surfacematerial.');
    const material: ScriptNode = { name: unique(materialName), def, inputs: new Map() };
    for (const terminal of terminals) {
      const upstream = byId.get(terminal.nodeId!);
      if (!upstream) throw new ScriptError(`Material terminal ${terminal.name} references unknown node "${terminal.nodeId}".`);
      if (!material.def.inputs.some(port => port.name === terminal.name)) {
        throw new ScriptError(`Material terminal "${terminal.name}" cannot be bound by a surfacematerial.`);
      }
      connect(material, terminal.name, upstream, upstream.def.outputs[0]!);
    }
    graph.nodes.push(material);
  }
  return graph;
}

const RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export',
  'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'await',
  'enum', 'static', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'undefined', 'NaN', 'Infinity',
]);

function formatScriptValue(value: ScriptValue): string {
  if (Array.isArray(value)) return `[${value.map(formatNumber).join(', ')}]`;
  if (typeof value === 'number') return formatNumber(value);
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/** Generate the script that rebuilds `graph`, ordering nodes after their sources. */
export function toScriptProgram(
  graph: ScriptGraph, library: ScriptLibrary, resolveAssetUrl?: (url: string) => string,
): { code: string; names: ReadonlyMap<ScriptNode, string> } {
  const names = new Map<ScriptNode, string>();
  const used = new Set<string>();
  for (const node of graph.nodes) {
    let name = node.name.replace(/[^\w$]/g, '_').replace(/^(?=\d)/, '_');
    if (RESERVED.has(name) || (SCRIPT_GLOBALS.has(name) && !SHADOWABLE_GLOBALS.has(name)) ||
        library.categoryOf(name) !== undefined || name === 'ParticleSystem' || name === 'HairSystem' || name === 'Simulation' || name === 'SoundShader' || Object.hasOwn(SCRIPT_PRIMITIVES, name) ||
        Object.hasOwn(SCRIPT_BOOLEAN_OPERATIONS, name) || Object.hasOwn(DEFORMER_DEFAULTS, name)) name = `${name}_`;
    const base = name;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    names.set(node, name);
  }
  const ordered: ScriptNode[] = [];
  const state = new Map<ScriptNode, 'visiting' | 'done'>();
  const visit = (node: ScriptNode): void => {
    if (state.get(node) === 'done') return;
    if (state.get(node) === 'visiting') throw new ScriptError(`Cycle through node "${node.name}".`);
    state.set(node, 'visiting');
    for (const input of node.inputs.values()) if ('node' in input) visit(input.node);
    state.set(node, 'done');
    ordered.push(node);
  };
  graph.nodes.forEach(visit);
  const declarations = ordered.map((node) => {
    const name = names.get(node)!;
    const variant = library.constructorArgument(node.def);
    const lines = [`${name} = new ${node.def.className}(${variant === undefined ? '' : JSON.stringify(variant)});`];
    if (node.colorspace) lines.push(`${name}.colorspace = ${JSON.stringify(node.colorspace)};`);
    for (const [input, value] of node.inputs) {
      const source = 'node' in value
        ? `${names.get(value.node)!}.${value.output}`
        : formatScriptValue(inputDef(node, input).type === 'filename' && typeof value.value === 'string' && value.value
          ? resolveAssetUrl?.(value.value) ?? value.value : value.value);
      lines.push(`${name}.${input} = ${source};`);
    }
    return lines.join('\n');
  }).join('\n\n') + '\n';
  const terminals = ordered.flatMap(node => {
    const name = names.get(node)!;
    const output = node.def.outputs[0]!;
    if (output.type === 'engine_environment_shader') return [`await environment(${name}.${output.name});`];
    if (output.type === 'engine_image_shader') return [`await postprocess(${name}.${output.name});`];
    if (output.type === 'engine_aov_shader') return [`await aov(${name}.${output.name});`];
    if (output.type === 'engine_light_filter_shader') return [`await lightFilter(${name}.${output.name});`];
    if (output.type === 'engine_scatter_shader') return [`await scatter(${name}.${output.name});`];
    return [];
  });
  const code = terminals.length ? `${declarations}\n${terminals.join('\n')}\n` : declarations;
  return { code, names };
}

export function toScript(graph: ScriptGraph, library: ScriptLibrary, resolveAssetUrl?: (url: string) => string): string {
  return toScriptProgram(graph, library, resolveAssetUrl).code;
}
