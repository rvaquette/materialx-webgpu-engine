// MaterialX graph resolution and provenance. Walks a loaded Core document and
// produces a renderer-independent, TypeScript-owned resolved graph: per-node
// NodeDef/implementation selection, typed inputs (value / connection / interface
// / geomprop), declared colorspaces and units, and source provenance for
// diagnostics (plan sections 7.1, 7.2). No shader is generated here.
//
// Reads values into plain data; Embind object lifetime stays with the owner of
// the document (which releases the whole tree on delete). The exact Core binding
// method names are confirmed by a runtime smoke test, mirroring the WASM
// qualification in docs/dependencies.md.

import { defaultDiagnosticSink, type DiagnosticSink } from '../core/diagnostics.ts';
import type { MxDocument, MxElement } from './wasm.ts';

/** Engine-only time input, not an authored MaterialX NodeDef input. */
export const MATERIALX_CLOCK_INPUT = 'mx_frame';

/** Embind vector surface (`size`/`get`). */
export interface MxVector<T> {
  size(): number;
  get(index: number): T;
}

export interface MxInput extends MxElement {
  getAttribute?(name: string): string;
  getDefaultGeomPropString?(): string;
  createStringResolver?(): { getFilenameSubstitutions(): Record<string, string>; delete(): void };
  getParent?(): MxTokenScope | null;
  getType(): string;
  getValueString(): string;
  hasValue?(): boolean;
  getInterfaceName?(): string;
  getConnectedNode?(): MxNode | null;
  getInterfaceInput?(): MxInput | null;
  getOutputString?(): string;
  getNodeGraphString?(): string;
  getConnectedOutput?(): MxInput | null;
  getColorSpace?(): string;
  getUnit?(): string;
  getUnitType?(): string;
  getActiveSourceUri?(): string;
}

interface MxToken extends MxElement {
  getActiveSourceUri?(): string;
}

interface MxTokenScope extends MxElement {
  getParent?(): MxTokenScope | null;
  getActiveTokens?(): MxVector<MxToken> | MxToken[];
  getNodeDef?(): MxNodeDef | null;
}

export interface MxOutput extends MxElement {
  getType(): string;
  getConnectedNode?(): MxNode | null;
  getOutputString?(): string;
}

export interface MxNode extends MxElement {
  getType(): string;
  getCategory(): string;
  getInputs(): MxVector<MxInput> | MxInput[];
  getNodeDef?(target?: string): MxNodeDef | null;
  getActiveSourceUri?(): string;
}

export interface MxInterfaceElement extends MxElement {
  getCategory?(): string;
  getTarget?(): string;
  getFunction?(): string;
  getFile?(): string;
  getOutput?(name: string): MxOutput | null;
  getOutputs?(): MxVector<MxOutput> | MxOutput[];
}

export interface MxNodeDef extends MxElement {
  getNodeString(): string;
  getType(): string;
  getNodeGroup?(): string;
  getVersionString?(): string;
  getImplementation?(target?: string): MxInterfaceElement | null;
  getActiveSourceUri?(): string;
  getActiveInputs?(): MxVector<MxInput> | MxInput[];
  getInputs?(): MxVector<MxInput> | MxInput[];
  getActiveOutputs?(): MxVector<MxOutput> | MxOutput[];
  getOutputs?(): MxVector<MxOutput> | MxOutput[];
  getActiveTokens?(): MxVector<MxToken> | MxToken[];
}

export interface Provenance {
  namePath: string;
  sourceUri?: string;
}

export type ResolvedValueSource =
  | { kind: 'value'; value: string; type: string }
  | { kind: 'connection'; nodeId: string; output?: string }
  | { kind: 'interface'; name: string }
  | { kind: 'default'; type: string };

export interface ResolvedInputPreset {
  name: string;
  value: readonly number[];
}

