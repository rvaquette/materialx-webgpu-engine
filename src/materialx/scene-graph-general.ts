/**
 * Conservative, source-backed scene graph. Import NEVER executes a script.
 *
 * A node is an ordered statement, not an unordered final-state object: property
 * writes, repeated renders and awaits remain distinct. Compilation preserves every
 * original byte; edits patch only the selected expression or statement. No automatic sorting,
 * implicit defaults, automatic execution, cascading deletion or reference duplication.
 * The visual adapter groups only unique, unobserved initialization writes; the
 * source model and identity manifest retain every ordered statement separately.
 *
 * Supported editable syntax: single constructor declarations/assignments or standalone creations, direct
 * property writes, and the commands in generalSceneGraphTypes(). Values may contain
 * literals, arrays, plain records and references to prior constructors/outputs.
 * Shader variants come from the supplied ScriptLibrary. Functions, loops, aliases,
 * arbitrary expressions, dynamic computed access, spreads and unknown instructions are
 * retained verbatim as opaque statements and lock ALL mutations of the document.
 * This deliberately is not a general JavaScript-to-graph converter.
 * Resource commands may bind results without fetching anything. Imported meshes
 * expose only their known object properties; loaded material internals are unknown.
 * Shader `$node` ports are virtual bare handles used by expose(), never JS members.
 * Anonymous native creations can edit initializer fields in place, but cannot
 * provide output handles; anonymous shaders cannot add separate property writes.
 * Public queries support ordered, bound results and constant member/index access.
 * Their values are never evaluated; unavailable/optional results produce warnings.
 * Unknown imported NodeDefs cannot be invented from a node name.
 *
 * Validation is static: metadata types/ranges, references, order and conservative
 * dependency cycles, plus pure runtime shape/deformer/hair/SDF-bound validators.
 * It does NOT prove GPU validity, resource existence, SDF compilation, topology,
 * preset particle simulation constraints or complete camera/export option validity.
 * Missing reference inputs are allowed during editing, with nonblocking
 * `incomplete` warnings at render/export checkpoints and at the end of the script.
 * These warnings are not a complete execution-readiness guarantee.
 * An imported invalid graph can always be compiled unchanged for recovery; inspect
 * diagnostics before offering execution. Mutations are immutable and atomic, and
 * refuse results with errors. IDs survive successful CRUD operations.
 */
import { parse, type Node } from 'acorn';
import {
  acceptsValue, coerceValue, RENDER_SETTINGS, transformMatrix,
  type ScriptLibrary, type ScriptNodeDef, type ScriptPortDef,
} from './script-api.ts';
import {
  OBJECT_PROPERTIES, SCRIPT_PRIMITIVES, SCRIPT_BOOLEAN_OPERATIONS, isScriptLight, primitiveScriptDef, booleanScriptDef,
  sdfScriptDef, implicitSurfaceScriptDef, deformerScriptDef, particleSystemScriptDef, hairSystemScriptDef,
} from './script-scene.ts';
import { DEFORMER_DEFAULTS, deformerKeyframes, validateDeformer, type Deformer, type DeformerKind } from '../scene/deformers.ts';
import { checkPrimitiveShape, type PrimitiveShape } from '../scene/primitives.ts';
import { HAIR_DEFAULTS, validateHairSettings, type HairSettings } from '../scene/hair.ts';
import { validateSdfBounds } from '../scene/sdf.ts';
import { validateParticleSimulation, type ParticleSimulation } from '../render/particle-compute.ts';
import type { GraphInput, GraphLink, GraphNode, GraphValue, GraphWidget } from '../ui/node-graph-view.ts';

export type GeneralSceneValue =
  | { readonly kind: 'literal'; readonly value: number | boolean | string | null }
  | {
      readonly kind: 'reference'; readonly node: string; readonly output?: string;
      /** Constant JS member/index selectors on a query result. Mutually exclusive with output. */
      readonly access?: readonly (string | number)[];
    }
  | { readonly kind: 'array'; readonly items: readonly GeneralSceneValue[] }
  | { readonly kind: 'record'; readonly entries: Readonly<Record<string, GeneralSceneValue>> };

export interface GeneralSceneDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: 'opaque' | 'syntax' | 'duplicate' | 'reference' | 'order' | 'type' | 'cycle' | 'property' | 'incomplete' | 'identity';
  readonly message: string;
  readonly node?: string;
  /** One-based source line. */
  readonly line: number;
}

export interface GeneralSceneType {
  /** Constructor class name, shader NodeDef name, or `command:<name>`. */
  readonly id: string;
  readonly kind: 'object' | 'deformer' | 'shader' | 'command';
  readonly definition: ScriptNodeDef;
  /** Constructor variant, when required. */
  readonly variant?: string;
  /** Known properties of a resource result; absent when its schema is unknown. */
  readonly resultInputs?: readonly ScriptPortDef[];
  readonly resultSchema?: GeneralSceneResultSchema;
}

/** Static query shape, not fetched data. optional also covers an undefined result. */
export interface GeneralSceneResultSchema {
  readonly type: string;
  readonly fields?: Readonly<Record<string, GeneralSceneResultSchema>>;
  readonly items?: GeneralSceneResultSchema;
  readonly optional?: boolean;
  readonly length?: number;
}

export interface GeneralSceneNode {
  readonly id: string;
  readonly kind: 'create' | 'property' | 'command' | 'opaque';
  readonly type: string;
  readonly target?: string;
  readonly inputs: Readonly<Record<string, GeneralSceneValue>>;
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly raw: string;
  readonly awaited: boolean;
  /** Named result of a command; resource contents are never inspected on import. */
  readonly binding?: string;
  /** Standalone constructor, identified internally but never given a script variable. */
  readonly anonymous?: boolean;
  /** Resolved node("name") alias, only when its earlier NodeDef/name is provable. */
  readonly aliasOf?: string;
  readonly resultType?: string;
}

export interface GeneralSceneGraph {
  readonly source: string;
  readonly nodes: readonly GeneralSceneNode[];
  readonly types: readonly GeneralSceneType[];
  readonly diagnostics: readonly GeneralSceneDiagnostic[];
  /** False if ANY opaque instruction or static error is present. */
  readonly editable: boolean;
}

