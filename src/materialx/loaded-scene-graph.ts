import { RENDER_SETTINGS } from './script-api.ts';
import { NodeGraphView, type GraphInput, type GraphLink, type GraphNode, type GraphValue } from '../ui/node-graph-view.ts';
import type { SceneLight } from '../usd/lights.ts';
import { LIGHT_ATTRIBUTES, type SceneStructureEdit } from '../scene/structural-edit.ts';
import type { ScriptLightChanges } from './script-api.ts';

export interface LoadedSceneObject {
  path: string;
  material: string;
  transform: readonly number[];
  visible: boolean;
  hasGraph: boolean;
  parameters: readonly { id: string; type: string; value: readonly number[] }[];
}

export interface LoadedSceneSnapshot {
  revision: number;
  entry: string;
  busy?: boolean;
  objects: readonly LoadedSceneObject[];
  render: Readonly<Record<string, unknown>>;
  lights?: readonly SceneLight[];
  structuralEditable?: boolean;
}

export type LoadedSceneEdit =
  | { kind: 'render'; name: string; value: string | number | boolean }
  | { kind: 'transform'; path: string; matrix: readonly number[] }
  | { kind: 'visibility'; path: string; visible: boolean }
  | { kind: 'parameter'; path: string; parameter: string; value: readonly number[] }
  | { kind: 'material'; path: string; source: string | undefined }
  | { kind: 'light'; path: string; changes: ScriptLightChanges }
  | { kind: 'structure'; edit: SceneStructureEdit };

export interface LoadedSceneGraphHost {
  read(): LoadedSceneSnapshot;
  apply(edit: LoadedSceneEdit, revision: number): Promise<void>;
  openMaterial(path: string, revision: number): void;
}

const objectId = (path: string): string => `object:${path}`;
const materialId = (path: string): string => `material:${path}`;

export function loadedSceneGraph(snapshot: LoadedSceneSnapshot, busy = false): {
  nodes: GraphNode[]; links: GraphLink[]; layout: Map<string, readonly [number, number]>;
} {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const layout = new Map<string, readonly [number, number]>();
  const renderInputs: GraphInput[] = [];
  for (const [name, setting] of Object.entries(RENDER_SETTINGS)) {
    const value = snapshot.render[name];
    if (value === undefined) continue;
    if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean') {
      throw new Error(`Valeur de rendu non représentable : ${name}.`);
    }
    renderInputs.push({
      name, type: typeof value === 'boolean' ? 'boolean' : setting.values ? 'string' : 'float',
      value: setting.values ? String(value) : value,
      widget: setting.values ? { kind: 'combo', values: setting.values.map(String) }
        : setting.kind === 'boolean' ? { kind: 'toggle' }
          : { kind: 'number', integer: setting.kind === 'integer',
            ...(setting.min !== undefined ? { min: setting.min } : {}),
            ...(setting.max !== undefined ? { max: setting.max } : {}) },
    });
  }
  snapshot.objects.forEach((object, index) => {
    const id = objectId(object.path);
    const material = materialId(object.path);
    nodes.push({
      id: material, title: `${object.material} · ${object.path}`, subtitle: 'Material',
      editable: !busy, removable: false,
      ...(object.hasGraph ? { activationLabel: 'Ouvrir le graphe du matériau' } : {}),
      inputs: object.parameters.map(parameter => ({
        name: parameter.id, type: parameter.type, value: parameter.value, widget: { kind: 'text' },
      })),
      outputs: [{ name: 'out', type: 'material' }],
    }, {
      id, title: object.path, subtitle: 'Scene object', editable: !busy, removable: snapshot.structuralEditable === true,
      inputs: [
        { name: 'material', type: 'material' },
        { name: 'visible', type: 'boolean', value: object.visible, widget: { kind: 'toggle' } },
        { name: 'translate', type: 'vector3', value: object.transform.slice(12, 15), widget: { kind: 'text' } },
        { name: 'transform', type: 'matrix44', value: object.transform, widget: { kind: 'text' } },
      ],
      outputs: [{ name: 'out', type: 'sceneObject' }],
    });
    links.push({ from: material, output: 'out', to: id, input: 'material' },
      { from: id, output: 'out', to: 'render', input: object.path });
    renderInputs.push({ name: object.path, type: 'sceneObject' });
    layout.set(material, [0, index * 260]);
    layout.set(id, [380, index * 260]);
  });
  for (const [index, light] of (snapshot.lights ?? []).entries()) {
    const id = `light:${light.path}`;
    const inputs: GraphInput[] = [
      { name: 'color', type: 'color3', value: light.color, widget: { kind: 'text' } },
      { name: 'intensity', type: 'float', value: light.intensity, widget: { kind: 'number', min: 0 } },
      { name: 'exposure', type: 'float', value: light.exposure, widget: { kind: 'number' } },
      { name: 'transform', type: 'matrix44', value: light.transform, widget: { kind: 'text' } },
    ];
    for (const name of ['radius', 'width', 'height', 'length', 'angle', 'decayRate', 'innerAngle', 'outerAngle'] as const) {
      const value = light[name];
      if (value !== undefined) inputs.push({ name, type: 'float', value, widget: { kind: 'number', min: 0 } });
    }
    if (light.type === 'dome') inputs.push({ name: 'textureFile', type: 'string', value: light.textureFile ?? '', widget: { kind: 'text' } });
    nodes.push({ id, title: light.path, subtitle: `Light · ${light.type}`, editable: !busy && snapshot.structuralEditable === true,
      removable: snapshot.structuralEditable === true, inputs, outputs: [{ name: 'out', type: 'light' }] });
    links.push({ from: id, output: 'out', to: 'render', input: light.path });
    renderInputs.push({ name: light.path, type: 'light' });
    layout.set(id, [380, (snapshot.objects.length + index) * 260]);
  }
  nodes.push({
    id: 'render', title: 'Render', subtitle: snapshot.entry, editable: !busy, removable: false,
    inputs: renderInputs, outputs: [],
  });
  layout.set('render', [760, 0]);
  return { nodes, links, layout };
}