export interface ResolvedInput {
  name: string;
  type: string;
  source: ResolvedValueSource;
  uiName?: string;
  uiFolder?: string;
  /** Preserve interface bindings even when their source resolves to a literal. */
  interfaceName?: string;
  /** MaterialX token values in scope for an authored filename. */
  filenameTokens?: Readonly<Record<string, string>>;
  /** Source identity of each filename token, for preserving shared interfaces. */
  filenameTokenScopes?: Readonly<Record<string, string>>;
  /** Engine editor opt-in; when authored, only true inputs are shown for this graph. */
  editable?: boolean;
  /** Runtime uniform field assigned to an editable upstream input. */
  parameter?: string;
  /** Source and parameter temporarily replaced by a graph-editor connection. */
  editorOriginalSource?: ResolvedValueSource;
  editorOriginalParameter?: string;
  /** Unauthored nodedef default materialized only to back a runtime parameter. */
  defaulted?: boolean;
  min?: readonly number[];
  max?: readonly number[];
  /** Named editor values from `engine:presets`. */
  presets?: readonly ResolvedInputPreset[];
  /** Declared colorspace carried from the input; never inferred. */
  colorSpace?: string;
  unit?: string;
  unitType?: string;
  provenance: Provenance;
}

export type ResolvedImplementation =
  | { kind: 'nodegraph'; name: string }
  | { kind: 'sourcecode'; target?: string; function?: string }
  | { kind: 'unresolved' };

export interface ResolvedNodeDefRef {
  name: string;
  nodeString: string;
  type: string;
  nodeGroup?: string;
  version?: string;
  implementation: ResolvedImplementation;
  inputs?: readonly {
    name: string; type: string; value?: string; geomprop?: string; uiName?: string; uiFolder?: string; uiMin?: number; uiMax?: number;
    uiMinComponents?: readonly number[]; uiMaxComponents?: readonly number[];
  }[];
  outputs?: readonly { name: string; type: string }[];
}

export type LamaLayerMode = 'fresnel_blend' | 'smooth_coating' | 'rough_coating' | 'auto';

export interface ResolvedNode {
  id: string;
  category: string;
  type: string;
  lamaLayer?: { mode: LamaLayerMode; topThickness: number };
  nodeDef?: ResolvedNodeDefRef;
  inputs: ResolvedInput[];
  provenance: Provenance;
}

export interface ResolvedTerminal {
  name: string;
  type: string;
  nodeId?: string;
  output?: string;
  provenance: Provenance;
}

export interface ResolvedGraph {
  terminals: ResolvedTerminal[];
  nodes: Map<string, ResolvedNode>;
  /** Optional front/back/presence wrapper carried by a LamaSurface material. */
  lamaSurface?: { presence?: ResolvedInput; backNodeId?: string };
}

export interface GraphRoot {
  /** Terminal name, e.g. 'surfaceshader' / 'displacementshader' / 'volumeshader'. */
  name: string;
  type: string;
  /** Shader node connected to the terminal, or null when unconnected. */
  node: MxNode | null;
  /** Named output on a multioutput node. */
  output?: string;
  /** Material-level LamaSurface inputs that are not shader-node terminals. */
  lamaSurface?: { presence?: ResolvedInput; presenceNode?: MxNode | null; backNode?: MxNode | null };
  provenance?: Provenance;
}

export interface ResolveGraphOptions {
  roots: readonly GraphRoot[];
  /** Shader target used for NodeDef/implementation selection policy. */
  target?: string;
  onDiagnostic?: DiagnosticSink;
  /** True when the renderer lowers this node category directly to WGSL, so a
   *  missing MaterialX implementation element is expected and not warned on. */
  isCovered?: (category: string) => boolean;
  /** Expand unsupported surface nodes through their MaterialX nodegraph implementation. */
  expandSurface?: (node: ResolvedNode) => boolean;
  /** Expand unsupported value nodes through nodegraph implementations. */
  expandValue?: (node: ResolvedNode) => boolean;
}

function toArray<T>(v: MxVector<T> | T[]): T[] {
  if (Array.isArray(v)) return v;
  const out: T[] = [];
  for (let i = 0; i < v.size(); i++) out.push(v.get(i));
  return out;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' ? value : undefined;
}

function parseUiLimit(value: string | undefined, type: string, attribute: string, namePath: string): number[] | undefined {
  const raw = nonEmpty(value);
  if (raw === undefined) return undefined;
  const size = type === 'color3' ? 3 : type.startsWith('vector') ? Number(type.at(-1)) : 1;
  const values = raw.split(/[\s,]+/).filter(Boolean).map(Number);
  if (values.length !== size || !values.every(Number.isFinite)) {
    throw new Error(`Invalid ${attribute} at ${namePath}: expected ${size} finite value(s).`);
  }
  return values;
}