export interface GeneralSceneInstructionIdentity {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

/** JSON sidecar; includes the complete source, which is never rewritten.
 * structure is a canonical snapshot, not an authentication/security signature.
 * Persist this JSON alongside the exact script to retain IDs across reopening.
 */
export interface GeneralSceneIdentityManifest {
  readonly format: 'materialx-general-scene-identity';
  readonly version: 1;
  readonly source: string;
  readonly nextId: number;
  readonly instructions: readonly GeneralSceneInstructionIdentity[];
  readonly structure: string;
}

export interface GeneralSceneAddNode {
  readonly type: string;
  /** Required for constructors; must be an unreserved JavaScript identifier. */
  readonly id?: string;
  readonly inputs?: Readonly<Record<string, GeneralSceneValue>>;
  /** Insert before this statement; default: append after all existing effects. */
  readonly before?: string;
  /** Commands default to awaited. */
  readonly awaited?: boolean;
}

export type GeneralSceneCommandName =
  | 'scene' | 'setCamera' | 'setTime' | 'render' | 'save' | 'video' | 'capture'
  | 'setTransform' | 'setVisibility' | 'selectSceneCamera' | 'setCameraTime'
  | 'load' | 'importMesh' | 'loadVelocityField' | 'assign' | 'expose'
  | 'environment' | 'postprocess' | 'aov' | 'lightFilter' | 'scatter'
  | 'converge' | 'setLight' | 'saveCameraView' | 'goToCameraView'
  | 'addCameraKeyframe' | 'removeCameraKeyframe' | 'setVariant'
  | 'setMaterialParameters' | 'log' | 'check'
  | 'objects' | 'material' | 'node' | 'stats' | 'diagnostics' | 'capabilities'
  | 'timeline' | 'time' | 'transform' | 'lights' | 'sceneCameras' | 'cameraViews'
  | 'variants' | 'materialParameters';

export interface GeneralSceneCommandField extends ScriptPortDef {
  /** Still missing after applying the template's UI presets. */
  readonly required: boolean;
  readonly acceptsLiteral: boolean;
  readonly acceptsReference: boolean;
  readonly initial?: GeneralSceneValue;
}

export interface GeneralSceneCommandOptions {
  readonly before?: string;
  readonly awaited?: boolean;
  /** Optional result name. Resource imports and public queries otherwise generate a unique name. */
  readonly id?: string;
}

export interface GeneralSceneCommandTemplate {
  readonly type: string;
  /** Editable UI presets, not a claim about runtime defaults. No resource names. */
  readonly inputs: Readonly<Record<string, GeneralSceneValue>>;
  /** Caller must choose these arguments explicitly before creation. */
  readonly required: readonly string[];
  readonly fields: readonly GeneralSceneCommandField[];
  readonly requiredFields: readonly GeneralSceneCommandField[];
  readonly outputs: readonly ScriptPortDef[];
  readonly resultSchema?: GeneralSceneResultSchema;
}

export class GeneralSceneGraphError extends Error {
  constructor(message: string, readonly diagnostics: readonly GeneralSceneDiagnostic[] = []) {
    super(message);
    this.name = 'GeneralSceneGraphError';
  }
}

// Narrow AST facade. Fields are read only after checking their discriminant.
interface Syntax extends Node {
  name: string;
  value: unknown;
  body: Syntax[];
  declarations: Syntax[];
  id: Syntax;
  init: Syntax | null;
  expression: Syntax;
  left: Syntax;
  right: Syntax;
  object: Syntax;
  property: Syntax;
  callee: Syntax;
  arguments: Syntax[];
  properties: Syntax[];
  elements: (Syntax | null)[];
  key: Syntax;
  argument: Syntax;
  operator: string;
  computed: boolean;
  optional: boolean;
  method: boolean;
  kind: string;
}
interface Range { start: number; end: number }
interface Internal {
  library: ScriptLibrary | undefined;
  ranges: Map<string, Map<string, Range>>;
  nextId: number;
  initializers: Map<string, { range: Range; prefix: string; suffix: string }>;
}
function allocateInstructionId(data: Internal): string {
  if (!Number.isSafeInteger(data.nextId) || data.nextId < 1 || data.nextId >= Number.MAX_SAFE_INTEGER) {
    return identityFailure('The instruction ID allocation counter is exhausted or invalid.');
  }
  return `@${data.nextId++}`;
}
const internals = new WeakMap<GeneralSceneGraph, Internal>();
const port = (name: string, type: string): ScriptPortDef => ({ name, type });
const commands: Readonly<Record<string, readonly ScriptPortDef[]>> = {
  scene: [port('entry', 'string')],
  setCamera: [port('camera', 'object')],
  setTime: [port('time', 'float')],
  render: [{ name: 'samples', type: 'integer', min: 1 }],
  save: [port('filename', 'string'), port('material', 'material')],
  video: [port('filename', 'string'), port('options', 'object')],
  capture: [port('filename', 'string'), port('options', 'object')],
  setTransform: [port('object', 'string'), port('matrix', 'matrix44')],
  setVisibility: [port('object', 'string'), port('visible', 'boolean')],
  selectSceneCamera: [port('path', 'string')],
  setCameraTime: [port('time', 'float')],
  load: [port('path', 'string')],
  importMesh: [port('url', 'string'), port('primPath', 'string'), port('options', 'object')],
  loadVelocityField: [port('url', 'string'), port('gridName', 'string')],
  assign: [port('object', 'string'), port('material', 'material')],
  expose: [port('node', 'node'), port('input', 'string'), port('label', 'string')],
  environment: [port('shader', 'engine_environment_shader')],
  postprocess: [port('shader', 'engine_image_shader')],
  aov: [port('shader', 'engine_aov_shader')],
  lightFilter: [port('shader', 'engine_light_filter_shader')],
  scatter: [port('shader', 'engine_scatter_shader')],
  converge: [{ name: 'seconds', type: 'float', min: Number.MIN_VALUE }],
  setLight: [port('light', 'string'), port('changes', 'object')],
  saveCameraView: [port('name', 'string')],
  goToCameraView: [port('name', 'string'), { name: 'durationSeconds', type: 'float', min: 0, max: 30 }],
  addCameraKeyframe: [port('time', 'float')],
  removeCameraKeyframe: [port('time', 'float')],
  setVariant: [port('path', 'string'), port('set', 'string'), port('variant', 'string')],
  setMaterialParameters: [port('object', 'string'), port('values', 'object')],
  log: [port('value0', 'logvalue')],
  check: [port('condition', 'boolean'), port('message', 'string')],
  objects: [], material: [port('object', 'string')], node: [port('name', 'string')],
  stats: [], diagnostics: [], capabilities: [], timeline: [], time: [],
  transform: [port('spec', 'object')], lights: [], sceneCameras: [], cameraViews: [],
  variants: [], materialParameters: [port('object', 'string')],
};
const scalar = (type: string): GeneralSceneResultSchema => ({ type });
const optional = (schema: GeneralSceneResultSchema): GeneralSceneResultSchema => ({ ...schema, optional: true });
const sequence = (items: GeneralSceneResultSchema): GeneralSceneResultSchema => ({ type: 'array', items });
const structure = (fields: Readonly<Record<string, GeneralSceneResultSchema>>): GeneralSceneResultSchema => ({ type: 'object', fields });
const numeric = scalar('float'), text = scalar('string'), boolean = scalar('boolean');
const statistics = structure({
  backend: text, drawnBy: text, fallback: optional(text), pathTracer: text,
  samples: scalar('integer'), adaptive: boolean, paused: boolean, elapsed: optional(numeric),
  stopReason: optional(text), samplesPerSecond: optional(numeric), noise: optional(numeric),
  maxNoise: optional(numeric), variance: optional(numeric), remaining: optional(numeric),
  budgetRemaining: optional(numeric), time: numeric, warnings: scalar('integer'),
  gpuMemory: structure({
    total: numeric, peak: numeric, textures: numeric, buffers: numeric,
    budget: optional(numeric), textureLimit: numeric,
  }),
});
const resultSchemas: Readonly<Record<string, GeneralSceneResultSchema>> = {
  objects: sequence(text), stats: statistics, converge: statistics,
  diagnostics: sequence(structure({ level: text, code: optional(text), message: text })),
  capabilities: optional(scalar('unknown')),
  timeline: optional(structure({ start: numeric, end: numeric, fps: numeric })),
  time: numeric, transform: { type: 'matrix44', items: numeric, length: 16 },
  lights: sequence(structure({ path: text, type: text })),
  sceneCameras: sequence(structure({ path: text, projection: text })),
  cameraViews: sequence(structure({ name: text })),
  variants: sequence(structure({ path: text, set: text, variants: sequence(text), selection: optional(text) })),
  materialParameters: sequence(structure({
    id: text, label: text, type: text, value: sequence(numeric),
    min: optional(sequence(numeric)), max: optional(sequence(numeric)),
  })),
};
function resultOutputName(access: readonly (string | number)[]): string {
  return access.length === 1 && typeof access[0] === 'string' ? access[0] : `@${JSON.stringify(access)}`;
}
function schemaPortType(schema: GeneralSceneResultSchema): string {
  return schema.fields ? 'query:record' : schema.type === 'array' ? 'query:array' : schema.type;
}
function schemaOutputs(schema: GeneralSceneResultSchema, prefix: readonly (string | number)[] = []): ScriptPortDef[] {
  return Object.entries(schema.fields ?? {}).flatMap(([name, field]) => {
    const access = [...prefix, name];
    return [port(resultOutputName(access), schemaPortType(field)), ...schemaOutputs(field, access)];
  });
}
const commandOutputs: Readonly<Record<string, readonly ScriptPortDef[]>> = {
  load: [port('out', 'material')],
  importMesh: [port('object', 'object'), port('path', 'string')],
  loadVelocityField: [port('field', 'velocityfield')],
  render: [port('samples', 'integer')],
  scatter: [port('count', 'integer')],
  material: [port('out', 'material')], node: [port('$node', 'node')],
  ...Object.fromEntries(Object.entries(resultSchemas).map(([name, schema]) => [
    name, [port('result', schemaPortType(schema)), ...schemaOutputs(schema)],
  ])),
};
const resourceBindings: Readonly<Record<string, string>> = {
  load: 'loadedMaterial', importMesh: 'mesh', loadVelocityField: 'velocity',
  objects: 'sceneObjects', material: 'queriedMaterial', node: 'queriedNode',
  stats: 'renderStats', diagnostics: 'journal', capabilities: 'deviceCapabilities',
  timeline: 'sceneTimeline', time: 'currentTime', transform: 'matrix', lights: 'sceneLights',
  sceneCameras: 'cameras', cameraViews: 'views', variants: 'variantSets', materialParameters: 'parameters',
};
const asynchronousResults = new Set(['load', 'importMesh', 'loadVelocityField', 'render', 'converge']);
const shadowableCommands = new Set(['material', 'node', 'time', 'transform', 'capture']);
function commandInputs(name: string, count: number): readonly ScriptPortDef[] {
  return name === 'log' ? Array.from({ length: count }, (_, index) => port(`value${index}`, 'logvalue')) : commands[name] ?? [];
}
function producer(node: GeneralSceneNode): boolean {
  return node.kind === 'create' || (node.kind === 'command' && node.binding !== undefined);
}
function sceneObjectType(type: GeneralSceneType): boolean {
  return type.kind === 'object' || type.id === 'command:importMesh';
}

/** Recognize a bare command name (not `command:<name>`) without a cast. */
export function isGeneralSceneCommandName(value: unknown): value is GeneralSceneCommandName {
  return typeof value === 'string' && Object.hasOwn(commands, value);
}

const minimumArguments: Readonly<Record<string, number>> = {
  scene: 1, setCamera: 1, setTime: 1, render: 0, save: 1, video: 2, capture: 2,
  setTransform: 1, setVisibility: 1, selectSceneCamera: 1, setCameraTime: 1,
  load: 1, importMesh: 2, loadVelocityField: 1, assign: 2, expose: 2,
  environment: 1, postprocess: 1, aov: 1, lightFilter: 1, scatter: 1,
  converge: 0, setLight: 1, saveCameraView: 1, goToCameraView: 1,
  addCameraKeyframe: 1, removeCameraKeyframe: 1, setVariant: 3,
  setMaterialParameters: 2, log: 0, check: 2,
  objects: 0, material: 1, node: 1, stats: 0, diagnostics: 0, capabilities: 0,
  timeline: 0, time: 0, transform: 1, lights: 0, sceneCameras: 0, cameraViews: 0,
  variants: 0, materialParameters: 1,
};
// __proto__ has special object-literal semantics. `prototype`, however, is a
// legitimate ParticleSystem input and must not be mistaken for that syntax.
const dangerousKeys = new Set(['__proto__']);

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Addable constructor/command catalogue; includes every addressable shader variant. */
export function generalSceneGraphTypes(library?: ScriptLibrary): readonly GeneralSceneType[] {
  const result: GeneralSceneType[] = [];
  const add = (definition: ScriptNodeDef | undefined, kind: GeneralSceneType['kind']): void => {
    if (definition) result.push({ id: definition.className, kind, definition });
  };
  for (const name of Object.keys(SCRIPT_PRIMITIVES)) add(primitiveScriptDef(name), 'object');
  for (const name of Object.keys(SCRIPT_BOOLEAN_OPERATIONS)) add(booleanScriptDef(name), 'object');
  add(sdfScriptDef(), 'object');
  add(implicitSurfaceScriptDef(), 'object');
  for (const name of Object.keys(DEFORMER_DEFAULTS)) add(deformerScriptDef(name), 'deformer');
  add(particleSystemScriptDef('ParticleSystem'), 'object');
  add(hairSystemScriptDef('HairSystem'), 'object');
  const builtinNames = new Set(result.map(type => type.id));
  if (library) {
    for (const definition of library.namedDefinitions) {
      if (builtinNames.has(definition.className)) continue;
      const variant = library.variantArgument(definition);
      result.push({
        id: definition.name, kind: 'shader', definition,
        ...(variant !== undefined ? { variant } : {}),
      });
    }
  }
  for (const [name, inputs] of Object.entries(commands)) {
    result.push({
      id: `command:${name}`, kind: 'command',
      definition: { name, className: name, category: 'command', inputs, outputs: commandOutputs[name] ?? [] },
      ...(name === 'importMesh' ? { resultInputs: OBJECT_PROPERTIES } : {}),
      ...(resultSchemas[name] ? { resultSchema: resultSchemas[name] } : {}),
    });
  }
  // Clone metadata so freezing this result does not mutate shared runtime definitions.
  return freeze(structuredClone(result));
}

function state(graph: GeneralSceneGraph): Internal {
  const data = internals.get(graph);
  if (!data) throw new GeneralSceneGraphError('Use a graph returned by importGeneralSceneGraph/CRUD.');
  return data;
}
function reject(message: string): never { throw new GeneralSceneGraphError(message); }
function nameOf(node: Syntax): string {
  if (node.type !== 'Identifier') return reject('Expected a direct identifier.');
  return node.name;
}
function member(node: Syntax): [string, string] {
  if (node.type !== 'MemberExpression' || node.computed || node.optional) {
    return reject('Computed or indirect property access is opaque.');
  }
  return [nameOf(node.object), nameOf(node.property)];
}
function readReference(node: Syntax): GeneralSceneValue {
  const access: (string | number)[] = [];
  let base = node;
  while (base.type === 'MemberExpression') {
    if (base.optional) reject('Optional chaining remains opaque.');
    const key = base.computed ? base.property.type === 'Literal' ? base.property.value : undefined : nameOf(base.property);
    if (!(typeof key === 'string' || typeof key === 'number' && Number.isSafeInteger(key) && key >= 0) ||
        typeof key === 'string' && dangerousKeys.has(key)) reject('Only constant safe member/index selectors are editable.');
    access.unshift(key);
    base = base.object;
  }
  const name = nameOf(base);
  return access.length === 1 && typeof access[0] === 'string'
    ? { kind: 'reference', node: name, output: access[0] }
    : { kind: 'reference', node: name, access };
}
function recordProperties(node: Syntax): [string, Syntax][] {
  if (node.type !== 'ObjectExpression') return reject('Expected a plain property record.');
  const seen = new Set<string>();
  return node.properties.map(property => {
    if (property.type !== 'Property' || property.computed || property.method || property.kind !== 'init') {
      return reject('Spread, getters, methods and computed keys are opaque.');
    }
    const key = property.key.type === 'Identifier' ? property.key.name : property.key.value;
    if (typeof key !== 'string' || seen.has(key) || dangerousKeys.has(key) || key.includes('/')) {
      return reject('Duplicate or unsupported record key.');
    }
    seen.add(key);
    return [key, property.value as Syntax];
  });
}
function readValue(node: Syntax, path: string, ranges: Map<string, Range>): GeneralSceneValue {
  ranges.set(path, { start: node.start, end: node.end });
  if (node.type === 'Literal' && (node.value === null ||
    ['string', 'boolean', 'number'].includes(typeof node.value))) {
    if (typeof node.value === 'number' && !Number.isFinite(node.value)) return reject('Non-finite number.');
    return { kind: 'literal', value: node.value as number | boolean | string | null };
  }
  if (node.type === 'UnaryExpression' && ['-', '+'].includes(node.operator) &&
      node.argument.type === 'Literal' && typeof node.argument.value === 'number') {
    const value = node.operator === '-' ? -node.argument.value : node.argument.value;
    if (!Number.isFinite(value)) return reject('Non-finite number.');
    return { kind: 'literal', value };
  }
  if (node.type === 'Identifier') return { kind: 'reference', node: node.name };
  if (node.type === 'MemberExpression') {
    return readReference(node);
  }
  if (node.type === 'ArrayExpression') return {
    kind: 'array', items: node.elements.map((element, index) => {
      if (!element) return reject('Sparse arrays are opaque.');
      return readValue(element, `${path}/${index}`, ranges);
    }),
  };
  if (node.type === 'ObjectExpression') return {
    kind: 'record', entries: Object.fromEntries(recordProperties(node).map(([key, value]) =>
      [key, readValue(value, `${path}/${key}`, ranges)])),
  };
  return reject(`Expression ${node.type} is opaque; preserved without evaluation.`);
}

function referenceOutput(type: GeneralSceneType): readonly ScriptPortDef[] {
  if (type.kind === 'command') return type.definition.outputs;
  if (type.id === 'ParticleSystem') return [port('particles', 'particles'), port('path', 'string')];
  return type.kind === 'shader' ? [...type.definition.outputs, port('$node', 'node')]
    : type.kind === 'deformer' ? [port('deformer', 'deformer')]
      : [port('object', 'object'), port('path', 'string')];
}
function implicitOutput(type: GeneralSceneType): ScriptPortDef | undefined {
  const outputs = type.kind === 'shader' ? type.definition.outputs : referenceOutput(type);
  return type.kind !== 'shader' || outputs.length === 1 ? outputs[0] : undefined;
}

/** Parse without running, fetching resources or calling the scripting host.
 * Syntax errors throw GeneralSceneGraphError; valid unsupported JS stays verbatim.
 */
export function importGeneralSceneGraph(source: string, library?: ScriptLibrary): GeneralSceneGraph {
  return readGraph(source, library);
}

function readGraph(
  source: string, library?: ScriptLibrary, hints = new Map<number, string>(), nextId = 1,
): GeneralSceneGraph {
  let program: Syntax;
  try {
    program = parse(source, {
      ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true,
    }) as unknown as Syntax;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new GeneralSceneGraphError(message, [{ severity: 'error', code: 'syntax', message, line: 1 }]);
  }
  const types = generalSceneGraphTypes(library);
  const nodes: GeneralSceneNode[] = [];
  const data: Internal = { library, ranges: new Map(), nextId, initializers: new Map() };
  const diagnostics: GeneralSceneDiagnostic[] = [];
  const lineAt = (offset: number): number => source.slice(0, offset).split('\n').length;
  for (const statement of program.body) {
    const ranges = new Map<string, Range>();
    let node: GeneralSceneNode = {
      id: hints.get(statement.start) ?? allocateInstructionId(data), kind: 'opaque', type: 'JavaScript',
      inputs: {}, start: statement.start, end: statement.end, line: lineAt(statement.start),
      raw: source.slice(statement.start, statement.end), awaited: false,
    };
    try {
      let expression = statement;
      let binding: string | undefined;
      if (statement.type === 'VariableDeclaration') {
        if (statement.declarations.length !== 1) reject('Multiple declarations remain opaque.');
        const declaration = statement.declarations[0]!;
        binding = nameOf(declaration.id);
        if (!declaration.init) reject('Uninitialized declaration remains opaque.');
        expression = declaration.init;
      } else if (statement.type === 'ExpressionStatement') {
        expression = statement.expression;
        if (expression.type === 'AssignmentExpression' && expression.operator === '=' &&
            expression.left.type === 'Identifier' &&
            ['NewExpression', 'CallExpression', 'AwaitExpression'].includes(expression.right.type)) {
          binding = nameOf(expression.left);
          expression = expression.right;
        }
      } else reject(`Instruction ${statement.type} remains opaque.`);
      if (expression.type === 'NewExpression') {
        const className = nameOf(expression.callee);
        const builtin = types.find(type => type.kind !== 'shader' && type.kind !== 'command' && type.id === className);
        let selected = builtin;
        if (!selected && library) {
          const category = library.categoryOf(className);
          if (!category) reject(`Unknown class ${className}.`);
          const args = expression.arguments;
          if (args.length > 1 || (args[0] && (args[0].type !== 'Literal' || typeof args[0].value !== 'string'))) {
            reject('Shader constructors only accept a literal variant string.');
          }
          const definition = library.resolve(category, args[0]?.value as string | undefined);
          selected = types.find(type => type.id === definition.name);
        }
        if (!selected) reject(`Unknown class ${className}.`);
        const inputs: Record<string, GeneralSceneValue> = {};
        if (builtin) {
          if (expression.arguments.length > 1) reject('Only a single initializer record is editable.');
          if (expression.arguments[0]) {
            for (const [key, value] of recordProperties(expression.arguments[0])) {
              inputs[key] = readValue(value, key, ranges);
            }
          }
        }
        node = {
          ...node, ...(binding ? { id: binding } : { anonymous: true }),
          kind: 'create', type: selected.id, inputs,
        };
        if (!binding && builtin) {
          const argument = expression.arguments[0];
          const previous = argument?.properties.at(-1);
          const offset = previous?.end ?? (argument?.end ?? expression.end) - 1;
          data.initializers.set(node.id, {
            range: { start: offset, end: offset },
            prefix: argument ? previous ? ', ' : '' : '{',
            suffix: argument ? '' : '}',
          });
        }
      } else if (!binding && expression.type === 'AssignmentExpression' && expression.operator === '=') {
        const [target, property] = member(expression.left);
        if (dangerousKeys.has(property)) reject('Unsupported property.');
        node = {
          ...node, kind: 'property', type: 'property', target,
          inputs: { [property]: readValue(expression.right, property, ranges) },
        };
      } else {
        const awaited = expression.type === 'AwaitExpression';
        const call = awaited ? expression.argument : expression;
        if (call.type !== 'CallExpression' || call.optional) reject('Only direct command calls are editable.');
        const name = nameOf(call.callee);
        if (!isGeneralSceneCommandName(name)) reject(`Command ${name} is opaque.`);
        const inputsDef = commandInputs(name, call.arguments.length);
        if (call.arguments.length > inputsDef.length) reject(`Command ${name} has unsupported arguments.`);
        if (binding && !(commandOutputs[name]?.length)) reject(`Result of ${name} is not statically representable.`);
        const inputs = Object.fromEntries(call.arguments.map((argument, index) => {
          const key = inputsDef[index]!.name;
          return [key, readValue(argument, key, ranges)];
        }));
        ranges.set('', { start: call.end - 1, end: call.end - 1 });
        node = {
          ...node, ...(binding !== undefined ? { id: binding, binding } : {}),
          kind: 'command', type: `command:${name}`, inputs, awaited,
        };
        if (binding && name === 'node') {
          const queryName = inputs.name;
          const found = queryName?.kind === 'literal' && typeof queryName.value === 'string'
            ? nodes.find(candidate => candidate.id === queryName.value &&
              (candidate.kind === 'create' || candidate.resultType !== undefined) &&
              types.some(type => type.id === (candidate.resultType ?? candidate.type) && type.kind === 'shader'))
            : undefined;
          // Resource imports can allocate unknown shader names before this lookup.
          if (found && !nodes.some(candidate => candidate.start < found.start &&
              (['command:load', 'command:material'].includes(candidate.type) ||
                candidate.anonymous && types.some(type => type.id === candidate.type && type.kind === 'shader')))) {
            node = { ...node, aliasOf: found.aliasOf ?? found.id, resultType: found.resultType ?? found.type };
          }
        }
      }
    } catch (error) {
      diagnostics.push({
        code: 'opaque', severity: 'warning', node: node.id, line: node.line,
        message: error instanceof Error ? error.message : String(error),
      });
      node = { ...node, kind: 'opaque', type: 'JavaScript', inputs: {} };
      ranges.clear();
    }
    nodes.push(node);
    data.ranges.set(node.id, ranges);
  }
  const draft: GeneralSceneGraph = { source, nodes, types, diagnostics, editable: false };
  internals.set(draft, data);
  diagnostics.push(...checkGraph(draft));
  const graph = freeze({
    ...draft, editable: !nodes.some(node => node.kind === 'opaque') &&
      !diagnostics.some(diagnostic => diagnostic.severity === 'error'),
  });
  internals.set(graph, data);
  return graph;
}

function plain(value: GeneralSceneValue): unknown {
  switch (value.kind) {
    case 'literal': return value.value;
    case 'array': return value.items.map(plain);
    case 'record': return Object.fromEntries(Object.entries(value.entries).map(([key, entry]) => [key, plain(entry)]));
    case 'reference': return undefined;
  }
}
function hasReferences(value: GeneralSceneValue): boolean {
  return value.kind === 'reference' || (value.kind === 'array' && value.items.some(hasReferences)) ||
    (value.kind === 'record' && Object.values(value.entries).some(hasReferences));
}
function visitReferences(
  value: GeneralSceneValue, path: string, visit: (value: Extract<GeneralSceneValue, { kind: 'reference' }>, path: string) => void,
): void {
  if (value.kind === 'reference') visit(value, path);
  if (value.kind === 'array') value.items.forEach((entry, index) => visitReferences(entry, `${path}/${index}`, visit));
  if (value.kind === 'record') Object.entries(value.entries).forEach(([key, entry]) => visitReferences(entry, `${path}/${key}`, visit));
}
function typeFor(graph: GeneralSceneGraph, node: GeneralSceneNode): GeneralSceneType | undefined {
  return graph.types.find(type => type.id === node.type);
}
function resultTypeFor(graph: GeneralSceneGraph, node: GeneralSceneNode): GeneralSceneType | undefined {
  return graph.types.find(type => type.id === (node.resultType ?? node.type));
}
function canonicalId(graph: GeneralSceneGraph, id: string): string {
  return graph.nodes.find(node => node.id === id)?.aliasOf ?? id;
}
function sceneShaderOwner(graph: GeneralSceneGraph, node: GeneralSceneNode): GeneralSceneNode | undefined {
  const id = canonicalId(graph, node.kind === 'property' ? node.target ?? node.id : node.id);
  const owner = graph.nodes.find(candidate => candidate.id === id);
  return owner && resultTypeFor(graph, owner)?.kind === 'shader' ? owner : undefined;
}

/** Shader constructor associated with a displayed node or an ordered property write. */
export function generalSceneShaderTarget(graph: GeneralSceneGraph, id: string): string | undefined {
  const node = graph.nodes.find(candidate => candidate.id === id);
  const owner = node && sceneShaderOwner(graph, node);
  return owner && !owner.anonymous ? owner.id : undefined;
}
export function isGeneralSceneShaderNode(graph: GeneralSceneGraph, id: string): boolean {
  const node = graph.nodes.find(candidate => candidate.id === id);
  return Boolean(node && sceneShaderOwner(graph, node));
}
function selectors(reference: Extract<GeneralSceneValue, { kind: 'reference' }>): readonly (string | number)[] {
  if (reference.access !== undefined && reference.output !== undefined) reject('Use output or access, not both.');
  return reference.access ?? (reference.output === undefined ? [] : [reference.output]);
}
function selectResult(schema: GeneralSceneResultSchema, access: readonly (string | number)[]): {
  schema: GeneralSceneResultSchema; uncertain: boolean;
} {
  let current = schema;
  let uncertain = false;
  for (const key of access) {
    uncertain ||= !!current.optional;
    if (current.items) {
      if (key === 'length') { current = scalar('integer'); continue; }
      const index = typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) ? Number(key) : key;
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 ||
          current.length !== undefined && index >= current.length) reject(`Invalid result index ${String(key)}.`);
      uncertain ||= current.length === undefined;
      current = current.items;
    } else if (typeof key === 'string' && current.fields && Object.hasOwn(current.fields, key)) {
      current = current.fields[key]!;
    } else reject(`Unknown or unavailable result member ${String(key)}; its schema cannot be assumed.`);
  }
  return { schema: current, uncertain: uncertain || !!current.optional };
}