export function loadedSceneValueEdit(snapshot: LoadedSceneSnapshot, id: string, input: string, value: GraphValue): LoadedSceneEdit {
  if (id.startsWith('light:')) {
    const light = snapshot.lights?.find(candidate => `light:${candidate.path}` === id);
    if (!light) throw new Error('Lumière inconnue.');
    if (light.type === 'dome' && (input === 'color' || input === 'transform')) {
      return { kind: 'structure', edit: { kind: 'light', path: light.path, input, value: numbers(value, input === 'color' ? 3 : 16) } };
    }
    if (input === 'color') {
      const color = numbers(value, 3);
      if (color.some(component => component < 0)) throw new Error('Couleur de lumière négative.');
      return { kind: 'light', path: light.path, changes: { color } };
    }
    if (input === 'transform') return { kind: 'light', path: light.path, changes: { transform: numbers(value, 16) } };
    if (input === 'intensity' || input === 'exposure') {
      if (typeof value !== 'number' || !Number.isFinite(value) || (input === 'intensity' && value < 0)) throw new Error('Valeur de lumière invalide.');
      if (light.type === 'dome') return { kind: 'structure', edit: { kind: 'light', path: light.path, input, value } };
      return { kind: 'light', path: light.path, changes: { [input]: value } };
    }
    if (LIGHT_ATTRIBUTES[input] && (typeof value === 'number' || typeof value === 'string')) {
      return { kind: 'structure', edit: { kind: 'light', path: light.path, input, value } };
    }
    throw new Error('Entrée de lumière non modifiable.');
  }
  if (id === 'render') {
    const setting = RENDER_SETTINGS[input];
    if (!setting || snapshot.render[input] === undefined) throw new Error(`Réglage de rendu inconnu : ${input}.`);
    if (setting.values) {
      const option = setting.values.find(candidate => String(candidate) === String(value));
      if (option === undefined) throw new Error(`Valeur invalide pour render.${input}.`);
      return { kind: 'render', name: input, value: option };
    }
    if (setting.kind === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`render.${input} attend un booléen.`);
    } else if (typeof value !== 'number' || !Number.isFinite(value)
      || (setting.kind === 'integer' && !Number.isInteger(value))
      || (setting.min !== undefined && value < setting.min) || (setting.max !== undefined && value > setting.max)) {
      throw new Error(`Valeur invalide pour render.${input}.`);
    }
    return { kind: 'render', name: input, value };
  }
  const object = snapshot.objects.find(candidate => objectId(candidate.path) === id || materialId(candidate.path) === id);
  if (!object) throw new Error(`Objet inconnu : ${id}.`);
  if (id === materialId(object.path)) {
    const parameter = object.parameters.find(candidate => candidate.id === input);
    if (!parameter) throw new Error(`Paramètre de matériau inconnu : ${input}.`);
    return { kind: 'parameter', path: object.path, parameter: input, value: numbers(value, parameter.value.length) };
  }
  if (input === 'visible' && typeof value === 'boolean') return { kind: 'visibility', path: object.path, visible: value };
  if (input === 'transform') return { kind: 'transform', path: object.path, matrix: numbers(value, 16) };
  if (input === 'translate') {
    const matrix = [...object.transform];
    matrix.splice(12, 3, ...numbers(value, 3));
    return { kind: 'transform', path: object.path, matrix };
  }
  throw new Error(`Entrée non modifiable : ${input}.`);
}

