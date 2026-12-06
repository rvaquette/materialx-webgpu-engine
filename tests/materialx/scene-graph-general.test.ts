import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ScriptLibrary } from '../../src/materialx/script-api.ts';
import { ENGINE_SHADER_LIBRARY_XML } from '../../src/materialx/engine-shaders.ts';
import {
  GeneralSceneGraphError, addGeneralSceneCommand, addGeneralSceneNode, addGeneralSceneProperty,
  compactGeneralSceneGraphView, compileGeneralSceneGraph, exportGeneralSceneIdentityManifest,
  generalSceneCommandTemplate, generalSceneGraphTypes,
  generalSceneGraphInputSource, generalSceneGraphView, generalSceneResultOutput, generalSceneResultSchema, generalSceneShaderTarget,
  importGeneralSceneGraph, isGeneralSceneCommandName, isGeneralSceneIdentityManifest,
  moveGeneralSceneInstruction, removeGeneralSceneGraphLink, removeGeneralSceneLink, removeGeneralSceneNode,
  reorderGeneralSceneInstructions, restoreGeneralSceneIdentityManifest,
  setGeneralSceneGraphLink, setGeneralSceneGraphValue, setGeneralSceneLink, setGeneralSceneValue,
  validateGeneralSceneCommandInputs, validateGeneralSceneGraph,
  type GeneralSceneCommandName, type GeneralSceneGraph, type GeneralSceneIdentityManifest, type GeneralSceneValue,
} from '../../src/materialx/scene-graph-general.ts';

const library = ScriptLibrary.fromXml([`<materialx version="1.39">
  <nodedef name="ND_surface" node="standard_surface">
    <input name="base_color" type="color3" value="1, 1, 1" />
    <input name="roughness" type="float" value="0.2" />
    <output name="out" type="surfaceshader" />
  </nodedef>
  <nodedef name="ND_constant_float" node="constant">
    <input name="value" type="float" value="0" /><output name="out" type="float" />
  </nodedef>
  <nodedef name="ND_constant_color3" node="constant">
    <input name="value" type="color3" value="0, 0, 0" /><output name="out" type="color3" />
  </nodedef>
  <nodedef name="ND_material" node="surfacematerial">
    <input name="surfaceshader" type="surfaceshader" /><output name="out" type="material" />
  </nodedef>
  <nodedef name="ND_separate" node="separate">
    <input name="in" type="vector3" />
    <output name="outx" type="float" /><output name="outy" type="float" />
  </nodedef>
  <nodedef name="ND_position" node="position"><output name="out" type="vector3" /></nodedef>
</materialx>`]);
const lit = (value: number | boolean | string | null): GeneralSceneValue => ({ kind: 'literal', value });
const ref = (node: string, output?: string): GeneralSceneValue =>
  ({ kind: 'reference', node, ...(output === undefined ? {} : { output }) });
const arr = (...items: GeneralSceneValue[]): GeneralSceneValue => ({ kind: 'array', items });
const obj = (entries: Record<string, GeneralSceneValue>): GeneralSceneValue => ({ kind: 'record', entries });
const property = (graph: GeneralSceneGraph, target: string, input: string, occurrence = 0): string =>
  graph.nodes.filter(node => node.kind === 'property' && node.target === target && input in node.inputs)[occurrence]!.id;

