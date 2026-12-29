// Node graph view on litegraph (@comfyorg/litegraph, pinned: the package is no longer published),
// shared by the script editor's « Graphe » tab and the material graph dialog. The caller owns the
// model: the view shows nodes and links, and reports value edits, link edits, moves and selection.
import { LGraph, LGraphCanvas, LGraphNode, LiteGraph, type IContextMenuValue } from '@comfyorg/litegraph';
import '@comfyorg/litegraph/style.css';
import { icon } from './icons.ts';

export type GraphValue = number | boolean | string | readonly number[];

export interface GraphWidget {
  kind: 'number' | 'toggle' | 'combo' | 'text';
  min?: number;
  max?: number;
  /** Integer inputs step by 1. */
  integer?: boolean;
  values?: readonly string[];
}

export interface GraphInput {
  name: string;
  type: string;
  /** Display name; `name` remains the identifier used by links and edits. */
  label?: string;
  /** Optional group displayed around related inputs. */
  folder?: string;
  /** Value of an unconnected input, edited with `widget` when the node is editable. */
  value?: GraphValue;
  widget?: GraphWidget;
}

export interface GraphNode {
  id: string;
  title: string;
  /** Second line of information (category, output type), shown in the title tooltip area. */
  subtitle?: string;
  inputs: readonly GraphInput[];
  outputs: readonly { name: string; type: string }[];
  /** Inputs not shown that the node's context menu can add. */
  optionalInputs?: readonly Pick<GraphInput, 'name' | 'type' | 'label'>[];
  editable: boolean;
  /** Omit the delete action for nodes representing several instructions. */
  removable?: boolean;
  /** Optional explicit action for the selected node. */
  activationLabel?: string;
  /** Highlight, e.g. a node the renderer does not support. */
  warning?: boolean;
  previewArea?: boolean;
  preview?: { width: number; height: number; rgba: Uint8Array };
}

export interface GraphLink {
  from: string;
  output: string;
  to: string;
  input: string;
}

export interface NodeGraphHandlers {
  initialView?: 'graph' | 'form';
  onShowResult?(): void;
  onSelect?(id: string | undefined): void;
  /** Double click on a node. */
  onActivate?(id: string): void;
  canActivate?(id: string): boolean;
  /** F1 on the focused graph canvas. */
  onHelp?(id: string): void;
  onValue?(id: string, input: string, value: GraphValue): void;
  /** A link was drawn to `link.to.input` (replacing any previous one). */
  onLink?(link: GraphLink): void;
  /** The link into `id.input` was removed. */
  onUnlink?(id: string, input: string): void;
  onAddInput?(id: string, input: string): void;
  onRemove?(id: string): void;
  onConnectIndexed?(id: string, input: string): void;
  canConnectIndexed?(id: string, input: string): boolean;
  onMove?(id: string, position: readonly [number, number]): void;
  /** Nodes that can feed `id.input` (already filtered by its type), offered by « Ajouter un nœud en amont ». */
  upstreamChoices?(id: string, input: string): readonly PickerGroup[];
  onPickUpstream?(id: string, input: string, value: string): void;
  /** Nodes with an input of the type of `id.output`, offered when a link from it is dropped on the background. */
  downstreamChoices?(id: string, output: string): readonly PickerGroup[];
  onPickDownstream?(id: string, output: string, value: string): void;
}

export interface PickerItem {
  label: string;
  detail?: string;
  value: string;
}

export interface PickerGroup {
  label: string;
  items: readonly PickerItem[];
}

/** Pan and zoom of a view, to restore it when the graph is rebuilt. */
export interface GraphViewport {
  scale: number;
  offset: readonly [number, number];
}

type OverviewProjection = { left: number; top: number; scale: number; x: number; y: number };

function inputGroups(inputs: readonly GraphInput[]): Array<{ folder: string | undefined; inputs: GraphInput[] }> {
  const groups = new Map<string | undefined, GraphInput[]>();
  for (const input of inputs) {
    const group = groups.get(input.folder) ?? [];
    if (!groups.has(input.folder)) groups.set(input.folder, group);
    group.push(input);
  }
  return [...groups].map(([folder, grouped]) => ({ folder, inputs: grouped }));
}

const graphTouchStyle = (graph: string): string => `
${graph}:not(.mx-graph-show-canvas) .mx-graph-overview { display: none; }
${graph} .mx-graph-map-actions button { min-height: 44px; }
${graph} .mx-graph-mobile { display: flex; position: absolute; inset: 0; flex-direction: column; gap: 8px;
  overflow: auto; padding: 8px; box-sizing: border-box; background: #1a1a1a; color: #ddd; font: 14px system-ui, sans-serif; }
${graph}.mx-graph-show-canvas .mx-graph-mobile { inset: auto 0 0; max-height: 60px; overflow: hidden; background: transparent; }
${graph} .mx-graph-actions { display: flex; gap: 6px; }
${graph} .mx-graph-actions .mx-graph-toggle { flex: 1; min-width: 0; }
${graph} .mx-graph-actions .mx-graph-zoom { display: none; min-width: 44px; }
${graph}.mx-graph-show-canvas .mx-graph-actions .mx-graph-zoom { display: block; }
${graph} .mx-graph-mobile label, ${graph} .mx-graph-mobile .mx-graph-input { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
${graph} .mx-graph-mobile label > span, ${graph} .mx-graph-mobile .mx-graph-input > span { flex-basis: 100%; }
${graph} .mx-graph-mobile select, ${graph} .mx-graph-mobile input, ${graph} .mx-graph-mobile button { min-height: 44px; max-width: 100%;
  box-sizing: border-box; color: #eee; background: #252526; border: 1px solid #596278; border-radius: 6px; padding: 6px; }
${graph} .mx-graph-mobile input[type="number"] { width: 5.5em; }
${graph} .mx-graph-mobile input[type="checkbox"] { width: 44px; }
${graph} .mx-graph-mobile select { flex: 1; min-width: 0; }
${graph} .mx-graph-mobile p { margin: 0; }
${graph} .mx-graph-mobile .mx-graph-form { display: flex; flex-direction: column; gap: 10px; }
${graph} .mx-graph-mobile fieldset { display: flex; flex-direction: column; gap: 10px; min-width: 0; border: 1px solid #596278; }
${graph} .mx-graph-mobile [role="alert"] { color: #f48771; }
${graph}.mx-graph-show-canvas .mx-graph-mobile > :not(.mx-graph-actions) { display: none; }
`;

