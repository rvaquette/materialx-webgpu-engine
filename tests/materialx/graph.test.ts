import { describe, it, expect, vi } from 'vitest';
import {
  connectedNodeOutputName,
  resolveGraph,
  resolveNodeDefCatalog,
  type MxNode,
  type MxInput,
  type MxNodeDef,
  type MxOutput,
  type MxInterfaceElement,
} from '../../src/materialx/graph.ts';
import type { MxDocument } from '../../src/materialx/wasm.ts';

interface FakeInputSpec {
  name: string;
  type: string;
  value?: string;
  interfaceName?: string;
  connected?: FakeNode;
  output?: string;
  colorSpace?: string;
  unit?: string;
  unitType?: string;
  editable?: string;
  legacyEditable?: string;
  uiName?: string;
  uiFolder?: string;
  uiMin?: string;
  uiMax?: string;
}

function fakeInput(spec: FakeInputSpec): MxInput {
  return {
    getName: () => spec.name,
    getNamePath: () => `/mat/${spec.name}`,
    getType: () => spec.type,
    getValueString: () => spec.value ?? '',
    hasValue: () => spec.value !== undefined,
    getInterfaceName: () => spec.interfaceName ?? '',
    getConnectedNode: () => (spec.connected ? (spec.connected as unknown as MxNode) : null),
    getOutputString: () => spec.output ?? '',
    getColorSpace: () => spec.colorSpace ?? '',
    getUnit: () => spec.unit ?? '',
    getUnitType: () => spec.unitType ?? '',
    getAttribute: name => name === 'engine:editable' ? spec.editable ?? ''
      : name === 'engine_editable' ? spec.legacyEditable ?? ''
      : name === 'uiname' ? spec.uiName ?? ''
      : name === 'uifolder' ? spec.uiFolder ?? ''
      : name === 'uimin' ? spec.uiMin ?? '' : name === 'uimax' ? spec.uiMax ?? '' : '',
    validate: () => true,
    delete: () => {},
  };
}

interface FakeNode {
  getName(): string;
  getNamePath(): string;
  getType(): string;
  getCategory(): string;
  getInputs(): MxInput[];
  getNodeDef(target?: string): MxNodeDef | null;
  getActiveSourceUri(): string;
  getAttribute(name: string): string;
  validate(): boolean;
  delete(): void;
}

function fakeImpl(category: 'nodegraph' | 'implementation', opts: { name: string; target?: string; fn?: string }): MxInterfaceElement {
  return {
    getName: () => opts.name,
    getNamePath: () => `/impl/${opts.name}`,
    getCategory: () => category,
    getTarget: () => opts.target ?? '',
    getFunction: () => opts.fn ?? '',
    getFile: () => '',
    validate: () => true,
    delete: () => {},
  };
}

function fakeNodeDef(opts: { name: string; nodeString: string; type: string; impl?: MxInterfaceElement | null }): MxNodeDef {
  return {
    getName: () => opts.name,
    getNamePath: () => `/nd/${opts.name}`,
    getNodeString: () => opts.nodeString,
    getType: () => opts.type,
    getNodeGroup: () => '',
    getVersionString: () => '',
    getImplementation: () => opts.impl ?? null,
    getActiveInputs: () => [],
    getActiveOutputs: () => [],
    getActiveSourceUri: () => 'stdlib.mtlx',
    validate: () => true,
    delete: () => {},
  };
}

function fakeNode(opts: {
  name: string;
  category: string;
  type: string;
  inputs?: MxInput[];
  nodeDef?: MxNodeDef | null;
  sourceUri?: string;
  layerMode?: string;
  topThickness?: string;
}): FakeNode {
  return {
    getName: () => opts.name,
    getNamePath: () => `/mat/${opts.name}`,
    getType: () => opts.type,
    getCategory: () => opts.category,
    getInputs: () => opts.inputs ?? [],
    getNodeDef: () => opts.nodeDef ?? null,
    getActiveSourceUri: () => opts.sourceUri ?? '',
    getAttribute: name => name === 'engine:layerMode' ? opts.layerMode ?? ''
      : name === 'engine:topThickness' ? opts.topThickness ?? '' : '',
    validate: () => true,
    delete: () => {},
  };
}