function numbers(value: GraphValue, length: number): readonly number[] {
  if (!Array.isArray(value) || value.length !== length || !value.every(Number.isFinite)) {
    throw new Error(`Cette entrée attend ${length} nombres finis.`);
  }
  return [...value];
}

export function loadedSceneMaterialEdit(snapshot: LoadedSceneSnapshot, id: string, input: string, source?: string): LoadedSceneEdit {
  const object = snapshot.objects.find(candidate => objectId(candidate.path) === id);
  const material = source === undefined ? undefined : snapshot.objects.find(candidate => materialId(candidate.path) === source);
  if (!object || input !== 'material' || (source !== undefined && !material)) {
    throw new Error('Seules les connexions de matériau des objets sont modifiables ; les objets restent liés au rendu.');
  }
  return { kind: 'material', path: object.path, source: material?.path };
}

export class LoadedSceneGraphView {
  readonly #view: NodeGraphView;
  #snapshot: LoadedSceneSnapshot | undefined;
  #busy = false;
  #selected: string | undefined;

  constructor(canvas: HTMLElement, readonly host: LoadedSceneGraphHost, readonly report: (message: string, error: boolean) => void,
    onShowResult?: () => void, readonly selectionChanged?: () => void) {
    this.#view = new NodeGraphView(canvas, {
      ...(onShowResult ? { onShowResult } : {}),
      onSelect: id => {
        this.#selected = id;
        this.selectionChanged?.();
      },
      canActivate: id => !this.#busy && !this.#snapshot?.busy
        && Boolean(this.#snapshot?.objects.some(object => materialId(object.path) === id && object.hasGraph)),
      onActivate: id => {
        try {
          const snapshot = this.host.read();
          if (snapshot.revision !== this.#snapshot?.revision) throw new Error('La scène a changé ; réessayez sur le graphe actualisé.');
          if (snapshot.busy) throw new Error('Une opération du viewer est en cours.');
          const object = snapshot?.objects.find(candidate => materialId(candidate.path) === id);
          if (!snapshot || !object?.hasGraph) throw new Error('Graphe de matériau indisponible.');
          host.openMaterial(object.path, snapshot.revision);
        } catch (error) { report(error instanceof Error ? error.message : String(error), true); }
      },
      onValue: (id, input, value) => { void this.#edit(snapshot => loadedSceneValueEdit(snapshot, id, input, value)); },
      onLink: link => { void this.#edit(snapshot => {
        if (link.output !== 'out') throw new Error('Sortie de matériau invalide.');
        return loadedSceneMaterialEdit(snapshot, link.to, link.input, link.from);
      }); },
      onUnlink: (id, input) => { void this.#edit(snapshot => loadedSceneMaterialEdit(snapshot, id, input)); },
      onRemove: id => {
        if (confirm(`Supprimer ${id.replace(/^(object|light):/, '')} de la scène ?`)) {
          void this.#edit(snapshot => this.#removeEdit(snapshot, id));
        }
      },
    });
    this.refresh();
  }