/** Shape only; no query executes. Undefined for shader/native handle results. */
export function generalSceneResultSchema(graph: GeneralSceneGraph, id: string): GeneralSceneResultSchema | undefined {
  state(graph);
  return typeFor(graph, findNode(graph, id))?.resultSchema;
}

/** Graph port name for a constant query selector, e.g. [0,"path"].
 * Pass the returned name to setGeneralSceneLink; never emit it as a JS member.
 */
export function generalSceneResultOutput(access: readonly (string | number)[]): string {
  if (!access.length || access.some(key =>
    typeof key === 'number' ? !Number.isSafeInteger(key) || key < 0 : typeof key !== 'string' || dangerousKeys.has(key))) {
    reject('Expected a nonempty safe constant result selector.');
  }
  return resultOutputName(access);
}
function expectedPort(graph: GeneralSceneGraph, node: GeneralSceneNode, name: string): ScriptPortDef | undefined {
  const target = node.kind === 'property' ? graph.nodes.find(candidate => candidate.id === node.target && producer(candidate)) : node;
  if (node.target === 'render') {
    const setting = RENDER_SETTINGS[name];
    if (!setting) return undefined;
    return {
      name, type: setting.values ? 'render-enum' : setting.kind === 'number' ? 'float' : setting.kind ?? 'string',
      ...(setting.min !== undefined ? { min: setting.min } : {}),
      ...(setting.max !== undefined ? { max: setting.max } : {}),
    };
  }
  const type = target && (node.kind === 'property' ? resultTypeFor(graph, target) : typeFor(graph, target));
  if (node.kind === 'property' && type?.resultInputs) return type.resultInputs.find(input => input.name === name);
  if (node.kind === 'property' && type?.kind === 'command') return undefined;
  if (type?.id === 'command:log' && /^value(?:0|[1-9]\d*)$/.test(name)) return port(name, 'logvalue');
  const input = type?.definition.inputs.find(input => input.name === name);
  // Metadata calls this an object because it also accepts loaded velocity grids.
  // Both vector3 shader outputs and bound velocity-grid resources are accepted.
  return input && type?.id === 'Field' && name === 'field' ? { ...input, type: 'vector3' } : input;
}
function compatible(expected: string, actual: string, sceneMaterial: boolean): boolean {
  return expected === actual || (sceneMaterial && expected === 'material' && ['surfaceshader', 'volumeshader'].includes(actual));
}