/** `engine:presets="apple=0.8,0.8,0.5; skin 1=0.4,0.2,0.1"`: named UI values for an input. */
function parsePresets(value: string | undefined, type: string, namePath: string): ResolvedInputPreset[] | undefined {
  const raw = nonEmpty(value);
  if (raw === undefined) return undefined;
  const presets = raw.split(';').map(entry => entry.trim()).filter(Boolean).map(entry => {
    const separator = entry.indexOf('=');
    const name = separator > 0 ? entry.slice(0, separator).trim() : '';
    if (!name) throw new Error(`Invalid engine:presets at ${namePath}: expected name=value entries.`);
    return { name, value: parseUiLimit(entry.slice(separator + 1), type, `engine:presets '${name}'`, namePath)! };
  });
  if (new Set(presets.map(preset => preset.name)).size !== presets.length) {
    throw new Error(`Invalid engine:presets at ${namePath}: duplicate preset name.`);
  }
  return presets;
}

function provenanceOf(el: { getNamePath(): string; getActiveSourceUri?(): string }): Provenance {
  const sourceUri = nonEmpty(el.getActiveSourceUri?.());
  return sourceUri !== undefined ? { namePath: el.getNamePath(), sourceUri } : { namePath: el.getNamePath() };
}

function classifyImplementation(el: MxInterfaceElement): ResolvedImplementation {
  if (el.getCategory?.() === 'nodegraph') {
    return { kind: 'nodegraph', name: el.getName() };
  }
  const target = nonEmpty(el.getTarget?.());
  const fn = nonEmpty(el.getFunction?.());
  return {
    kind: 'sourcecode',
    ...(target !== undefined ? { target } : {}),
    ...(fn !== undefined ? { function: fn } : {}),
  };
}

function activeColorSpace(element: MxElement): string | undefined {
  let current: MxElement | null = element;
  while (current) {
    const colorSpace = nonEmpty(current.getColorSpace?.());
    if (colorSpace) return colorSpace;
    current = current.getParent?.() ?? null;
  }
  return undefined;
}

export function connectedNodeOutputName(input: {
  getAttribute?(name: string): string;
  getNodeGraphString?(): string;
  getOutputString?(): string;
  getConnectedOutput?(): { getOutputString?(): string } | null;
}): string | undefined {
  const graph = nonEmpty(input.getNodeGraphString?.());
  const connectedOutput = input.getConnectedOutput?.();
  const viaOutput = graph !== undefined || (connectedOutput != null && !nonEmpty(input.getAttribute?.('nodename')));
  return nonEmpty(viaOutput ? connectedOutput?.getOutputString?.() : input.getOutputString?.());
}