describe('scene object initialization presentation', () => {
  const mixLibrary = new ScriptLibrary([
    ...library.namedDefinitions,
    ...ScriptLibrary.fromXml([`<materialx version="1.39">
      <nodedef name="ND_mix_float" node="mix">
        <input name="fg" type="float" value="0" />
        <input name="bg" type="float" value="0" />
        <input name="mix" type="float" value="0.5" uimin="0" uimax="1" />
        <output name="out" type="float" />
      </nodedef>
    </materialx>`]).namedDefinitions,
  ]);
  const source = `const blend = new Mix();
const fg = new Constant("float"); fg.value = 0.8;
const bg = new Constant("float"); bg.value = 0.2;
blend.fg = fg.out;
blend.bg = bg.out;
blend.mix = 0.4;
log(blend.out);
`;

  it('shows one blend with its literal and linked inputs, keeping all ordered source instructions', () => {
    const graph = importGeneralSceneGraph(source, mixLibrary);
    expect(graph.diagnostics).toEqual([]);
    const view = generalSceneGraphView(graph);
    expect(view.nodes.filter(node => node.id === 'blend')).toHaveLength(1);
    expect(view.nodes.some(node => node.title.startsWith('blend.'))).toBe(false);
    expect(view.nodes.find(node => node.id === 'blend')!.inputs).toContainEqual(
      expect.objectContaining({ name: 'mix', type: 'float', value: 0.4, widget: expect.objectContaining({ kind: 'number' }) }),
    );
    expect(view.links).toContainEqual({ from: 'fg', output: 'out', to: 'blend', input: 'fg' });
    expect(view.links).toContainEqual({ from: 'bg', output: 'out', to: 'blend', input: 'bg' });
    expect(view.nodes.find(node => node.id === 'blend')!.optionalInputs?.some(input => input.name === 'mix')).toBe(false);
    expect(view.instructionGroups['blend']).toEqual([
      'blend', property(graph, 'blend', 'fg'), property(graph, 'blend', 'bg'), property(graph, 'blend', 'mix'),
    ]);
    expect(view.effectOrder).toEqual(graph.nodes.map(node => node.id));
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('keeps shared shaders and ordered writes read-only while scene objects remain editable', () => {
    const source = 'const shader = new StandardSurface(); shader.roughness = 0.3; ' +
      'const a = new Sphere({ material: shader }); const b = new Cube({ material: shader }); ' +
      'shader.roughness = 0.5;';
    const graph = importGeneralSceneGraph(source, library);
    const view = generalSceneGraphView(graph);
    const shader = view.nodes.find(node => node.id === 'shader')!;
    const writes = graph.nodes.filter(node => node.target === 'shader');
    expect(shader.editable).toBe(false);
    expect(shader.activationLabel).toBe('Ouvrir le graphe shader');
    expect(writes).toHaveLength(2);
    for (const write of writes) {
      expect(view.nodes.find(node => node.id === write.id)?.editable).toBe(false);
      expect(generalSceneShaderTarget(graph, write.id)).toBe('shader');
    }
    for (const id of ['a', 'b']) {
      expect(view.nodes.find(node => node.id === id)?.editable).toBe(true);
      expect(view.links).toContainEqual(expect.objectContaining({ from: 'shader', to: id, input: 'material' }));
    }
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('shows one node for each material, retaining shared object links and hiding shader internals', () => {
    const source = 'const color = new Constant("color3"); color.value = [0.2, 0.3, 0.4]; ' +
      'const surface = new StandardSurface(); surface.base_color = color.out; ' +
      'const material = new Surfacematerial(); material.surfaceshader = surface; ' +
      'const other = new StandardSurface(); other.base_color = color.out; ' +
      'const a = new Sphere({ material: material }); const b = new Cube({ material: material }); ' +
      'const c = new Sphere({ material: other }); surface.roughness = 0.3; surface.roughness = 0.4;';
    const graph = importGeneralSceneGraph(source, library);
    const view = compactGeneralSceneGraphView(graph);
    expect(view.nodes.map(node => node.id)).toEqual(['material', 'other', 'a', 'b', 'c']);
    expect(view.nodes.filter(node => node.activationLabel).map(node => node.id)).toEqual(['material', 'other']);
    expect(view.nodes.find(node => node.id === 'material')).toMatchObject({ editable: false, inputs: [] });
    expect(view.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: 'material', to: 'a', input: 'material' }),
      expect.objectContaining({ from: 'material', to: 'b', input: 'material' }),
      expect.objectContaining({ from: 'other', to: 'c', input: 'material' }),
    ]));
    expect(view.links).toHaveLength(3);
    expect(view.effectOrder).toEqual(graph.nodes.map(node => node.id));
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    const changed = setGeneralSceneGraphLink(graph, { from: 'other', output: 'out', to: 'a', input: 'material' });
    expect(compileGeneralSceneGraph(changed)).toContain('const a = new Sphere({ material: other.out })');
    expect(compileGeneralSceneGraph(changed)).toContain('const b = new Cube({ material: material })');
  });

  it('keeps directly used shader outputs and resolves material aliases to a single node', () => {
    const source = 'const color = new Constant("color3"); const surface = new StandardSurface(); ' +
      'surface.base_color = color.out; const alias = node("surface"); ' +
      'const a = new Sphere({ material: alias }); const b = new Cube({ material: surface }); log(color.out);';
    const graph = importGeneralSceneGraph(source, library);
    const view = compactGeneralSceneGraphView(graph);
    expect(view.nodes.filter(node => node.activationLabel).map(node => node.id)).toEqual(['color', 'surface']);
    expect(view.nodes.some(node => node.id === 'alias')).toBe(false);
    expect(view.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: 'surface', to: 'a', input: 'material' }),
      expect.objectContaining({ from: 'surface', to: 'b', input: 'material' }),
      expect.objectContaining({ from: 'color', input: 'value0' }),
    ]));
    expect(view.instructionGroups['surface']).toContain('alias');
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('keeps an unassigned material and a surface used both directly and inside another material', () => {
    const source = 'const surface = new StandardSurface(); const material = new Surfacematerial(); ' +
      'material.surfaceshader = surface; const unused = new StandardSurface(); ' +
      'const a = new Sphere({ material: surface }); const b = new Cube({ material });';
    const graph = importGeneralSceneGraph(source, library);
    const view = compactGeneralSceneGraphView(graph);
    expect(view.nodes.filter(node => node.activationLabel).map(node => node.id))
      .toEqual(['surface', 'material', 'unused']);
    expect(view.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: 'surface', to: 'a', input: 'material' }),
      expect.objectContaining({ from: 'material', to: 'b', input: 'material' }),
    ]));
    expect(view.links).toHaveLength(2);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('groups render settings and repeated calls while retaining their exact instructions and result links', () => {
    const source = 'render.backend = "raster";\nrender.depth = 2;\nconst first = await render(2);\n' +
      'await setTime(1);\nrender.depth = 4;\nconst second = await render(8);\nlog(first, second);';
    const graph = importGeneralSceneGraph(source, library);
    const view = compactGeneralSceneGraphView(graph);
    const render = view.render!;
    const node = view.nodes.find(candidate => candidate.id === render.id)!;
    expect(view.nodes.filter(candidate => candidate.title === 'Render')).toHaveLength(1);
    expect(render.instructions).toHaveLength(5);
    expect(view.instructionGroups[render.id]).toEqual(render.instructions);
    expect(node.removable).toBe(false);
    expect(node.inputs.map(input => input.name)).toEqual([
      'backend', 'depth · ligne 2', 'samples · ligne 3', 'depth · ligne 5', 'samples · ligne 6',
    ]);
    expect(node.outputs.map(output => output.name)).toEqual(['samples · ligne 3', 'samples · ligne 6']);
    const first = graph.nodes.find(candidate => candidate.id === 'first')!;
    const second = graph.nodes.find(candidate => candidate.id === 'second')!;
    expect(render.outputs.get('samples · ligne 3')).toEqual({ id: first.id, name: 'samples' });
    expect(render.outputs.get('samples · ligne 6')).toEqual({ id: second.id, name: 'samples' });
    expect(view.links.filter(link => link.from === render.id)).toEqual([
      expect.objectContaining({ output: 'samples · ligne 3', input: 'value0' }),
      expect.objectContaining({ output: 'samples · ligne 6', input: 'value1' }),
    ]);
    const depth = render.inputs.get('depth · ligne 5')!;
    const changed = setGeneralSceneGraphValue(graph, depth.id, depth.name, lit(6));
    expect(compileGeneralSceneGraph(changed)).toBe(source.replace('render.depth = 4', 'render.depth = 6'));
    expect(view.effectOrder).toEqual(graph.nodes.map(candidate => candidate.id));
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('distinguishes render writes on the same line and omits the node when there are none', () => {
    const graph = importGeneralSceneGraph('render.depth = 2; render.depth = 3; await render(1);', library);
    const view = compactGeneralSceneGraphView(graph);
    const render = view.render!;
    expect(view.nodes.find(node => node.id === render.id)!.inputs.map(input => input.name))
      .toEqual(['depth · ligne 1', 'depth · ligne 1 (2)', 'samples']);
    expect(render.inputs.get('depth · ligne 1')).not.toEqual(render.inputs.get('depth · ligne 1 (2)'));
    expect(compactGeneralSceneGraphView(importGeneralSceneGraph('const ball = new Sphere();', library)).render).toBeUndefined();
  });

  it('identifies dependencies between render calls within the grouped node', () => {
    const source = 'const first = await render(2);\nawait render(first);';
    const graph = importGeneralSceneGraph(source, library);
    const view = compactGeneralSceneGraphView(graph);
    const render = view.render!;
    const node = view.nodes.find(candidate => candidate.id === render.id)!;
    expect(node.inputs.map(input => input.name)).toEqual([
      'samples · ligne 1', 'samples · ligne 2 ← samples',
    ]);
    expect(render.inputs.get('samples · ligne 2 ← samples')).toEqual({
      id: graph.nodes[1]!.id, name: 'samples',
    });
    expect(view.links).toContainEqual({
      from: render.id, output: 'samples', to: render.id, input: 'samples · ligne 2 ← samples',
    });
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('edits the exact grouped literal/link expression without appending, moving or duplicating assignments', () => {
    const graph = importGeneralSceneGraph(source, mixLibrary);
    expect(generalSceneGraphInputSource(graph, 'blend', 'mix')).toBe(property(graph, 'blend', 'mix'));
    const changed = setGeneralSceneGraphValue(graph, 'blend', 'mix', lit(0.7));
    expect(changed.source).toBe(source.replace('blend.mix = 0.4', 'blend.mix = 0.7'));
    expect(changed.nodes.map(node => node.id)).toEqual(graph.nodes.map(node => node.id));
    const linked = setGeneralSceneGraphLink(changed, { from: 'bg', output: 'out', to: 'blend', input: 'fg' });
    expect(linked.source).toBe(changed.source.replace('blend.fg = fg.out', 'blend.fg = bg.out'));
    expect(linked.nodes.filter(node => node.target === 'blend' && 'fg' in node.inputs)).toHaveLength(1);
    expect(() => setGeneralSceneGraphValue(graph, 'blend', 'mix', lit(2))).toThrow(GeneralSceneGraphError);
    expect(graph.source).toBe(source);
  });

  it('unlinks and reconnects a grouped input after its producers, preserving the first observation boundary', () => {
    const graph = importGeneralSceneGraph(source, mixLibrary);
    const oldWrite = property(graph, 'blend', 'fg');
    const unlinked = removeGeneralSceneGraphLink(graph, 'blend', 'fg');
    expect(unlinked.nodes.some(node => node.id === oldWrite)).toBe(false);
    expect(unlinked.nodes.filter(node => node.target === 'blend').map(node => Object.keys(node.inputs)[0])).toEqual(['bg', 'mix']);
    const linked = setGeneralSceneGraphLink(unlinked, { from: 'fg', output: 'out', to: 'blend', input: 'fg' });
    const newWrite = linked.nodes.find(node => node.target === 'blend' && 'fg' in node.inputs)!;
    expect(newWrite.id).not.toBe(oldWrite);
    expect(newWrite.start).toBeGreaterThan(linked.nodes.find(node => node.id === 'fg')!.end);
    expect(newWrite.end).toBeLessThan(linked.nodes.find(node => node.type === 'command:log')!.start);
    expect(generalSceneGraphView(linked).links).toContainEqual({ from: 'fg', output: 'out', to: 'blend', input: 'fg' });
    expect(linked.nodes.filter(node => node.target === 'blend' && 'fg' in node.inputs)).toHaveLength(1);
  });

  it('keeps independent interleaved initialization in source order while grouping its values on owners', () => {
    const interleaved = source.replace('blend.bg = bg.out;', 'bg.value = 0.3;\nblend.bg = bg.out;');
    const graph = importGeneralSceneGraph(interleaved, mixLibrary);
    const view = generalSceneGraphView(graph);
    expect(view.nodes.some(node => node.title.startsWith('blend.'))).toBe(false);
    // bg.value is a temporal series, so neither write is hidden.
    expect(view.nodes.filter(node => node.title === 'bg.value')).toHaveLength(2);
    expect(view.effectOrder).toEqual(graph.nodes.map(node => node.id));
    const changed = setGeneralSceneGraphValue(graph, 'blend', 'mix', lit(0.6));
    expect(changed.source).toBe(interleaved.replace('blend.mix = 0.4', 'blend.mix = 0.6'));
    expect(changed.nodes.map(node => node.id)).toEqual(graph.nodes.map(node => node.id));
  });

  it('never collapses repeated writes, including nonadjacent writes separated by time/render effects', () => {
    const repeated = source.replace('log(blend.out);', 'await render(1); await setTime(12); blend.mix = 0.9; log(blend.out);');
    const graph = importGeneralSceneGraph(repeated, mixLibrary);
    const view = generalSceneGraphView(graph);
    expect(view.nodes.filter(node => node.title === 'blend.mix')).toHaveLength(2);
    expect(view.nodes.filter(node => node.title.startsWith('blend.'))).toHaveLength(4);
    expect(view.nodes.find(node => node.id === 'blend')!.optionalInputs).toEqual([]);
    expect(() => generalSceneGraphInputSource(graph, 'blend', 'mix')).toThrow(/explicit ordered writes/);
    expect(() => setGeneralSceneGraphLink(graph, { from: 'fg', output: 'out', to: 'blend', input: 'mix' }))
      .toThrow(/explicit ordered writes/);
    const second = property(graph, 'blend', 'mix', 1);
    expect(setGeneralSceneGraphValue(graph, second, 'mix', lit(0.8)).source)
      .toBe(repeated.replace('blend.mix = 0.9', 'blend.mix = 0.8'));
    expect(compileGeneralSceneGraph(graph)).toBe(repeated);
  });

  it.each([
    'await setTime(12);',
    'await render(1);',
    'render.depth = 3;',
    'const consumer = new Constant("float"); consumer.value = blend.out;',
  ])('keeps unique writes after an observation/effect explicit: %s', effect => {
    const script = source.replace('blend.bg = bg.out;', `${effect}\nblend.bg = bg.out;`);
    const graph = importGeneralSceneGraph(script, mixLibrary);
    const view = generalSceneGraphView(graph);
    expect(view.links).toContainEqual({ from: 'fg', output: 'out', to: 'blend', input: 'fg' });
    expect(view.nodes.some(node => node.id === property(graph, 'blend', 'bg'))).toBe(true);
    expect(view.nodes.some(node => node.id === property(graph, 'blend', 'mix'))).toBe(true);
    expect(() => setGeneralSceneGraphValue(graph, 'blend', 'mix', lit(0.7))).toThrow(/explicit ordered writes/);
    expect(view.effectOrder).toEqual(graph.nodes.map(node => node.id));
  });

  it('preserves initializer values and later explicit writes without confusing which value is edited', () => {
    const graph = importGeneralSceneGraph('const sphere = new Sphere({radius: 0.5}); sphere.radius = 1; await render(1);', library);
    const view = generalSceneGraphView(graph);
    expect(view.nodes.find(node => node.id === 'sphere')!.inputs).toContainEqual(
      expect.objectContaining({ name: 'radius', value: 0.5 }),
    );
    expect(view.nodes.some(node => node.id === property(graph, 'sphere', 'radius'))).toBe(true);
    expect(setGeneralSceneGraphValue(graph, 'sphere', 'radius', lit(0.7)).source)
      .toBe('const sphere = new Sphere({radius: 0.7}); sphere.radius = 1; await render(1);');
  });

  it('routes nested record edits to the grouped statement and validates the full runtime value', () => {
    const graph = importGeneralSceneGraph(
      'const sdf = new Sdf(); sdf.bounds = {min: [-1, -1, -1], max: [1, 1, 1]};',
      library,
    );
    expect(generalSceneGraphInputSource(graph, 'sdf', 'bounds/min')).toBe(property(graph, 'sdf', 'bounds'));
    const changed = setGeneralSceneGraphValue(graph, 'sdf', 'bounds/min', arr(lit(-2), lit(-2), lit(-2)));
    expect(changed.source).toBe(graph.source.replace('[-1, -1, -1]', '[-2, -2, -2]'));
    expect(() => setGeneralSceneGraphValue(graph, 'sdf', 'bounds/min', arr(lit(2), lit(2), lit(2))))
      .toThrow(GeneralSceneGraphError);
  });

  it('does not group a read-only opaque document or invent a safe position after a temporal dependency', () => {
    const opaque = importGeneralSceneGraph(source.replace('blend.bg = bg.out;', 'external(blend);\nblend.bg = bg.out;'), mixLibrary);
    expect(opaque.editable).toBe(false);
    expect(generalSceneGraphView(opaque).nodes).toHaveLength(opaque.nodes.length);
    const unsafe = importGeneralSceneGraph('const blend = new Mix(); log(blend.out); const fg = new Constant("float");', mixLibrary);
    expect(() => setGeneralSceneGraphLink(unsafe, { from: 'fg', output: 'out', to: 'blend', input: 'fg' }))
      .toThrow(/No safe initialization position/);
    expect(unsafe.source).toBe('const blend = new Mix(); log(blend.out); const fg = new Constant("float");');
  });

  it('persists source identities and the grouped presentation after editing, unlinking and reconnecting', () => {
    let graph = importGeneralSceneGraph(source, mixLibrary);
    graph = setGeneralSceneGraphValue(graph, 'blend', 'mix', lit(0.7));
    graph = removeGeneralSceneGraphLink(graph, 'blend', 'bg');
    graph = setGeneralSceneGraphLink(graph, { from: 'fg', output: 'out', to: 'blend', input: 'bg' });
    const restored = restoreGeneralSceneIdentityManifest(graph.source, exportGeneralSceneIdentityManifest(graph), mixLibrary);
    expect(restored.nodes).toEqual(graph.nodes);
    expect(generalSceneGraphView(restored)).toEqual(generalSceneGraphView(graph));
    expect(setGeneralSceneGraphValue(restored, 'blend', 'mix', lit(0.8)).source)
      .toBe(graph.source.replace('blend.mix = 0.7', 'blend.mix = 0.8'));
  });

  it('propagates diagnostics from a grouped statement to the owning visual node', () => {
    const graph = importGeneralSceneGraph('const clock = time(); const sphere = new Sphere(); sphere.radius = clock;', library);
    const write = property(graph, 'sphere', 'radius');
    expect(graph.editable).toBe(true);
    expect(graph.diagnostics).toContainEqual(expect.objectContaining({ node: write, severity: 'warning' }));
    const view = generalSceneGraphView(graph);
    expect(view.nodes.some(node => node.id === write)).toBe(false);
    expect(view.nodes.find(node => node.id === 'sphere')!.warning).toBe(true);
  });
});

describe('persisted general scene instruction identity', () => {
  const parsedManifest = (graph: GeneralSceneGraph): GeneralSceneIdentityManifest => {
    const value: unknown = JSON.parse(exportGeneralSceneIdentityManifest(graph));
    if (!isGeneralSceneIdentityManifest(value)) throw new Error('Invalid exported identity manifest');
    return value;
  };

  it('restores IDs after CRUD/reordering and retains allocation history without changing any source byte', () => {
    let graph = importGeneralSceneGraph(
      '// preserved CRLF\r\nconst a = new Sphere();\r\nconst b = new Cube();\r\n' +
      'new Sphere({radius: .5});\r\nawait render(1);\r\nawait render(1);\r\n',
      library,
    );
    const anonymous = graph.nodes.find(node => node.anonymous)!;
    graph = addGeneralSceneNode(graph, { type: 'Cube', id: 'kept', before: anonymous.id });
    graph = addGeneralSceneNode(graph, { type: 'Sphere', id: 'temporary', before: anonymous.id });
    graph = moveGeneralSceneInstruction(graph, 'b', 'a');
    graph = setGeneralSceneValue(graph, anonymous.id, 'radius', lit(0.7));
    graph = addGeneralSceneProperty(graph, 'b', 'size', lit(2));
    graph = removeGeneralSceneNode(graph, graph.nodes.at(-1)!.id);
    graph = removeGeneralSceneNode(graph, 'temporary');
    const source = compileGeneralSceneGraph(graph);
    const expected = graph.nodes.map(node => node.id);
    expect(importGeneralSceneGraph(source, library).nodes.map(node => node.id)).not.toEqual(expected);

    const json = exportGeneralSceneIdentityManifest(graph);
    const restored = restoreGeneralSceneIdentityManifest(source, json, library);
    expect(restored.nodes).toEqual(graph.nodes);
    expect(restored.diagnostics).toEqual(graph.diagnostics);
    expect(compileGeneralSceneGraph(restored)).toBe(source);
    expect(exportGeneralSceneIdentityManifest(restored)).toBe(json);
    expect(addGeneralSceneProperty(restored, 'a', 'radius', lit(2)).nodes.at(-1)!.id)
      .toBe(addGeneralSceneProperty(graph, 'a', 'radius', lit(2)).nodes.at(-1)!.id);
    expect(graph.nodes.map(node => node.id)).toEqual(expected);
  });

  it('maps identical anonymous creations and repeated effects by exact ordered spans, not fuzzy matching', () => {
    let graph = importGeneralSceneGraph('new Sphere(); new Sphere(); await render(1); await render(1);', library);
    graph = addGeneralSceneNode(graph, { type: 'Cube', id: 'prefix', before: graph.nodes[0]!.id });
    const restored = restoreGeneralSceneIdentityManifest(graph.source, exportGeneralSceneIdentityManifest(graph), library);
    expect(restored.nodes.map(node => [node.id, node.raw])).toEqual(graph.nodes.map(node => [node.id, node.raw]));
    expect(new Set(restored.nodes.map(node => node.id)).size).toBe(restored.nodes.length);
  });

  it('preserves query aliases, selector ports and warnings, and checks used schemas rather than library object identity', () => {
    const graph = importGeneralSceneGraph(
      'const surface = new StandardSurface(); const selected = node("surface"); ' +
      'new Sphere({material: selected}); const cameras = sceneCameras(); await selectSceneCamera(cameras[0].path);',
      library,
    );
    const json = exportGeneralSceneIdentityManifest(graph);
    const equivalent = new ScriptLibrary([...library.namedDefinitions]);
    const restored = restoreGeneralSceneIdentityManifest(graph.source, json, equivalent);
    expect(restored.nodes).toEqual(graph.nodes);
    expect(generalSceneGraphView(restored)).toEqual(generalSceneGraphView(graph));
    const changed = new ScriptLibrary([...library.namedDefinitions].map(definition => definition.name === 'ND_surface'
      ? { ...definition, inputs: definition.inputs.map(input => input.name === 'roughness' ? { ...input, type: 'integer' } : input) }
      : definition));
    expect(() => restoreGeneralSceneIdentityManifest(graph.source, json, changed)).toThrow(/schemas differ/);
    expect(() => restoreGeneralSceneIdentityManifest(graph.source, json)).toThrow(GeneralSceneGraphError);
  });

  it('archives opaque recovery documents and empty scripts without granting editability or executing source', () => {
    for (const source of ['', '// only trivia\r\n', 'const update = position => position;']) {
      const graph = importGeneralSceneGraph(source, library);
      const restored = restoreGeneralSceneIdentityManifest(source, exportGeneralSceneIdentityManifest(graph), library);
      expect(restored.nodes).toEqual(graph.nodes);
      expect(restored.editable).toBe(graph.editable);
      expect(compileGeneralSceneGraph(restored)).toBe(source);
    }
    const ambiguous = importGeneralSceneGraph('a = new Sphere(); a = new Cube();', library);
    expect(() => exportGeneralSceneIdentityManifest(ambiguous)).toThrow(/ambiguous/);
  });

  it('offers an independent shape guard without confusing a shape/source match with full structural verification', () => {
    const graph = importGeneralSceneGraph('const a = new Sphere(); await render(1);', library);
    const value: unknown = JSON.parse(exportGeneralSceneIdentityManifest(graph));
    expect(isGeneralSceneIdentityManifest(value)).toBe(true);
    if (!isGeneralSceneIdentityManifest(value)) throw new Error('Manifest did not narrow');
    expect(value.source === graph.source).toBe(true);
    expect(value.source === `${graph.source}\n`).toBe(false);
    const shapeOnly = { ...value, structure: 'not the original structural snapshot' };
    expect(isGeneralSceneIdentityManifest(shapeOnly)).toBe(true);
    expect(() => restoreGeneralSceneIdentityManifest(graph.source, JSON.stringify(shapeOnly), library)).toThrow(/structure/);
    for (const invalid of [undefined, null, [], {}, exportGeneralSceneIdentityManifest(graph),
      { ...value, version: 2 }, { ...value, nextId: 0 },
      { ...value, instructions: [...value.instructions, value.instructions[0]] },
    ]) expect(isGeneralSceneIdentityManifest(invalid)).toBe(false);
  });

  it('refuses any external source divergence, including whitespace-only edits, without replacing the graph', () => {
    const graph = importGeneralSceneGraph('new Sphere();\r\nawait render(1);', library);
    const json = exportGeneralSceneIdentityManifest(graph);
    for (const changed of [graph.source + '\n', graph.source.replace('\r\n', '\n'),
      graph.source.replace('render(1)', 'render(2)'), graph.source.replace('new Sphere();', 'new Cube();')]) {
      expect(() => restoreGeneralSceneIdentityManifest(changed, json, library)).toThrow(/Source differs/);
    }
    expect(graph.source).toBe('new Sphere();\r\nawait render(1);');
  });

  it.each([
    ['unknown fields', (value: GeneralSceneIdentityManifest) => ({ ...value, extra: true })],
    ['wrong version', (value: GeneralSceneIdentityManifest) => ({ ...value, version: 2 })],
    ['wrong format', (value: GeneralSceneIdentityManifest) => ({ ...value, format: 'other' })],
    ['noninteger counter', (value: GeneralSceneIdentityManifest) => ({ ...value, nextId: 1.5 })],
    ['counter rollback', (value: GeneralSceneIdentityManifest) => ({ ...value, nextId: 1 })],
    ['counter tampering', (value: GeneralSceneIdentityManifest) => ({ ...value, nextId: value.nextId + 100 })],
    ['missing instructions', (value: GeneralSceneIdentityManifest) => ({ ...value, instructions: value.instructions.slice(1) })],
    ['reordered instructions', (value: GeneralSceneIdentityManifest) => ({ ...value, instructions: [...value.instructions].reverse() })],
    ['duplicate IDs', (value: GeneralSceneIdentityManifest) => ({
      ...value, instructions: value.instructions.map((entry, index) => index === 1 ? { ...entry, id: value.instructions[0]!.id } : entry),
    })],
    ['wrong span', (value: GeneralSceneIdentityManifest) => ({
      ...value, instructions: value.instructions.map((entry, index) => index === 0 ? { ...entry, start: entry.start + 1 } : entry),
    })],
    ['binding rename', (value: GeneralSceneIdentityManifest) => ({
      ...value, instructions: value.instructions.map((entry, index) => index === 0 ? { ...entry, id: 'renamed' } : entry),
    })],
    ['internal ID rename', (value: GeneralSceneIdentityManifest) => ({
      ...value, instructions: value.instructions.map((entry, index) => index === 1 ? { ...entry, id: 'notAnInternalId' } : entry),
    })],
    ['swapped internal IDs', (value: GeneralSceneIdentityManifest) => ({
      ...value, instructions: value.instructions.map((entry, index) => index === 1 ? { ...entry, id: value.instructions[2]!.id }
        : index === 2 ? { ...entry, id: value.instructions[1]!.id } : entry),
    })],
    ['corrupt structure', (value: GeneralSceneIdentityManifest) => ({ ...value, structure: '{}' })],
  ])('refuses %s with an explicit identity diagnostic', (_name, corrupt) => {
    const graph = importGeneralSceneGraph('const a = new Sphere(); new Sphere(); new Sphere(); await render(1);', library);
    const json = JSON.stringify(corrupt(parsedManifest(graph)));
    try {
      restoreGeneralSceneIdentityManifest(graph.source, json, library);
      throw new Error('Corrupt manifest was accepted');
    } catch (error) {
      expect(error).toBeInstanceOf(GeneralSceneGraphError);
      expect((error as GeneralSceneGraphError).diagnostics).toContainEqual(
        expect.objectContaining({ severity: 'error', code: 'identity' }),
      );
    }
  });

  it('refuses malformed JSON explicitly', () => {
    expect(() => restoreGeneralSceneIdentityManifest('', '{')).toThrow(/Malformed JSON/);
  });
});

describe('ordered public query results', () => {
  it('round-trips all public queries and uses typed camera, time, variant and material results', () => {
    const source = `const surface = new StandardSurface();
const selected = node("surface"); selected.roughness = 0.3;
const paths = objects();
const paint = material("/World/Mesh"); await assign(paths[0], paint);
const progress = stats(); log(progress.samples, progress.gpuMemory.total);
check(progress.paused, "explicit boolean query result");
const journal = diagnostics(); log(journal[0].message);
const device = capabilities(); log(device);
const interval = timeline(); await setTime(interval.start);
const clock = time(); await setCameraTime(clock);
const matrix = transform({translate: [1, 2, 3], rotate: [0, 90, 0]});
await setTransform(paths[0], matrix);
const illumination = lights(); await setLight(illumination[0].path, {intensity: 2});
const cameras = sceneCameras(); await selectSceneCamera(cameras[0].path);
const views = cameraViews(); await goToCameraView(views[0].name, 0.5);
const choices = variants(); await setVariant(choices[0].path, choices[0].set, choices[0].variants[0]);
const parameters = materialParameters(paths[0]); log(parameters[0].id, parameters[0].value);
const finalStats = await converge(1); log(finalStats.samples);
await save("paint.mtlx", paint);
`;
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.editable).toBe(true);
    expect(graph.diagnostics.filter(diagnostic => diagnostic.severity === 'error')).toEqual([]);
    expect(graph.diagnostics.some(diagnostic => diagnostic.code === 'opaque')).toBe(false);
    expect(graph.diagnostics).toContainEqual(expect.objectContaining({
      code: 'incomplete', message: expect.stringContaining('optional data or unchecked array index'),
    }));
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    const view = generalSceneGraphView(graph);
    for (const link of view.links) {
      expect(view.nodes.find(node => node.id === link.from)?.outputs.map(output => output.name)).toContain(link.output);
    }
    expect(generalSceneResultSchema(graph, 'cameras')?.items?.fields?.path?.type).toBe('string');
    expect(generalSceneResultSchema(graph, 'interval')?.optional).toBe(true);
    const transition = graph.nodes.find(node => node.type === 'command:goToCameraView')!;
    const changed = setGeneralSceneValue(graph, transition.id, 'durationSeconds', lit(1));
    expect(changed.source).toBe(source.replace('views[0].name, 0.5', 'views[0].name, 1'));
  });

  it('makes every new query addable with typed forms, unique result IDs and no invented resource names', () => {
    const choices: readonly [GeneralSceneCommandName, Readonly<Record<string, GeneralSceneValue>>][] = [
      ['node', { name: lit('surface') }],
      ['objects', {}], ['material', { object: lit('/World/Mesh') }],
      ['stats', {}], ['diagnostics', {}], ['capabilities', {}], ['timeline', {}], ['time', {}],
      ['transform', {}], ['lights', {}], ['sceneCameras', {}], ['cameraViews', {}],
      ['variants', {}], ['materialParameters', { object: lit('/World/Mesh') }],
    ];
    let graph = importGeneralSceneGraph('const surface = new StandardSurface(); await render(1);', library);
    const renderId = graph.nodes.at(-1)!.id;
    for (const [command, inputs] of choices) {
      const diagnostics = validateGeneralSceneCommandInputs(graph, command, inputs, { before: renderId, awaited: false });
      expect(diagnostics.filter(diagnostic => diagnostic.severity === 'error')).toEqual([]);
      graph = addGeneralSceneCommand(graph, command, inputs, { before: renderId, awaited: false });
      const created = graph.nodes.filter(node => node.type === `command:${command}`).at(-1)!;
      expect(created.binding).toBeTruthy();
      expect(created.awaited).toBe(false);
      expect(created.start).toBeLessThan(graph.nodes.find(node => node.id === renderId)!.start);
    }
    graph = addGeneralSceneCommand(graph, 'time');
    expect(graph.nodes.filter(node => node.type === 'command:time').map(node => node.binding))
      .toEqual(['currentTime', 'currentTime2']);
    expect(generalSceneCommandTemplate('node').requiredFields).toEqual([
      expect.objectContaining({ name: 'name', type: 'string', acceptsLiteral: true, acceptsReference: false }),
    ]);
    for (const command of ['material', 'materialParameters'] as const) {
      expect(generalSceneCommandTemplate(command).requiredFields).toEqual([
        expect.objectContaining({ name: 'object', type: 'string', acceptsLiteral: true, acceptsReference: true }),
      ]);
    }
    expect(generalSceneCommandTemplate('transform').requiredFields).toEqual([]);
    expect(generalSceneCommandTemplate('goToCameraView').requiredFields).toContainEqual(
      expect.objectContaining({ name: 'name', acceptsReference: true }),
    );
    expect(generalSceneCommandTemplate('setVariant').requiredFields.every(field => field.acceptsReference)).toBe(true);
  });

  it('connects constant result selectors through graph ports without inventing JavaScript members', () => {
    let graph = importGeneralSceneGraph(
      'const cameras = sceneCameras(); await selectSceneCamera("/Explicit"); ' +
      'const clock = time(); await setTime(1); const matrix = transform({}); await setTransform("/Mesh");',
      library,
    );
    const camera = graph.nodes.find(node => node.type === 'command:selectSceneCamera')!;
    const time = graph.nodes.find(node => node.type === 'command:setTime')!;
    const transform = graph.nodes.find(node => node.type === 'command:setTransform')!;
    const output = generalSceneResultOutput([0, 'path']);
    graph = setGeneralSceneLink(graph, { from: 'cameras', output, to: camera.id, input: 'path' });
    graph = setGeneralSceneLink(graph, { from: 'clock', output: 'result', to: time.id, input: 'time' });
    graph = setGeneralSceneLink(graph, { from: 'matrix', output: 'result', to: transform.id, input: 'matrix' });
    expect(graph.source).toContain('selectSceneCamera(cameras[0]["path"])');
    expect(graph.source).toContain('setTime(clock)');
    expect(graph.source).toContain('setTransform("/Mesh", matrix)');
    expect(graph.source).not.toContain('clock.result');
    expect(generalSceneGraphView(graph).nodes.find(node => node.id === 'cameras')?.outputs)
      .toContainEqual({ name: output, type: 'string' });
    expect(() => setGeneralSceneLink(graph, {
      from: 'cameras', output: generalSceneResultOutput([0, 'missing']), to: camera.id, input: 'path',
    })).toThrow(/Unknown|unavailable/);
    expect(() => removeGeneralSceneNode(graph, 'cameras')).toThrow(/referenced/);
    expect(() => moveGeneralSceneInstruction(graph, 'clock', 'cameras')).toThrow(GeneralSceneGraphError);
  });

  it('retains shared shader identity through a provable node lookup and validates alias edits/exposure', () => {
    let graph = importGeneralSceneGraph(
      'const surface = new StandardSurface(); const selected = node("surface"); ' +
      'selected.roughness = 0.4; expose(selected, "roughness");',
      library,
    );
    expect(graph.diagnostics).toEqual([]);
    expect(graph.nodes.find(node => node.id === 'selected')).toEqual(expect.objectContaining({
      aliasOf: 'surface', resultType: 'ND_surface',
    }));
    graph = setGeneralSceneValue(graph, 'selected', 'base_color', arr(lit(1), lit(0), lit(0)));
    expect(graph.source).toContain('selected.base_color = [1, 0, 0]');
    expect(generalSceneGraphView(graph).nodes.find(node => node.id === 'selected')?.outputs)
      .toContainEqual({ name: 'out', type: 'surfaceshader' });
    expect(() => removeGeneralSceneNode(graph, 'surface')).toThrow(/alias/);
    expect(() => addGeneralSceneCommand(graph, 'expose', { node: ref('surface'), input: lit('roughness') }))
      .toThrow(GeneralSceneGraphError);
    const connected = importGeneralSceneGraph(
      'const value = new Constant("float"); const surface = new StandardSurface(); ' +
      'surface.roughness = value; const selected = node("surface"); expose(selected, "roughness");',
      library,
    );
    expect(connected.diagnostics).toContainEqual(expect.objectContaining({ message: 'Cannot expose a connected input.' }));
  });

  it('keeps unresolved imported node handles explicit without fabricating a NodeDef', () => {
    const source = 'const paint = material("/World/Mesh"); const selected = node("importedSurface"); ' +
      'expose(selected, "roughness"); log(selected);';
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.editable).toBe(true);
    expect(graph.nodes.find(node => node.id === 'selected')?.resultType).toBeUndefined();
    expect(graph.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'warning', code: 'incomplete', message: expect.stringContaining('lookup/schema cannot be resolved'),
    }));
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    expect(() => addGeneralSceneProperty(graph, 'selected', 'roughness', lit(0.5))).toThrow(GeneralSceneGraphError);
    expect(() => addGeneralSceneCommand(graph, 'assign', { object: lit('/Mesh'), material: ref('selected') }))
      .toThrow(GeneralSceneGraphError);
  });

  it('supports runtime-shadowable query names but diagnoses subsequent calls to the shadowed function', () => {
    const graph = importGeneralSceneGraph(
      'const surface = new StandardSurface(); const node = node("surface"); ' +
      'const material = material("/Mesh"); const time = time(); await setTime(time); log(node, material);',
      library,
    );
    expect(graph.diagnostics.filter(diagnostic => diagnostic.severity === 'error')).toEqual([]);
    const shadowed = importGeneralSceneGraph('const time = time(); time();', library);
    expect(shadowed.diagnostics).toContainEqual(expect.objectContaining({ code: 'reference', message: expect.stringContaining('shadowed') }));
  });

  it.each([
    'const camera = sceneCameras(); await selectSceneCamera(camera[0].missing);',
    'const camera = sceneCameras(); await selectSceneCamera(camera[0]);',
    'const progress = stats(); await setTime(progress.missing);',
    'const matrix = transform({}); log(matrix[16]);',
    'const matrix = transform({unknown: 1});',
    'const matrix = transform({translate: [1, 2]});',
    'const matrix = transform({scale: "wrong"});',
    'const info = capabilities(); log(info.backend);',
    'const interval = timeline(); await setCameraTime(interval);',
    'await setTime(clock); const clock = time();',
    'const surface = new StandardSurface(); const selected = node("surface"); surface.roughness = selected;',
    'const paths = objects(); const particles = new ParticleSystem({prototype: paths});',
  ])('diagnoses invalid query access, type, helper values and dependencies without losing source: %s', source => {
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.diagnostics.some(diagnostic => diagnostic.severity === 'error')).toBe(true);
    expect(graph.editable).toBe(false);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });
});