// These host-argument checks mirror the inline scripting command guards. They
// inspect plain data with pure helpers only: never query the host or render.
function validateCommandArguments(node: GeneralSceneNode): void {
  const command = node.type.slice('command:'.length);
  const values = Object.fromEntries(Object.entries(node.inputs)
    .filter(([, value]) => value.kind !== 'reference').map(([name, value]) => [name, plain(value)]));
  if (command === 'transform' && values.spec !== undefined) transformMatrix(values.spec);
  const vector = (value: unknown, length: number, label: string): void => {
    if (!Array.isArray(value) || value.length !== length ||
        !value.every(component => typeof component === 'number' && Number.isFinite(component))) {
      reject(`${label} requires ${length} finite numbers.`);
    }
  };
  const record = (value: unknown, allowed: readonly string[], label: string): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) reject(`${label} requires an options record.`);
    const result = value as Record<string, unknown>;
    if (Object.keys(result).some(key => !allowed.includes(key))) reject(`Unknown ${label} field.`);
    return result;
  };
  for (const name of ['entry', 'object', 'path', 'url', 'primPath', 'gridName', 'input', 'name', 'set', 'variant', 'message', 'light']) {
    const input = node.inputs[name];
    if (input && input.kind !== 'reference' &&
        (typeof values[name] !== 'string' || !(values[name] as string).trim())) {
      reject(`${command}.${name} requires an explicit nonempty resource/path.`);
    }
    if (command === 'importMesh') {
      if (typeof values.url === 'string' && !(/\.(usda|obj)(?:[?#]|$)/i.test(values.url) || values.url.startsWith('data:model/obj;base64,'))) {
        reject('importMesh requires a .usda or .obj resource.');
      }
      if (typeof values.primPath !== 'string' || !values.primPath.startsWith('/') || values.primPath === '/') {
        reject('importMesh requires an absolute USD mesh prim path.');
      }
    }
    if (command === 'loadVelocityField' && typeof values.url === 'string' && !/\.nvdb(?:\.gz)?(?:[?#]|$)/i.test(values.url)) {
      reject('loadVelocityField requires a .nvdb or .nvdb.gz resource.');
    }
    if (command === 'assign' && typeof values.material === 'string' && !values.material.trim()) {
      reject('assign requires a nonempty material path or a material reference.');
    }
    if (command === 'setMaterialParameters' && 'values' in values) {
      const changes = values.values;
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)) reject('Material parameters require a record.');
      for (const [name, value] of Object.entries(changes)) {
        if (typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) continue;
        if (!Array.isArray(value) || !value.length ||
            !value.every(component => typeof component === 'number' && Number.isFinite(component))) {
          reject(`Material parameter ${name} requires a boolean, finite number or nonempty numeric array.`);
        }
      }
    }
    if (command === 'setLight' && 'changes' in values) {
      const changes = record(values.changes, ['intensity', 'exposure', 'color', 'transform', 'filter'], 'setLight');
      for (const name of ['intensity', 'exposure']) if (changes[name] !== undefined &&
          !(typeof changes[name] === 'number' && Number.isFinite(changes[name]))) reject(`setLight.${name} requires a finite number.`);
      if (changes.color !== undefined) vector(changes.color, 3, 'light.color');
      if (changes.transform !== undefined) vector(changes.transform, 16, 'light.transform');
      if (changes.filter !== undefined) {
        const filter = record(changes.filter, ['pattern', 'scale', 'rotation', 'softness'], 'light filter');
        if (!['circle', 'stripes', 'grid'].includes(filter.pattern as string)) reject('Unknown light filter pattern.');
        for (const [name, min, max] of [['scale', 0.1, 100], ['rotation', -180, 180], ['softness', 0.001, 0.5]] as const) {
          const value = filter[name];
          if (!(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max)) {
            reject(`Light filter ${name} is outside its runtime range.`);
          }
        }
      }
    }
  }
  if (['save', 'capture', 'video'].includes(command) && node.inputs.filename) {
    const filename = values.filename;
    if (typeof filename !== 'string' || !filename.trim() || /(^|[\\/])\.\.([\\/]|$)/.test(filename)) {
      reject(`${command} requires an explicit filename without parent traversal.`);
    }
    if (command === 'capture' && !/\.png$/i.test(filename)) reject('capture requires a .png filename.');
    if (command === 'video' && !/\.(mp4|webm)$/i.test(filename)) reject('video requires an .mp4 or .webm filename.');
    if (command === 'save' && !node.inputs.material && !/\.(png|pfm|json|usda)$/i.test(filename)) {
      reject('save without material requires .png, .pfm, .json or .usda.');
    }
    if (command === 'save' && node.inputs.material && node.inputs.material.kind !== 'reference') {
      reject('save material must reference a scripted shader/material.');
    }
  }
  if (command === 'setTransform' && 'matrix' in values) vector(values.matrix, 16, 'setTransform.matrix');
  if (command === 'setCamera' && 'camera' in values) {
    const camera = record(values.camera, ['eye', 'target', 'fov', 'near', 'far', 'distance', 'projection'], 'setCamera');
    vector(camera.eye, 3, 'camera.eye');
    vector(camera.target, 3, 'camera.target');
    if (camera.fov !== undefined && !(typeof camera.fov === 'number' && camera.fov > 0 && camera.fov < 180)) {
      reject('camera.fov must be in (0, 180).');
    }
    for (const key of ['near', 'far', 'distance']) if (camera[key] !== undefined &&
        !(typeof camera[key] === 'number' && Number.isFinite(camera[key]) && camera[key] > 0)) {
      reject(`camera.${key} must be a positive finite number.`);
    }
    if (typeof camera.far === 'number' && camera.far <= (typeof camera.near === 'number' ? camera.near : 0)) {
      reject('camera.far must exceed near.');
    }
    if (camera.projection !== undefined && !['perspective', 'orthographic'].includes(camera.projection as string)) {
      reject('Unknown camera projection.');
    }
  }
  if ((command === 'video' || command === 'capture') && 'options' in values) {
    const options = record(values.options, command === 'video'
      ? ['start', 'end', 'fps', 'samples', 'shutter', 'steps'] : ['samples', 'shutter', 'steps'], command);
    if (command === 'video') {
      if (!(typeof options.start === 'number' && Number.isFinite(options.start) &&
          typeof options.end === 'number' && Number.isFinite(options.end) && options.end > options.start)) {
        reject('video requires finite start < end.');
      }
      if (options.fps !== undefined && !(typeof options.fps === 'number' &&
          Number.isFinite(options.fps) && options.fps > 0 && options.fps <= 120)) reject('video.fps must be in (0,120].');
    }
    const samples = options.samples ?? (command === 'video' ? 1 : undefined);
    if (!(typeof samples === 'number' && Number.isSafeInteger(samples) && samples > 0)) reject(`${command}.samples must be positive.`);
    if (options.shutter !== undefined) {
      vector(options.shutter, 2, `${command}.shutter`);
      const shutter = options.shutter as number[];
      if (shutter[1]! < shutter[0]!) reject('shutter close must not precede open.');
    }
    if (options.steps !== undefined && (options.shutter === undefined ||
        !(typeof options.steps === 'number' && Number.isSafeInteger(options.steps) && options.steps > 0))) {
      reject('Positive shutter steps require an explicit shutter interval.');
    }
  }
}

/** Replay only data assignments into private snapshots, never script functions.
 * Defaults complete validator arguments in memory, not the source or graph inputs.
 */
function runtimeDiagnostics(graph: GeneralSceneGraph): GeneralSceneDiagnostic[] {
  const result: GeneralSceneDiagnostic[] = [];
  const snapshots = new Map<string, { type: GeneralSceneType; values: Record<string, unknown>; last: GeneralSceneNode }>();
  const report = (node: GeneralSceneNode, error: unknown): void => {
    result.push({
      severity: 'error', code: 'type', node: node.id, line: node.line,
      message: `Runtime validation: ${error instanceof Error ? error.message : String(error)}`,
    });
  };
  const checkParticles = (): void => {
    for (const snapshot of snapshots.values()) {
      if (snapshot.type.id !== 'ParticleSystem') continue;
      try {
        const values = {
          ...Object.fromEntries(snapshot.type.definition.inputs
            .filter(input => input.default !== undefined)
            .map(input => [input.name, structuredClone(input.default)])),
          ...snapshot.values,
        };
        if (!('preset' in snapshot.values)) validateParticleSimulation({
          ...values,
          emission: values.emission === 'continuous' ? { kind: 'continuous', rate: values.rate }
            : { kind: values.emission, ...(Array.isArray(values.bursts) && values.bursts.length ? { times: values.bursts } : {}) },
        } as unknown as ParticleSimulation);
        const { size, trail, fade, duration } = values as { size: number; trail: number; fade: number; duration: number };
        if (!(size >= 0.000001 && size <= 10000 && trail >= 0 && trail <= 10 && fade >= 0 && fade <= 1 && duration > 0 && duration <= 2400000)) {
          reject('ParticleSystem: invalid size, trail, fade or duration.');
        }
      } catch (error) { report(snapshot.last, error); }
    }
  };
  for (const node of graph.nodes) {
    if (node.kind === 'command') {
      try { validateCommandArguments(node); } catch (error) { report(node, error); }
    }
    if (node.type === 'command:scene') {
      for (const [id, snapshot] of snapshots) if (sceneObjectType(snapshot.type)) snapshots.delete(id);
    }
    if (producer(node) && !node.aliasOf) {
      const type = resultTypeFor(graph, node);
      if (type) snapshots.set(node.id, { type, values: {}, last: node });
    }
    const snapshot = snapshots.get(canonicalId(graph, producer(node) ? node.id : node.target ?? ''));
    if (snapshot && !node.aliasOf) {
      for (const [name, value] of Object.entries(node.inputs)) {
        if (hasReferences(value)) continue;
        const literal = plain(value);
        const candidate = { ...snapshot.values, [name]: literal };
        const className = snapshot.type.id;
        const primitive = SCRIPT_PRIMITIVES[className];
        try {
          if (primitive && Object.hasOwn(primitive.defaults, name)) {
            if (primitive.usdType === 'Volume' || isScriptLight(primitive)) {
              if (typeof literal !== 'number' || !Number.isFinite(literal) ||
                  ((primitive.usdType === 'Volume' || ['radius', 'width', 'height', 'length'].includes(name)) && literal <= 0) ||
                  (name !== 'exposure' && literal < 0) ||
                  (['angle', 'innerAngle', 'outerAngle'].includes(name) && literal > 180)) reject(`${className}.${name} has an invalid dimension/light value.`);
            } else {
              const parameters = Object.fromEntries(Object.keys(primitive.defaults)
                .filter(key => key in candidate).map(key => [key, candidate[key]]));
              checkPrimitiveShape({ kind: primitive.kind, ...primitive.defaults, ...parameters } as PrimitiveShape);
            }
          }
          if (isScriptLight(primitive) &&
              name === 'color' && Array.isArray(literal) && literal.some(component => component < 0)) {
            reject(`${className}.color components must be non-negative.`);
          }
          if (snapshot.type.kind === 'deformer' && name !== 'field') {
            const settings = {
              kind: className, ...DEFORMER_DEFAULTS[className as DeformerKind], ...candidate,
            } as Deformer;
            if (name === 'keyframes') candidate.keyframes = deformerKeyframes(settings, literal);
            else validateDeformer(settings);
          }
          if (className === 'HairSystem' && Object.hasOwn(HAIR_DEFAULTS, name)) {
            const settings = Object.fromEntries(Object.keys(HAIR_DEFAULTS)
              .filter(key => key in candidate).map(key => [key, candidate[key]]));
            validateHairSettings({ ...HAIR_DEFAULTS, ...settings } as HairSettings);
          }
          if ((className === 'Sdf' || className === 'ImplicitSurface') && name === 'bounds') validateSdfBounds(literal);
          snapshot.values = candidate;
          snapshot.last = node;
        } catch (error) { report(node, error); }
      }
    }
    if (node.kind === 'command' && ['command:render', 'command:save', 'command:capture', 'command:video'].includes(node.type)) {
      checkParticles();
    }
  }
  checkParticles();
  return result;
}

function completenessDiagnostics(graph: GeneralSceneGraph): GeneralSceneDiagnostic[] {
  const active = new Map<string, { node: GeneralSceneNode; required: readonly string[]; supplied: Set<string> }>();
  const result: GeneralSceneDiagnostic[] = [];
  const reported = new Set<string>();
  const check = (checkpoint?: GeneralSceneNode): void => {
    for (const { node, required, supplied } of active.values()) for (const name of required) {
      const key = `${node.id}/${name}`;
      if (supplied.has(name) || reported.has(key)) continue;
      reported.add(key);
      result.push({
        severity: 'warning', code: 'incomplete', node: node.id, line: node.line,
        message: `${node.type}.${name} is missing ${checkpoint ? `before ${checkpoint.type} at line ${checkpoint.line}` : 'at the end of the script'}. Complete it before execution.`,
      });
    }
  };
  for (const node of graph.nodes) {
    if (node.type === 'command:scene') active.clear();
    if (node.kind === 'create') {
      const required = Object.hasOwn(SCRIPT_BOOLEAN_OPERATIONS, node.type) ? ['base', 'tool']
        : node.type === 'HairSystem' ? ['emitter']
          : node.type === 'ParticleSystem' ? ['prototype']
            : node.type === 'Sdf' ? ['field', 'bounds'] : node.type === 'ImplicitSurface' ? ['sdf', 'bounds'] : [];
      if (required.length) active.set(node.id, { node, required, supplied: new Set(Object.keys(node.inputs)) });
    }
    if (node.kind === 'property' && node.target) {
      for (const name of Object.keys(node.inputs)) active.get(node.target)?.supplied.add(name);
    }
    if (['command:render', 'command:save', 'command:video', 'command:capture', 'command:converge'].includes(node.type)) check(node);
  }
  check();
  return result;
}

function checkGraph(graph: GeneralSceneGraph): GeneralSceneDiagnostic[] {
  const result: GeneralSceneDiagnostic[] = [];
  const constructors = new Map<string, GeneralSceneNode>();
  const edges = new Map<string, Set<string>>();
  const assignments = new Map<string, Map<string, GeneralSceneValue>>();
  const exposures = new Set<string>();
  const retired = new Set<string>();
  const report = (node: GeneralSceneNode, code: GeneralSceneDiagnostic['code'], message: string): void => {
    result.push({ severity: 'error', node: node.id, line: node.line, code, message });
  };
  for (const node of graph.nodes) {
    if (!producer(node)) continue;
    if (constructors.has(node.id)) report(node, 'duplicate', `Duplicate binding ${node.id}.`);
    if (graph.types.some(type => type.kind !== 'command' && type.definition.className === node.id) ||
        Object.hasOwn(commands, node.id) && !shadowableCommands.has(node.id) ||
        node.id === 'render') report(node, 'duplicate', `Binding ${node.id} shadows a class/command.`);
    constructors.set(node.id, node);
    edges.set(node.id, new Set());
  }
  for (const node of graph.nodes) {
    if (node.kind === 'opaque') continue;
    const owner = node.kind === 'property' && node.target ? canonicalId(graph, node.target)
      : producer(node) ? node.id : node.target;
    if (node.kind === 'create') assignments.set(node.id, new Map(Object.entries(node.inputs)));
    if (node.kind === 'property' && node.target) {
      for (const [name, value] of Object.entries(node.inputs)) assignments.get(canonicalId(graph, node.target))?.set(name, value);
    }
    if (node.kind === 'command') {
      const name = node.type.slice('command:'.length);
      if (graph.nodes.some(candidate => producer(candidate) && candidate.id === name && candidate.start < node.start)) {
        report(node, 'reference', `Command ${name} is shadowed by an earlier binding.`);
      }
      if (node.aliasOf) edges.get(node.id)?.add(node.aliasOf);
      if (node.type === 'command:node' && !node.resultType) {
        result.push({
          severity: 'warning', code: 'incomplete', node: node.id, line: node.line,
          message: 'node() lookup/schema cannot be resolved without the runtime; only its generic node handle is known.',
        });
      }
      if (Object.keys(node.inputs).length < (minimumArguments[name] ?? 0)) {
        report(node, 'type', `${name} requires at least ${minimumArguments[name]} argument(s).`);
      }
      if (node.binding && asynchronousResults.has(name) && !node.awaited) {
        report(node, 'type', 'An asynchronous command result must be awaited before use.');
      }
      if (node.type === 'command:scene') {
        for (const [id, candidate] of constructors) if (candidate.start < node.start && sceneObjectType(typeFor(graph, candidate)!)) retired.add(id);
      }
      if (node.type === 'command:expose') {
        const reference = node.inputs.node;
        const input = node.inputs.input;
        if (reference?.kind === 'reference' && reference.output === undefined &&
            !reference.access?.length && input?.kind === 'literal' && typeof input.value === 'string') {
          const target = constructors.get(reference.node);
          const definition = target && resultTypeFor(graph, target)?.definition;
          const exposedPort = definition?.inputs.find(port => port.name === input.value);
          const assigned = assignments.get(canonicalId(graph, reference.node))?.get(input.value);
          const key = `${canonicalId(graph, reference.node)}/${input.value}`;
          if (target?.type === 'command:node' && !target.resultType) {
            result.push({
              severity: 'warning', code: 'incomplete', node: node.id, line: node.line,
              message: 'Cannot verify the exposed input, value/default or existing connections of an unresolved node() result.',
            });
          } else if (!exposedPort || !acceptsValue(exposedPort.type)) report(node, 'type', 'expose requires a known literal-capable shader input.');
          else if (assigned && hasReferences(assigned)) report(node, 'type', 'Cannot expose a connected input.');
          else if (!assigned && exposedPort.default === undefined) report(node, 'type', 'Exposed input has no literal value or default.');
          if (exposures.has(key)) report(node, 'duplicate', `Input ${key} is already exposed.`);
          exposures.add(key);
        }
      }
      if (['command:environment', 'command:postprocess', 'command:lightFilter'].includes(node.type)) {
          const reference = node.inputs.shader;
          if (reference?.kind === 'reference') {
            for (const assigned of assignments.get(canonicalId(graph, reference.node))?.values() ?? []) {
              visitReferences(assigned, '', upstream => {
                const target = constructors.get(upstream.node);
                if (target && resultTypeFor(graph, target)?.kind === 'shader') {
                  report(node, 'type', 'This procedural shader activation requires literal parameters, not shader connections.');
                }
              });
          }
        }
      }
    }
    if (node.kind === 'property' && node.target !== 'render') {
      const target = constructors.get(node.target!);
      if (!target) report(node, 'reference', `Unknown property target ${node.target}.`);
      else if (target.start >= node.start) report(node, 'order', `Target ${node.target} is not available before this write.`);
      else if (retired.has(target.id)) report(node, 'reference', `Object ${target.id} was replaced by scene().`);
    }
    for (const [name, value] of Object.entries(node.inputs)) {
      const expected = expectedPort(graph, node, name);
      const ownerNode = constructors.get(owner ?? '');
      const ownerType = ownerNode && resultTypeFor(graph, ownerNode);
      const handleOnly = ownerType && sceneObjectType(ownerType) &&
        ['base', 'tool', 'emitter', 'prototype', 'collider'].includes(name);
      if (!expected) report(node, 'property', ownerType && ['command:load', 'command:material', 'command:node'].includes(ownerType.id)
        ? `Loaded material or queried node schema is unknown; member ${name} cannot be edited without inspecting the resource.`
        : `Unknown property/input ${name}.`);
      visitReferences(value, name, (reference, path) => {
        const upstream = constructors.get(reference.node);
        if (!upstream) { report(node, 'reference', `Unresolved reference ${reference.node} at ${path}.`); return; }
        if (retired.has(upstream.id)) report(node, 'reference', `Object ${upstream.id} was replaced by scene().`);
        if (upstream.start >= node.start) report(node, 'order', `Reference ${reference.node} is not available before ${node.id}.`);
        if (owner && edges.has(owner)) edges.get(owner)!.add(reference.node);
        const upstreamType = resultTypeFor(graph, upstream)!;
        const outputs = referenceOutput(upstreamType);
        const access = selectors(reference);
        const required = path === name ? expected?.type : name === 'deformers' ? 'deformer' : undefined;
        if (node.kind === 'command' && required && required !== 'logvalue' && required !== 'node') {
          const commandName = node.type.slice(8);
          const field = isGeneralSceneCommandName(commandName)
            ? generalSceneCommandTemplate(commandName).fields.find(field => field.name === name) : undefined;
          if (field && !field.acceptsReference) report(node, 'type', `${name} requires an explicit literal/record, not a reference.`);
          if (acceptsValue(required) && upstreamType.kind === 'shader') {
            report(node, 'type', `${name} requires a runtime value; a shader output is not a literal value.`);
          }
        }
        if (required === 'node') {
          if (!(upstreamType.kind === 'shader' || upstream.type === 'command:node') || access.length) {
            report(node, 'type', 'A bare shader node handle is required, not an output/path.');
          }
          return;
        }
        if (required === 'logvalue' && !access.length) return;
        if (reference.output === '$node') {
          report(node, 'reference', '$node is a virtual graph port; the script must use a bare node handle.');
          return;
        }
        const schema = typeFor(graph, upstream)?.resultSchema;
        let output: ScriptPortDef | undefined;
        if (schema) {
          try {
            const selected = selectResult(schema, access);
            output = port(access.length ? resultOutputName(access) : 'result', schemaPortType(selected.schema));
            if (selected.uncertain && access.length || selected.schema.optional && required !== 'logvalue') {
              result.push({
                severity: 'warning', code: 'incomplete', node: node.id, line: node.line,
                message: `Result access ${reference.node}${access.map(key => `[${JSON.stringify(key)}]`).join('')} may be unavailable (optional data or unchecked array index); no query was executed.`,
              });
            }
            if (['float', 'integer'].includes(selected.schema.type) &&
                (expected?.min !== undefined || expected?.max !== undefined)) {
              result.push({
                severity: 'warning', code: 'incomplete', node: node.id, line: node.line,
                message: `The numeric range of query result ${reference.node} cannot be proven without execution.`,
              });
            }
          } catch (error) {
            report(node, 'reference', error instanceof Error ? error.message : String(error));
            return;
          }
        } else {
          if (reference.access?.length) {
            report(node, 'reference', 'Constant selector paths are supported only on known query result shapes.');
            return;
          }
          if (upstreamType.kind !== 'shader' && reference.output !== undefined &&
              !(reference.output === 'path' && sceneObjectType(upstreamType))) {
            report(node, 'reference', `Scene handle ${reference.node} must be referenced directly, not via a virtual graph output.`);
            return;
          }
          output = reference.output === undefined
            ? implicitOutput(upstreamType)
            : outputs.find(candidate => candidate.name === reference.output);
        }
        if (!output) { report(node, 'reference', `Unknown or ambiguous output of ${reference.node}.`); return; }
        // Nested arbitrary record/array connections cannot be statically typed safely.
        if (!required) report(node, 'type', `Connection at ${path} has no supported static type.`);
        else if (!(required === 'logvalue' ||
            (ownerType?.id === 'Field' && name === 'field' && output.type === 'velocityfield') ||
            (upstreamType.kind === 'command' && required === 'float' && output.type === 'integer')) &&
            !compatible(required, output.type, !!ownerType && sceneObjectType(ownerType) ||
              ['command:save', 'command:assign'].includes(node.type))) {
          report(node, 'type', `Incompatible connection: ${output.type} -> ${required} (${path}).`);
        }
        if (handleOnly) {
          const primitive = SCRIPT_PRIMITIVES[upstream.type];
          const surface = upstream.type === 'command:importMesh' ||
            primitive && primitive.usdType !== 'Volume' && !isScriptLight(primitive);
          if ((name === 'base' || name === 'tool') &&
              primitive && !surface) report(node, 'type', `${name} cannot reference a light or volume.`);
          if (name === 'emitter' && !surface) report(node, 'type', 'Hair emitter must be primitive surface geometry.');
          if (name === 'collider' && upstream.type !== 'Sphere') report(node, 'type', 'Particle collider must be a Sphere.');
        }
      });
      if (!expected || value.kind === 'reference') continue;
      // An implicit field may also be anchored to an object of a loaded scene, by path.
      if (ownerType?.id === 'ImplicitSurface' && name === 'base' && typeof plain(value) === 'string') continue;
      if (handleOnly) {
        report(node, 'type', `${name} requires a scene object reference (literal/record form is unsupported).`);
        continue;
      }
      if (hasReferences(value)) {
        if (expected.type !== 'array' || name !== 'deformers' || value.kind !== 'array' ||
            !value.items.every(entry => entry.kind === 'reference')) {
          report(node, 'type', `Nested connections in ${name} are not safely supported.`);
        }
        continue;
      }
      const literal = plain(value);
      try {
        if (ownerType?.id === 'Field' && name === 'field') reject('Field.field requires a vector3 shader connection.');
        const setting = node.target === 'render' ? RENDER_SETTINGS[name] : undefined;
        if (expected.type === 'logvalue') {
          // Plain JSON-like logging arguments are deliberately not evaluated.
        } else if (setting?.values) {
          if (!setting.values.includes(literal as string | number)) reject(`Invalid render.${name}.`);
        } else if (acceptsValue(expected.type)) {
          if (ownerType && ownerType.kind !== 'shader' && /^(vector|color)\d$/.test(expected.type) &&
              typeof literal === 'number' && name !== 'scale') reject(`${name} requires an explicit vector.`);
          coerceValue(literal, expected.type, name);
        }
        else if (expected.type === 'array') {
          if (!Array.isArray(literal)) reject(`${name} requires an array.`);
          if (name === 'deformers' && literal.length) reject('deformers requires deformer references.');
        } else if (expected.type === 'object') {
          if (!literal || typeof literal !== 'object' || Array.isArray(literal)) reject(`${name} requires a record or object reference.`);
        } else if (!(expected.type === 'material' && typeof literal === 'string' &&
            (node.type === 'command:assign' || !!ownerType && sceneObjectType(ownerType)))) {
          reject(`${name} requires a typed connection; ${expected.type} literals are unsupported.`);
        }
        if (expected.enum && !expected.enum.includes(literal as string)) reject(`${name} is outside its enum.`);
        if (typeof literal === 'number' && ((expected.min !== undefined && literal < expected.min) ||
            (expected.max !== undefined && literal > expected.max))) reject(`${name} is outside its metadata range.`);
      } catch (error) { report(node, 'type', error instanceof Error ? error.message : String(error)); }
    }
  }
  const active = new Set<string>(), visited = new Set<string>();
  const visit = (id: string): void => {
    if (active.has(id)) { report(constructors.get(id)!, 'cycle', `Dependency cycle at ${id}.`); return; }
    if (visited.has(id)) return;
    active.add(id);
    for (const dependency of edges.get(id) ?? []) visit(dependency);
    active.delete(id);
    visited.add(id);
  };
  for (const id of edges.keys()) visit(id);
  result.push(...runtimeDiagnostics(graph), ...completenessDiagnostics(graph));
  return result;
}

/** Returns diagnostics (including opaque warnings). No runtime evaluation. */
export function validateGeneralSceneGraph(graph: GeneralSceneGraph): readonly GeneralSceneDiagnostic[] {
  state(graph);
  return graph.diagnostics;
}

/** Lossless recovery is allowed even for opaque or statically invalid imports. */
export function compileGeneralSceneGraph(graph: GeneralSceneGraph): string {
  state(graph);
  return graph.source;
}

function identityFailure(message: string): never {
  throw new GeneralSceneGraphError(`Identity manifest refused: ${message}`, [{
    severity: 'error', code: 'identity', line: 1, message,
  }]);
}

// Tagged primitives distinguish -0, nonfinite metadata and undefined without
// collisions with ordinary string/object values. Object key order is irrelevant.
function identityValue(value: unknown): unknown {
  if (value === null) return ['null'];
  if (typeof value === 'number') return ['number', Object.is(value, -0) ? '-0' : String(value)];
  if (typeof value === 'undefined') return ['undefined'];
  if (typeof value === 'string' || typeof value === 'boolean') return [typeof value, value];
  if (Array.isArray(value)) return ['array', value.map(identityValue)];
  if (typeof value === 'object') return ['object', Object.entries(value)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, entry]) => [key, identityValue(entry)])];
  return identityFailure('The graph contains non-JSON metadata.');
}