  get canOpenMaterial(): boolean {
    return !this.#busy && !this.#snapshot?.busy
      && Boolean(this.#snapshot?.objects.some(object => materialId(object.path) === this.#selected && object.hasGraph));
  }

  get canEditStructure(): boolean {
    return !this.#busy && !this.#snapshot?.busy && this.#snapshot?.structuralEditable === true;
  }

  get canRemoveSelected(): boolean {
    return this.canEditStructure && Boolean(this.#snapshot?.objects.some(object => objectId(object.path) === this.#selected)
      || this.#snapshot?.lights?.some(light => `light:${light.path}` === this.#selected));
  }

  add(edit: Extract<SceneStructureEdit, { kind: 'add' }>): Promise<boolean> {
    return this.#edit(() => {
      if (!this.canEditStructure) throw new Error('La structure de cette scène n’est pas modifiable.');
      return { kind: 'structure', edit };
    });
  }

  removeSelected(): void {
    if (this.#selected && confirm('Supprimer le nœud sélectionné de la scène ?')) {
      void this.#edit(snapshot => this.#removeEdit(snapshot, this.#selected!));
    }
  }

  #removeEdit(snapshot: LoadedSceneSnapshot, id: string): LoadedSceneEdit {
    const path = snapshot.objects.find(object => objectId(object.path) === id)?.path
      ?? snapshot.lights?.find(light => `light:${light.path}` === id)?.path;
    if (!path || !snapshot.structuralEditable) throw new Error('Sélectionner un objet ou une lumière supprimable.');
    return { kind: 'structure', edit: { kind: 'remove', path } };
  }

  openSelectedMaterial(): void {
    try {
      const snapshot = this.host.read();
      if (!this.canOpenMaterial || snapshot.revision !== this.#snapshot?.revision || snapshot.busy) {
        throw new Error('Sélectionner un matériau disponible dans la scène actuelle.');
      }
      const object = snapshot.objects.find(candidate => materialId(candidate.path) === this.#selected);
      if (!object?.hasGraph) throw new Error('Graphe de matériau indisponible.');
      this.host.openMaterial(object.path, snapshot.revision);
    } catch (error) { this.report(error instanceof Error ? error.message : String(error), true); }
  }

  refresh(): void {
    try {
      this.#snapshot = this.host.read();
      this.#draw();
      this.report(`Scène chargée : ${this.#snapshot.objects.length} objets, ${this.#snapshot.objects.length} matériaux, ${this.#snapshot.lights?.length ?? 0} lumières et Render.`
        + (this.#snapshot.structuralEditable === false ? ' Charger la source USD/glTF pour modifier la structure.' : ''), false);
    } catch (error) {
      this.#snapshot = undefined;
      this.#view.set([], []);
      this.report(error instanceof Error ? error.message : String(error), true);
    }
    this.selectionChanged?.();
  }

  #draw(): void {
    if (!this.#snapshot) return;
    const graph = loadedSceneGraph(this.#snapshot, this.#busy || this.#snapshot.busy);
    this.#view.set(graph.nodes, graph.links, graph.layout);
    this.selectionChanged?.();
  }

  async #edit(edit: (snapshot: LoadedSceneSnapshot) => LoadedSceneEdit): Promise<boolean> {
    try {
      if (this.#busy || !this.#snapshot) throw new Error('Une modification est déjà en cours ou la scène est indisponible.');
      const snapshot = this.host.read();
      if (snapshot.revision !== this.#snapshot.revision) throw new Error('La scène a changé ; réessayez sur le graphe actualisé.');
      if (snapshot.busy) throw new Error('Une opération du viewer est en cours.');
      const change = edit(snapshot);
      this.#busy = true;
      this.#draw();
      await this.host.apply(change, snapshot.revision);
      this.refresh();
      return true;
    } catch (error) {
      console.error('Scene graph modification failed:', error);
      this.refresh();
      this.report(error instanceof Error ? error.message : String(error), true);
      return false;
    } finally {
      this.#busy = false;
      this.#draw();
    }
  }

  dispose(): void {
    this.#view.exitFullscreen();
    this.#view.dispose();
  }
}