const PICKER_STYLE = `
.mx-graph-picker { position: absolute; z-index: 5; width: min(360px, calc(100% - 16px)); max-height: min(360px, calc(100% - 16px));
  display: flex; flex-direction: column; gap: 4px; padding: 6px; box-sizing: border-box; background: #20212b; color: #ddd;
  border: 1px solid #596278; border-radius: 10px; box-shadow: 0 6px 24px #000a; font: 12px system-ui, sans-serif; }
.mx-graph-picker strong { font-size: 12px; }
.mx-graph-picker input { padding: 4px 8px; background: #15161d; color: #eee; border: 1px solid #555; border-radius: 8px; }
.mx-graph-picker ul { margin: 0; padding: 0; list-style: none; overflow: auto; }
.mx-graph-picker li { padding: 3px 8px; border-radius: 6px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mx-graph-picker li[role="presentation"] { color: #8a93a8; cursor: default; font-weight: 600; padding-top: 6px; }
.mx-graph-picker li[aria-selected="true"] { background: #04395e; color: #fff; }
.mx-graph-picker li small { color: #8a93a8; margin-left: 6px; }
.mx-graph-picker p { margin: 4px 8px; color: #8a93a8; }
.mx-graph-overview { position: absolute; top: 8px; right: 8px; z-index: 3; width: 144px;
  padding: 4px; background: #171922ed; border: 1px solid #596278; border-radius: 6px; }
.mx-graph-map { display: block; width: 144px; height: 88px; padding: 0; border: 0;
  background: #11131a; cursor: crosshair; touch-action: none; }
.mx-graph-map canvas { display: block; width: 100%; height: 100%; }
.mx-graph-map-actions { display: flex; gap: 4px; margin-top: 4px; }
.mx-graph-map-actions button { flex: 1; min-height: 36px; padding: 4px; color: #eee; background: #252526;
  border: 1px solid #596278; border-radius: 6px; cursor: pointer; }
.mx-graph-map-actions button:disabled { opacity: .45; cursor: default; }
.mx-graph-mobile { display: none; }
.mx-graph-fullscreen { position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none;
  margin: 0; padding: 0; border: 0; overflow: hidden; background: #1a1a1a; color: #ddd; }
.mx-graph-fullscreen::backdrop { background: #000; }
@media (max-width: 700px), (max-height: 500px) and (pointer: coarse) {
  ${graphTouchStyle('.mx-node-graph')}
}
${graphTouchStyle('.mx-graph-fullscreen .mx-node-graph')}
`;

// litegraph appends its context menus to <body>, under a modal <dialog> (top layer): move them into it.
let menuObserver: MutationObserver | undefined;
function keepContextMenusVisible(): void {
  menuObserver ??= new MutationObserver((records) => {
    const dialog = [...document.querySelectorAll('dialog[open]')].filter(candidate => candidate.matches(':modal')).at(-1);
    if (!dialog) return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLElement && node.classList.contains('litecontextmenu')) dialog.append(node);
      }
    }
  });
  menuObserver.observe(document.body, { childList: true });
}

const NODE_COLORS = { color: '#2c3a52', bgcolor: '#1f2633', warning: '#5a3a1f' };

export function fitGraphPreviewImage(
  imageWidth: number, imageHeight: number, areaWidth: number, areaHeight: number,
): { x: number; y: number; width: number; height: number } {
  const scale = Math.min(areaWidth / imageWidth, areaHeight / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return { x: (areaWidth - width) / 2, y: (areaHeight - height) / 2, width, height };
}

/** Text form of a vector for text widgets: "0.8, 0.2, 0.1". */
export function formatGraphVector(value: readonly number[]): string {
  return value.map(component => String(Number(component.toFixed(4)))).join(', ');
}

/** Numbers of a text widget, or undefined when the text is not a list of `size` finite numbers. */
export function parseGraphVector(text: string, size: number): number[] | undefined {
  const values = text.split(/[\s,;]+/).filter(Boolean).map(Number);
  return values.length === size && values.every(Number.isFinite) ? values : undefined;
}

class GraphCanvas extends LGraphCanvas {
  override processMouseDown(event: PointerEvent): void {
    this.#withClientViewport(() => super.processMouseDown(event));
  }

  override processMouseWheel(event: WheelEvent): void {
    this.#withClientViewport(() => super.processMouseWheel(event));
  }

  #withClientViewport(handle: () => void): void {
    const viewport = this.viewport;
    if (!viewport) { handle(); return; }
    // Litegraph tests client coordinates against the canvas-local drawing viewport.
    const [x, y] = viewport;
    if (x === undefined || y === undefined) throw new Error('Zone du graphe invalide.');
    const bounds = this.canvas.getBoundingClientRect();
    viewport[0] = x + bounds.left;
    viewport[1] = y + bounds.top;
    try { handle(); }
    finally {
      viewport[0] = x;
      viewport[1] = y;
    }
  }
}

export class NodeGraphView {
  readonly element: HTMLElement;
  readonly #canvas: HTMLCanvasElement;
  readonly #canvasViewport: [number, number, number, number] = [0, 0, 1, 1];
  readonly #graph = new LGraph();
  readonly #view: LGraphCanvas;
  readonly #handlers: NodeGraphHandlers;
  readonly #resize: ResizeObserver;
  readonly #mobile: HTMLElement;
  readonly #mobileNodes: HTMLSelectElement;
  readonly #mobileForm: HTMLElement;
  readonly #fullscreenDialog: HTMLDialogElement;
  readonly #overview: HTMLCanvasElement;
  readonly #centerSelected: HTMLButtonElement;
  #overviewProjection: OverviewProjection | undefined;
  #overviewKey = '';
  readonly #nodes = new Map<string, LGraphNode>();
  readonly #ids = new Map<LGraphNode, string>();
  readonly #positions = new Map<string, [number, number]>();
  readonly #previewImages = new Map<string, HTMLCanvasElement>();
  #model: { nodes: readonly GraphNode[]; links: readonly GraphLink[] } = { nodes: [], links: [] };
  /** Changes made by `set()` are not reported as user edits. */
  #updating = false;
  #pendingInputs = new Set<string>();
  #fitted = false;
  #forgetCurrentPositions = false;
  #selected: string | undefined;
  #selectionPending = false;
  #disposed = false;