function identityStructure(graph: GeneralSceneGraph): string {
  const usedTypes = new Set(graph.nodes.flatMap(node => [node.type, ...(node.resultType ? [node.resultType] : [])]));
  const renderSettings = Object.fromEntries(graph.nodes.filter(node => node.target === 'render')
    .flatMap(node => Object.keys(node.inputs).map(name => [name, RENDER_SETTINGS[name]])));
  return JSON.stringify(identityValue({
    nextId: state(graph).nextId,
    nodes: graph.nodes,
    types: graph.types.filter(type => usedTypes.has(type.id))
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    renderSettings, diagnostics: graph.diagnostics, editable: graph.editable,
  }));
}

function identityRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function identityKeys(record: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(record).length === expected.length && expected.every(key => Object.hasOwn(record, key));
}

function identityManifestProblem(value: unknown): string | undefined {
  if (!identityRecord(value) ||
      !identityKeys(value, ['format', 'version', 'source', 'nextId', 'instructions', 'structure']) ||
      value.format !== 'materialx-general-scene-identity' || value.version !== 1 ||
      typeof value.source !== 'string' || typeof value.structure !== 'string' ||
      typeof value.nextId !== 'number' || !Number.isSafeInteger(value.nextId) || value.nextId < 1 ||
      !Array.isArray(value.instructions)) {
    return 'Unsupported version/format or malformed manifest structure.';
  }
  const ids = new Set<string>();
  let end = 0;
  for (const entry of value.instructions as unknown[]) {
    if (!identityRecord(entry) || !identityKeys(entry, ['id', 'start', 'end']) ||
        typeof entry.id !== 'string' || !entry.id.length ||
        typeof entry.start !== 'number' || !Number.isSafeInteger(entry.start) || entry.start < end ||
        typeof entry.end !== 'number' || !Number.isSafeInteger(entry.end) ||
        entry.end <= entry.start || entry.end > value.source.length) {
      return 'Malformed, overlapping or unordered instruction spans.';
    }
    if (ids.has(entry.id)) return 'Duplicate instruction IDs are ambiguous.';
    ids.add(entry.id);
    if (entry.id.startsWith('@')) {
      const allocated = Number(entry.id.slice(1));
      if (!/^@[1-9]\d*$/.test(entry.id) || !Number.isSafeInteger(allocated) || allocated >= value.nextId) {
        return 'The internal ID format/counter is invalid and could reuse an existing ID.';
      }
    }
    end = entry.end;
  }
  return undefined;
}

/** Validate a parsed JSON value without ScriptLibrary, parsing or executing source.
 * Checks version, exact keys, ordered/nonoverlapping spans, unique IDs and counter.
 * It is NOT a source/AST/schema verification. Before restoring, compare .source
 * to the exact script; restoreGeneralSceneIdentityManifest performs full checks.
 */
export function isGeneralSceneIdentityManifest(value: unknown): value is GeneralSceneIdentityManifest {
  return identityManifestProblem(value) === undefined;
}

/** Export versioned JSON, including source, structure and the allocation counter.
 * Opaque/invalid graphs can be archived unless duplicate IDs make them ambiguous.
 * Does not execute a script, alter its bytes, or persist anything automatically.
 */
export function exportGeneralSceneIdentityManifest(graph: GeneralSceneGraph): string {
  const data = state(graph);
  if (new Set(graph.nodes.map(node => node.id)).size !== graph.nodes.length) {
    identityFailure('Duplicate instruction IDs are ambiguous.');
  }
  const manifest: GeneralSceneIdentityManifest = {
    format: 'materialx-general-scene-identity', version: 1,
    source: graph.source, nextId: data.nextId,
    instructions: graph.nodes.map(({ id, start, end }) => ({ id, start, end })),
    structure: identityStructure(graph),
  };
  const problem = identityManifestProblem(manifest);
  if (problem) return identityFailure(problem);
  return JSON.stringify(manifest);
}

/** Restore IDs from an exact-source JSON sidecar, with no fuzzy matching.
 * Rejects source/structure/schema mismatches, malformed maps and ambiguous IDs.
 * Uses the current ScriptLibrary and pure validation; never executes/fetches.
 * Old manifests are not applicable after external source edits: import anew
 * explicitly, or preserve identity by performing edits through the graph API.
 */