describe('conservative general scene graph', () => {
  const engineLibrary = new ScriptLibrary([
    ...library.namedDefinitions, ...ScriptLibrary.fromXml([ENGINE_SHADER_LIBRARY_XML]).namedDefinitions,
  ]);

  it('round-trips resource results, shader activations, camera workflow and variants without executing them', () => {
    const source = `// imports are source only, not evaluated
const paint = await load("assets/paint.mtlx");
mesh = await importMesh("assets/mesh.usda", "/World/Mesh");
const velocity = await loadVelocityField("assets/wind.nvdb.gz", "velocity");
const flow = new Field(); flow.field = velocity;
mesh.deformers = [flow]; mesh.material = paint;
const surface = new StandardSurface();
expose(surface, "roughness", "Roughness");
await assign(mesh.path, surface);
const env = new EnvironmentShader(); await environment(env);
const image = new ImageShader(); await postprocess(image);
const lens = new LensShader(); await postprocess(lens);
const display = new AovShader(); await aov(display);
const custom = new CustomAovShader(); await aov(custom);
const filter = new LightFilterShader(); filter.lightPath = "/World/Spot"; await lightFilter(filter);
const sphere = new Sphere({material: surface});
const distribution = new ScatterShader();
distribution.surfacePath = sphere.path;
distribution.prototypePath = mesh.path;
const count = scatter(distribution);
await setTime(count);
await setLight("/World/Spot", {intensity: 3, color: [1, 0.8, 0.6]});
await saveCameraView("wide"); await goToCameraView("wide", 0.5);
await addCameraKeyframe(0); await removeCameraKeyframe(12);
await setVariant("/World/Mesh", "look", "paint");
await setMaterialParameters(mesh.path, {roughness: 0.2, enabled: true, tint: [1, 0, 0]});
await converge(0.5);
const samples = await render(1);
log("done", mesh.path, surface, count, samples, {tag: ["source-only", 1]});
check(true, "explicit literal assertion");
await save("paint.mtlx", paint);
`;
    const graph = importGeneralSceneGraph(source, engineLibrary);
    expect(graph.diagnostics).toEqual([]);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    expect(graph.nodes.find(node => node.id === 'mesh')?.binding).toBe('mesh');
    const view = generalSceneGraphView(graph);
    const exposure = graph.nodes.find(node => node.type === 'command:expose')!;
    expect(view.links).toContainEqual({ from: 'surface', output: '$node', to: exposure.id, input: 'node' });
    expect(view.nodes.find(node => node.id === 'mesh')?.outputs.map(output => output.name)).toEqual(['object', 'path']);
    const changed = setGeneralSceneValue(graph, 'mesh', 'url', lit('assets/replacement.usda'));
    expect(compileGeneralSceneGraph(changed)).toBe(source.replace('assets/mesh.usda', 'assets/replacement.usda'));
    expect(() => removeGeneralSceneNode(graph, 'mesh')).toThrow(/referenced|property writes/);
  });

  it('provides typed required fields and safe, atomic creation for the newly catalogued commands', () => {
    let graph = importGeneralSceneGraph(
      'const surface = new StandardSurface(); const env = new EnvironmentShader(); const image = new ImageShader(); ' +
      'const display = new AovShader(); const filter = new LightFilterShader(); const distribution = new ScatterShader();',
      engineLibrary,
    );
    const calls = [
      ['load', { path: lit('assets/paint.mtlx') }],
      ['load', { path: lit('assets/other.mtlx') }],
      ['importMesh', { url: lit('assets/mesh.usda'), primPath: lit('/Mesh') }],
      ['loadVelocityField', { url: lit('assets/wind.nvdb') }],
      ['assign', { object: ref('mesh', 'path'), material: ref('loadedMaterial') }],
      ['expose', { node: ref('surface'), input: lit('roughness') }],
      ['environment', { shader: ref('env') }],
      ['postprocess', { shader: ref('image') }],
      ['aov', { shader: ref('display') }],
      ['lightFilter', { shader: ref('filter') }],
      ['scatter', { shader: ref('distribution') }],
      ['converge', {}],
      ['setLight', { light: lit('/World/Spot') }],
      ['saveCameraView', { name: lit('wide') }],
      ['goToCameraView', { name: lit('wide') }],
      ['addCameraKeyframe', {}],
      ['removeCameraKeyframe', {}],
      ['setVariant', { path: ref('mesh', 'path'), set: lit('look'), variant: lit('blue') }],
      ['setMaterialParameters', { object: ref('mesh', 'path'), values: obj({ roughness: lit(0.3) }) }],
      ['log', { value0: lit('done'), value1: ref('mesh', 'path') }],
      ['check', { condition: lit(true), message: lit('chosen assertion') }],
    ] satisfies [string, Record<string, GeneralSceneValue>][];
    for (const [name, inputs] of calls) {
      expect(isGeneralSceneCommandName(name)).toBe(true);
      if (!isGeneralSceneCommandName(name)) throw new Error('Uncatalogued command');
      expect(validateGeneralSceneCommandInputs(graph, name, inputs)).toEqual([]);
      graph = addGeneralSceneCommand(graph, name, inputs);
    }
    expect(graph.nodes.filter(node => node.type === 'command:load').map(node => node.binding))
      .toEqual(['loadedMaterial', 'loadedMaterial2']);
    expect(generalSceneCommandTemplate('expose').requiredFields).toEqual([
      expect.objectContaining({ name: 'node', type: 'node', acceptsLiteral: false, acceptsReference: true }),
      expect.objectContaining({ name: 'input', type: 'string', acceptsLiteral: true, acceptsReference: false }),
    ]);
    expect(generalSceneCommandTemplate('setMaterialParameters').requiredFields).toContainEqual(
      expect.objectContaining({ name: 'values', type: 'object', acceptsLiteral: true, acceptsReference: false }),
    );
    expect(validateGeneralSceneCommandInputs(graph, 'importMesh', { url: lit('mesh.usda') }))
      .toContainEqual(expect.objectContaining({ severity: 'error', message: expect.stringContaining('primPath') }));
    const before = graph.source;
    expect(() => addGeneralSceneCommand(graph, 'environment', { shader: ref('surface') })).toThrow(GeneralSceneGraphError);
    expect(graph.source).toBe(before);
  });

  it('links imported handles through their real values and safely edits known mesh properties', () => {
    let graph = importGeneralSceneGraph(
      'const paint = await load("paint.mtlx"); const mesh = await importMesh("mesh.usda", "/Mesh"); ' +
      'const velocity = await loadVelocityField("wind.nvdb"); const flow = new Field(); await render(1);',
      library,
    );
    const render = graph.nodes.at(-1)!;
    graph = setGeneralSceneLink(graph, { from: 'paint', output: 'out', to: 'mesh', input: 'material' });
    graph = setGeneralSceneLink(graph, { from: 'velocity', output: 'field', to: 'flow', input: 'field' });
    expect(graph.source).toContain('mesh.material = paint;');
    expect(graph.source).toContain('flow.field = velocity;');
    expect(graph.source).not.toContain('velocity.field');
    expect(generalSceneGraphView(graph).nodes.find(node => node.id === 'mesh')?.optionalInputs)
      .toContainEqual(expect.objectContaining({ name: 'translate', type: 'vector3' }));
    expect(graph.types.find(type => type.id === 'command:importMesh')?.resultInputs)
      .toContainEqual(expect.objectContaining({ name: 'translate', default: [0, 0, 0] }));
    graph = addGeneralSceneCommand(graph, 'importMesh', {
      url: lit('other.usda'), primPath: lit('/Other'),
    }, { id: 'otherMesh', before: render.id });
    expect(graph.nodes.findIndex(node => node.id === 'otherMesh')).toBeLessThan(graph.nodes.findIndex(node => node.id === render.id));
    expect(() => addGeneralSceneProperty(graph, 'paint', 'roughness', lit(0.5))).toThrow(GeneralSceneGraphError);
    const invalid = importGeneralSceneGraph('const paint = await load("paint.mtlx"); paint.roughness = 1;', library);
    expect(invalid.diagnostics).toContainEqual(expect.objectContaining({ code: 'property', message: expect.stringContaining('schema is unknown') }));
  });

  it.each([
    'const mesh = importMesh("mesh.usda", "/Mesh");',
    'const grid = loadVelocityField("grid.nvdb");',
    'const paint = load("paint.mtlx");',
    'await importMesh("mesh.stl", "/Mesh");',
    'await importMesh("mesh.usda", "/");',
    'await loadVelocityField("grid.vdb");',
    'await loadVelocityField("grid.nvdb", "");',
    'await setLight("/Light", {color: [1, 2]});',
    'await setLight("/Light", {other: 1});',
    'await setLight("/Light", {filter: {pattern: "grid", scale: 0, rotation: 0, softness: 0.1}});',
    'await setMaterialParameters("/Mesh", {roughness: "wrong"});',
    'await setMaterialParameters("/Mesh", {color: []});',
    'await goToCameraView("wide", 31);',
    'await setVariant("/Mesh", "", "blue");',
    'await converge(0);',
    'check(1, "wrong");',
    'const value = new Constant("float"); await render(value.out);',
    'const surface = new StandardSurface(); await save("paint.mtlx", "paint.mtlx");',
    'const surface = new StandardSurface(); expose(surface.out, "roughness");',
    'const surface = new StandardSurface(); expose(surface, "missing");',
    'const surface = new StandardSurface(); expose(surface, "roughness"); expose(surface, "roughness");',
    'const value = new Constant("float"); const surface = new StandardSurface(); surface.roughness = value; expose(surface, "roughness");',
    'const value = new Constant("float"); const image = new ImageShader(); image.exposure = value; await postprocess(image);',
    'const mesh = await importMesh("mesh.usda", "/Mesh"); await scene("replacement.usda"); await setVisibility(mesh.path, false);',
  ])('diagnoses invalid new command arguments and resource lifetimes: %s', source => {
    const graph = importGeneralSceneGraph(source, engineLibrary);
    expect(graph.diagnostics.some(diagnostic => diagnostic.severity === 'error')).toBe(true);
    expect(graph.editable).toBe(false);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it.each([
    'log(stats());', 'check(1 < 2, "query");', 'variants("/Mesh");',
    'const camera = sceneCameras()[0];', 'const clock = time() + 1;',
    'const cameras = sceneCameras(); log(cameras[index]);',
    'const interval = timeline(); log(interval?.start);',
  ])('preserves query/expression statements as opaque without executing them: %s', source => {
    const graph = importGeneralSceneGraph(source, engineLibrary);
    expect(graph.nodes.some(node => node.kind === 'opaque')).toBe(true);
    expect(graph.editable).toBe(false);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('appends variadic log arguments without swallowing comments or introducing gaps', () => {
    let graph = importGeneralSceneGraph('log(/*empty*/); log("first" /*tail*/,);', library);
    const [first, second] = graph.nodes;
    graph = setGeneralSceneValue(graph, first!.id, 'value0', lit('begin'));
    graph = setGeneralSceneValue(graph, second!.id, 'value1', lit(2));
    expect(graph.source).toContain('log(/*empty*/"begin")');
    expect(graph.source).toContain('log("first", 2 /*tail*/,)');
    expect(() => setGeneralSceneValue(graph, first!.id, 'value2', lit(3))).toThrow(/gaps/);
  });

  it('round-trips and edits anonymous constructors in place without inventing handles or changing order', () => {
    const source = '// source order\nconst surface = new StandardSurface();\n' +
      'new Sphere({ material: surface, radius: .5 /*radius*/, });\nawait render(1);\nnew Cube();\n';
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.diagnostics).toEqual([]);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    const anonymous = graph.nodes.find(node => node.type === 'Sphere')!;
    expect(anonymous.anonymous).toBe(true);
    expect(generalSceneGraphView(graph).nodes.find(node => node.id === anonymous.id)?.outputs).toEqual([]);
    const resized = setGeneralSceneValue(graph, anonymous.id, 'radius', lit(0.7));
    expect(resized.source).toBe(source.replace('radius: .5', 'radius: 0.7'));
    const translated = setGeneralSceneValue(resized, anonymous.id, 'translate', arr(lit(1), lit(2), lit(3)));
    expect(translated.source).toContain('radius: 0.7, "translate": [1, 2, 3] /*radius*/,');
    expect(translated.nodes.map(node => node.id)).toEqual(graph.nodes.map(node => node.id));
    const cube = translated.nodes.find(node => node.type === 'Cube')!;
    const scaled = setGeneralSceneValue(translated, cube.id, 'scale', lit(2));
    expect(scaled.source).toContain('new Cube({"scale": 2});');
    expect(() => setGeneralSceneValue(graph, anonymous.id, 'radius', lit(0))).toThrow(GeneralSceneGraphError);
    expect(() => setGeneralSceneLink(graph, { from: anonymous.id, output: 'object', to: anonymous.id, input: 'material' })).toThrow(/named/);
    expect(() => moveGeneralSceneInstruction(graph, anonymous.id)).toThrow(GeneralSceneGraphError);
  });

  it('keeps incompleteness warnings nonblocking while required references are connected progressively', () => {
    let graph = importGeneralSceneGraph(
      'const a = new Sphere(); const b = new Cube(); const difference = new Difference(); ' +
      'const hair = new HairSystem(); const particles = new ParticleSystem(); const sdf = new Sdf();',
      library,
    );
    expect(graph.editable).toBe(true);
    expect(graph.diagnostics.filter(diagnostic => diagnostic.code === 'incomplete')).toHaveLength(6);
    expect(graph.diagnostics.every(diagnostic => diagnostic.severity === 'warning')).toBe(true);
    graph = setGeneralSceneLink(graph, { from: 'a', output: 'object', to: 'difference', input: 'base' });
    graph = setGeneralSceneLink(graph, { from: 'b', output: 'object', to: 'difference', input: 'tool' });
    graph = setGeneralSceneLink(graph, { from: 'a', output: 'object', to: 'hair', input: 'emitter' });
    graph = setGeneralSceneLink(graph, { from: 'b', output: 'object', to: 'particles', input: 'prototype' });
    graph = setGeneralSceneValue(graph, 'sdf', 'bounds', obj({
      min: arr(lit(-1), lit(-1), lit(-1)), max: arr(lit(1), lit(1), lit(1)),
    }));
    expect(graph.editable).toBe(true);
    expect(graph.diagnostics.filter(diagnostic => diagnostic.code === 'incomplete'))
      .toEqual([expect.objectContaining({ node: 'sdf', message: expect.stringContaining('Sdf.field') })]);
  });

  it('warns about incomplete render checkpoints even when later writes complete the final state', () => {
    const graph = importGeneralSceneGraph(
      'const a = new Sphere(); const b = new Cube(); const difference = new Difference(); ' +
      'await render(1); difference.base = a; difference.tool = b;',
      library,
    );
    expect(graph.editable).toBe(true);
    expect(graph.diagnostics.filter(diagnostic => diagnostic.code === 'incomplete')).toEqual([
      expect.objectContaining({ node: 'difference', message: expect.stringContaining('before command:render') }),
      expect.objectContaining({ node: 'difference', message: expect.stringContaining('before command:render') }),
    ]);
  });

  it('narrows bare command names from the internal catalogue and rejects inherited or nonstring names', () => {
    const catalogue = generalSceneGraphTypes(library).filter(type => type.kind === 'command');
    for (const type of catalogue) {
      const name: unknown = type.definition.className;
      expect(isGeneralSceneCommandName(name)).toBe(true);
      if (isGeneralSceneCommandName(name)) {
        expect(generalSceneCommandTemplate(name).type).toBe(type.id);
      }
    }
    for (const value of [
      'command:render', 'Render', '', 'unknown', 'toString', 'constructor', '__proto__',
      undefined, null, 0, true, {}, ['render'],
    ]) expect(isGeneralSceneCommandName(value)).toBe(false);
  });

  it('round-trips byte-for-byte, retains shared references, writes and effect order', () => {
    const source = '// texture resource and shared shader\r\n' +
      'const shader = new StandardSurface();\r\nshader.base_color = [0.2, .4, 0.8];\r\n' +
      'const mat = new Surfacematerial(); mat.surfaceshader = shader;\r\n' +
      'a = new Sphere({material: mat, radius: .7});\r\n' +
      'const b = new Cube({material: mat});\r\n' +
      'a.radius = 1; await render(4); a.radius = 2; await render(8);\r\n' +
      'await save("assets/final.png"); // exact trailing comment\r\n';
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.diagnostics).toEqual([]);
    expect(graph.editable).toBe(true);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    const view = generalSceneGraphView(graph);
    expect(view.links.filter(link => link.from === 'mat')).toHaveLength(2);
    expect(view.effectOrder).toEqual(graph.nodes.map(node => node.id));
    const changed = setGeneralSceneValue(graph, property(graph, 'a', 'radius', 1), 'radius', lit(3));
    expect(compileGeneralSceneGraph(changed)).toBe(source.replace('a.radius = 2', 'a.radius = 3'));
    expect(changed.nodes.map(node => node.id)).toEqual(graph.nodes.map(node => node.id));
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('uses scripting metadata for every scene family and the shader variants', () => {
    const catalogue = generalSceneGraphTypes(library);
    for (const name of [
      'Sphere', 'Cube', 'Cylinder', 'Cone', 'Capsule', 'Torus', 'Plane', 'Disk',
      'PointLight', 'DistantLight', 'Volume', 'Union', 'Difference', 'Intersection', 'Sdf',
      'Bend', 'Twist', 'Taper', 'Shear', 'Wave', 'Wind', 'Spherize', 'Field', 'Lattice',
      'ParticleSystem', 'HairSystem', 'ND_surface', 'ND_constant_float',
      'command:scene', 'command:setCamera', 'command:setTime', 'command:render', 'command:save', 'command:video',
    ]) expect(catalogue.some(type => type.id === name), name).toBe(true);
    expect(catalogue.find(type => type.id === 'Sphere')!.definition.inputs.find(input => input.name === 'radius')!.default).toBe(0.5);
    expect(catalogue.find(type => type.id === 'ND_constant_float')!.variant).toBe('float');
    expect(Object.isFrozen(catalogue[0]!.definition.inputs)).toBe(true);
  });

  it('imports all editable scene constructors and nested deformer links', () => {
    const source = `
const surface = new StandardSurface();
const a = new Sphere({ material: surface, radius: 1 });
const b = new Cube();
const sun = new DistantLight({ intensity: 2, color: [1, 0.9, 0.8] });
const lamp = new PointLight({ intensity: 20 });
const fog = new Volume({ material: "fog.mtlx", height: 3 });
const bend = new Bend({ angle: 12 });
const twist = new Twist({ angle: 20 });
const position = new Position();
const field = new Field({ field: position.out });
a.deformers = [bend, twist];
const union = new Union({ base: a, tool: b });
const difference = new Difference({ base: a, tool: b });
const intersection = new Intersection({ base: a, tool: b });
const sdf = new Sdf({ bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, resolution: 32 });
const particles = new ParticleSystem({ prototype: a, count: 128 });
const hair = new HairSystem({ emitter: a, material: surface, density: 100 });
`;
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.diagnostics).toEqual([
      expect.objectContaining({ severity: 'warning', code: 'incomplete', node: 'sdf', message: expect.stringContaining('Sdf.field') }),
    ]);
    const view = generalSceneGraphView(graph);
    expect(view.links).toContainEqual({
      from: 'twist', output: 'deformer', to: 'a', input: 'deformers/1',
    });
    const changed = setGeneralSceneLink(graph, {
      from: 'bend', output: 'deformer', to: property(graph, 'a', 'deformers'), input: 'deformers/1',
    });
    expect(compileGeneralSceneGraph(changed)).toContain('a.deformers = [bend, bend]');
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('preserves scene, camera, time, render and export commands as ordered operations', () => {
    const source = `
await scene("scene.usda");
await setCamera({ eye: [3, 2, 1], target: [0, 0, 0], fov: 50 });
await setTime(12);
render.backend = "pathtracing";
render.depth = 8;
render.resolution = "1024x768";
await render(16);
await save("frame.png");
await setTime(24);
await setTransform("/World/Cube", [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
await setVisibility("/World/Cube", false);
await selectSceneCamera("/World/Camera");
await setCameraTime(24);
await video("animation.webm", { start: 0, end: 24 });
await capture("still.png", { samples: 8 });
`;
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.diagnostics).toEqual([]);
    const camera = graph.nodes.find(node => node.type === 'command:setCamera')!;
    const changed = setGeneralSceneValue(graph, camera.id, 'camera/fov', lit(60));
    expect(compileGeneralSceneGraph(changed)).toBe(source.replace('fov: 50', 'fov: 60'));
    expect(changed.nodes.map(node => node.id)).toEqual(graph.nodes.map(node => node.id));
    expect(() => setGeneralSceneValue(graph, property(graph, 'render', 'depth'), 'depth', lit(999)))
      .toThrow(GeneralSceneGraphError);
  });

  it('performs atomic CRUD without reordering or cascading, and preserves surviving IDs', () => {
    let graph = importGeneralSceneGraph('const a = new Sphere();\nawait render(2);', library);
    const renderId = graph.nodes[1]!.id;
    graph = addGeneralSceneNode(graph, { type: 'ND_surface', id: 'shared', before: 'a' });
    expect(graph.nodes.find(node => node.type === 'command:render')!.id).toBe(renderId);
    graph = setGeneralSceneLink(graph, { from: 'shared', output: 'out', to: 'a', input: 'material' });
    const write = property(graph, 'a', 'material');
    expect(compileGeneralSceneGraph(graph)).toContain('a.material = shared.out;');
    expect(() => removeGeneralSceneNode(graph, 'shared')).toThrow(/referenced/);
    graph = removeGeneralSceneLink(graph, write, 'material');
    expect(graph.nodes.some(node => node.id === write)).toBe(false);
    graph = removeGeneralSceneNode(graph, 'shared');
    expect(graph.nodes.find(node => node.type === 'command:render')!.id).toBe(renderId);
    graph = addGeneralSceneNode(graph, { type: 'Cube', id: 'b', inputs: { size: lit(2) }, before: renderId });
    const b = graph.nodes.find(node => node.id === 'b')!;
    expect(b.start).toBeLessThan(graph.nodes.find(node => node.id === renderId)!.start);
    graph = addGeneralSceneNode(graph, { type: 'command:save', inputs: { filename: lit('final.usda') } });
    expect(compileGeneralSceneGraph(graph)).toContain('await save("final.usda");');
    graph = addGeneralSceneProperty(graph, 'render', 'depth', lit(12), renderId);
    expect(compileGeneralSceneGraph(graph)).toContain('render.depth = 12;');
    graph = addGeneralSceneProperty(graph, 'b', 'size', lit(3));
    expect(compileGeneralSceneGraph(graph)).toContain('b.size = 3;');
    const snapshot = compileGeneralSceneGraph(graph);
    expect(() => addGeneralSceneNode(graph, { type: 'Cube', id: 'b' })).toThrow(/Duplicate/);
    expect(() => setGeneralSceneValue(graph, 'b', 'size', lit(-5))).toThrow();
    expect(compileGeneralSceneGraph(graph)).toBe(snapshot);
  });

  it('creates explicit shader variants, edits constructor literals and unlinks with a replacement', () => {
    let graph = importGeneralSceneGraph('', library);
    graph = addGeneralSceneNode(graph, { type: 'ND_constant_float', id: 'roughness', inputs: { value: lit(0.3) } });
    graph = addGeneralSceneNode(graph, { type: 'ND_surface', id: 'surface', inputs: { roughness: ref('roughness', 'out') } });
    expect(compileGeneralSceneGraph(graph)).toContain('new Constant("float")');
    const write = property(graph, 'surface', 'roughness');
    graph = removeGeneralSceneLink(graph, write, 'roughness', lit(0.6));
    expect(compileGeneralSceneGraph(graph)).toContain('surface.roughness = 0.6');
    graph = addGeneralSceneNode(graph, { type: 'Sphere', id: 'ball', inputs: { radius: lit(1), translate: arr(lit(0), lit(1), lit(0)) } });
    graph = setGeneralSceneValue(graph, 'ball', 'radius', lit(2));
    expect(graph.nodes.find(node => node.id === 'ball')!.inputs.radius).toEqual(lit(2));
    expect(() => removeGeneralSceneLink(graph, 'ball', 'radius')).toThrow(/explicit replacement/);
  });

  it.each([
    'globalThis.__graphExecuted = (() => true)();',
    'for (;;) { throw new Error("never"); }',
    'const sdf = new Sdf({ field: p => Math.hypot(...p) - 1 });',
    'const a = new Sphere({ radius: Math.random() });',
    'const a = new Sphere({ radius: 1, radius: 2 });',
    'const a = new Sphere({ ...options });',
    'const a = new Sphere(); a["radius"] = 2;',
    'const a = new Sphere(); const alias = a;',
    'if (true) await save("x.png");',
    'await arbitraryHostCall();',
    'const a = new Sphere(), b = new Cube();',
    'const a = new Sphere(); a.deform = (p) => p;',
    'const a = new Sphere({ translate: [1,,3] });',
    'const a = new Sphere({ radius: 1e999 });',
  ])('keeps unsupported JS intact and makes every edit fail safely: %s', source => {
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.editable).toBe(false);
    expect(graph.nodes.some(node => node.kind === 'opaque')).toBe(true);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    expect(validateGeneralSceneGraph(graph).some(diagnostic => diagnostic.code === 'opaque')).toBe(true);
    expect(() => addGeneralSceneNode(graph, { type: 'Sphere', id: 'newBall' })).toThrow(/read-only/);
    expect(() => removeGeneralSceneNode(graph, graph.nodes[0]!.id)).toThrow(/read-only/);
    expect(() => setGeneralSceneValue(graph, graph.nodes[0]!.id, 'radius', lit(2))).toThrow(/read-only/);
    expect(generalSceneGraphView(graph).nodes.every(node => !node.editable)).toBe(true);
    expect((globalThis as Record<string, unknown>).__graphExecuted).toBeUndefined();
  });

  it.each([
    ['const a = new Sphere({ material: missing });', 'reference'],
    ['const a = new Sphere({ radius: "bad" });', 'type'],
    ['const a = new Sphere({ imaginary: 4 });', 'property'],
    ['a = new Sphere(); a = new Cube();', 'duplicate'],
    ['const a = new Sphere({ material: b }); const b = new StandardSurface();', 'order'],
    ['const a = new Sphere(); const b = new Cube({ material: a });', 'type'],
    ['const a = new Sphere(); a.material = a;', 'cycle'],
    ['const a = new Constant(); const b = new StandardSurface(); b.base_color = a.missing;', 'reference'],
    ['const a = new Separate(); const b = new StandardSurface(); b.roughness = a;', 'reference'],
    ['render.backend = "unknown";', 'type'],
    ['render.depth = -1;', 'type'],
    ['const a = new Sphere({ translate: [0, 1] });', 'type'],
    ['const a = new Sphere(); a.deformers = [a];', 'type'],
    ['const a = new HairSystem({ emitter: { nested: missing } });', 'reference'],
    ['const a = new Union({ base: {} });', 'type'],
    ['const a = new PointLight(); const b = new Union({ base: a });', 'type'],
    ['const a = new Volume(); const b = new HairSystem({ emitter: a });', 'type'],
    ['const a = new Cube(); const b = new ParticleSystem({ collider: a });', 'type'],
    ['const a = new ParticleSystem(); const b = new Union({ base: a });', 'type'],
    ['await scene();', 'type'],
    ['await video("animation.webm");', 'type'],
    ['const a = new Sphere(); const b = new Union({ base: a.object });', 'reference'],
    ['const a = new Field({ field: [1, 0, 0] });', 'type'],
    ['const a = new Sphere({ translate: 1 });', 'type'],
  ])('diagnoses invalid static graphs without destroying source: %s', (source, code) => {
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.editable).toBe(false);
    expect(validateGeneralSceneGraph(graph).some(diagnostic => diagnostic.code === code)).toBe(true);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('refuses introduced cycles, forward references, bad outputs and injection atomically', () => {
    const graph = importGeneralSceneGraph(
      'const a = new Union(); const b = new Union(); a.base = b;', library,
    );
    expect(graph.diagnostics.every(diagnostic => diagnostic.severity === 'warning' && diagnostic.code === 'incomplete')).toBe(true);
    expect(graph.editable).toBe(true);
    expect(() => setGeneralSceneLink(graph, { from: 'a', output: 'object', to: 'b', input: 'base' })).toThrow();
    expect(() => setGeneralSceneLink(graph, { from: 'a', output: 'bogus', to: 'b', input: 'base' })).toThrow(/Unknown output/);
    expect(() => addGeneralSceneNode(graph, { type: 'Sphere', id: 'x; execute()' })).toThrow();
    expect(() => setGeneralSceneValue(graph, 'a', 'base', ref('b; execute()'))).toThrow();
    expect(() => addGeneralSceneNode(graph, { type: 'Sphere', id: 'render' })).toThrow();
    expect(() => setGeneralSceneValue(graph, 'a', 'base', ref('b')))
      .toThrow(); // added immediately after a, before b is available
    expect(compileGeneralSceneGraph(graph)).toBe('const a = new Union(); const b = new Union(); a.base = b;');
  });

  it('refuses syntax errors explicitly, and does not freeze shared runtime metadata', () => {
    expect(() => importGeneralSceneGraph('const = ;', library)).toThrow(GeneralSceneGraphError);
    generalSceneGraphTypes(library);
    expect(Object.isFrozen(library.resolve('standard_surface'))).toBe(false);
    const graph = importGeneralSceneGraph('const a = new Sphere(); // trailing comment', library);
    const added = addGeneralSceneNode(graph, { type: 'Cube', id: 'b' });
    expect(added.nodes.some(node => node.id === 'b')).toBe(true);
    expect(Object.isFrozen(graph.nodes[0]!.inputs)).toBe(true);
  });

  it('round-trips the existing script corpus without running or silently dropping unsupported code', () => {
    for (const filename of [
      'p8-primitives.js', 'p15-boolean-operations.js', 'p17-emissive-volume.js',
      'p18-deformers.js', 'p20-waterfall.js', 'p21-short-fur.js',
      'p25-scene-graph.js', 'p26-camera-motion.js', 'sdf-studio.js',
    ]) {
      const source = readFileSync(fileURLToPath(new URL(`../../examples/scripts/${filename}`, import.meta.url)), 'utf8');
      const graph = importGeneralSceneGraph(source, library);
      expect(compileGeneralSceneGraph(graph), filename).toBe(source);
      if (graph.nodes.some(node => node.kind === 'opaque')) {
        expect(graph.editable, filename).toBe(false);
        expect(graph.diagnostics.some(diagnostic => diagnostic.code === 'opaque'), filename).toBe(true);
      }
    }
  });

  it('imports the P30bis integration example with matching shader metadata and preserves it when metadata is absent', () => {
    const source = readFileSync(fileURLToPath(new URL('../../examples/scripts/p30bis-graphe-scene.js', import.meta.url)), 'utf8');
    const exampleLibrary = ScriptLibrary.fromXml([`<materialx version="1.39">
      <nodedef name="ND_standard_surface" node="standard_surface">
        <input name="base_color" type="color3" value="1, 1, 1" />
        <input name="specular_roughness" type="float" value="0.2" />
        <input name="metalness" type="float" value="0" />
        <output name="out" type="surfaceshader" />
      </nodedef>
    </materialx>`]);
    const graph = importGeneralSceneGraph(source, exampleLibrary);
    expect(graph.editable).toBe(true);
    expect(graph.diagnostics).toEqual([]);
    expect(graph.nodes).toHaveLength(19);
    expect(graph.nodes.filter(node => node.kind === 'create')).toHaveLength(8);
    expect(graph.nodes.filter(node => node.kind === 'property')).toHaveLength(8);
    const view = generalSceneGraphView(graph);
    expect(view.links).toHaveLength(4);
    expect(view.links.filter(link => link.from === 'blue').map(link => link.to)).toEqual(['ball', 'box']);
    expect(graph.nodes.find(node => node.type === 'command:setCamera')!.awaited).toBe(false);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    const changed = setGeneralSceneValue(graph, 'ball', 'radius', lit(0.7));
    expect(compileGeneralSceneGraph(changed)).toBe(source.replace('radius: 0.55', 'radius: 0.7'));
    const incomplete = importGeneralSceneGraph(source, library);
    expect(incomplete.diagnostics.some(diagnostic => diagnostic.code === 'property' &&
      diagnostic.message.includes('specular_roughness'))).toBe(true);
    const missing = importGeneralSceneGraph(source);
    expect(missing.editable).toBe(false);
    expect(missing.diagnostics.some(diagnostic => diagnostic.code === 'opaque')).toBe(true);
    expect(compileGeneralSceneGraph(missing)).toBe(source);
  });

  it('reorders independent instructions with stable IDs, trivia and safe statement boundaries', () => {
    const source = '// header\r\nconst a = new Sphere()\r\n// after a\r\n' +
      'const b = new Cube(); // after b\r\n' +
      'const c = new Torus(); // EOF comment';
    const graph = importGeneralSceneGraph(source, library);
    const moved = reorderGeneralSceneInstructions(graph, ['c', 'a', 'b']);
    expect(moved.nodes.map(node => node.id)).toEqual(['c', 'a', 'b']);
    expect(compileGeneralSceneGraph(moved)).toBe('// header\r\n' +
      'const c = new Torus(); // EOF comment\n' +
      'const a = new Sphere()\r\n// after a\r\n' +
      'const b = new Cube(); // after b\r\n');
    expect(moved.diagnostics).toEqual([]);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    const end = moveGeneralSceneInstruction(moved, 'c');
    expect(end.nodes.map(node => node.id)).toEqual(['a', 'b', 'c']);
    const back = moveGeneralSceneInstruction(end, 'c', 'a');
    expect(back.nodes.map(node => node.id)).toEqual(['c', 'a', 'b']);
    expect(moveGeneralSceneInstruction(back, 'c', 'c')).toBe(back);
    expect(reorderGeneralSceneInstructions(back, ['c', 'a', 'b'])).toBe(back);
  });

  it('preserves operation IDs and refuses dependency and same-target write inversions atomically', () => {
    const graph = importGeneralSceneGraph(
      'const a = new Sphere(); a.radius = 1; const b = new Cube(); a.radius = 2;', library,
    );
    const [create, first, independent, second] = graph.nodes.map(node => node.id) as [string, string, string, string];
    const reordered = reorderGeneralSceneInstructions(graph, [independent, create, first, second]);
    expect(reordered.nodes.map(node => node.id)).toEqual([independent, create, first, second]);
    expect(() => reorderGeneralSceneInstructions(graph, [first, create, independent, second])).toThrow(/dependency/);
    expect(() => reorderGeneralSceneInstructions(graph, [create, second, independent, first])).toThrow(/dependency/);
    expect(() => moveGeneralSceneInstruction(graph, create)).toThrow(/dependency/);
    expect(compileGeneralSceneGraph(graph)).toBe('const a = new Sphere(); a.radius = 1; const b = new Cube(); a.radius = 2;');
  });

  it('conservatively protects transitive and shared reference components', () => {
    const graph = importGeneralSceneGraph(
      'const shader = new StandardSurface(); const mat = new Surfacematerial(); ' +
      'mat.surfaceshader = shader; const a = new Sphere({ material: mat }); ' +
      'const b = new Cube({ material: mat }); shader.roughness = 0.3;', library,
    );
    expect(() => moveGeneralSceneInstruction(graph, 'b', 'a')).toThrow(/shared dependency/);
    const write = property(graph, 'shader', 'roughness');
    expect(() => moveGeneralSceneInstruction(graph, write, 'a')).toThrow(/shared dependency/);
    expect(() => moveGeneralSceneInstruction(graph, 'shader', 'b')).toThrow(/shared dependency/);
  });

  it.each([
    'await render(2);',
    'await save("frame.png");',
    'await setTime(12);',
    'setCamera({ eye: [3, 2, 1], target: [0, 0, 0] });',
    'render.depth = 8;',
  ])('treats effects as barriers, including non-awaited commands: %s', effect => {
    const graph = importGeneralSceneGraph(`const a = new Sphere(); ${effect} const b = new Cube();`, library);
    expect(() => moveGeneralSceneInstruction(graph, 'b', 'a')).toThrow(/barrier/);
    expect(() => moveGeneralSceneInstruction(graph, graph.nodes[1]!.id, 'a')).toThrow(/barrier/);
    expect(() => moveGeneralSceneInstruction(graph, 'a')).toThrow(/barrier/);
  });

  it('rejects malformed permutations, unknown move targets and locked code', () => {
    const graph = importGeneralSceneGraph('const a = new Sphere(); const b = new Cube();', library);
    for (const order of [[], ['a'], ['a', 'a'], ['a', 'missing'], ['a', 'b', 'extra']]) {
      expect(() => reorderGeneralSceneInstructions(graph, order)).toThrow(/permutation/);
    }
    expect(() => moveGeneralSceneInstruction(graph, 'missing')).toThrow(/Unknown node/);
    expect(() => moveGeneralSceneInstruction(graph, 'a', 'missing')).toThrow(/Unknown node/);
    const opaque = importGeneralSceneGraph('for (;;) {}', library);
    expect(() => reorderGeneralSceneInstructions(opaque, opaque.nodes.map(node => node.id))).toThrow(/read-only/);
  });

  it('exposes editable nested record/array leaves without losing nested reference ports', () => {
    const graph = importGeneralSceneGraph(`
const bend = new Bend({ keyframes: [
  { time: 0, angle: 0 }, { time: 24, angle: 20 }
] });
const a = new Sphere({ deformers: [bend] });
await setCamera({ eye: [3, 2, 1], target: [0, 0, 0], fov: 50, projection: "perspective" });
await video("clip.webm", { start: 0, end: 24, samples: 2 });
`, library);
    const camera = graph.nodes.find(node => node.type === 'command:setCamera')!;
    const view = generalSceneGraphView(graph);
    const cameraInputs = view.nodes.find(node => node.id === camera.id)!.inputs;
    expect(cameraInputs).toContainEqual({ name: 'camera/fov', type: 'float', value: 50, widget: { kind: 'number' } });
    expect(cameraInputs).toContainEqual({ name: 'camera/eye', type: 'array', value: [3, 2, 1], widget: { kind: 'text' } });
    expect(cameraInputs).toContainEqual({
      name: 'camera/projection', type: 'string', value: 'perspective', widget: { kind: 'text' },
    });
    const bendInputs = view.nodes.find(node => node.id === 'bend')!.inputs;
    expect(bendInputs.some(input => input.name === 'keyframes/1/angle' && input.value === 20)).toBe(true);
    expect(view.nodes.find(node => node.id === 'a')!.inputs.filter(input => input.name === 'deformers/0')).toHaveLength(1);
    expect(view.links).toContainEqual({ from: 'bend', output: 'deformer', to: 'a', input: 'deformers/0' });
    const changed = setGeneralSceneValue(graph, camera.id, 'camera/fov', lit(65));
    expect(compileGeneralSceneGraph(changed)).toBe(graph.source.replace('fov: 50', 'fov: 65'));
    const keyframed = setGeneralSceneValue(graph, 'bend', 'keyframes/1/angle', lit(35));
    expect(compileGeneralSceneGraph(keyframed)).toBe(graph.source.replace('time: 24, angle: 20', 'time: 24, angle: 35'));
  });

  it('keeps locked documents non-editable even when nested literal fields can be displayed', () => {
    const graph = importGeneralSceneGraph(
      'await setCamera({ eye: [1, 2, 3], target: [0, 0, 0], fov: 50 }); for (;;) {}', library,
    );
    const view = generalSceneGraphView(graph);
    expect(view.nodes[0]!.inputs.some(input => input.name === 'camera/fov')).toBe(true);
    expect(view.nodes.every(node => !node.editable)).toBe(true);
  });

  it.each([
    'const a = new Sphere({ radius: 0 });',
    'const a = new Cube({ size: 0 });',
    'const a = new Cylinder({ height: 0 });',
    'const a = new Cone({ radius: 0 });',
    'const a = new Capsule({ height: 0 });',
    'const a = new Torus({ minorRadius: 0 });',
    'const a = new Disk({ radius: 0 });',
    'const a = new Plane({ width: 0 });',
    'const a = new Volume({ length: 0 });',
    'const a = new PointLight({ radius: 0 });',
    'const a = new DistantLight({ color: [1, -0.1, 1] });',
    'const a = new Plane({ maxEdgeLength: 0.1, maxScreenEdgeLength: 2 });',
    'const a = new Sphere(); a.radius = 0; a.radius = 1;',
    'const a = new Bend({ min: 2, max: 3 });',
    'const a = new Bend({ falloff: 2 });',
    'const a = new Spherize({ strength: 2 });',
    'const a = new Field({ samples: 1 });',
    'const a = new Lattice({ dimensions: [2, 2, 9] });',
    'const a = new Bend({ keyframes: [{ time: 1, angle: 0 }, { time: 0, angle: 2 }] });',
    'const a = new HairSystem({ waviness: 2 });',
    'const a = new Sdf({ bounds: { min: [0, 0, 0], max: [0, 1, 1] } });',
    'const a = new ParticleSystem({ restitution: 2 });',
    'const a = new ParticleSystem({ count: 64 });',
    'const a = new ParticleSystem({ size: 0 });',
  ])('reuses pure runtime validators for supplied values without executing: %s', source => {
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.editable).toBe(false);
    expect(graph.diagnostics.some(diagnostic => diagnostic.message.startsWith('Runtime validation:'))).toBe(true);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
  });

  it('rejects invalid geometry atomically through set/add, using private defaults only', () => {
    const graph = importGeneralSceneGraph('const a = new Sphere();', library);
    expect(graph.diagnostics).toEqual([]);
    expect(graph.nodes[0]!.inputs).toEqual({});
    expect(compileGeneralSceneGraph(graph)).toBe('const a = new Sphere();');
    expect(() => setGeneralSceneValue(graph, 'a', 'radius', lit(0))).toThrow(GeneralSceneGraphError);
    expect(() => addGeneralSceneNode(graph, { type: 'Sphere', id: 'bad', inputs: { radius: lit(0) } })).toThrow();
    expect(() => addGeneralSceneProperty(graph, 'a', 'radius', lit(0))).toThrow();
    const changed = setGeneralSceneValue(graph, 'a', 'radius', lit(0.75));
    expect(compileGeneralSceneGraph(changed)).toBe('const a = new Sphere();\na.radius = 0.75;\n');
    expect(changed.nodes[0]!.inputs).toEqual({});
    expect(compileGeneralSceneGraph(graph)).toBe('const a = new Sphere();');
  });

  it('uses sequential snapshots, allows supported zero settings, and does not require missing properties', () => {
    const source = `
const plane = new Plane({ maxEdgeLength: 0, maxScreenEdgeLength: 0 });
const lamp = new PointLight({ intensity: 0, exposure: -1 });
const bend = new Bend();
bend.max = 4;
bend.min = 2;
const hair = new HairSystem();
const sdf = new Sdf();
const particles = new ParticleSystem({ count: 64, lifetime: 0.5 });
`;
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.diagnostics.filter(diagnostic => diagnostic.severity === 'error')).toEqual([]);
    expect(graph.diagnostics.filter(diagnostic => diagnostic.code === 'incomplete')).toHaveLength(4);
    expect(graph.editable).toBe(true);
    expect(compileGeneralSceneGraph(graph)).toBe(source);
    expect(graph.nodes.find(node => node.id === 'hair')!.inputs).toEqual({});
    expect(graph.nodes.find(node => node.id === 'sdf')!.inputs).toEqual({});
    const updated = setGeneralSceneValue(graph, 'bend', 'keyframes', arr(
      { kind: 'record', entries: { time: lit(0), angle: lit(0) } },
      { kind: 'record', entries: { time: lit(24), angle: lit(20) } },
    ));
    expect(updated.editable).toBe(true);
  });

  it('validates particle snapshots at frame effects, not only after the final correction', () => {
    const source = 'const a = new ParticleSystem({ count: 64 }); await render(2); a.lifetime = 0.5;';
    expect(importGeneralSceneGraph(source, library).diagnostics.some(diagnostic =>
      diagnostic.message.includes('enough slots'))).toBe(true);
  });

  it.each([
    ['Difference', 'base', 'tool'],
    ['HairSystem', 'emitter', undefined],
    ['ParticleSystem', 'prototype', undefined],
  ] as const)('supports empty reference ports and incremental or atomic creation of %s', (type, first, second) => {
    const original = importGeneralSceneGraph('const a = new Sphere(); const b = new Cube(); await render(2);', library);
    const before = original.nodes.find(node => node.type === 'command:render')!.id;
    let graph = addGeneralSceneNode(original, { type, id: 'operation', before });
    const created = graph.nodes.find(node => node.id === 'operation')!;
    expect(created.inputs).toEqual({});
    const view = generalSceneGraphView(graph).nodes.find(node => node.id === 'operation')!;
    expect(view.inputs).toContainEqual({ name: first, type: 'object' });
    expect(view.optionalInputs?.some(input => input.name === first)).toBe(false);
    expect(compileGeneralSceneGraph(graph)).toContain(`new ${type}()`);
    graph = setGeneralSceneLink(graph, { from: 'a', output: 'object', to: 'operation', input: first });
    if (second) graph = setGeneralSceneLink(graph, { from: 'b', output: 'object', to: 'operation', input: second });
    expect(graph.diagnostics).toEqual([]);
    expect(compileGeneralSceneGraph(graph)).toContain(`operation.${first} = a;`);
    const inputs: Record<string, GeneralSceneValue> = { [first]: ref('a') };
    if (second) inputs[second] = ref('b');
    const atomic = addGeneralSceneNode(original, { type, id: 'operation', inputs, before });
    expect(atomic.diagnostics).toEqual([]);
    expect(atomic.nodes.find(node => node.id === 'operation')!.inputs).toEqual(inputs);
    expect(() => addGeneralSceneNode(original, {
      type, id: 'operation', inputs: { [first]: ref('missing') }, before,
    })).toThrow();
    expect(original.nodes.some(node => node.id === 'operation')).toBe(false);
  });

  it.each([
    ['scene', { entry: lit('assets/chosen.usda') }],
    ['setCamera', {}],
    ['setTime', {}],
    ['render', {}],
    ['save', { filename: lit('chosen.png') }],
    ['video', { filename: lit('chosen.webm') }],
    ['capture', { filename: lit('chosen.png') }],
    ['setTransform', { object: ref('a', 'path') }],
    ['setVisibility', { object: ref('a', 'path') }],
    ['selectSceneCamera', { path: lit('/World/SelectedCamera') }],
    ['setCameraTime', {}],
  ] as const)('creates %s with editable presets and explicit resource choices, never execution', (command, inputs) => {
    const graph = importGeneralSceneGraph('const a = new Sphere();', library);
    const added = addGeneralSceneCommand(graph, command, inputs);
    expect(added.editable).toBe(true);
    expect(added.diagnostics).toEqual([]);
    const node = added.nodes.find(candidate => candidate.type === `command:${command}`)!;
    expect(node.awaited).toBe(true);
    expect(node.id.startsWith('@')).toBe(true);
    expect(generalSceneGraphView(added).nodes.find(candidate => candidate.id === node.id)!.editable).toBe(true);
    expect(compileGeneralSceneGraph(graph)).toBe('const a = new Sphere();');
  });

  it('exposes missing choices without fabricating file, scene, camera or target identities', () => {
    expect(generalSceneCommandTemplate('scene').required).toEqual(['entry']);
    expect(generalSceneCommandTemplate('save').required).toEqual(['filename']);
    expect(generalSceneCommandTemplate('video').required).toEqual(['filename']);
    expect(generalSceneCommandTemplate('setTransform').required).toEqual(['object']);
    expect(generalSceneCommandTemplate('selectSceneCamera').required).toEqual(['path']);
    expect(generalSceneCommandTemplate('render').required).toEqual([]);
    expect(generalSceneCommandTemplate('save').inputs).toEqual({});
    expect(Object.isFrozen(generalSceneCommandTemplate('setCamera').inputs.camera)).toBe(true);
    const graph = importGeneralSceneGraph('', library);
    for (const command of ['scene', 'save', 'video', 'capture', 'setTransform', 'setVisibility', 'selectSceneCamera'] as const) {
      expect(() => addGeneralSceneCommand(graph, command)).toThrow(/Explicit command argument required/);
    }
    expect(compileGeneralSceneGraph(graph)).toBe('');
  });

  it('merges supplied camera/video fields with valid presets, keeps placement, and validates later edits', () => {
    const graph = importGeneralSceneGraph('const a = new Sphere(); await render(2);', library);
    const before = graph.nodes[1]!.id;
    const cameraGraph = addGeneralSceneCommand(graph, 'setCamera', {
      camera: { kind: 'record', entries: { fov: lit(60) } },
    }, { before, awaited: false });
    const camera = cameraGraph.nodes.find(node => node.type === 'command:setCamera')!;
    expect(camera.start).toBeLessThan(cameraGraph.nodes.find(node => node.id === before)!.start);
    expect(camera.awaited).toBe(false);
    expect(camera.inputs.camera).toMatchObject({
      kind: 'record', entries: { fov: lit(60), eye: arr(lit(3), lit(2), lit(4)), target: arr(lit(0), lit(0), lit(0)) },
    });
    expect(() => setGeneralSceneValue(cameraGraph, camera.id, 'camera/fov', lit(0))).toThrow();
    expect(() => addGeneralSceneCommand(graph, 'setCamera', {
      camera: { kind: 'record', entries: { eye: arr(lit(1), lit(2)) } },
    })).toThrow();
    const videoGraph = addGeneralSceneCommand(graph, 'video', {
      filename: lit('chosen.mp4'), options: { kind: 'record', entries: { end: lit(48) } },
    });
    const video = videoGraph.nodes.find(node => node.type === 'command:video')!;
    expect(video.inputs.options).toMatchObject({
      kind: 'record', entries: { start: lit(0), end: lit(48), fps: lit(24), samples: lit(1) },
    });
    expect(() => setGeneralSceneValue(videoGraph, video.id, 'options/end', lit(-1))).toThrow();
  });

  it('appends absent command arguments without losing original comments, commas or IDs', () => {
    const source = 'const shader = new StandardSurface(); await render(/*keep*/); await save("chosen.mtlx", shader /*tail*/,);';
    const graph = importGeneralSceneGraph(source, library);
    expect(graph.diagnostics).toEqual([]);
    const render = graph.nodes.find(node => node.type === 'command:render')!;
    const changed = setGeneralSceneValue(graph, render.id, 'samples', lit(4));
    expect(compileGeneralSceneGraph(changed)).toBe(source.replace('render(/*keep*/)', 'render(/*keep*/4)'));
    expect(changed.nodes.map(node => node.id)).toEqual(graph.nodes.map(node => node.id));
    const saveGraph = importGeneralSceneGraph('const shader = new StandardSurface(); await save("chosen.png" /*tail*/,);', library);
    const save = saveGraph.nodes.find(node => node.type === 'command:save')!;
    const linked = setGeneralSceneLink(saveGraph, { from: 'shader', output: 'out', to: save.id, input: 'material' });
    expect(compileGeneralSceneGraph(linked)).toContain('save("chosen.png", shader.out /*tail*/,)');
    expect(() => setGeneralSceneValue(graph, render.id, 'invented', lit(1))).toThrow(/Unknown command argument/);
  });

  it('provides actual object path links to commands and rejects handles or unavailable targets', () => {
    let graph = importGeneralSceneGraph('const a = new Sphere(); const b = new Cube();', library);
    graph = addGeneralSceneCommand(graph, 'setVisibility', { object: ref('a', 'path') });
    const command = graph.nodes.find(node => node.type === 'command:setVisibility')!;
    const view = generalSceneGraphView(graph);
    expect(view.nodes.find(node => node.id === 'a')!.outputs).toContainEqual({ name: 'path', type: 'string' });
    expect(view.links).toContainEqual({ from: 'a', output: 'path', to: command.id, input: 'object' });
    const changed = setGeneralSceneLink(graph, { from: 'b', output: 'path', to: command.id, input: 'object' });
    expect(compileGeneralSceneGraph(changed)).toContain('setVisibility(b.path, true)');
    expect(() => setGeneralSceneLink(graph, { from: 'a', output: 'object', to: command.id, input: 'object' })).toThrow();
    expect(() => addGeneralSceneCommand(graph, 'setTransform', { object: ref('missing', 'path') })).toThrow();
    expect(() => addGeneralSceneCommand(graph, 'setVisibility', { object: ref('b', 'path') }, { before: 'b' })).toThrow();
    expect(compileGeneralSceneGraph(graph)).toContain('setVisibility(a.path, true)');
  });

  it.each([
    ['save', { filename: lit('../outside.png') }],
    ['save', { filename: lit('') }],
    ['save', { filename: lit('chosen.txt') }],
    ['capture', { filename: lit('chosen.jpg') }],
    ['video', { filename: lit('chosen.png') }],
    ['scene', { entry: lit('') }],
    ['selectSceneCamera', { path: lit('') }],
    ['setVisibility', { object: lit('') }],
    ['setTransform', { object: lit('/World/Chosen'), matrix: lit(1) }],
    ['video', { filename: lit('chosen.mp4'), options: { kind: 'record', entries: { fps: lit(0) } } }],
    ['capture', { filename: lit('chosen.png'), options: { kind: 'record', entries: { steps: lit(2) } } }],
  ] as const)('rejects invalid command arguments atomically: %s', (command, inputs) => {
    const graph = importGeneralSceneGraph('', library);
    expect(() => addGeneralSceneCommand(graph, command, inputs)).toThrow(GeneralSceneGraphError);
    expect(compileGeneralSceneGraph(graph)).toBe('');
  });
});
