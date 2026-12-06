import { describe, expect, it } from 'vitest';
import { loadedSceneGraph, loadedSceneMaterialEdit, loadedSceneValueEdit, type LoadedSceneSnapshot } from '../../src/materialx/loaded-scene-graph.ts';

const snapshot: LoadedSceneSnapshot = {
  revision: 1, entry: 'scene.usda',
  render: { backend: 'raster', resolution: 128, depth: 4, exposure: 0, environment: true },
  objects: [
    { path: '/World/Left', material: 'Red', hasGraph: true, visible: true,
      transform: [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, -1, 2, 3, 1],
      parameters: [{ id: 'surface:base_color', type: 'color3', value: [1, 0, 0] }] },
    { path: '/World/Right', material: 'Default', hasGraph: false, visible: false,
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1], parameters: [] },
  ],
};

describe('loaded scene graph', () => {
  it('represents every object and its material, including defaults, connected to one Render', () => {
    const graph = loadedSceneGraph(snapshot);
    expect(graph.nodes.map(node => node.id)).toEqual([
      'material:/World/Left', 'object:/World/Left', 'material:/World/Right', 'object:/World/Right', 'render',
    ]);
    expect(graph.links).toEqual([
      { from: 'material:/World/Left', output: 'out', to: 'object:/World/Left', input: 'material' },
      { from: 'object:/World/Left', output: 'out', to: 'render', input: '/World/Left' },
      { from: 'material:/World/Right', output: 'out', to: 'object:/World/Right', input: 'material' },
      { from: 'object:/World/Right', output: 'out', to: 'render', input: '/World/Right' },
    ]);
    expect(graph.nodes[0]?.activationLabel).toBeDefined();
    expect(graph.nodes[2]?.activationLabel).toBeUndefined();
    expect(graph.nodes.at(-1)?.inputs.find(input => input.name === 'resolution')?.value).toBe('128');
    expect(loadedSceneGraph(snapshot, true).nodes.every(node => !node.editable)).toBe(true);
  });

  it('edits translation without losing the imported rotation/scale or mutating the snapshot', () => {
    expect(loadedSceneValueEdit(snapshot, 'object:/World/Left', 'translate', [5, 6, 7])).toEqual({
      kind: 'transform', path: '/World/Left', matrix: [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 5, 6, 7, 1],
    });
    expect(snapshot.objects[0]?.transform.slice(12, 15)).toEqual([-1, 2, 3]);
    expect(loadedSceneValueEdit(snapshot, 'object:/World/Right', 'visible', true)).toEqual({
      kind: 'visibility', path: '/World/Right', visible: true,
    });
    expect(() => loadedSceneValueEdit(snapshot, 'object:/World/Left', 'transform', [1, 2, 3])).toThrow('16 nombres');
    expect(() => loadedSceneValueEdit(snapshot, 'object:/World/Left', 'translate', [NaN, 0, 0])).toThrow('nombres finis');
  });

  it('validates renderer values and preserves the numeric type of resolution combos', () => {
    expect(loadedSceneValueEdit(snapshot, 'render', 'resolution', '256')).toEqual({ kind: 'render', name: 'resolution', value: 256 });
    expect(() => loadedSceneValueEdit(snapshot, 'render', 'backend', 'unknown')).toThrow('Valeur invalide');
    expect(() => loadedSceneValueEdit(snapshot, 'render', 'depth', 65)).toThrow('Valeur invalide');
    expect(() => loadedSceneValueEdit(snapshot, 'render', 'depth', 1.5)).toThrow('Valeur invalide');
    expect(() => loadedSceneValueEdit(snapshot, 'render', 'environment', 1)).toThrow('booléen');
  });

  it('edits material parameters and allows only material assignments, not geometry/render topology changes', () => {
    expect(loadedSceneValueEdit(snapshot, 'material:/World/Left', 'surface:base_color', [0, 1, 0])).toEqual({
      kind: 'parameter', path: '/World/Left', parameter: 'surface:base_color', value: [0, 1, 0],
    });
    expect(() => loadedSceneValueEdit(snapshot, 'material:/World/Left', 'surface:base_color', [1])).toThrow('3 nombres');
    expect(loadedSceneMaterialEdit(snapshot, 'object:/World/Right', 'material', 'material:/World/Left')).toEqual({
      kind: 'material', path: '/World/Right', source: '/World/Left',
    });
    expect(loadedSceneMaterialEdit(snapshot, 'object:/World/Right', 'material')).toEqual({
      kind: 'material', path: '/World/Right', source: undefined,
    });
    expect(() => loadedSceneMaterialEdit(snapshot, 'render', '/World/Left')).toThrow('restent liés au rendu');
    expect(() => loadedSceneMaterialEdit(snapshot, 'object:/World/Right', 'material', 'object:/World/Left')).toThrow('connexions de matériau');
  });
});