export function restoreGeneralSceneIdentityManifest(
  source: string, json: string, library?: ScriptLibrary,
): GeneralSceneGraph {
  let document: unknown;
  if (typeof json !== 'string') return identityFailure('Expected a JSON string.');
  try { document = JSON.parse(json) as unknown; }
  catch { return identityFailure('Malformed JSON.'); }
  if (!isGeneralSceneIdentityManifest(document)) return identityFailure(identityManifestProblem(document)!);
  if (source !== document.source) return identityFailure('Source differs from the archived script; no IDs were restored.');
  let parsed: GeneralSceneGraph;
  try { parsed = readGraph(source, library); }
  catch { return identityFailure('The archived source cannot be parsed with the current parser/library.'); }
  if (document.instructions.length !== parsed.nodes.length) return identityFailure('Instruction count differs.');
  const hints = new Map<number, string>();
  const ids = new Set<string>();
  for (let index = 0; index < parsed.nodes.length; index++) {
    const entry: unknown = document.instructions[index];
    const node = parsed.nodes[index]!;
    if (!identityRecord(entry) || !identityKeys(entry, ['id', 'start', 'end']) ||
        typeof entry.id !== 'string' || typeof entry.start !== 'number' || typeof entry.end !== 'number' ||
        entry.start !== node.start || entry.end !== node.end) {
      return identityFailure(`Instruction ${index} has a different or malformed source span.`);
    }
    if (ids.has(entry.id)) return identityFailure('Duplicate instruction IDs are ambiguous.');
    ids.add(entry.id);
    if (producer(node) && !node.anonymous) {
      if (entry.id !== node.id) return identityFailure(`Named binding differs at instruction ${index}.`);
    } else {
      if (!/^@[1-9]\d*$/.test(entry.id)) return identityFailure('An internal instruction ID must have the form @N.');
      const allocated = Number(entry.id.slice(1));
      if (!Number.isSafeInteger(allocated) || allocated >= document.nextId) {
        return identityFailure('The allocation counter would reuse an existing ID.');
      }
    }
    hints.set(entry.start, entry.id);
  }
  const restored = readGraph(source, library, hints, document.nextId);
  if (restored.nodes.some((node, index) => node.id !== document.instructions[index]?.id) ||
      identityStructure(restored) !== document.structure) {
    return identityFailure('Graph structure, validation or used type schemas differ from the archive.');
  }
  return restored;
}

function writable(graph: GeneralSceneGraph): void {
  state(graph);
  if (!graph.editable) throw new GeneralSceneGraphError('Document is read-only: opaque code or static errors.', graph.diagnostics);
}
function findNode(graph: GeneralSceneGraph, id: string): GeneralSceneNode {
  return graph.nodes.find(node => node.id === id) ?? reject(`Unknown node ${id}.`);
}
function serialize(value: GeneralSceneValue): string {
  switch (value.kind) {
    case 'literal':
      if (typeof value.value === 'number') {
        if (!Number.isFinite(value.value)) reject('Non-finite number.');
        if (Object.is(value.value, -0)) return '-0';
      }
      return JSON.stringify(value.value);
    case 'reference':
      identifier(value.node);
      if (value.output !== undefined) identifier(value.output);
      if (value.access !== undefined) {
        selectors(value);
        generalSceneResultOutput(value.access);
        return value.node + value.access.map(key => `[${JSON.stringify(key)}]`).join('');
      }
      return value.node + (value.output !== undefined ? `.${value.output}` : '');
    case 'array': return `[${value.items.map(serialize).join(', ')}]`;
    case 'record': return `{ ${Object.entries(value.entries).map(([key, entry]) => {
      if (dangerousKeys.has(key) || key.includes('/')) reject('Unsupported record key.');
      return `${JSON.stringify(key)}: ${serialize(entry)}`;
    }).join(', ')} }`;
  }
}
function identifier(value: string): void {
  if (!/^[A-Za-z_$][\w$]*$/.test(value)) reject(`Invalid identifier ${value}.`);
  try { parse(`const ${value} = 0;`, { ecmaVersion: 'latest', sourceType: 'module' }); }
  catch { reject(`Reserved identifier ${value}.`); }
}
function patch(graph: GeneralSceneGraph, range: Range, replacement: string): GeneralSceneGraph {
  writable(graph);
  const data = state(graph), delta = replacement.length - (range.end - range.start);
  const hints = new Map<number, string>();
  for (const node of graph.nodes) {
    if (node.start >= range.start && node.end <= range.end && replacement === '') continue;
    const start = node.start >= range.end ? node.start + delta : node.start;
    hints.set(start, node.id);
  }
  const changed = readGraph(
    graph.source.slice(0, range.start) + replacement + graph.source.slice(range.end),
    data.library, hints, data.nextId,
  );
  if (!changed.editable) throw new GeneralSceneGraphError('Edit refused; original graph is unchanged.', changed.diagnostics);
  return changed;
}

/** Add a constructor or command. Shader values become explicit property writes.
 * New nodes default to the end of the effect sequence; use before to place them.
 */
export function addGeneralSceneNode(graph: GeneralSceneGraph, spec: GeneralSceneAddNode): GeneralSceneGraph {
  writable(graph);
  const type = graph.types.find(candidate => candidate.id === spec.type) ?? reject(`Unknown addable type ${spec.type}.`);
  const inputs = spec.inputs ?? {};
  const className = type.definition.className;
  let text: string;
  if (type.kind === 'command') {
    const names = commandInputs(className, Object.keys(inputs).length).map(input => input.name);
    if (Object.keys(inputs).some(name => !names.includes(name))) reject('Unknown command argument.');
    const last = names.reduce((index, name, current) => name in inputs ? current : index, -1);
    const args = names.slice(0, last + 1).map(name => {
      const value = inputs[name] ?? reject(`Missing positional argument ${name}.`);
      return serialize(value);
    });
    let binding = spec.id;
    if (binding === undefined && resourceBindings[className]) {
      const base = resourceBindings[className]!;
      binding = base;
      for (let index = 2; graph.nodes.some(node => node.id === binding) ||
          graph.types.some(type => type.definition.className === binding) || Object.hasOwn(commands, binding); index++) {
        binding = `${base}${index}`;
      }
    }
    if (binding !== undefined && type.definition.outputs.length) {
      identifier(binding);
      if (graph.nodes.some(node => node.id === binding)) reject(`Duplicate node ${binding}.`);
    } else binding = undefined;
    text = `${binding ? `const ${binding} = ` : ''}${spec.awaited === false ? '' : 'await '}${className}(${args.join(', ')});`;
  } else {
    const id = spec.id ?? reject('Constructor id is required.');
    identifier(id);
    if (graph.nodes.some(node => node.id === id)) reject(`Duplicate node ${id}.`);
    if (type.kind === 'shader') {
      text = `const ${id} = new ${className}(${type.variant === undefined ? '' : JSON.stringify(type.variant)});`;
      for (const [name, value] of Object.entries(inputs)) {
        identifier(name);
        text += `\n${id}.${name} = ${serialize(value)};`;
      }
    } else {
      text = `const ${id} = new ${className}(${Object.keys(inputs).length ? serialize({ kind: 'record', entries: inputs }) : ''});`;
    }
  }
  const offset = spec.before === undefined ? graph.source.length : findNode(graph, spec.before).start;
  // Explicit separators prevent ASI hazards and trailing // comments swallowing additions.
  return patch(graph, { start: offset, end: offset }, `\n${text}\n`);
}

function dataValue(value: unknown): GeneralSceneValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return { kind: 'literal', value };
  }
  if (Array.isArray(value)) return { kind: 'array', items: value.map(dataValue) };
  if (value && typeof value === 'object') return {
    kind: 'record', entries: Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, dataValue(entry)])),
  };
  return reject('Expected a plain scripting value.');
}

/** UI construction presets. Resource identities are deliberately NOT invented.
 * scene/save/video/capture and path-targeting commands require caller choices.
 * Camera preset: eye [3,2,4], target origin, fov 45; time 0; one sample;
 * video interval [0,24] at 24 fps; identity transform; visibility true.
 */
export function generalSceneCommandTemplate(command: GeneralSceneCommandName): GeneralSceneCommandTemplate {
  if (!isGeneralSceneCommandName(command)) reject(`Unknown command ${command}.`);
  const defaults: Partial<Record<GeneralSceneCommandName, Record<string, unknown>>> = {
    setCamera: { camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 45 } },
    setTime: { time: 0 },
    setCameraTime: { time: 0 },
    render: { samples: 1 },
    video: { options: { start: 0, end: 24, fps: 24, samples: 1 } },
    capture: { options: { samples: 1 } },
    setTransform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    setVisibility: { visible: true },
    converge: { seconds: 600 },
    setLight: { changes: {} },
    goToCameraView: { durationSeconds: 0 },
    addCameraKeyframe: { time: 0 },
    removeCameraKeyframe: { time: 0 },
    transform: { spec: {} },
  };
  const inputs = Object.fromEntries(Object.entries(defaults[command] ?? {})
    .map(([name, value]) => [name, dataValue(value)]));
  const required = commands[command]!.slice(0, minimumArguments[command])
    .map(input => input.name).filter(name => !(name in inputs));
  const fields: GeneralSceneCommandField[] = commands[command]!.map(port => ({
    ...port,
    required: required.includes(port.name),
    acceptsLiteral: acceptsValue(port.type) || ['object', 'logvalue'].includes(port.type) ||
      (port.type === 'material' && command === 'assign'),
    acceptsReference: port.type !== 'object' &&
      (!['filename', 'entry', 'url', 'gridName', 'primPath', 'input', 'label', 'name', 'set', 'variant', 'message'].includes(port.name) ||
        ['saveCameraView', 'goToCameraView'].includes(command) && port.name === 'name' ||
        command === 'setVariant' && ['set', 'variant'].includes(port.name)),
    ...(inputs[port.name] !== undefined ? { initial: inputs[port.name] } : {}),
  }));
  return freeze({
    type: `command:${command}`, inputs, required, fields,
    requiredFields: fields.filter(field => field.required), outputs: commandOutputs[command] ?? [],
    ...(resultSchemas[command] ? { resultSchema: resultSchemas[command] } : {}),
  });
}

/** Create a command atomically using UI presets plus explicit caller choices.
 * Record overrides (camera/options) merge with preset fields; no script executes.
 * Resource strings must be chosen by the caller. Targets may be references with
 * output:'path'; use a real scene handle, never a placeholder object/path.
 */
export function addGeneralSceneCommand(
  graph: GeneralSceneGraph, command: GeneralSceneCommandName,
  inputs: Readonly<Record<string, GeneralSceneValue>> = {},
  options: GeneralSceneCommandOptions = {},
): GeneralSceneGraph {
  writable(graph);
  const template = generalSceneCommandTemplate(command);
  const values = { ...template.inputs };
  for (const [name, value] of Object.entries(inputs)) {
    const preset = values[name];
    values[name] = preset?.kind === 'record' && value.kind === 'record'
      ? { kind: 'record', entries: { ...preset.entries, ...value.entries } } : value;
  }
  for (const name of template.required) if (!(name in values)) reject(`Explicit command argument required: ${name}.`);
  return addGeneralSceneNode(graph, { type: template.type, inputs: values, ...options });
}

/** Validate a proposed UI command transaction without changing the graph or
 * executing/fetching anything. Returns argument/reference errors and nonblocking
 * completeness warnings; consumers must inspect severity, not just array length.
 */
export function validateGeneralSceneCommandInputs(
  graph: GeneralSceneGraph, command: GeneralSceneCommandName,
  inputs: Readonly<Record<string, GeneralSceneValue>> = {},
  options: GeneralSceneCommandOptions = {},
): readonly GeneralSceneDiagnostic[] {
  try {
    return addGeneralSceneCommand(graph, command, inputs, options).diagnostics;
  } catch (error) {
    const existing = error instanceof GeneralSceneGraphError ? error.diagnostics : [];
    if (existing.some(diagnostic => diagnostic.severity === 'error')) return existing;
    return [...existing, {
      severity: 'error', code: 'type', line: 1,
      message: error instanceof Error ? error.message : String(error),
    }];
  }
}

/** Add an explicit property write, including render settings and repeated writes.
 * The default is append; before controls placement in the effect sequence.
 */
export function addGeneralSceneProperty(
  graph: GeneralSceneGraph, target: string, input: string, value: GeneralSceneValue, before?: string,
): GeneralSceneGraph {
  writable(graph);
  identifier(target);
  identifier(input);
  if (target !== 'render' && !producer(findNode(graph, target))) reject('Property target must provide a named result.');
  const offset = before === undefined ? graph.source.length : findNode(graph, before).start;
  return patch(graph, { start: offset, end: offset }, `\n${target}.${input} = ${serialize(value)};\n`);
}

/** Remove exactly this statement. Referenced constructors cannot be removed.
 * Deletion is deliberately non-cascading; remove writes/consumers first.
 */
export function removeGeneralSceneNode(graph: GeneralSceneGraph, id: string): GeneralSceneGraph {
  writable(graph);
  const node = findNode(graph, id);
  for (const candidate of graph.nodes) {
    if (candidate === node) continue;
    if (candidate.target === id) reject(`Node ${id} still has property writes.`);
    if (candidate.aliasOf === id) reject(`Node ${id} still has a named node() alias.`);
    for (const value of Object.values(candidate.inputs)) visitReferences(value, '', reference => {
      if (reference.node === id) reject(`Node ${id} is still referenced by ${candidate.id}.`);
    });
  }
  return patch(graph, node, '');
}

/** Reorder a complete permutation of instruction IDs, atomically.
 *
 * This intentionally conservative operation only swaps independent instructions:
 * commands and render-setting writes are barriers; instructions in the same
 * undirected reference component retain their relative order. In particular,
 * declarations, writes and indirect/shared-reference dependencies cannot cross.
 * It does not attempt to prove that arbitrary effects commute.
 *
 * Initial file trivia stays at the start. Each statement carries its following
 * whitespace/comments; a newline is inserted between moved chunks when needed
 * for ASI and trailing-line-comment safety. All original text and IDs survive.
 */