  constructor(container: HTMLElement, handlers: NodeGraphHandlers = {}) {
    this.#handlers = handlers;
    this.element = document.createElement('div');
    this.element.className = 'mx-node-graph';
    this.element.style.cssText = 'position:relative;width:100%;height:100%;min-height:160px;overflow:hidden';
    this.#canvas = document.createElement('canvas');
    this.#canvas.tabIndex = 0;
    this.#canvas.setAttribute('aria-label', 'Graphe des nœuds : glisser pour déplacer, molette pour zoomer, glisser d’une sortie vers une entrée pour connecter');
    this.#canvas.style.cssText = 'display:block;width:100%;height:100%;outline:none';
    this.element.append(this.#canvas);
    const overview = document.createElement('div');
    overview.className = 'mx-graph-overview';
    const map = Object.assign(document.createElement('button'), { type: 'button', className: 'mx-graph-map' });
    map.setAttribute('aria-label', 'Mini-carte du graphe : toucher ou glisser pour déplacer la vue, utiliser les flèches au clavier');
    this.#overview = Object.assign(document.createElement('canvas'), { width: 288, height: 176 });
    this.#overview.setAttribute('aria-hidden', 'true');
    map.append(this.#overview);
    const mapActions = document.createElement('div');
    mapActions.className = 'mx-graph-map-actions';
    const centerAll = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Tout' });
    centerAll.setAttribute('aria-label', 'Centrer le graphe');
    centerAll.title = 'Centrer le graphe';
    centerAll.addEventListener('click', () => this.fit());
    this.#centerSelected = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Nœud', disabled: true });
    this.#centerSelected.setAttribute('aria-label', 'Centrer le nœud sélectionné');
    this.#centerSelected.title = 'Centrer le nœud sélectionné';
    this.#centerSelected.addEventListener('click', () => {
      if (this.#selected) this.select(this.#selected, true);
    });
    mapActions.append(centerAll, this.#centerSelected);
    overview.append(map, mapActions);
    this.element.append(overview);
    let dragProjection: OverviewProjection | undefined;
    const moveMap = (event: PointerEvent): void => {
      if (!dragProjection) return;
      const bounds = map.getBoundingClientRect();
      const x = dragProjection.left + ((event.clientX - bounds.left) * 144 / bounds.width - dragProjection.x) / dragProjection.scale;
      const y = dragProjection.top + ((event.clientY - bounds.top) * 88 / bounds.height - dragProjection.y) / dragProjection.scale;
      this.#centerAt(x, y);
    };
    map.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !this.#overviewProjection) return;
      event.preventDefault();
      dragProjection = { ...this.#overviewProjection };
      map.setPointerCapture(event.pointerId);
      moveMap(event);
    });
    map.addEventListener('pointermove', event => { if (map.hasPointerCapture(event.pointerId)) moveMap(event); });
    map.addEventListener('lostpointercapture', () => { dragProjection = undefined; });
    map.addEventListener('keydown', event => {
      const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!direction) return;
      event.preventDefault();
      const scale = this.#view.ds.scale;
      this.#centerAt(-this.#view.ds.offset[0] + this.element.clientWidth / scale * (0.5 + direction[0]! * 0.25),
        -this.#view.ds.offset[1] + this.element.clientHeight / scale * (0.5 + direction[1]! * 0.25));
    });
    this.#mobile = document.createElement('div');
    this.#mobile.className = 'mx-graph-mobile';
    const actions = document.createElement('div');
    actions.className = 'mx-graph-actions';
    const showCanvas = handlers.initialView === 'graph';
    this.element.classList.toggle('mx-graph-show-canvas', showCanvas);
    const toggle = Object.assign(document.createElement('button'), {
      type: 'button', className: 'mx-graph-toggle', textContent: showCanvas ? 'Afficher le formulaire' : 'Afficher le graphe',
    });
    toggle.addEventListener('click', () => {
      const showing = this.element.classList.toggle('mx-graph-show-canvas');
      toggle.textContent = showing ? 'Afficher le formulaire' : 'Afficher le graphe';
      if (showing) this.fit();
    });
    const fullscreen = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Plein écran' });
    fullscreen.setAttribute('aria-label', 'Agrandir le graphe en plein écran');
    const dialog = document.createElement('dialog');
    this.#fullscreenDialog = dialog;
    dialog.className = 'mx-graph-fullscreen';
    dialog.setAttribute('aria-label', 'Graphe en plein écran');
    let showResultAfterClose = false;
    const showResult = handlers.onShowResult ? Object.assign(document.createElement('button'), { type: 'button', hidden: true }) : undefined;
    if (showResult) {
      showResult.innerHTML = `${icon('eye')} <span>View</span>`;
      showResult.setAttribute('aria-label', 'Render view');
      showResult.addEventListener('click', () => {
        showResultAfterClose = true;
        dialog.close();
      });
    }
    fullscreen.addEventListener('click', () => {
      if (dialog.open) { dialog.close(); return; }
      container.append(dialog);
      dialog.append(this.element);
      dialog.showModal();
      if (showResult) showResult.hidden = false;
      fullscreen.textContent = 'Réduire';
      fullscreen.setAttribute('aria-label', 'Quitter le plein écran du graphe');
      this.#fitCanvas();
      if (this.element.classList.contains('mx-graph-show-canvas')) this.fit();
    });
    dialog.addEventListener('close', () => {
      if (this.#disposed) return;
      container.insertBefore(this.element, dialog);
      dialog.remove();
      fullscreen.textContent = 'Plein écran';
      fullscreen.setAttribute('aria-label', 'Agrandir le graphe en plein écran');
      if (showResult) showResult.hidden = true;
      this.#fitCanvas();
      if (showResultAfterClose) {
        showResultAfterClose = false;
        handlers.onShowResult?.();
      } else fullscreen.focus();
    });
    const zoom = (factor: number): void => {
      const previous = this.#view.ds.scale;
      const scale = Math.min(2, Math.max(0.4, previous * factor));
      this.#view.ds.offset[0] += this.element.clientWidth / 2 * (1 / scale - 1 / previous);
      this.#view.ds.offset[1] += this.element.clientHeight / 2 * (1 / scale - 1 / previous);
      this.#view.ds.scale = scale;
      this.#view.setDirty(true, true);
    };
    const zoomOut = Object.assign(document.createElement('button'), { type: 'button', className: 'mx-graph-zoom', textContent: '−' });
    zoomOut.setAttribute('aria-label', 'Dézoomer le graphe');
    zoomOut.addEventListener('click', () => zoom(1 / 1.25));
    const zoomIn = Object.assign(document.createElement('button'), { type: 'button', className: 'mx-graph-zoom', textContent: '+' });
    zoomIn.setAttribute('aria-label', 'Zoomer le graphe');
    zoomIn.addEventListener('click', () => zoom(1.25));
    actions.append(toggle, zoomOut, zoomIn, fullscreen);
    if (showResult) actions.append(showResult);
    const label = document.createElement('div');
    label.className = 'mx-graph-input';
    label.append(Object.assign(document.createElement('span'), { textContent: 'Nœud' }));
    this.#mobileNodes = document.createElement('select');
    this.#mobileNodes.setAttribute('aria-label', 'Choisir un nœud du graphe');
    this.#mobileNodes.addEventListener('change', () => {
      this.select(this.#mobileNodes.value || undefined, true);
    });
    label.append(this.#mobileNodes);
    this.#mobileForm = Object.assign(document.createElement('div'), { className: 'mx-graph-form' });
    this.#mobile.append(actions, label, this.#mobileForm);
    this.element.append(this.#mobile);
    Object.defineProperty(this.element, 'mxGraph', { value: this });
    // litegraph's own shortcuts would change the graph behind the model's back (deleting, pasting,
    // undoing): they are stopped before its canvas listener, which runs in the capture phase.
    this.element.addEventListener('keydown', (event) => {
      if (event.target !== this.#canvas) return;
      const key = event.key.toLowerCase();
      if (key === 'f1' && this.#selected) {
        event.preventDefault();
        event.stopPropagation();
        this.#handlers.onHelp?.(this.#selected);
        return;
      }
      const command = event.ctrlKey || event.metaKey;
      if (key === 'delete' || key === 'backspace' || (command && ['v', 'z', 'y', 'x', 'd'].includes(key))) {
        event.stopPropagation();
        event.preventDefault();
      }
    }, true);
    container.append(this.element);
    if (!document.getElementById('mx-graph-picker-style')) {
      document.head.append(Object.assign(document.createElement('style'), { id: 'mx-graph-picker-style', textContent: PICKER_STYLE }));
    }
    keepContextMenusVisible();
    LiteGraph.release_link_on_empty_shows_menu = false;
    this.#view = new GraphCanvas(this.#canvas, this.#graph, { viewport: this.#canvasViewport, skip_render: true });
    this.#view.onDrawForeground = () => this.#drawOverview();
    this.#view.allow_searchbox = false;
    this.#view.render_canvas_border = false;
    this.#view.show_info = false;
    // litegraph drops all text below 0.6: keep labels readable down to the minimum fit zoom.
    this.#view.low_quality_zoom_threshold = 0.3;
    this.#view.onSelectionChange = () => {
      if (this.#updating || this.#selectionPending || this.#disposed) return;
      this.#selectionPending = true;
      queueMicrotask(() => {
        this.#selectionPending = false;
        if (!this.#disposed) this.#syncSelection();
      });
    };
    this.#view.onNodeDblClicked = (node) => {
      const id = this.#ids.get(node);
      if (id && (this.#handlers.canActivate?.(id) ?? true)) this.#handlers.onActivate?.(id);
    };
    this.#view.onNodeMoved = (node) => {
      const id = node && this.#ids.get(node);
      if (!id || !node) return;
      const position: [number, number] = [node.pos[0], node.pos[1]];
      this.#positions.set(id, position);
      this.#handlers.onMove?.(id, position);
    };
    // Only the view's own actions: no node creation, cloning or removal (the model owns nodes).
    this.#view.getCanvasMenuOptions = () => [
      { content: 'Ajuster la vue', callback: () => { this.fit(); } },
    ];
    this.#view.getNodeMenuOptions = node => this.#nodeMenu(node);
    // A new link dropped on the background creates the node at its other end, chosen by type:
    // from an output, a node fed by it; from an input, a node feeding it. Dragging an existing link
    // away (a moving link) keeps litegraph's meaning: disconnect.
    this.#view.linkConnector.events.addEventListener('dropped-on-canvas', (event) => {
      const link = this.#view.linkConnector.renderLinks[0];
      if (!link || 'link' in link || !(link.node instanceof LGraphNode)) return;
      const id = this.#ids.get(link.node);
      const model = id ? this.#model.nodes.find(candidate => candidate.id === id) : undefined;
      if (!id || !model?.editable) return;
      const pointer = event.detail as unknown as PointerEvent;
      const at = { x: pointer.clientX, y: pointer.clientY };
      const slot = link.fromSlot.name;
      if (link.toType === 'input') {
        if (this.#handlers.downstreamChoices) void this.openDownstream(id, slot, at);
      } else if (this.#handlers.upstreamChoices) void this.openUpstream(id, slot, at);
    });
    this.#resize = new ResizeObserver(() => this.#fitCanvas());
    this.#resize.observe(this.element);
    this.#fitCanvas();
  }

  /** Replaces the shown graph; nodes keep the position they had (or `layout`'s for new ones). */
  set(nodes: readonly GraphNode[], links: readonly GraphLink[], layout?: ReadonlyMap<string, readonly [number, number]>): void {
    // Keep nodes where they are drawn now (litegraph may have adjusted them since the last set()).
    if (!this.#forgetCurrentPositions) {
      for (const [id, node] of this.#nodes) this.#positions.set(id, [node.pos[0], node.pos[1]]);
    }
    this.#forgetCurrentPositions = false;
    this.#model = { nodes, links };
    this.#updating = true;
    try {
      const selected = this.#selectedId();
      this.#graph.clear();
      this.#nodes.clear();
      this.#ids.clear();
      this.#previewImages.clear();
      const laidOut: LGraphNode[] = [];
      for (const model of nodes) {
        const node = this.#createNode(model);
        const remembered = this.#positions.get(model.id);
        const position = remembered ?? layout?.get(model.id);
        if (position) node.pos = [position[0], position[1]];
        if (!remembered && position) laidOut.push(node);
        this.#graph.add(node);
        this.#nodes.set(model.id, node);
        this.#ids.set(node, model.id);
      }
      // Layout positions assume a fixed node size: space columns by the nodes' real widths, then
      // stack each column by their real heights.
      const columns = new Map<number, LGraphNode[]>();
      for (const node of laidOut) columns.set(node.pos[0], [...columns.get(node.pos[0]) ?? [], node]);
      let columnX = -Infinity;
      for (const x of [...columns.keys()].sort((a, b) => a - b)) {
        const column = columns.get(x)!;
        const left = Math.max(x, columnX);
        for (const node of column) node.pos[0] = left;
        columnX = left + Math.max(...column.map(node => node.size[0])) + 60;
      }
      for (const column of columns.values()) {
        column.sort((a, b) => a.pos[1] - b.pos[1]);
        let bottom = -Infinity;
        for (const node of column) {
          node.pos[1] = Math.max(node.pos[1], bottom + LiteGraph.NODE_TITLE_HEIGHT + 16);
          bottom = node.pos[1] + node.size[1];
        }
      }
      for (const link of links) {
        const from = this.#nodes.get(link.from);
        const to = this.#nodes.get(link.to);
        if (!from || !to) continue;
        const output = from.outputs.findIndex(slot => slot.name === link.output);
        const input = to.inputs.findIndex(slot => slot.name === link.input);
        if (output >= 0 && input >= 0) from.connect(output, to, input);
      }
      for (const [id, node] of this.#nodes) this.#positions.set(id, [node.pos[0], node.pos[1]]);
      if (selected && this.#nodes.has(selected)) {
        this.#view.selectNode(this.#nodes.get(selected)!);
        this.#selected = selected;
      }
      else if (selected) {
        this.#selected = undefined;
        this.#handlers.onSelect?.(undefined);
      }
    } finally {
      this.#updating = false;
    }
    if (!this.#fitted && nodes.length && this.element.clientWidth) {
      this.#fitted = true;
      this.fit();
    }
    this.#view.setDirty(true, true);
    this.#renderMobileForm();
  }

  #renderMobileForm(): void {
    const selected = this.#selected;
    this.#centerSelected.disabled = !selected || !this.#nodes.has(selected);
    this.#mobileNodes.replaceChildren(new Option('Choisir un nœud…', ''),
      ...this.#model.nodes.map(node => new Option(node.title, node.id)));
    this.#mobileNodes.value = selected ?? '';
    this.#mobileForm.replaceChildren();
    const node = this.#model.nodes.find(candidate => candidate.id === selected);
    if (!node) {
      this.#mobileForm.append(Object.assign(document.createElement('p'), { textContent: 'Choisir un nœud pour voir ses entrées.' }));
      return;
    }
    if (!node.editable) this.#mobileForm.append(Object.assign(document.createElement('p'), {
      textContent: 'Ce nœud est en lecture seule ; modifier le code ou le matériau pour le changer.',
    }));
    if (node.activationLabel && this.#handlers.onActivate) {
      const activate = Object.assign(document.createElement('button'), { type: 'button', textContent: node.activationLabel });
      activate.disabled = !(this.#handlers.canActivate?.(node.id) ?? true);
      activate.addEventListener('click', () => this.#handlers.onActivate?.(node.id));
      this.#mobileForm.append(activate);
    }
    if (node.editable && node.removable !== false && this.#handlers.onRemove) {
      const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Supprimer ce nœud' });
      remove.addEventListener('click', () => this.#handlers.onRemove?.(node.id));
      this.#mobileForm.append(remove);
    }
    const grouped = node.inputs.some(input => input.folder !== undefined);
    const groups = inputGroups(node.inputs);
    const containers = new Map<string | undefined, HTMLElement>();
    if (grouped) for (const group of groups) {
      const fieldset = document.createElement('fieldset');
      fieldset.append(Object.assign(document.createElement('legend'), { textContent: group.folder ?? 'Autres' }));
      this.#mobileForm.append(fieldset);
      containers.set(group.folder, fieldset);
    }
    for (const input of groups.flatMap(group => group.inputs)) {
      const container = containers.get(input.folder) ?? this.#mobileForm;
      const inputLabel = input.label ?? input.name;
      const label = document.createElement('div');
      label.className = 'mx-graph-input';
      label.append(Object.assign(document.createElement('span'), { textContent: `${inputLabel} (${input.type})` }));
      const link = this.#model.links.find(candidate => candidate.to === node.id && candidate.input === input.name);
      if (link) {
        label.append(Object.assign(document.createElement('span'), { textContent: `Connecté à ${link.from}.${link.output}` }));
        if (node.editable && this.#handlers.onUnlink) {
          const unlink = Object.assign(document.createElement('button'), { type: 'button', textContent: `Déconnecter ${inputLabel}` });
          unlink.addEventListener('click', () => this.#handlers.onUnlink?.(node.id, input.name));
          label.append(unlink);
        }
      } else if (input.widget && input.value !== undefined) {
        const values = Array.isArray(input.value) ? input.value : [input.value];
        const controls: Array<HTMLInputElement | HTMLSelectElement> = [];
        for (const value of values) {
          let control: HTMLInputElement | HTMLSelectElement;
          if (input.widget.kind === 'combo') {
            const select = document.createElement('select');
            for (const option of input.widget.values ?? [String(value)]) select.add(new Option(option, option));
            select.value = String(value);
            control = select;
          } else {
            const field = document.createElement('input');
            field.type = typeof value === 'boolean' ? 'checkbox' : typeof value === 'number' ? 'number' : 'text';
            if (field.type === 'checkbox') field.checked = Boolean(value);
            else field.value = String(value);
            if (field.type === 'number') {
              field.step = input.widget.integer ? '1' : 'any';
              if (input.widget.min !== undefined) field.min = String(input.widget.min);
              if (input.widget.max !== undefined) field.max = String(input.widget.max);
            }
            control = field;
          }
          control.disabled = !node.editable || !this.#handlers.onValue;
          control.setAttribute('aria-label', `${inputLabel}${values.length > 1 ? ` ${controls.length + 1}` : ''}`);
          controls.push(control);
          control.addEventListener('change', () => {
            if (controls.some(item => !item.checkValidity())) {
              error.textContent = 'Valeur invalide : vérifier le nombre et ses limites.';
              return;
            }
            const parsed = controls.map(item => item instanceof HTMLSelectElement ? item.value
              : item.type === 'checkbox' ? item.checked : item.type === 'number' ? item.valueAsNumber : item.value);
            if (parsed.some(item => typeof item === 'number' && !Number.isFinite(item))) {
              error.textContent = 'Valeur numérique requise.';
              return;
            }
            error.textContent = '';
            if (Array.isArray(input.value)) {
              if (!parsed.every((item): item is number => typeof item === 'number')) {
                error.textContent = 'Les composantes doivent être numériques.';
                return;
              }
              this.#handlers.onValue?.(node.id, input.name, parsed);
            } else {
              this.#handlers.onValue?.(node.id, input.name, parsed[0]!);
            }
          });
          label.append(control);
        }
      }
      const error = document.createElement('span');
      error.setAttribute('role', 'alert');
      label.append(error);
      if (node.editable && this.#handlers.onLink) {
        const choices = this.#model.nodes.filter(candidate => candidate.id !== node.id)
          .flatMap(candidate => candidate.outputs.filter(output => output.type === input.type)
            .map(output => ({ node: candidate, output })));
        if (choices.length) {
          const chooser = document.createElement('select');
          chooser.setAttribute('aria-label', `Connecter ${inputLabel}`);
          chooser.add(new Option('Connecter à…', ''));
          for (const [index, choice] of choices.entries()) chooser.add(new Option(`${choice.node.title} · ${choice.output.name}`, String(index)));
          chooser.addEventListener('change', () => {
            if (chooser.value === '') return;
            const choice = choices[Number(chooser.value)];
            if (choice) this.#handlers.onLink?.({ from: choice.node.id, output: choice.output.name, to: node.id, input: input.name });
            chooser.value = '';
          });
          label.append(chooser);
        }
      }
      if (node.editable && this.#handlers.onConnectIndexed && (this.#handlers.canConnectIndexed?.(node.id, input.name) ?? true)) {
        const connect = Object.assign(document.createElement('button'), { type: 'button', textContent: `Connecter un résultat indexé à ${inputLabel}` });
        connect.addEventListener('click', () => this.#handlers.onConnectIndexed?.(node.id, input.name));
        label.append(connect);
      }
      container.append(label);
    }
    for (const input of node.editable && this.#handlers.onAddInput ? node.optionalInputs ?? [] : []) {
      const add = Object.assign(document.createElement('button'), { type: 'button', textContent: `Ajouter ${input.label ?? input.name} (${input.type})` });
      add.addEventListener('click', () => this.#handlers.onAddInput?.(node.id, input.name));
      this.#mobileForm.append(add);
    }
  }

  /** Positions of the nodes, e.g. to remember a layout. */
  get positions(): ReadonlyMap<string, readonly [number, number]> {
    return this.#positions;
  }

  /**
   * Page coordinates (CSS pixels) of a node's widget, input or output, for automation and tests:
   * `element.mxGraph.point("noise", "widget", "octaves")`.
   */
  point(id: string, kind: 'widget' | 'input' | 'output' | 'title', name = ''): { x: number; y: number } | undefined {
    const node = this.#nodes.get(id);
    if (!node) return undefined;
    let local: [number, number] | undefined;
    if (kind === 'title') local = [node.pos[0] + 40, node.pos[1] - LiteGraph.NODE_TITLE_HEIGHT / 2];
    else if (kind === 'widget') {
      const widget = node.widgets?.find(candidate => candidate.name === name);
      if (widget) local = [node.pos[0] + node.size[0] - 20, node.pos[1] + (widget.y ?? 0) + LiteGraph.NODE_WIDGET_HEIGHT / 2];
    } else {
      const slots = kind === 'input' ? node.inputs : node.outputs;
      const index = slots.findIndex(slot => slot.name === name);
      if (index >= 0) {
        const position = kind === 'input' ? node.getInputPos(index) : node.getOutputPos(index);
        local = [position[0], position[1]];
      }
    }
    if (!local) return undefined;
    const converted = this.#view.ds.convertOffsetToCanvas(local);
    const bounds = this.#canvas.getBoundingClientRect();
    return { x: bounds.left + converted[0]!, y: bounds.top + converted[1]! };
  }

  /** Forgets moved positions: the next `set()` uses its layout again. */
  resetPositions(): void {
    this.#positions.clear();
    this.#fitted = false;
    this.#forgetCurrentPositions = true;
  }

  restorePositions(positions: ReadonlyMap<string, readonly [number, number]>): void {
    this.resetPositions();
    for (const [id, position] of positions) this.#positions.set(id, [position[0], position[1]]);
  }

  get viewport(): GraphViewport {
    return { scale: this.#view.ds.scale, offset: [this.#view.ds.offset[0], this.#view.ds.offset[1]] };
  }

  /** Restores a pan and zoom (instead of fitting the graph on the first `set()`). */
  set viewport(viewport: GraphViewport) {
    this.#view.ds.scale = viewport.scale;
    this.#view.ds.offset[0] = viewport.offset[0];
    this.#view.ds.offset[1] = viewport.offset[1];
    this.#fitted = true;
    this.#view.setDirty(true, true);
  }

  /**
   * Opens a filterable list at the pointer position (page coordinates); resolves with the picked
   * value, or undefined when dismissed (Échap, click outside).
   */
  pick(at: { x: number; y: number }, title: string, groups: readonly PickerGroup[]): Promise<string | undefined> {
    this.element.querySelector('.mx-graph-picker')?.remove();
    const bounds = this.element.getBoundingClientRect();
    const popup = document.createElement('div');
    popup.className = 'mx-graph-picker';
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', title);
    const heading = Object.assign(document.createElement('strong'), { textContent: title });
    const search = Object.assign(document.createElement('input'), { type: 'search', placeholder: 'Filtrer…' });
    search.setAttribute('aria-label', 'Filtrer');
    const list = document.createElement('ul');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', title);
    popup.append(heading, search, list);
    this.element.append(popup);
    const width = popup.offsetWidth;
    const height = popup.offsetHeight;
    popup.style.left = `${Math.max(8, Math.min(at.x - bounds.left, bounds.width - width - 8))}px`;
    popup.style.top = `${Math.max(8, Math.min(at.y - bounds.top, bounds.height - height - 8))}px`;
    return new Promise((resolve) => {
      let items: { element: HTMLLIElement; value: string }[] = [];
      let active = 0;
      const close = (value?: string): void => {
        document.removeEventListener('pointerdown', outside, true);
        popup.remove();
        this.#canvas.focus();
        resolve(value);
      };
      const outside = (event: PointerEvent): void => { if (!popup.contains(event.target as Node)) close(); };
      const highlight = (index: number): void => {
        if (!items.length) return;
        active = (index + items.length) % items.length;
        items.forEach((item, i) => item.element.setAttribute('aria-selected', String(i === active)));
        items[active]!.element.scrollIntoView({ block: 'nearest' });
      };
      const render = (): void => {
        const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
        list.replaceChildren();
        items = [];
        for (const group of groups) {
          const matches = group.items.filter(item => words.every(word => `${item.label} ${item.detail ?? ''}`.toLowerCase().includes(word)));
          if (!matches.length) continue;
          list.append(Object.assign(document.createElement('li'), { role: 'presentation', textContent: group.label }));
          for (const item of matches.slice(0, 300)) {
            const element = document.createElement('li');
            element.setAttribute('role', 'option');
            element.textContent = item.label;
            if (item.detail) element.append(Object.assign(document.createElement('small'), { textContent: item.detail }));
            element.addEventListener('pointerdown', event => event.preventDefault());
            element.addEventListener('click', () => close(item.value));
            list.append(element);
            items.push({ element, value: item.value });
          }
        }
        if (!items.length) list.append(Object.assign(document.createElement('p'), { textContent: 'Aucun nœud compatible.' }));
        highlight(0);
      };
      search.addEventListener('input', render);
      search.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          highlight(active + (event.key === 'ArrowDown' ? 1 : -1));
        } else if (event.key === 'Enter') {
          event.preventDefault();
          close(items[active]?.value);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      });
      document.addEventListener('pointerdown', outside, true);
      render();
      search.focus();
    });
  }

  /** Selects a node; `center` also scrolls it into view (e.g. when chosen from a list). */
  select(id: string | undefined, center = false): void {
    if (!id) {
      const selected = this.#selected;
      this.#selected = undefined;
      this.#view.deselectAll();
      if (selected) this.#handlers.onSelect?.(undefined);
      this.#renderMobileForm();
      this.#view.setDirty(true, true);
      return;
    }
    const node = this.#nodes.get(id);
    if (!node) return;
    if (this.#view.selectedItems.size !== 1 || !this.#view.selectedItems.has(node)) {
      this.#view.selectNode(node);
      this.#syncSelection();
    }
    if (center) this.#view.centerOnNode(node);
    this.#view.setDirty(true, true);
  }

  exitFullscreen(): void {
    if (this.#fullscreenDialog.open) this.#fullscreenDialog.close();
  }

  #centerAt(x: number, y: number): void {
    const scale = this.#view.ds.scale;
    this.#view.ds.offset[0] = this.element.clientWidth / (2 * scale) - x;
    this.#view.ds.offset[1] = this.element.clientHeight / (2 * scale) - y;
    this.#view.setDirty(true, true);
  }

  #drawOverview(): void {
    if (!this.#overview.isConnected || !this.#overview.getClientRects().length) return;
    const scale = this.#view.ds.scale;
    const view = { left: -this.#view.ds.offset[0], top: -this.#view.ds.offset[1],
      width: this.element.clientWidth / scale, height: this.element.clientHeight / scale };
    let left = view.left, top = view.top, right = view.left + view.width, bottom = view.top + view.height;
    const nodes = [...this.#nodes.values()];
    for (const node of nodes) {
      left = Math.min(left, node.pos[0]);
      top = Math.min(top, node.pos[1] - LiteGraph.NODE_TITLE_HEIGHT);
      right = Math.max(right, node.pos[0] + node.size[0]);
      bottom = Math.max(bottom, node.pos[1] + node.size[1]);
    }
    const key = JSON.stringify([view, this.#selected, this.#model.links,
      ...nodes.map(node => [node.pos[0], node.pos[1], node.size[0], node.size[1]])]);
    if (key === this.#overviewKey) return;
    this.#overviewKey = key;
    const margin = 4;
    const mapScale = Math.min((144 - margin * 2) / Math.max(1, right - left), (88 - margin * 2) / Math.max(1, bottom - top));
    const x = (144 - (right - left) * mapScale) / 2;
    const y = (88 - (bottom - top) * mapScale) / 2;
    this.#overviewProjection = { left, top, scale: mapScale, x, y };
    const context = this.#overview.getContext('2d');
    if (!context) throw new Error('Impossible d’afficher la mini-carte du graphe.');
    context.setTransform(2, 0, 0, 2, 0, 0);
    context.clearRect(0, 0, 144, 88);
    context.strokeStyle = '#546579';
    context.lineWidth = 1;
    for (const link of this.#model.links) {
      const from = this.#nodes.get(link.from);
      const to = this.#nodes.get(link.to);
      if (!from || !to) continue;
      context.beginPath();
      context.moveTo(x + (from.pos[0] + from.size[0] - left) * mapScale, y + (from.pos[1] + from.size[1] / 2 - top) * mapScale);
      context.lineTo(x + (to.pos[0] - left) * mapScale, y + (to.pos[1] + to.size[1] / 2 - top) * mapScale);
      context.stroke();
    }
    for (const node of nodes) {
      context.fillStyle = this.#ids.get(node) === this.#selected ? '#70c8ff' : '#697c99';
      context.fillRect(x + (node.pos[0] - left) * mapScale, y + (node.pos[1] - LiteGraph.NODE_TITLE_HEIGHT - top) * mapScale,
        Math.max(2, node.size[0] * mapScale), Math.max(2, (node.size[1] + LiteGraph.NODE_TITLE_HEIGHT) * mapScale));
    }
    context.strokeStyle = '#ffdb70';
    context.lineWidth = 1.5;
    context.strokeRect(x + (view.left - left) * mapScale, y + (view.top - top) * mapScale,
      view.width * mapScale, view.height * mapScale);
  }

  /** Zooms and pans so every node is visible. */
  fit(): void {
    if (!this.#nodes.size) return;
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const node of this.#nodes.values()) {
      left = Math.min(left, node.pos[0]);
      top = Math.min(top, node.pos[1] - LiteGraph.NODE_TITLE_HEIGHT);
      right = Math.max(right, node.pos[0] + node.size[0]);
      bottom = Math.max(bottom, node.pos[1] + node.size[1]);
    }
    const margin = 24;
    const width = Math.max(1, this.element.clientWidth);
    const height = Math.max(1, this.element.clientHeight);
    // Below 0.4 the text is unreadable: a large graph is then panned rather than shrunk.
    const scale = Math.min(1.2, Math.max(0.4, Math.min(width / (right - left + margin * 2), height / (bottom - top + margin * 2))));
    this.#view.ds.scale = scale;
    this.#view.ds.offset[0] = -left + margin + (width / scale - (right - left + margin * 2)) / 2;
    this.#view.ds.offset[1] = -top + margin + (height / scale - (bottom - top + margin * 2)) / 2;
    this.#view.setDirty(true, true);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#resize.disconnect();
    this.#view.pause_rendering = true;
    this.#view.stopRendering();
    // Litegraph binds keyup in capture phase but unbindEvents omits the capture flag.
    if (this.#view._key_callback) this.#canvas.ownerDocument.removeEventListener('keyup', this.#view._key_callback, true);
    this.#view.unbindEvents();
    this.#graph.detachCanvas(this.#view);
    this.#graph.clear();
    if (this.#fullscreenDialog.open) this.#fullscreenDialog.close();
    this.#fullscreenDialog.remove();
    this.element.remove();
  }

  #syncSelection(): void {
    const selected = this.#selectedId();
    if (selected === this.#selected) return;
    this.#selected = selected;
    this.#handlers.onSelect?.(selected);
    this.#renderMobileForm();
  }

  #selectedId(): string | undefined {
    for (const item of this.#view.selectedItems) {
      const id = item instanceof LGraphNode ? this.#ids.get(item) : undefined;
      if (id) return id;
    }
    return undefined;
  }

  #fitCanvas(): void {
    if (this.#disposed) return;
    if (!this.element.clientWidth || !this.element.clientHeight) {
      this.#view.pause_rendering = true;
      this.#view.stopRendering();
      return;
    }
    const width = Math.max(1, this.element.clientWidth);
    const height = Math.max(1, this.element.clientHeight);
    const ratio = window.devicePixelRatio || 1;
    this.#canvasViewport[2] = width;
    this.#canvasViewport[3] = height;
    // Litegraph's resize uses physical pixels, but its viewport and pointer coordinates use CSS pixels.
    this.#view.resize(Math.round(width * ratio), Math.round(height * ratio));
    this.#view.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const background = this.#view.bgctx ?? this.#view.bgcanvas.getContext('2d');
    if (!background) throw new Error('Contexte du fond du graphe indisponible.');
    this.#view.bgctx = background;
    background.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (!this.#fitted && this.#nodes.size && this.element.clientWidth) {
      this.#fitted = true;
      this.fit();
    }
    this.#view.setDirty(true, true);
    this.#view.pause_rendering = false;
    this.#view.startRendering();
  }

  #createNode(model: GraphNode): LGraphNode {
    const node = new LGraphNode(model.title);
    node.color = model.warning ? NODE_COLORS.warning : NODE_COLORS.color;
    node.bgcolor = NODE_COLORS.bgcolor;
    // The model owns nodes: litegraph's Delete/Backspace (deleteSelected) only honours block_delete.
    node.removable = false;
    node.block_delete = true;
    node.resizable = true;
    node.onConnectInput = () => this.#updating || model.editable;
    for (const output of model.outputs) node.addOutput(output.name, output.type);
    const grouped = model.inputs.some(input => input.folder !== undefined);
    const addInput = (input: GraphInput): void => {
      let widget = model.editable && input.widget && input.value !== undefined ? this.#addWidget(node, model, input) : undefined;
      if (grouped && !widget) {
        node.addCustomWidget({
          name: input.name, type: 'custom', value: '', options: {}, y: 0,
          computeSize: (): [number, number] => [0, LiteGraph.NODE_WIDGET_HEIGHT],
          draw: (ctx: CanvasRenderingContext2D, _node: LGraphNode, width: number, y: number) => {
            ctx.save();
            ctx.fillStyle = LiteGraph.NODE_TEXT_COLOR;
            ctx.font = '12px system-ui, sans-serif';
            ctx.fillText(input.label ?? input.name, 20, y + 15, width - 30);
            ctx.restore();
          },
        });
        widget = input.name;
      }
      node.addInput(input.name, input.type, {
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(widget ? { widget: { name: widget } } : {}),
      });
    };
    for (const [index, group] of inputGroups(model.inputs).entries()) {
      if (grouped) {
        const title = group.folder ?? 'Autres';
        node.addCustomWidget({
          name: `\u0000folder-${index}`, type: 'custom', value: '', options: {}, y: 0,
          computeSize: (): [number, number] => [0, 20],
          draw: (ctx: CanvasRenderingContext2D, _node: LGraphNode, width: number, y: number) => {
            ctx.save();
            ctx.fillStyle = '#b9c9e6';
            ctx.font = 'bold 12px system-ui, sans-serif';
            ctx.fillText(title, 20, y + 15, width - 30);
            ctx.restore();
          },
        });
      }
      for (const input of group.inputs) addInput(input);
    }
    node.onConnectionsChange = (type, index) => {
      if (this.#updating || type !== LiteGraph.INPUT) return;
      const input = node.inputs[index];
      if (input) this.#inputChanged(model.id, input.name);
    };
    // Right click on an input: feed it from a new or existing node of its type.
    node.getSlotMenuOptions = (slot) => {
      const input = slot.input;
      const items: IContextMenuValue[] = [];
      if (input && model.editable && this.#handlers.upstreamChoices) {
        items.push({
          content: 'Ajouter un nœud en amont…',
          callback: (_value, _options, event) => { void this.#openUpstream(model.id, input.name, event); },
        });
      }
      const outputLinksEditable = !slot.output || this.#model.links
        .filter(link => link.from === model.id && link.output === slot.output?.name)
        .every(link => this.#model.nodes.find(candidate => candidate.id === link.to)?.editable);
      if ((input?.link != null && model.editable) || (slot.output?.links?.length && outputLinksEditable)) {
        items.push({ content: 'Disconnect Links', slot } as IContextMenuValue);
      }
      return items;
    };
    const size = node.computeSize();
    node.size = [Math.max(size[0], 180), size[1]];
    if (model.previewArea) {
      node.size[1] += 84;
      const image = document.createElement('canvas');
      image.width = image.height = 0;
      this.#previewImages.set(model.id, image);
      if (model.preview) this.updatePreview(model.id, model.preview);
      node.onDrawForeground = (context: CanvasRenderingContext2D) => {
        const x = 8;
        const y = node.size[1] - 78;
        const width = node.size[0] - 16;
        context.save();
        context.fillStyle = '#101018';
        context.fillRect(x, y, width, 68);
        if (image.width && image.height) {
          const fitted = fitGraphPreviewImage(image.width, image.height, width, 68);
          context.drawImage(image, x + fitted.x, y + fitted.y, fitted.width, fitted.height);
        }
        context.restore();
      };
    }
    return node;
  }

  /** Refreshes a thumbnail without rebuilding nodes or interrupting an active drag. */
  updatePreview(id: string, preview: NonNullable<GraphNode['preview']>): void {
    const image = this.#previewImages.get(id);
    if (!image || this.#disposed) return;
    if (!Number.isInteger(preview.width) || preview.width <= 0 || !Number.isInteger(preview.height)
      || preview.height <= 0 || preview.rgba.length !== preview.width * preview.height * 4) {
      throw new Error('Dimensions de l’aperçu du nœud invalides.');
    }
    image.width = preview.width;
    image.height = preview.height;
    const context = image.getContext('2d');
    if (!context) throw new Error('Contexte de l’aperçu du nœud indisponible.');
    context.putImageData(new ImageData(new Uint8ClampedArray(preview.rgba), image.width, image.height), 0, 0);
    this.#view.setDirty(true, false);
  }

  /** Adds the value widget of `input`; returns its name. */
  #addWidget(node: LGraphNode, model: GraphNode, input: GraphInput): string | undefined {
    const spec = input.widget!;
    const report = (value: GraphValue): void => {
      if (!this.#updating) this.#handlers.onValue?.(model.id, input.name, value);
    };
    const value = input.value!;
    if (spec.kind === 'toggle' && typeof value === 'boolean') {
      node.addWidget('toggle', input.name, value, (next: unknown) => report(Boolean(next)));
    } else if (spec.kind === 'number' && typeof value === 'number') {
      node.addWidget('number', input.name, value, (next: unknown) => report(Number(next)), {
        ...(spec.min !== undefined ? { min: spec.min } : {}), ...(spec.max !== undefined ? { max: spec.max } : {}),
        step2: spec.integer ? 1 : Math.max(0.001, ((spec.max ?? 1) - (spec.min ?? 0)) / 100), precision: spec.integer ? 0 : 3,
      });
    } else if (spec.kind === 'combo' && typeof value === 'string') {
      node.addWidget('combo', input.name, value, (next: unknown) => report(String(next)), { values: [...(spec.values ?? [value])] });
    } else if (Array.isArray(value)) {
      const size = value.length;
      node.addWidget('text', input.name, formatGraphVector(value), (next: unknown) => {
        const parsed = parseGraphVector(String(next), size);
        if (parsed) report(parsed);
        else this.set(this.#model.nodes, this.#model.links);
      });
    } else {
      node.addWidget('text', input.name, String(value), (next: unknown) => report(String(next)));
    }
    const added = node.widgets?.find(widget => widget.name === input.name);
    if (added && input.label !== undefined) added.label = input.label;
    return input.name;
  }

  /** Link edits arrive as disconnect + connect pairs: report the final state of each input once. */
  #inputChanged(id: string, input: string): void {
    const key = `${id}\u0000${input}`;
    if (this.#pendingInputs.has(key)) return;
    this.#pendingInputs.add(key);
    queueMicrotask(() => {
      this.#pendingInputs.delete(key);
      const node = this.#nodes.get(id);
      const slot = node?.inputs.find(candidate => candidate.name === input);
      if (!node || !slot) return;
      if (!this.#model.nodes.find(candidate => candidate.id === id)?.editable) {
        this.set(this.#model.nodes, this.#model.links);
        return;
      }
      const link = slot.link === null ? undefined : this.#graph.links.get(slot.link);
      const origin = link ? this.#graph.getNodeById(link.origin_id) : undefined;
      const from = origin ? this.#ids.get(origin) : undefined;
      if (link && origin && from) this.#handlers.onLink?.({ from, output: origin.outputs[link.origin_slot]!.name, to: id, input });
      else this.#handlers.onUnlink?.(id, input);
    });
  }

  #nodeMenu(node: LGraphNode): IContextMenuValue<string>[] {
    const id = this.#ids.get(node);
    const model = id ? this.#model.nodes.find(candidate => candidate.id === id) : undefined;
    if (!id || !model) return [];
    const items: IContextMenuValue<string>[] = [];
    if (this.#handlers.onActivate && (this.#handlers.canActivate?.(id) ?? true)) {
      items.push({ content: model.activationLabel ?? 'Aller au nœud', callback: () => { this.#handlers.onActivate!(id); } });
    }
    if (model.editable && model.removable !== false && this.#handlers.onRemove) {
      items.push({ content: 'Supprimer le nœud', callback: () => { this.#handlers.onRemove!(id); } });
    }
    const indexedInputs = model.inputs.filter(input => this.#handlers.canConnectIndexed?.(id, input.name) ?? true);
    if (model.editable && indexedInputs.length && this.#handlers.onConnectIndexed) {
      items.push({
        content: 'Connecter un résultat indexé à', has_submenu: true,
        submenu: { options: indexedInputs.map(input => ({
          content: input.label ?? input.name, callback: () => { this.#handlers.onConnectIndexed!(id, input.name); },
        })) },
      } as IContextMenuValue<string>);
    }
    if (model.editable && model.optionalInputs?.length && this.#handlers.onAddInput) {
      items.push({
        content: 'Ajouter une entrée', has_submenu: true,
        submenu: { options: model.optionalInputs.map(input => ({ content: `${input.label ?? input.name} (${input.type})`, callback: () => { this.#handlers.onAddInput!(id, input.name); } })) },
      } as IContextMenuValue<string>);
    }
    if (model.editable && (model.inputs.length || model.optionalInputs?.length) && this.#handlers.upstreamChoices) {
      items.push({
        content: 'Ajouter un nœud en amont de', has_submenu: true,
        submenu: {
          options: [...model.inputs, ...model.optionalInputs ?? []].map(input => ({
            content: `${input.label ?? input.name} (${input.type})`,
            callback: (_value: unknown, _options: unknown, event?: MouseEvent) => { void this.#openUpstream(id, input.name, event); },
          })),
        },
      } as IContextMenuValue<string>);
    }
    items.push({ content: 'Ajuster la vue', callback: () => { this.fit(); } });
    return items;
  }

  /** « Ajouter un nœud en amont » of `id.input`: lists the caller's choices, then reports the pick. */
  async openUpstream(id: string, input: string, at?: { x: number; y: number }): Promise<void> {
    const choices = this.#handlers.upstreamChoices?.(id, input) ?? [];
    const model = this.#model.nodes.find(node => node.id === id);
    const selected = [...model?.inputs ?? [], ...model?.optionalInputs ?? []].find(candidate => candidate.name === input);
    const type = selected?.type ?? '';
    const bounds = this.element.getBoundingClientRect();
    const value = await this.pick(at ?? { x: bounds.left + 24, y: bounds.top + 24 }, `En amont de ${selected?.label ?? input}${type ? ` (${type})` : ''}`, choices);
    if (value !== undefined) this.#handlers.onPickUpstream?.(id, input, value);
  }

  #openUpstream(id: string, input: string, event?: MouseEvent): Promise<void> {
    return this.openUpstream(id, input, event ? { x: event.clientX, y: event.clientY } : undefined);
  }

  /** Lists nodes accepting `id.output` (by type), then reports the pick. */
  async openDownstream(id: string, output: string, at?: { x: number; y: number }): Promise<void> {
    const choices = this.#handlers.downstreamChoices?.(id, output) ?? [];
    const type = this.#model.nodes.find(node => node.id === id)?.outputs.find(candidate => candidate.name === output)?.type ?? '';
    const bounds = this.element.getBoundingClientRect();
    const value = await this.pick(at ?? { x: bounds.left + 24, y: bounds.top + 24 }, `En aval de ${output}${type ? ` (${type})` : ''}`, choices);
    if (value !== undefined) this.#handlers.onPickDownstream?.(id, output, value);
  }
}