function resolveInput(input: MxInput): { resolved: ResolvedInput; connected: MxNode | null } {
  const name = input.getName();
  const type = input.getType();
  const provenance = provenanceOf(input);
  const colorSpace = activeColorSpace(input);
  const uiName = nonEmpty(input.getAttribute?.('uiname')?.trim());
  const uiFolder = nonEmpty(input.getAttribute?.('uifolder')?.trim());
  const unit = nonEmpty(input.getUnit?.());
  const unitType = nonEmpty(input.getUnitType?.());
  const editable = nonEmpty(input.getAttribute?.('engine:editable')) ?? nonEmpty(input.getAttribute?.('engine_editable'));
  if (editable !== undefined && editable !== 'true' && editable !== 'false') {
    throw new Error(`Invalid engine:editable at ${provenance.namePath}: expected true or false.`);
  }
  const min = parseUiLimit(input.getAttribute?.('uimin'), type, 'uimin', provenance.namePath);
  const max = parseUiLimit(input.getAttribute?.('uimax'), type, 'uimax', provenance.namePath);
  if (min && max && min.some((value, index) => value > max[index]!)) {
    throw new Error(`Invalid UI range at ${provenance.namePath}: uimin must not exceed uimax.`);
  }
  const presets = parsePresets(input.getAttribute?.('engine:presets'), type, provenance.namePath);

  let source: ResolvedValueSource;
  let connected: MxNode | null = null;

  const interfaceName = nonEmpty(input.getInterfaceName?.());
  const connectedNode = input.getConnectedNode?.() ?? null;
  const valueString = input.getValueString();
  const hasValue = input.hasValue ? input.hasValue() : valueString !== '';

  if (interfaceName !== undefined) {
    // Resolve the nodegraph interface binding to the concrete value/connection
    // it forwards (Core exposes Input::getInterfaceInput) so inner nodes never
    // carry an unresolved 'interface' source into IR lowering. Fall back to the
    // interface marker when the binding can't be read (e.g. mocked inputs).
    const iface = input.getInterfaceInput?.() ?? null;
    const ifaceConnected = iface?.getConnectedNode?.() ?? null;
    if (iface && ifaceConnected) {
      connected = ifaceConnected;
      const output = connectedNodeOutputName(iface);
      source = output !== undefined
        ? { kind: 'connection', nodeId: ifaceConnected.getNamePath(), output }
        : { kind: 'connection', nodeId: ifaceConnected.getNamePath() };
    } else if (iface) {
      const ifaceValue = iface.getValueString();
      const ifaceHasValue = iface.hasValue ? iface.hasValue() : ifaceValue !== '';
      source = ifaceHasValue
        ? { kind: 'value', value: ifaceValue, type }
        : { kind: 'interface', name: interfaceName };
    } else {
      source = { kind: 'interface', name: interfaceName };
    }
  } else if (connectedNode) {
    connected = connectedNode;
    const output = connectedNodeOutputName(input);
    source = output !== undefined
      ? { kind: 'connection', nodeId: connectedNode.getNamePath(), output }
      : { kind: 'connection', nodeId: connectedNode.getNamePath() };
  } else if (hasValue) {
    source = { kind: 'value', value: valueString, type };
  } else {
    source = { kind: 'default', type };
  }

  let filenameTokens: Record<string, string> | undefined;
  let filenameTokenScopes: Record<string, string> | undefined;
  if (type === 'filename' && source.kind === 'value' && /(?:\[|%5b)/i.test(source.value)) {
    const resolver = input.createStringResolver?.();
    if (resolver) {
      try {
        const substitutions = resolver.getFilenameSubstitutions();
        const value = source.value.replace(/%5b/gi, '[').replace(/%5d/gi, ']');
        for (const match of value.matchAll(/\[([A-Za-z_][A-Za-z0-9_]*)\]/g)) {
          const replacement = substitutions[match[0]];
          if (replacement !== undefined) (filenameTokens ??= Object.create(null))[match[1]!] = replacement;
        }
      } finally {
        resolver.delete();
      }
    }
    if (filenameTokens) {
      const recordTokens = (tokens: MxVector<MxToken> | MxToken[] | undefined) => {
        if (!tokens) return;
        for (const token of toArray(tokens)) {
          const tokenName = token.getName();
          if (Object.hasOwn(filenameTokens!, tokenName) && !Object.hasOwn(filenameTokenScopes ?? {}, tokenName)) {
            (filenameTokenScopes ??= Object.create(null))[tokenName] =
              `${token.getActiveSourceUri?.() ?? ''}\0${token.getNamePath()}`;
          }
          token.delete();
        }
      };
      let scope = input.getParent?.() ?? null;
      while (scope) {
        const parent: MxTokenScope | null = scope.getParent?.() ?? null;
        recordTokens(scope.getActiveTokens?.());
        if (scope.getCategory?.() === 'nodegraph') {
          const definition = scope.getNodeDef?.();
          if (definition) {
            recordTokens(definition.getActiveTokens?.());
            definition.delete();
          }
        }
        scope.delete();
        scope = parent;
      }
    }
  }

  return {
    resolved: {
      name,
      type,
      source,
      ...(uiName !== undefined ? { uiName } : {}),
      ...(uiFolder !== undefined ? { uiFolder } : {}),
      ...(interfaceName !== undefined ? { interfaceName } : {}),
      ...(filenameTokens !== undefined ? { filenameTokens } : {}),
      ...(filenameTokenScopes !== undefined ? { filenameTokenScopes } : {}),
      ...(editable !== undefined ? { editable: editable === 'true' } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(presets !== undefined ? { presets } : {}),
      ...(colorSpace !== undefined ? { colorSpace } : {}),
      ...(unit !== undefined ? { unit } : {}),
      ...(unitType !== undefined ? { unitType } : {}),
      provenance,
    },
    connected,
  };
}

function resolveNodeDefReference(
  nodeDef: MxNodeDef, target: string | undefined, diag: DiagnosticSink, isCovered?: (category: string) => boolean,
): ResolvedNodeDefRef {
  // The Core Embind binding types target as std::string; passing undefined trips
  // "Cannot pass non-string to std::string". MaterialX treats "" as "any target".
  const targetArg = target ?? '';
  const impl = nodeDef.getImplementation?.(targetArg) ?? null;
  const implementation: ResolvedImplementation = impl
    ? classifyImplementation(impl)
    : { kind: 'unresolved' };
  // Builtin math/procedural leaves carry no MaterialX implementation element;
  // they are lowered directly to WGSL, so only warn when the renderer does not
  // cover the category.
  if (!impl && !(isCovered?.(nodeDef.getNodeString()) ?? false)) {
    diag({
      level: 'warning',
      message: `NodeDef '${nodeDef.getName()}' has no implementation for target '${target ?? '<any>'}'; explicit WGSL lowering required.`,
      detail: { nodeDef: nodeDef.getName() },
    });
  }

  const outputs = toArray(nodeDef.getActiveOutputs?.() ?? nodeDef.getOutputs?.() ?? [])
    .map(output => ({ name: output.getName(), type: output.getType() }));
  const nodeGroup = nonEmpty(nodeDef.getNodeGroup?.());
  const version = nonEmpty(nodeDef.getVersionString?.());
  const inputs = toArray(nodeDef.getActiveInputs?.() ?? nodeDef.getInputs?.() ?? []).map((input) => {
    const value = nonEmpty(input.getValueString());
    const geomprop = nonEmpty(input.getDefaultGeomPropString?.());
    const uiName = nonEmpty(input.getAttribute?.('uiname')?.trim());
    const uiFolder = nonEmpty(input.getAttribute?.('uifolder')?.trim());
    const type = input.getType();
    const uiMinValues = type === 'float' || type === 'color3'
      ? parseUiLimit(input.getAttribute?.('uimin'), type, 'uimin', input.getNamePath()) : undefined;
    const uiMaxValues = type === 'float' || type === 'color3'
      ? parseUiLimit(input.getAttribute?.('uimax'), type, 'uimax', input.getNamePath()) : undefined;
    if (uiMinValues && uiMaxValues && uiMinValues.some((value, index) => value > uiMaxValues[index]!)) {
      throw new Error(`Invalid UI range at ${input.getNamePath()}: uimin must not exceed uimax.`);
    }
    return {
      name: input.getName(),
      type,
      ...(value !== undefined ? { value } : {}),
      ...(geomprop !== undefined ? { geomprop } : {}),
      ...(uiName !== undefined ? { uiName } : {}),
      ...(uiFolder !== undefined ? { uiFolder } : {}),
      ...(type === 'float' && uiMinValues ? { uiMin: uiMinValues[0] } : {}),
      ...(type === 'float' && uiMaxValues ? { uiMax: uiMaxValues[0] } : {}),
      ...(type === 'color3' && uiMinValues ? { uiMinComponents: uiMinValues } : {}),
      ...(type === 'color3' && uiMaxValues ? { uiMaxComponents: uiMaxValues } : {}),
    };
  });
  return {
    name: nodeDef.getName(),
    nodeString: nodeDef.getNodeString(),
    type: nodeDef.getType(),
    ...(nodeGroup !== undefined ? { nodeGroup } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(inputs.length > 0 ? { inputs } : {}),
    ...(outputs.length > 0 ? { outputs } : {}),
    implementation,
  };
}

function resolveNodeDef(
  node: MxNode, target: string | undefined, diag: DiagnosticSink, isCovered?: (category: string) => boolean,
): ResolvedNodeDefRef | undefined {
  const nodeDef = node.getNodeDef?.(target ?? '') ?? null;
  if (!nodeDef) {
    diag({
      level: 'warning',
      message: `Unresolved NodeDef for node '${node.getCategory()}' (${node.getNamePath()}).`,
      detail: { node: node.getNamePath() },
    });
    return undefined;
  }
  return resolveNodeDefReference(nodeDef, target, diag, isCovered);
}

/** Snapshot all NodeDefs in a loaded MaterialX document for graph editing. */
export function resolveNodeDefCatalog(document: MxDocument, target?: string): ResolvedNodeDefRef[] {
  const definitions = document.getNodeDefs?.();
  if (!definitions) throw new Error('MaterialX Core does not expose the loaded NodeDef catalog.');
  return toArray(definitions).map(definition => resolveNodeDefReference(definition, target, () => {}, () => true));
}

/** Resolve the subgraphs reachable from each terminal into a plain graph. */
export function resolveGraph(options: ResolveGraphOptions): ResolvedGraph {
  return resolveGraphInternal(options, []);
}

function resolveGraphInternal(options: ResolveGraphOptions, implementations: readonly string[]): ResolvedGraph {
  const diag = options.onDiagnostic ?? defaultDiagnosticSink;
  const nodes = new Map<string, ResolvedNode>();
  const sourceNodes = new Map<string, MxNode>();
  const terminals: ResolvedTerminal[] = [];
  const stack: MxNode[] = [];
  let lamaSurface: ResolvedGraph['lamaSurface'];

  for (const root of options.roots) {
    const terminal: ResolvedTerminal = {
      name: root.name,
      type: root.type,
      ...(root.node ? { nodeId: root.node.getNamePath() } : {}),
      ...(root.output ? { output: root.output } : {}),
      provenance: root.provenance ?? (root.node ? provenanceOf(root.node) : { namePath: root.name }),
    };
    terminals.push(terminal);
    if (root.node) stack.push(root.node);
    if (root.lamaSurface) {
      lamaSurface = {
        ...(root.lamaSurface.presence ? { presence: root.lamaSurface.presence } : {}),
        ...(root.lamaSurface.backNode ? { backNodeId: root.lamaSurface.backNode.getNamePath() } : {}),
      };
      if (root.lamaSurface.backNode) stack.push(root.lamaSurface.backNode);
      if (root.lamaSurface.presenceNode) stack.push(root.lamaSurface.presenceNode);
    }
  }

  while (stack.length > 0) {
    const node = stack.pop() as MxNode;
    const id = node.getNamePath();
    if (nodes.has(id)) continue; // dedupe + cycle guard
    sourceNodes.set(id, node);

    const resolvedInputs: ResolvedInput[] = [];
    for (const input of toArray(node.getInputs())) {
      const { resolved, connected } = resolveInput(input);
      resolvedInputs.push(resolved);
      if (connected) stack.push(connected);
    }

    const nodeDef = resolveNodeDef(node, options.target, diag, options.isCovered);
    let lamaLayer: ResolvedNode['lamaLayer'];
    if (node.getCategory() === 'LamaLayer' || nodeDef?.nodeString === 'LamaLayer') {
      const authoredMode = nonEmpty(node.getAttribute?.('engine:layerMode'));
      const mode = authoredMode ?? 'fresnel_blend';
      if (mode !== 'fresnel_blend' && mode !== 'smooth_coating' && mode !== 'rough_coating' && mode !== 'auto') {
        throw new Error(`Invalid engine:layerMode at ${provenanceOf(node).namePath}: expected fresnel_blend, smooth_coating, rough_coating or auto.`);
      }
      const rawThickness = nonEmpty(node.getAttribute?.('engine:topThickness'));
      const topThickness = rawThickness === undefined ? 0 : Number(rawThickness);
      if (!Number.isFinite(topThickness) || topThickness < 0) {
        throw new Error(`Invalid engine:topThickness at ${provenanceOf(node).namePath}: expected a finite non-negative value.`);
      }
      lamaLayer = { mode, topThickness };
    }
    nodes.set(id, {
      id,
      category: node.getCategory(),
      type: node.getType(),
      ...(lamaLayer ? { lamaLayer } : {}),
      ...(nodeDef ? { nodeDef } : {}),
      inputs: resolvedInputs,
      provenance: provenanceOf(node),
    });
  }

  const graph: ResolvedGraph = { terminals, nodes, ...(lamaSurface ? { lamaSurface } : {}) };
  if (!options.expandSurface && !options.expandValue) return graph;

  for (const [id, instance] of [...nodes]) {
    const surface = instance.type === 'surfaceshader';
    if (!(surface ? options.expandSurface?.(instance) : options.expandValue?.(instance))) continue;
    const definition = sourceNodes.get(id)?.getNodeDef?.(options.target ?? '');
    const implementation = definition?.getImplementation?.(options.target ?? '');
    if (!implementation || implementation.getCategory?.() !== 'nodegraph') continue;
    const implementationPath = implementation.getNamePath();
    if (implementations.includes(implementationPath)) {
      throw new Error(`Cyclic MaterialX nodegraph implementation: ${implementationPath}`);
    }
    const outputs = toArray(implementation.getOutputs?.() ?? []);
    const multioutput = instance.type === 'multioutput';
    const matchingOutputs = outputs.filter(candidate => candidate.getType() === instance.type);
    if (surface && matchingOutputs.length > 1) throw new Error(`MaterialX nodegraph ${implementationPath} has multiple surface outputs.`);
    if (!surface && !multioutput && outputs.length > 1) continue;
    const selectOutput = (name: string | undefined, type: string): MxOutput => {
      const candidates = outputs.filter(output => name ? output.getName() === name : output.getType() === type);
      if (candidates.length !== 1) {
        throw new Error(`MaterialX nodegraph ${implementationPath} has no unique output ${name ? `'${name}'` : `of type '${type}'`}.`);
      }
      const output = candidates[0]!;
      if (output.getType() !== type) {
        throw new Error(`MaterialX nodegraph ${implementationPath} output '${output.getName()}' has type '${output.getType()}', expected '${type}'.`);
      }
      return output;
    };
    const selectedOutputs = multioutput ? [...new Set([
      ...terminals.filter(terminal => terminal.nodeId === id).map(terminal => selectOutput(terminal.output, terminal.type)),
      ...(lamaSurface?.backNodeId === id ? [selectOutput(undefined, instance.type)] : []),
      ...(lamaSurface?.presence?.source.kind === 'connection' && lamaSurface.presence.source.nodeId === id
        ? [selectOutput(lamaSurface.presence.source.output, lamaSurface.presence.type)] : []),
      ...[...nodes.values()].flatMap(node => node.inputs.flatMap(input =>
        input.source.kind === 'connection' && input.source.nodeId === id
          ? [selectOutput(input.source.output, input.type)] : [])),
    ])] : [matchingOutputs[0] ?? (outputs.length === 0 ? implementation.getOutput?.('out') : undefined)];
    if (!selectedOutputs.length || selectedOutputs.some(output => !output?.getConnectedNode?.())) {
      throw new Error(`MaterialX nodegraph ${implementationPath} has no connected output.`);
    }

    const inner = resolveGraphInternal({
      ...options,
      roots: selectedOutputs.map(output => {
        const outputName = nonEmpty(output!.getOutputString?.());
        return {
          name: output!.getName(),
          type: output!.getType(),
          node: output!.getConnectedNode!()!,
          ...(outputName ? { output: outputName } : {}),
        };
      }),
    }, [...implementations, implementationPath]);
    const prefix = `${id}/`;
    const innerIds = new Set(inner.nodes.keys());
    const remap = (nodeId: string): string => innerIds.has(nodeId) ? `${prefix}${nodeId}` : nodeId;
    // MaterialX shader generation uses the type default for an unvalued graph interface.
    const typeDefaults: Readonly<Record<string, string>> = {
      float: '0', integer: '0', boolean: 'false',
      vector2: '0, 0', vector3: '0, 0, 0', vector4: '0, 0, 0, 0',
      color3: '0, 0, 0', color4: '0, 0, 0, 0',
      matrix33: '1, 0, 0, 0, 1, 0, 0, 0, 1',
      matrix44: '1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1',
    };
    const defaultGeomprops = new Map<string, string>();
    const defaultGeomprop = (name: string, type: string, property: string, provenance: Provenance): string => {
      const existing = defaultGeomprops.get(name);
      if (existing) return existing;
      let nodeId = `${prefix}__defaultgeomprop_${name}`;
      while (nodes.has(nodeId) || [...innerIds].some(innerId => remap(innerId) === nodeId)) nodeId += '_';
      nodes.set(nodeId, {
        id: nodeId, category: 'geompropvalue', type, provenance,
        inputs: [{ name: 'geomprop', type: 'string', source: { kind: 'value', type: 'string', value: property }, provenance }],
      });
      defaultGeomprops.set(name, nodeId);
      return nodeId;
    };
    for (const innerNode of inner.nodes.values()) {
      const inputs = innerNode.inputs.map(input => {
        if (input.interfaceName) {
          const binding = instance.inputs.find(candidate => candidate.name === input.interfaceName);
          const fallback = instance.nodeDef?.inputs?.find(candidate => candidate.name === input.interfaceName);
          const typeDefault = fallback ? typeDefaults[fallback.type] : undefined;
          const source = binding && binding.source.kind !== 'default' ? binding.source
            : fallback?.value !== undefined ? { kind: 'value' as const, type: fallback.type, value: fallback.value }
              : fallback?.geomprop !== undefined ? {
                kind: 'connection' as const,
                nodeId: defaultGeomprop(input.interfaceName, fallback.type, fallback.geomprop, input.provenance),
              }
              : input.source.kind === 'value' ? input.source
                : input.source.kind === 'connection' ? { ...input.source, nodeId: remap(input.source.nodeId) }
                  : fallback && typeDefault !== undefined
                    ? { kind: 'value' as const, type: fallback.type, value: typeDefault }
                    : undefined;
          if (!source) throw new Error(`MaterialX interface ${input.interfaceName} has no value on ${id}.`);
          const { interfaceName: _interfaceName, ...resolved } = input;
          const uiName = binding?.uiName ?? fallback?.uiName ?? input.uiName;
          const uiFolder = binding?.uiFolder ?? fallback?.uiFolder ?? input.uiFolder;
          return {
            ...resolved,
            ...(uiName !== undefined ? { uiName } : {}),
            ...(uiFolder !== undefined ? { uiFolder } : {}),
            ...(binding?.interfaceName ? { interfaceName: binding.interfaceName } : {}),
            ...(binding?.colorSpace ? { colorSpace: binding.colorSpace } : {}),
            ...(binding?.unit ? { unit: binding.unit } : {}),
            ...(binding?.unitType ? { unitType: binding.unitType } : {}),
            ...(binding?.filenameTokens ? { filenameTokens: binding.filenameTokens } : {}),
            ...(binding?.filenameTokenScopes ? { filenameTokenScopes: binding.filenameTokenScopes } : {}),
            ...(binding?.editable !== undefined ? { editable: binding.editable } : {}),
            ...(binding ? { provenance: binding.provenance } : {}),
            source,
          };
        }
        return input.source.kind === 'connection'
          ? { ...input, source: { ...input.source, nodeId: remap(input.source.nodeId) } }
          : input;
      });
      const newId = remap(innerNode.id);
      if (nodes.has(newId)) throw new Error(`MaterialX nodegraph instance has a conflicting node path: ${newId}`);
      nodes.set(newId, { ...innerNode, id: newId, inputs });
    }
    const replacementFor = (name: string | undefined, type: string): { nodeId: string; output?: string } => {
      const candidates = selectedOutputs.filter(output =>
        output && (name ? output.getName() === name : output.getType() === type));
      if (candidates.length !== 1) {
        throw new Error(`MaterialX nodegraph ${implementationPath} has no unique output ${name ? `'${name}'` : `of type '${type}'`}.`);
      }
      const output = candidates[0]!;
      if (output.getType() !== type) {
        throw new Error(`MaterialX nodegraph ${implementationPath} output '${output.getName()}' has type '${output.getType()}', expected '${type}'.`);
      }
      const innerTerminal = inner.terminals.find(terminal => terminal.name === output.getName());
      if (!innerTerminal?.nodeId) throw new Error(`MaterialX nodegraph ${implementationPath} output '${output.getName()}' is not connected.`);
      return { nodeId: remap(innerTerminal.nodeId), ...(innerTerminal.output ? { output: innerTerminal.output } : {}) };
    };
    for (const terminal of terminals) if (terminal.nodeId === id) {
      const replacement = replacementFor(terminal.output, terminal.type);
      terminal.nodeId = replacement.nodeId;
      if (replacement.output) terminal.output = replacement.output;
      else delete terminal.output;
    }
    if (lamaSurface?.backNodeId === id) lamaSurface.backNodeId = replacementFor(undefined, instance.type).nodeId;
    if (lamaSurface?.presence?.source.kind === 'connection' && lamaSurface.presence.source.nodeId === id) {
      lamaSurface.presence.source = { kind: 'connection', ...replacementFor(lamaSurface.presence.source.output, lamaSurface.presence.type) };
    }
    for (const node of nodes.values()) {
      for (const input of node.inputs) {
        if (input.source.kind === 'connection' && input.source.nodeId === id) {
          input.source = { kind: 'connection', ...replacementFor(input.source.output, input.type) };
        }
      }
    }
    nodes.delete(id);
  }
  return graph;
}