export function reorderGeneralSceneInstructions(
  graph: GeneralSceneGraph, order: readonly string[],
): GeneralSceneGraph {
  writable(graph);
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  if (order.length !== graph.nodes.length || new Set(order).size !== order.length ||
      order.some(id => !byId.has(id))) {
    reject('Instruction order must be a complete permutation of existing IDs.');
  }
  if (order.every((id, index) => id === graph.nodes[index]!.id)) return graph;

  const parents = new Map(graph.nodes.filter(producer).map(node => [node.id, node.id]));
  const root = (id: string): string => {
    const parent = parents.get(id);
    if (parent === undefined || parent === id) return id;
    const result = root(parent);
    parents.set(id, result);
    return result;
  };
  for (const node of graph.nodes) {
    const owner = producer(node) ? node.id : node.target;
    if (owner === undefined || !parents.has(owner)) continue;
    for (const value of Object.values(node.inputs)) visitReferences(value, '', reference => {
      if (parents.has(reference.node)) parents.set(root(owner), root(reference.node));
    });
  }
  const barrier = (node: GeneralSceneNode): boolean => node.kind === 'command' || node.target === 'render' || !!node.anonymous;
  const component = (node: GeneralSceneNode): string => root(producer(node) ? node.id : node.target!);
  const positions = new Map(order.map((id, index) => [id, index]));
  for (let i = 0; i < graph.nodes.length; i++) {
    const first = graph.nodes[i]!;
    for (let j = i + 1; j < graph.nodes.length; j++) {
      const second = graph.nodes[j]!;
      if (positions.get(first.id)! < positions.get(second.id)!) continue;
      if (barrier(first) || barrier(second) || component(first) === component(second)) {
        const message = `Cannot invert ${first.id} and ${second.id}: effect barrier or shared dependency.`;
        throw new GeneralSceneGraphError(message, [{
          severity: 'error', code: 'order', message, node: second.id, line: second.line,
        }]);
      }
    }
  }
  const chunks = new Map(graph.nodes.map((node, index) => [
    node.id, graph.source.slice(node.start, graph.nodes[index + 1]?.start ?? graph.source.length),
  ]));
  let source = graph.source.slice(0, graph.nodes[0]?.start ?? graph.source.length);
  const hints = new Map<number, string>();
  order.forEach((id, index) => {
    hints.set(source.length, id);
    const chunk = chunks.get(id)!;
    source += chunk;
    if (index < order.length - 1 && !/[\r\n\u2028\u2029]$/.test(chunk)) source += '\n';
  });
  const data = state(graph);
  const changed = readGraph(source, data.library, hints, data.nextId);
  if (!changed.editable || changed.nodes.length !== order.length ||
      changed.nodes.some((node, index) => node.id !== order[index] || node.raw !== byId.get(node.id)!.raw)) {
    throw new GeneralSceneGraphError('Reorder refused; original graph is unchanged.', changed.diagnostics);
  }
  return changed;
}

/** Move one instruction before another, or to the end when before is omitted.
 * Subject to exactly the same dependency/effect barriers as the full reorder API.
 */
export function moveGeneralSceneInstruction(
  graph: GeneralSceneGraph, id: string, before?: string,
): GeneralSceneGraph {
  writable(graph);
  findNode(graph, id);
  if (before !== undefined) findNode(graph, before);
  if (before === id) return graph;
  const order = graph.nodes.map(node => node.id).filter(candidate => candidate !== id);
  order.splice(before === undefined ? order.length : order.indexOf(before), 0, id);
  return reorderGeneralSceneInstructions(graph, order);
}

/** Replace an existing input (or nested `input/recordKey/arrayIndex`) expression.
 * A missing top-level constructor property is added as a distinct ordered write
 * immediately after its constructor; later writes are NEVER implicitly overwritten.
 * A missing trailing command argument is appended without altering existing text.
 * Positional gaps and missing nested record keys require an explicit full value.
 */
export function setGeneralSceneValue(
  graph: GeneralSceneGraph, id: string, input: string, value: GeneralSceneValue,
): GeneralSceneGraph {
  writable(graph);
  const node = findNode(graph, id);
  if (node.aliasOf && !input.includes('/') && !expectedPort(graph, node, input) &&
      resultTypeFor(graph, node)?.definition.inputs.some(port => port.name === input)) {
    identifier(input);
    return patch(graph, { start: node.end, end: node.end }, `\n${id}.${input} = ${serialize(value)};\n`);
  }
  if (node.type === 'command:importMesh' && node.binding && !input.includes('/') &&
      typeFor(graph, node)?.resultInputs?.some(port => port.name === input)) {
    identifier(input);
    return patch(graph, { start: node.end, end: node.end }, `\n${id}.${input} = ${serialize(value)};\n`);
  }
  if (node.kind === 'command' && !input.includes('/') && !expectedPort(graph, node, input)) {
    if (node.type === 'command:load') reject('Loaded material schema is unknown; only the load path can be edited.');
    reject(`Unknown command argument ${input}.`);
  }
  const range = state(graph).ranges.get(id)?.get(input);
  if (range) return patch(graph, range, serialize(value));
  if (node.anonymous) {
    const initializer = state(graph).initializers.get(id);
    if (!initializer || input.includes('/') || !expectedPort(graph, node, input)) {
      reject('This anonymous constructor has no safely editable initializer for that property.');
    }
    return patch(graph, initializer.range, `${initializer.prefix}${JSON.stringify(input)}: ${serialize(value)}${initializer.suffix}`);
  }
  if (node.kind === 'command' && !input.includes('/')) {
    const definitions = commandInputs(node.type.slice(8), Object.keys(node.inputs).length + 1);
    const index = definitions.findIndex(port => port.name === input);
    if (index < 0) reject('Cannot introduce positional argument gaps.');
    const previous = definitions.slice(0, index);
    if (previous.some(port => !(port.name in node.inputs))) reject('Cannot introduce positional argument gaps.');
    const last = previous[previous.length - 1];
    const ranges = state(graph).ranges.get(id)!;
    const offset = last ? ranges.get(last.name)!.end : ranges.get('')!.start;
    return patch(graph, { start: offset, end: offset }, `${last ? ', ' : ''}${serialize(value)}`);
  }
  if (node.kind !== 'create' || input.includes('/')) reject(`Unknown input ${id}.${input}.`);
  identifier(input);
  if (!expectedPort(graph, node, input)) reject(`Unknown property ${input}.`);
  return patch(graph, { start: node.end, end: node.end }, `\n${id}.${input} = ${serialize(value)};\n`);
}

/** `input` is a local statement input/path; `output` is a metadata output, or
 * object/deformer/particles for handles (serialized as a bare identifier).
 * A scene handle's path output is serialized as node.path, a real script string.
 */