describe('resolveGraph', () => {
  it('distinguishes document output aliases from named node outputs', () => {
    const alias = {
      getOutputString: () => 'document_alias',
      getConnectedOutput: () => ({ getOutputString: () => 'colour' }),
      getAttribute: () => '',
    };
    expect(connectedNodeOutputName(alias)).toBe('colour');
    expect(connectedNodeOutputName({ ...alias, getAttribute: name => name === 'nodename' ? 'source' : '' }))
      .toBe('document_alias');
    expect(connectedNodeOutputName({ ...alias, getNodeGraphString: () => 'graph' })).toBe('colour');
  });

  it.each([false, true])('expands named multioutput connections independently (reversed: %s)', reverse => {
    const color = fakeNode({ name: 'color', category: 'constant', type: 'color3' });
    const weight = fakeNode({ name: 'weight', category: 'sin', type: 'float' });
    const output = (name: string, type: string, node: FakeNode): MxOutput => ({
      getName: () => name, getNamePath: () => `/impl/multi/${name}`, getType: () => type,
      getConnectedNode: () => node, validate: () => true, delete: () => {},
    });
    const outputs = [output('color', 'color3', color), output('weight', 'float', weight)];
    if (reverse) outputs.reverse();
    const impl = { ...fakeImpl('nodegraph', { name: 'multi' }), getOutputs: () => outputs };
    const source = fakeNode({ name: 'source', category: 'custom', type: 'multioutput',
      nodeDef: fakeNodeDef({ name: 'ND_multi', nodeString: 'custom', type: 'multioutput', impl }) });
    const surface = fakeNode({ name: 'surface', category: 'standard_surface', type: 'surfaceshader', inputs: [
      fakeInput({ name: 'base_color', type: 'color3', connected: source, output: 'color' }),
      fakeInput({ name: 'specular', type: 'float', connected: source, output: 'weight' }),
    ] });
    const graph = resolveGraph({
      roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: surface }],
      expandValue: node => node.type === 'multioutput', onDiagnostic: () => {},
    });
    expect(graph.nodes.has('/mat/source')).toBe(false);
    expect(graph.nodes.get('/mat/surface')?.inputs.map(input => input.source)).toEqual([
      { kind: 'connection', nodeId: '/mat/source//mat/color' },
      { kind: 'connection', nodeId: '/mat/source//mat/weight' },
    ]);
  });

  it('rejects missing and incorrectly typed multioutput connections', () => {
    const inner = fakeNode({ name: 'inner', category: 'constant', type: 'float' });
    const impl = { ...fakeImpl('nodegraph', { name: 'multi' }), getOutputs: (): MxOutput[] => [{
      getName: () => 'weight', getNamePath: () => '/impl/multi/weight', getType: () => 'float',
      getConnectedNode: () => inner, validate: () => true, delete: () => {},
    }] };
    const source = fakeNode({ name: 'source', category: 'custom', type: 'multioutput',
      nodeDef: fakeNodeDef({ name: 'ND_multi', nodeString: 'custom', type: 'multioutput', impl }) });
    const resolve = (output: string, type: string) => {
      const surface = fakeNode({ name: 'surface', category: 'standard_surface', type: 'surfaceshader',
        inputs: [fakeInput({ name: 'base_color', type, connected: source, output })] });
      return resolveGraph({ roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: surface }],
        expandValue: node => node.type === 'multioutput', onDiagnostic: () => {} });
    };
    expect(() => resolve('missing', 'float')).toThrow("no unique output 'missing'");
    expect(() => resolve('weight', 'color3')).toThrow("has type 'float', expected 'color3'");
  });

  it('resolves named outputs through nested nodegraphs without requiring unused outputs', () => {
    const leaf = fakeNode({ name: 'leaf', category: 'constant', type: 'float' });
    const innerImpl = { ...fakeImpl('nodegraph', { name: 'inner' }), getOutputs: (): MxOutput[] => [{
      getName: () => 'weight', getNamePath: () => '/impl/inner/weight', getType: () => 'float',
      getConnectedNode: () => leaf, validate: () => true, delete: () => {},
    }] };
    const inner = fakeNode({ name: 'inner', category: 'inner', type: 'multioutput',
      nodeDef: fakeNodeDef({ name: 'ND_inner', nodeString: 'inner', type: 'multioutput', impl: innerImpl }) });
    const outerImpl = { ...fakeImpl('nodegraph', { name: 'outer' }), getOutputs: (): MxOutput[] => [{
      getName: () => 'value', getNamePath: () => '/impl/outer/value', getType: () => 'float',
      getConnectedNode: () => inner, getOutputString: () => 'weight', validate: () => true, delete: () => {},
    }, {
      getName: () => 'unused', getNamePath: () => '/impl/outer/unused', getType: () => 'color3',
      getConnectedNode: () => null, validate: () => true, delete: () => {},
    }] };
    const outer = fakeNode({ name: 'outer', category: 'outer', type: 'multioutput',
      nodeDef: fakeNodeDef({ name: 'ND_outer', nodeString: 'outer', type: 'multioutput', impl: outerImpl }) });
    const surface = fakeNode({ name: 'surface', category: 'standard_surface', type: 'surfaceshader',
      inputs: [fakeInput({ name: 'specular', type: 'float', connected: outer, output: 'value' })] });
    const graph = resolveGraph({ roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: surface }],
      expandValue: node => node.type === 'multioutput', onDiagnostic: () => {} });
    const source = graph.nodes.get('/mat/surface')!.inputs[0]!.source;
    expect(source.kind).toBe('connection');
    if (source.kind !== 'connection') throw new Error('Missing output connection');
    expect(graph.nodes.get(source.nodeId)?.category).toBe('constant');
    expect(source.output).toBeUndefined();
  });

  it('expands single-output value nodegraphs and keeps instance bindings and connections', () => {
    const inner = fakeNode({ name: 'add', category: 'add', type: 'float',
      inputs: [fakeInput({ name: 'in1', type: 'float', interfaceName: 'gain' })] });
    const output: MxOutput = {
      getName: () => 'out', getNamePath: () => '/impl/value/out', getType: () => 'float',
      getConnectedNode: () => inner, validate: () => true, delete: () => {},
    };
    const impl = { ...fakeImpl('nodegraph', { name: 'value' }), getOutputs: () => [output] };
    const definition = fakeNodeDef({ name: 'ND_value', nodeString: 'value', type: 'float', impl });
    definition.getActiveInputs = () => [fakeInput({ name: 'gain', type: 'float', value: '0.5' })];
    const custom = fakeNode({ name: 'custom', category: 'value', type: 'float', nodeDef: definition,
      inputs: [fakeInput({ name: 'gain', type: 'float', value: '0.8' })] });
    const surface = fakeNode({ name: 'surface', category: 'standard_surface', type: 'surfaceshader',
      inputs: [fakeInput({ name: 'specular', type: 'float', connected: custom, output: 'out' })] });
    const graph = resolveGraph({
      roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: surface }],
      expandValue: node => node.category === 'value', onDiagnostic: () => {},
    });
    expect(graph.nodes.has('/mat/custom')).toBe(false);
    expect(graph.nodes.get('/mat/surface')?.inputs[0]?.source)
      .toEqual({ kind: 'connection', nodeId: '/mat/custom//mat/add' });
    expect(graph.nodes.get('/mat/custom//mat/add')?.inputs[0]?.source)
      .toEqual({ kind: 'value', type: 'float', value: '0.8' });
  });

  it('expands separate surface nodegraph instances with their own bindings and defaults', () => {
    const texture = fakeNode({ name: 'texture', category: 'image', type: 'float' });
    const inner = fakeNode({
      name: 'inner', category: 'standard_surface', type: 'surfaceshader',
      inputs: [
        fakeInput({ name: 'base_color', type: 'color3', interfaceName: 'color' }),
        fakeInput({ name: 'specular_roughness', type: 'float', interfaceName: 'roughness' }),
        fakeInput({ name: 'metalness', type: 'float', interfaceName: 'metalness' }),
      ],
    });
    const output: MxOutput = {
      getName: () => 'out', getNamePath: () => '/impl/custom/out', getType: () => 'surfaceshader',
      getConnectedNode: () => inner, validate: () => true, delete: () => {},
    };
    const impl = { ...fakeImpl('nodegraph', { name: 'custom' }), getOutput: () => output };
    const definition = fakeNodeDef({ name: 'ND_custom', nodeString: 'custom', type: 'surfaceshader', impl });
    definition.getActiveInputs = () => [
      fakeInput({ name: 'color', type: 'color3', value: '1, 1, 1', uiName: 'Definition color', uiFolder: 'Basic' }),
      fakeInput({ name: 'roughness', type: 'float', value: '0.2', uiName: 'Roughness', uiFolder: 'Highlights' }),
      fakeInput({ name: 'metalness', type: 'float', value: '0.8' }),
    ];
    const first = fakeNode({
      name: 'first', category: 'custom', type: 'surfaceshader', nodeDef: definition,
      inputs: [
        fakeInput({ name: 'color', type: 'color3', value: '0.9, 0.6, 0.2', colorSpace: 'lin_rec709', uiName: 'Instance color', uiFolder: 'Custom' }),
        fakeInput({ name: 'roughness', type: 'float', connected: texture, output: 'out' }),
      ],
    });
    const second = fakeNode({
      name: 'second', category: 'custom', type: 'surfaceshader', nodeDef: definition,
      inputs: [fakeInput({ name: 'color', type: 'color3', value: '0, 0, 1' })],
    });
    const graph = resolveGraph({
      roots: [{ name: 'front', type: 'surfaceshader', node: first }, { name: 'back', type: 'surfaceshader', node: second }],
      expandSurface: node => node.category === 'custom', onDiagnostic: () => {},
    });
    const a = graph.nodes.get(graph.terminals[0]!.nodeId!)!;
    const b = graph.nodes.get(graph.terminals[1]!.nodeId!)!;
    expect(a.id).not.toBe(b.id);
    expect(a.category).toBe('standard_surface');
    expect(a.inputs[0]).toMatchObject({ source: { kind: 'value', value: '0.9, 0.6, 0.2' }, colorSpace: 'lin_rec709', uiName: 'Instance color' });
    expect(a.inputs[0]?.uiFolder).toBe('Custom');
    expect(a.inputs[1]?.source).toEqual({ kind: 'connection', nodeId: '/mat/texture', output: 'out' });
    expect(a.inputs[1]?.uiName).toBe('Roughness');
    expect(a.inputs[1]?.uiFolder).toBe('Highlights');
    expect(a.inputs[2]?.source).toEqual({ kind: 'value', type: 'float', value: '0.8' });
    expect(b.inputs[0]?.source).toMatchObject({ kind: 'value', value: '0, 0, 1' });
    expect(b.inputs[0]?.uiName).toBe('Definition color');
    expect(b.inputs[0]?.uiFolder).toBe('Basic');
    expect(a.inputs[2]?.uiFolder).toBeUndefined();
    expect(b.inputs[1]?.source).toEqual({ kind: 'value', type: 'float', value: '0.2' });
    expect(graph.nodes.has('/mat/texture')).toBe(true);
  });

  it('rejects recursive surface nodegraph implementations', () => {
    let node: FakeNode;
    const output: MxOutput = {
      getName: () => 'out', getNamePath: () => '/impl/recursive/out', getType: () => 'surfaceshader',
      getConnectedNode: () => node, validate: () => true, delete: () => {},
    };
    const impl = { ...fakeImpl('nodegraph', { name: 'recursive' }), getOutput: () => output };
    const definition = fakeNodeDef({ name: 'ND_recursive', nodeString: 'recursive', type: 'surfaceshader', impl });
    node = fakeNode({ name: 'recursive', category: 'recursive', type: 'surfaceshader', nodeDef: definition });
    expect(() => resolveGraph({
      roots: [{ name: 'surface', type: 'surfaceshader', node }],
      expandSurface: () => true, onDiagnostic: () => {},
    })).toThrow('Cyclic MaterialX nodegraph implementation');
  });

  it('forwards interface bindings through nested surface implementations', () => {
    const surface = fakeNode({ name: 'surface', category: 'standard_surface', type: 'surfaceshader',
      inputs: [fakeInput({ name: 'base_color', type: 'color3', interfaceName: 'inner_color' })] });
    const output = (name: string, node: MxNode): MxOutput => ({
      getName: () => 'out', getNamePath: () => `/impl/${name}/out`, getType: () => 'surfaceshader',
      getConnectedNode: () => node, validate: () => true, delete: () => {},
    });
    const nestedImpl = { ...fakeImpl('nodegraph', { name: 'nested' }), getOutput: () => output('nested', surface) };
    const nestedDef = fakeNodeDef({ name: 'ND_nested', nodeString: 'nested', type: 'surfaceshader', impl: nestedImpl });
    const nested = fakeNode({ name: 'nested', category: 'nested', type: 'surfaceshader', nodeDef: nestedDef,
      inputs: [fakeInput({ name: 'inner_color', type: 'color3', interfaceName: 'outer_color' })] });
    const outerImpl = { ...fakeImpl('nodegraph', { name: 'outer' }), getOutput: () => output('outer', nested) };
    const outerDef = fakeNodeDef({ name: 'ND_outer', nodeString: 'outer', type: 'surfaceshader', impl: outerImpl });
    const outer = fakeNode({ name: 'outer', category: 'outer', type: 'surfaceshader', nodeDef: outerDef,
      inputs: [fakeInput({ name: 'outer_color', type: 'color3', value: '0.2, 0.3, 0.4' })] });
    const graph = resolveGraph({
      roots: [{ name: 'surface', type: 'surfaceshader', node: outer }],
      expandSurface: node => node.category !== 'standard_surface', onDiagnostic: () => {},
    });
    const resolved = graph.nodes.get(graph.terminals[0]!.nodeId!);
    expect(resolved?.category).toBe('standard_surface');
    expect(resolved?.inputs[0]?.source).toEqual({ kind: 'value', type: 'color3', value: '0.2, 0.3, 0.4' });
  });

  it('enumerates NodeDef output ports for the editor catalog', () => {
    const outputs: MxOutput[] = ['outx', 'outy', 'outz'].map(name => ({
      getName: () => name, getNamePath: () => `/nd/ND_separate3_vector3/${name}`, getType: () => 'float',
      validate: () => true, delete: () => {},
    }));
    const definition = {
      ...fakeNodeDef({ name: 'ND_separate3_vector3', nodeString: 'separate3', type: 'float' }),
      getActiveOutputs: () => outputs,
    };
    const catalog = resolveNodeDefCatalog({
      getNodeDefs: () => [definition],
    } as unknown as MxDocument);
    expect(catalog[0]).toMatchObject({
      name: 'ND_separate3_vector3', outputs: [
        { name: 'outx', type: 'float' }, { name: 'outy', type: 'float' }, { name: 'outz', type: 'float' },
      ],
    });
  });

  it('walks the LamaSurface presence network as well as both closures', () => {
    const front = fakeNode({ name: 'front', category: 'LamaDiffuse', type: 'BSDF' });
    const back = fakeNode({ name: 'back', category: 'LamaSheen', type: 'BSDF' });
    const source = fakeNode({ name: 'maskValue', category: 'constant', type: 'float' });
    const mask = fakeNode({ name: 'mask', category: 'multiply', type: 'float',
      inputs: [fakeInput({ name: 'in1', type: 'float', connected: source })] });
    const graph = resolveGraph({
      roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: front,
        lamaSurface: { backNode: back, presenceNode: mask,
          presence: { name: 'presence', type: 'float', source: { kind: 'connection', nodeId: '/mat/mask' }, provenance: { namePath: '/mat/presence' } } } }],
      onDiagnostic: () => {},
    });
    expect([...graph.nodes.keys()]).toEqual(expect.arrayContaining(['/mat/front', '/mat/back', '/mat/mask', '/mat/maskValue']));
  });
  it('preserves explicit editor selection and rejects invalid flags', () => {
    const resolve = (editable?: string) => {
      const input = fakeInput({ name: 'IOR', type: 'float', value: '1.5', ...(editable !== undefined ? { editable } : {}) });
      const node = fakeNode({ name: 'coat', category: 'LamaDielectric', type: 'BSDF', inputs: [input] });
      return resolveGraph({ roots: [{ name: 'bsdf', type: 'BSDF', node }], onDiagnostic: () => {} })
        .nodes.get('/mat/coat')!.inputs[0]!;
    };
    expect(resolve('true').editable).toBe(true);
    expect(resolve('false').editable).toBe(false);
    expect(resolve().editable).toBeUndefined();
    expect(() => resolve('yes')).toThrow('Invalid engine:editable');
    const legacy = fakeInput({ name: 'IOR', type: 'float', value: '1.5', legacyEditable: 'true' });
    const legacyNode = fakeNode({ name: 'coat', category: 'LamaDielectric', type: 'BSDF', inputs: [legacy] });
    expect(resolveGraph({ roots: [{ name: 'bsdf', type: 'BSDF', node: legacyNode }], onDiagnostic: () => {} })
      .nodes.get('/mat/coat')!.inputs[0]!.editable).toBe(true);
  });
  it('preserves and validates MaterialX UI numeric limits', () => {
    const resolve = (uiMin?: string, uiMax?: string) => {
      const input = fakeInput({ name: 'IOR', type: 'float', value: '1.5',
        ...(uiMin !== undefined ? { uiMin } : {}), ...(uiMax !== undefined ? { uiMax } : {}) });
      const node = fakeNode({ name: 'coat', category: 'LamaDielectric', type: 'BSDF', inputs: [input] });
      return resolveGraph({ roots: [{ name: 'bsdf', type: 'BSDF', node }], onDiagnostic: () => {} })
        .nodes.get('/mat/coat')!.inputs[0]!;
    };
    expect(resolve('1', '3')).toMatchObject({ min: [1], max: [3] });
    expect(() => resolve('3', '1')).toThrow('uimin must not exceed uimax');
    expect(() => resolve('low', '3')).toThrow('Invalid uimin');
  });
  it('resolves and validates LamaLayer engine extension settings', () => {
    const resolve = (layerMode?: string, topThickness?: string) => {
      const node = fakeNode({ name: 'layer', category: 'LamaLayer', type: 'BSDF',
        ...(layerMode !== undefined ? { layerMode } : {}), ...(topThickness !== undefined ? { topThickness } : {}) });
      return resolveGraph({ roots: [{ name: 'bsdf', type: 'BSDF', node }], onDiagnostic: () => {} })
        .nodes.get('/mat/layer')!.lamaLayer;
    };
    expect(resolve()).toEqual({ mode: 'fresnel_blend', topThickness: 0 });
    expect(resolve('smooth_coating', '2')).toEqual({ mode: 'smooth_coating', topThickness: 2 });
    expect(resolve('rough_coating')?.mode).toBe('rough_coating');
    expect(resolve('auto')?.mode).toBe('auto');
    expect(() => resolve('invalid')).toThrow('Invalid engine:layerMode');
    expect(() => resolve('fresnel_blend', '-1')).toThrow('Invalid engine:topThickness');
  });
  it('preserves active NodeDef inputs and their typed defaults, including inherited inputs', () => {
    const definition = fakeNodeDef({ name: 'ND_mix_color3', nodeString: 'mix', type: 'color3' });
    definition.getInputs = () => [fakeInput({ name: 'mix', type: 'float', value: '0.25' })];
    definition.getActiveInputs = () => [
      fakeInput({ name: 'bg', type: 'color3', value: '0.2, 0.4, 0.6', uiName: 'Background', uiFolder: 'Layers' }),
      fakeInput({ name: 'fg', type: 'color3', value: '1, 0, 0' }),
      fakeInput({ name: 'mix', type: 'float', value: '0.25' }),
      fakeInput({ name: 'normal', type: 'vector3', uiName: ' ', uiFolder: ' ' }),
    ];
    const node = fakeNode({ name: 'blend', category: 'mix', type: 'color3', nodeDef: definition,
      inputs: [fakeInput({ name: 'bg', type: 'color3', value: '0, 0, 0', uiName: 'My background', uiFolder: 'My layers' })] });
    const graph = resolveGraph({ roots: [{ name: 'color', type: 'color3', node: node as unknown as MxNode }], onDiagnostic: () => {} });
    expect(graph.nodes.get('/mat/blend')?.nodeDef?.inputs).toEqual([
      { name: 'bg', type: 'color3', value: '0.2, 0.4, 0.6', uiName: 'Background', uiFolder: 'Layers' },
      { name: 'fg', type: 'color3', value: '1, 0, 0' },
      { name: 'mix', type: 'float', value: '0.25' },
      { name: 'normal', type: 'vector3' },
    ]);
    expect(graph.nodes.get('/mat/blend')?.inputs[0]?.uiName).toBe('My background');
    expect(graph.nodes.get('/mat/blend')?.inputs[0]?.uiFolder).toBe('My layers');
  });

  it('walks connected nodes, resolves inputs, nodedef and provenance', () => {
    const texDef = fakeNodeDef({
      name: 'ND_image_color3',
      nodeString: 'image',
      type: 'color3',
      impl: fakeImpl('implementation', { name: 'IM_image', target: 'genglsl', fn: 'mx_image' }),
    });
    const tex = fakeNode({
      name: 'base_tex',
      category: 'image',
      type: 'color3',
      nodeDef: texDef,
      sourceUri: 'floor.mtlx',
      inputs: [fakeInput({ name: 'file', type: 'filename', value: 'textures/c.<UDIM>.tif', colorSpace: 'srgb_tx' })],
    });
    const surfDef = fakeNodeDef({
      name: 'ND_open_pbr_surface',
      nodeString: 'open_pbr_surface',
      type: 'surfaceshader',
      impl: fakeImpl('nodegraph', { name: 'NG_open_pbr' }),
    });
    const surface = fakeNode({
      name: 'surface',
      category: 'open_pbr_surface',
      type: 'surfaceshader',
      nodeDef: surfDef,
      inputs: [fakeInput({ name: 'base_color', type: 'color3', connected: tex, output: 'out' })],
    });

    const graph = resolveGraph({
      roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: surface as unknown as MxNode }],
      target: 'genglsl',
    });

    expect(graph.terminals).toEqual([
      expect.objectContaining({ name: 'surfaceshader', nodeId: '/mat/surface' }),
    ]);
    expect(graph.nodes.size).toBe(2);

    const surf = graph.nodes.get('/mat/surface');
    expect(surf?.nodeDef?.implementation).toEqual({ kind: 'nodegraph', name: 'NG_open_pbr' });
    expect(surf?.inputs[0]?.source).toEqual({ kind: 'connection', nodeId: '/mat/base_tex', output: 'out' });

    const img = graph.nodes.get('/mat/base_tex');
    expect(img?.provenance).toEqual({ namePath: '/mat/base_tex', sourceUri: 'floor.mtlx' });
    expect(img?.inputs[0]?.colorSpace).toBe('srgb_tx');
    expect(img?.inputs[0]?.source).toEqual({ kind: 'value', value: 'textures/c.<UDIM>.tif', type: 'filename' });
    expect(img?.nodeDef?.implementation).toEqual({ kind: 'sourcecode', target: 'genglsl', function: 'mx_image' });
  });

  it('uses the upstream output carried by a nodegraph output connection', () => {
    const split = fakeNode({ name: 'split', category: 'separate2', type: 'multioutput' });
    const roughness = fakeInput({ name: 'specular_roughness', type: 'float', connected: split, output: 'out_roughness' });
    roughness.getNodeGraphString = () => 'NG_helpers';
    roughness.getConnectedOutput = () => fakeInput({ name: 'out_roughness', type: 'float', output: 'outy' });
    const surface = fakeNode({ name: 'surface', category: 'standard_surface', type: 'surfaceshader', inputs: [roughness] });
    const graph = resolveGraph({ roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: surface as unknown as MxNode }], onDiagnostic: () => {} });
    expect(graph.nodes.get('/mat/surface')?.inputs[0]?.source).toEqual({ kind: 'connection', nodeId: '/mat/split', output: 'outy' });
  });

  it('classifies interface-bound inputs', () => {
    const node = fakeNode({
      name: 'mul',
      category: 'multiply',
      type: 'color3',
      inputs: [fakeInput({ name: 'in2', type: 'float', interfaceName: 'gain' })],
    });
    const graph = resolveGraph({ roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: node as unknown as MxNode }] });
    expect(graph.nodes.get('/mat/mul')?.inputs[0]?.source).toEqual({ kind: 'interface', name: 'gain' });
  });

  it('retains the interface binding when it resolves to a literal value', () => {
    const input = fakeInput({ name: 'in2', type: 'float', interfaceName: 'gain' });
    input.getInterfaceInput = () => fakeInput({ name: 'gain', type: 'float', value: '0.5' });
    const node = fakeNode({ name: 'mul', category: 'multiply', type: 'float', inputs: [input] });
    const graph = resolveGraph({
      roots: [{ name: 'value', type: 'float', node: node as unknown as MxNode }],
      onDiagnostic: () => {},
    });
    expect(graph.nodes.get('/mat/mul')?.inputs[0]).toMatchObject({
      interfaceName: 'gain', source: { kind: 'value', type: 'float', value: '0.5' },
    });
  });

  it('diagnoses an unresolved NodeDef without throwing', () => {
    const onDiagnostic = vi.fn();
    const node = fakeNode({ name: 'mystery', category: 'mystery', type: 'color3', nodeDef: null });
    const graph = resolveGraph({
      roots: [{ name: 'surfaceshader', type: 'surfaceshader', node: node as unknown as MxNode }],
      onDiagnostic,
    });
    expect(graph.nodes.get('/mat/mystery')?.nodeDef).toBeUndefined();
    expect(onDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }));
  });

  it('records unconnected terminals and tolerates cycles', () => {
    const a = fakeNode({ name: 'a', category: 'add', type: 'float' });
    const b = fakeNode({ name: 'b', category: 'add', type: 'float', inputs: [fakeInput({ name: 'in', type: 'float', connected: a })] });
    // Close the cycle: a <- b and b <- a.
    a.getInputs = () => [fakeInput({ name: 'in', type: 'float', connected: b })];

    const graph = resolveGraph({
      roots: [
        { name: 'surfaceshader', type: 'surfaceshader', node: b as unknown as MxNode },
        { name: 'displacementshader', type: 'displacementshader', node: null },
      ],
    });
    expect(graph.nodes.size).toBe(2);
    expect(graph.terminals.find((t) => t.name === 'displacementshader')?.nodeId).toBeUndefined();
  });
});