function sceneLinkValue(graph: GeneralSceneGraph, link: GraphLink): GeneralSceneValue {
  const from = findNode(graph, link.from);
  const type = resultTypeFor(graph, from);
  if (!producer(from) || !type || from.anonymous) reject('Only named constructors or bound command results provide outputs.');
  const schema = typeFor(graph, from)?.resultSchema;
  if (schema && link.output !== 'result') {
    let access: readonly (string | number)[];
    try {
      const decoded: unknown = link.output.startsWith('@') ? JSON.parse(link.output.slice(1)) : [link.output];
      if (!Array.isArray(decoded)) reject('Expected a constant result selector.');
      access = decoded as (string | number)[];
      generalSceneResultOutput(access);
      selectResult(schema, access);
    } catch (error) {
      return reject(`Invalid result output: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { kind: 'reference', node: link.from, access };
  }
  if (!referenceOutput(type).some(output => output.name === link.output)) reject(`Unknown output ${link.output}.`);
  return {
    kind: 'reference', node: link.from,
    ...((type.kind === 'shader' && link.output !== '$node') || link.output === 'path' ? { output: link.output } : {}),
  };
}
export function setGeneralSceneLink(graph: GeneralSceneGraph, link: GraphLink): GeneralSceneGraph {
  writable(graph);
  return setGeneralSceneValue(graph, link.to, link.input, sceneLinkValue(graph, link));
}

function nodeOutputs(graph: GeneralSceneGraph, node: GeneralSceneNode): ScriptPortDef[] {
  const type = resultTypeFor(graph, node);
  if (!producer(node) || node.anonymous || !type) return [];
  const outputs = [...referenceOutput(type)];
  const schema = typeFor(graph, node)?.resultSchema;
  if (schema) for (const consumer of graph.nodes) for (const value of Object.values(consumer.inputs)) {
    visitReferences(value, '', reference => {
      if (reference.node !== node.id) return;
      const access = selectors(reference);
      if (!access.length) return;
      try {
        const selected = selectResult(schema, access);
        const name = resultOutputName(access);
        if (!outputs.some(output => output.name === name)) outputs.push(port(name, schemaPortType(selected.schema)));
      } catch {
        // Invalid imports remain viewable; diagnostics already describe the bad selector.
      }
    });
  }
  return outputs;
}

/** No default/reset semantics are guessed. Supply an explicit replacement, or
 * remove the property statement via removeGeneralSceneNode. Constructor inputs
 * cannot be silently removed: their runtime defaults may differ.
 */
export function removeGeneralSceneLink(
  graph: GeneralSceneGraph, id: string, input: string, replacement?: GeneralSceneValue,
): GeneralSceneGraph {
  writable(graph);
  const node = findNode(graph, id);
  if (!state(graph).ranges.get(id)?.has(input)) reject(`Unknown input ${input}.`);
  if (replacement !== undefined) return setGeneralSceneValue(graph, id, input, replacement);
  if (node.kind === 'property' && !input.includes('/') && node.inputs[input]?.kind === 'reference') {
    return removeGeneralSceneNode(graph, id);
  }
  return reject('Unlink requires an explicit replacement, or removal of a property write.');
}

function graphValue(value: GeneralSceneValue): GraphValue | undefined {
  if (hasReferences(value)) return undefined;
  const literal = plain(value);
  if (typeof literal === 'number' || typeof literal === 'string' || typeof literal === 'boolean') return literal;
  if (Array.isArray(literal) && literal.every(entry => typeof entry === 'number')) return literal as number[];
  return undefined;
}

function widgetFor(value: GraphValue, definition?: ScriptPortDef): GraphWidget {
  if (definition?.enum) return { kind: 'combo', values: definition.enum };
  if (typeof value === 'boolean') return { kind: 'toggle' };
  if (typeof value === 'number') return {
    kind: 'number', ...(definition?.type === 'integer' ? { integer: true } : {}),
    ...(definition?.min !== undefined ? { min: definition.min } : {}),
    ...(definition?.max !== undefined ? { max: definition.max } : {}),
  };
  return { kind: 'text' };
}

function nestedInputs(value: GeneralSceneValue, path: string, inputs: GraphInput[]): void {
  const entries = value.kind === 'record' ? Object.entries(value.entries)
    : value.kind === 'array' ? value.items.map((entry, index): [string, GeneralSceneValue] => [String(index), entry])
      : [];
  for (const [key, entry] of entries) {
    const name = `${path}/${key}`;
    const displayValue = graphValue(entry);
    if (displayValue !== undefined) {
      // Infer display types only; write validation still checks the complete
      // containing input against its actual scripting metadata.
      const type = typeof displayValue === 'number' ? 'float'
        : typeof displayValue === 'boolean' ? 'boolean'
          : typeof displayValue === 'string' ? 'string'
            : 'array';
      inputs.push({ name, type, value: displayValue, widget: widgetFor(displayValue) });
    } else nestedInputs(entry, name, inputs);
  }
}

interface ScenePresentation {
  folded: Map<string, Map<string, GeneralSceneNode>>;
  hidden: Set<string>;
}
function observesSceneNode(graph: GeneralSceneGraph, node: GeneralSceneNode, id: string): boolean {
  if (node.kind === 'command' || node.kind === 'opaque' || node.target === 'render' || node.anonymous) return true;
  if (node.aliasOf === id) return true;
  let observed = false;
  for (const value of Object.values(node.inputs)) visitReferences(value, '', reference => {
    if (canonicalId(graph, reference.node) === id) observed = true;
  });
  return observed;
}
function scenePresentation(graph: GeneralSceneGraph): ScenePresentation {
  const folded = new Map<string, Map<string, GeneralSceneNode>>();
  const hidden = new Set<string>();
  if (!graph.editable) return { folded, hidden };
  for (const [index, owner] of graph.nodes.entries()) {
    if (!((owner.kind === 'create' && !owner.anonymous) || owner.type === 'command:importMesh' && owner.binding)) continue;
    const counts = new Map<string, number>();
    if (owner.kind === 'create') for (const name of Object.keys(owner.inputs)) counts.set(name, 1);
    for (const write of graph.nodes) {
      if (write.kind !== 'property' || !write.target || canonicalId(graph, write.target) !== owner.id) continue;
      for (const name of Object.keys(write.inputs)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    // A temporal series is never presented as a single final-state object.
    if ([...counts.values()].some(count => count > 1)) continue;
    const inputs = new Map<string, GeneralSceneNode>();
    for (const candidate of graph.nodes.slice(index + 1)) {
      if (candidate.kind === 'property' && candidate.target === owner.id) {
        for (const name of Object.keys(candidate.inputs)) {
          if (expectedPort(graph, candidate, name)) {
            inputs.set(name, candidate);
            hidden.add(candidate.id);
          }
        }
      } else if (observesSceneNode(graph, candidate, owner.id)) break;
    }
    if (inputs.size) folded.set(owner.id, inputs);
  }
  return { folded, hidden };
}

/** Resolve a displayed input to its exact ordered source instruction.
 * Explicit temporal writes must be edited on their own nodes; no last-write guessing.
 */
export function generalSceneGraphInputSource(graph: GeneralSceneGraph, id: string, input: string): string {
  state(graph);
  const node = findNode(graph, id);
  const name = input.split('/')[0]!;
  const folded = scenePresentation(graph).folded.get(id)?.get(name);
  if (folded) return folded.id;
  if (producer(node) && !(name in node.inputs) && graph.nodes.some(write => write.kind === 'property' &&
      write.target && canonicalId(graph, write.target) === canonicalId(graph, id) && name in write.inputs)) {
    reject(`Input ${id}.${name} has explicit ordered writes; edit the corresponding instruction instead.`);
  }
  return id;
}

/** Edit a displayed object input while patching its original instruction.
 * A new initialization is placed after its referenced producers and before the
 * first observer/effect, never by moving or replacing existing instructions.
 */
export function setGeneralSceneGraphValue(
  graph: GeneralSceneGraph, id: string, input: string, value: GeneralSceneValue,
): GeneralSceneGraph {
  writable(graph);
  const source = generalSceneGraphInputSource(graph, id, input);
  const node = findNode(graph, source);
  if (source !== id || input.includes('/') || input in node.inputs || node.anonymous ||
      !(node.kind === 'create' || node.type === 'command:importMesh' &&
        typeFor(graph, node)?.resultInputs?.some(port => port.name === input))) {
    return setGeneralSceneValue(graph, source, input, value);
  }
  if (!(node.kind === 'create' ? expectedPort(graph, node, input)
    : typeFor(graph, node)?.resultInputs?.find(port => port.name === input))) reject(`Unknown property ${input}.`);
  const start = graph.nodes.indexOf(node);
  let anchor = start;
  const folded = scenePresentation(graph).folded.get(id);
  for (const write of folded?.values() ?? []) anchor = Math.max(anchor, graph.nodes.indexOf(write));
  visitReferences(value, input, reference => {
    const upstream = findNode(graph, reference.node);
    anchor = Math.max(anchor, graph.nodes.indexOf(upstream));
  });
  const boundary = graph.nodes.findIndex((candidate, index) => index > start && candidate.target !== id &&
    observesSceneNode(graph, candidate, id));
  if (boundary >= 0 && anchor >= boundary) reject('No safe initialization position before the first observation/effect.');
  identifier(input);
  return patch(graph, { start: graph.nodes[anchor]!.end, end: graph.nodes[anchor]!.end },
    `\n${id}.${input} = ${serialize(value)};\n`);
}
export function setGeneralSceneGraphLink(graph: GeneralSceneGraph, link: GraphLink): GeneralSceneGraph {
  writable(graph);
  return setGeneralSceneGraphValue(graph, link.to, link.input, sceneLinkValue(graph, link));
}
export function removeGeneralSceneGraphLink(
  graph: GeneralSceneGraph, id: string, input: string, replacement?: GeneralSceneValue,
): GeneralSceneGraph {
  writable(graph);
  return removeGeneralSceneLink(graph, generalSceneGraphInputSource(graph, id, input), input, replacement);
}

/** Pure adapter: unique unobserved initialization writes are grouped on their
 * owning constructor/resource result. Repeated writes, observations/effects and
 * unsupported documents keep their explicit instruction nodes.
 * `links` contains data links only. `effectOrder` is the authoritative statement
 * sequence, INCLUDING grouped statements. instructionGroups identifies them.
 * Use the GraphValue/GraphLink editing APIs above, not statement-level setters,
 * for displayed inputs. Nested references use input paths.
 * Handle output names object/deformer/particles are virtual; path and shader
 * output names are real scripting properties.
 * Query result selectors have typed ports; use generalSceneResultOutput() for
 * nested/indexed paths. Their synthetic port names are never emitted as JS members.
 * Records and nonnumeric arrays expose editable literal leaves using input paths.
 * Numeric arrays stay a single vector-like widget; null has no widget. Nested
 * types are display inference, not an additional validation schema. Missing
 * handle/closure inputs are visible empty ports, without adding script values;
 * they are excluded from optionalInputs because they are already displayed.
 */
export function generalSceneGraphView(graph: GeneralSceneGraph): {
  nodes: GraphNode[]; links: GraphLink[]; effectOrder: string[];
  instructionGroups: Readonly<Record<string, readonly string[]>>;
} {
  state(graph);
  const presentation = scenePresentation(graph);
  const links: GraphLink[] = [];
  const nodes = graph.nodes.filter(node => !presentation.hidden.has(node.id)).map((node): GraphNode => {
    const type = typeFor(graph, node);
    const shader = sceneShaderOwner(graph, node);
    const folded = presentation.folded.get(node.id);
    const values = { ...node.inputs };
    for (const [name, write] of folded ?? []) values[name] = write.inputs[name]!;
    const explicitWrites = new Set(graph.nodes.filter(write => write.kind === 'property' && write.target &&
      canonicalId(graph, write.target) === canonicalId(graph, node.id) && (!presentation.hidden.has(write.id) || node.aliasOf))
      .flatMap(write => Object.keys(write.inputs)));
    const inputs: GraphInput[] = [];
    for (const [name, value] of Object.entries(values)) {
      const expected = expectedPort(graph, folded?.get(name) ?? node, name);
      const displayValue = graphValue(value);
      inputs.push({
        name, type: expected?.type ?? 'unknown',
        ...(displayValue !== undefined ? { value: displayValue, widget: widgetFor(displayValue, expected) } : {}),
      });
      if (displayValue === undefined) nestedInputs(value, name, inputs);
      visitReferences(value, name, (reference, path) => {
        const upstream = graph.nodes.find(candidate => candidate.id === reference.node && producer(candidate));
        const upstreamType = upstream && resultTypeFor(graph, upstream);
        const access = selectors(reference);
        const output = upstream && typeFor(graph, upstream)?.resultSchema && access.length ? resultOutputName(access) : reference.output ??
          (upstreamType?.kind === 'shader' && ['node', 'logvalue'].includes(expected?.type ?? '') ? '$node'
            : upstreamType ? implicitOutput(upstreamType)?.name : undefined) ?? '?';
        if (path !== name) inputs.push({ name: path, type: name === 'deformers' ? 'deformer' : 'unknown' });
        links.push({ from: reference.node, output, to: node.id, input: path });
      });
    }
    if ((node.kind === 'create' || node.kind === 'command') && type && !(node.anonymous && type.kind === 'shader')) {
      for (const input of type.definition.inputs) {
        const connectable = ['base', 'tool', 'emitter', 'prototype', 'collider', 'material', 'node', 'shader'].includes(input.name) ||
          (type.kind === 'shader' && !acceptsValue(input.type)) || (type.id === 'Field' && input.name === 'field');
        if (connectable && input.default === undefined && !(input.name in values) && !explicitWrites.has(input.name)) {
          // A virtual empty port is UI state only: never serialize placeholder
          // null/undefined values for required scene references.
          inputs.push({ name: input.name, type: expectedPort(graph, node, input.name)?.type ?? input.type });
        }
      }
    }
    return {
      id: node.id,
      title: node.kind === 'property' ? `${node.target}.${Object.keys(node.inputs)[0]}` : `${node.id} : ${node.type}`,
      subtitle: `${node.line}: ${node.kind}${node.awaited ? ' (await)' : ''}` +
        (folded?.size ? ` · initialization lines ${[...folded.values()].map(write => write.line).join(', ')}` : '') +
        (explicitWrites.size && producer(node) ? ' · ordered property writes shown separately' : ''),
      inputs, outputs: nodeOutputs(graph, node),
      editable: graph.editable && node.kind !== 'opaque' && !shader,
      ...(shader && !shader.anonymous ? { activationLabel: 'Ouvrir le graphe shader' } : {}),
      warning: node.kind === 'opaque' || graph.diagnostics.some(diagnostic => diagnostic.node === node.id ||
        [...(folded?.values() ?? [])].some(write => write.id === diagnostic.node)),
      ...((node.kind === 'create' || node.kind === 'command') && type ? {
        optionalInputs: (node.anonymous && type.kind === 'shader' ? [] :
          [...(node.type === 'command:log' ? commandInputs('log', Object.keys(node.inputs).length + 1) : type.definition.inputs),
            ...(node.binding ? type.resultInputs ?? [] : []),
            ...(node.resultType ? resultTypeFor(graph, node)?.definition.inputs ?? [] : [])])
          .filter(input => !inputs.some(visible => visible.name === input.name) && !explicitWrites.has(input.name))
          .map(input => ({ name: input.name, type: input.type })),
      } : {}),
    };
  });
  const instructionGroups = Object.fromEntries(nodes.map(node => [
    node.id, [node.id, ...[...(presentation.folded.get(node.id)?.values() ?? [])].map(write => write.id)],
  ]));
  return { nodes, links, effectOrder: graph.nodes.map(node => node.id), instructionGroups };
}

interface CompactRenderSlot { readonly id: string; readonly name: string }
interface CompactRenderGroup {
  readonly id: string;
  readonly instructions: readonly string[];
  readonly inputs: ReadonlyMap<string, CompactRenderSlot>;
  readonly outputs: ReadonlyMap<string, CompactRenderSlot>;
}

/** Scene presentation: shader networks and render instructions are grouped without changing source order. */
export function compactGeneralSceneGraphView(graph: GeneralSceneGraph): ReturnType<typeof generalSceneGraphView> & {
  render?: CompactRenderGroup;
} {
  const view = generalSceneGraphView(graph);
  const renderInstructions = graph.nodes.filter(node =>
    node.type === 'command:render' || (node.kind === 'property' && node.target === 'render'));
  const renderId = renderInstructions[0]?.id;
  const renderIds = new Set(renderInstructions.map(node => node.id));
  const renderInputs = new Map<string, CompactRenderSlot>();
  const renderOutputs = new Map<string, CompactRenderSlot>();
  const inputNames = new Map<string, string>();
  const outputNames = new Map<string, string>();
  const renderViewNodes = renderInstructions.flatMap(instruction => {
    const node = view.nodes.find(candidate => candidate.id === instruction.id);
    return node ? [{ instruction, node }] : [];
  });
  const slots = <T extends { name: string }>(
    entries: { instruction: GeneralSceneNode; slot: T }[], mapping: Map<string, CompactRenderSlot>, reverse: Map<string, string>,
  ): T[] => {
    const counts = new Map<string, number>();
    for (const { slot } of entries) counts.set(slot.name, (counts.get(slot.name) ?? 0) + 1);
    const names = new Set<string>();
    return entries.map(({ instruction, slot }) => {
      const base = counts.get(slot.name) === 1 ? slot.name : `${slot.name} · ligne ${instruction.line}`;
      let name = base;
      for (let index = 2; names.has(name); index++) name = `${base} (${index})`;
      names.add(name);
      mapping.set(name, { id: instruction.id, name: slot.name });
      reverse.set(`${instruction.id}\u0000${slot.name}`, name);
      return { ...slot, name };
    });
  };
  const inputs = slots(renderViewNodes.flatMap(({ instruction, node }) =>
    node.inputs.map(slot => ({ instruction, slot }))), renderInputs, inputNames);
  const outputs = slots(renderViewNodes.flatMap(({ instruction, node }) =>
    node.outputs.map(slot => ({ instruction, slot }))), renderOutputs, outputNames);
  for (const link of view.links) {
    if (!renderIds.has(link.from) || !renderIds.has(link.to)) continue;
    const key = `${link.to}\u0000${link.input}`;
    const name = inputNames.get(key);
    const output = outputNames.get(`${link.from}\u0000${link.output}`);
    const slot = inputs.find(input => input.name === name);
    if (!name || !output || !slot) continue;
    const source = renderInputs.get(name)!;
    const label = `${name} ← ${output}`;
    slot.name = label;
    renderInputs.delete(name);
    renderInputs.set(label, source);
    inputNames.set(key, label);
  }
  const owners = new Map(graph.nodes.map(node => [node.id, sceneShaderOwner(graph, node)]));
  const shaderDependencies = new Map<string, Set<string>>();
  const usedByShader = new Set<string>();
  const usedByScene = new Set<string>();
  for (const link of view.links) {
    const from = owners.get(link.from);
    const to = owners.get(link.to);
    if (!from) continue;
    if (to) {
      if (from.id !== to.id) {
        usedByShader.add(from.id);
        const upstream = shaderDependencies.get(to.id) ?? new Set<string>();
        upstream.add(from.id);
        shaderDependencies.set(to.id, upstream);
      }
    } else usedByScene.add(from.id);
  }
  const shaderRoots = new Set(graph.nodes.flatMap(node => {
    const owner = owners.get(node.id);
    if (!owner || owner.id !== node.id) return [];
    const terminal = resultTypeFor(graph, owner)?.definition.outputs.some(output =>
      ['material', 'surfaceshader', 'volumeshader'].includes(output.type.toLowerCase()));
    return usedByScene.has(owner.id) || (terminal && !usedByShader.has(owner.id)) ? [owner.id] : [];
  }));
  const displayed = new Set(view.nodes.filter(node => {
    if (renderIds.has(node.id)) return node.id === renderId;
    const owner = owners.get(node.id);
    return !owner || (node.id === owner.id && shaderRoots.has(owner.id));
  }).map(node => node.id));
  const shaderWarnings = (root: string): boolean => {
    const pending = [root];
    const visited = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      if (graph.diagnostics.some(diagnostic => diagnostic.node && owners.get(diagnostic.node)?.id === id)) return true;
      pending.push(...shaderDependencies.get(id) ?? []);
    }
    return false;
  };
  const nodes = view.nodes.filter(node => displayed.has(node.id)).map(node => {
    if (node.id === renderId) return {
      ...node, title: 'Render', subtitle: `${renderInstructions.length} instruction(s) de rendu`,
      inputs, outputs, optionalInputs: [], removable: renderInstructions.length === 1,
      warning: renderViewNodes.some(entry => entry.node.warning),
    };
    if (!shaderRoots.has(node.id)) return node;
    return {
      ...node, inputs: [], optionalInputs: [], warning: node.warning || shaderWarnings(node.id),
      subtitle: 'Matériau ou sortie shader · lecture seule',
    };
  });
  const links = view.links.flatMap(link => {
    if ((!displayed.has(link.to) && !renderIds.has(link.to)) || owners.get(link.to)) return [];
    const from = renderIds.has(link.from) ? renderId! : owners.get(link.from)?.id ?? link.from;
    const to = renderIds.has(link.to) ? renderId! : link.to;
    const output = renderIds.has(link.from) ? outputNames.get(`${link.from}\u0000${link.output}`) : link.output;
    const input = renderIds.has(link.to) ? inputNames.get(`${link.to}\u0000${link.input}`) : link.input;
    return displayed.has(from) && output !== undefined && input !== undefined ? [{ from, to, output, input }] : [];
  });
  const instructionGroups = Object.fromEntries(nodes.map(node => [
    node.id, node.id === renderId ? renderInstructions.map(instruction => instruction.id) : shaderRoots.has(node.id)
      ? graph.nodes.filter(candidate => owners.get(candidate.id)?.id === node.id).map(candidate => candidate.id)
      : view.instructionGroups[node.id] ?? [node.id],
  ]));
  return {
    nodes, links, effectOrder: view.effectOrder, instructionGroups,
    ...(renderId ? { render: { id: renderId, instructions: [...renderIds], inputs: renderInputs, outputs: renderOutputs } } : {}),
  };
}
