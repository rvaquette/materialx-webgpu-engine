// Dockable workbench (dockview-core): the render view, render controls, script editor and material
// graph are panels that can be docked by dragging their tab, floated, maximized, resized with the
// sashes, and minimized (removed from the layout, restored from the activity bar). The layout is
// remembered between visits.
import { createDockview, themeAbyss } from 'dockview-core/dist/dockview-core.js';
import type {
  DockviewApi, DockviewGroupPanel, IContentRenderer, IDockviewPanel, IHeaderActionsRenderer, SerializedDockview,
} from 'dockview-core';
import { icon, type IconName } from './icons.ts';

const LAYOUT_KEY = 'materialx-webgpu-engine.workbench.v1';

export type WorkbenchPreset = 'creation' | 'materials' | 'animation' | 'render';

export interface PanelPlacement {
  /** Side of `reference` (the render view by default) where the panel opens. */
  direction: 'left' | 'right' | 'above' | 'below' | 'within';
  reference?: string;
  /** Initial width (left/right) or height (above/below) in pixels. */
  size?: number;
}

export interface WorkbenchPanel {
  id: string;
  title: string;
  /** The panel content, created when the panel first opens. */
  create(): HTMLElement | Promise<HTMLElement>;
  placement: PanelPlacement;
  /** Shown in the default layout. */
  visible?: boolean;
}

// Animation controls are part of the render panel, rather than a separate panel.
const PRESETS: Record<WorkbenchPreset, readonly { id: string; placement?: PanelPlacement }[]> = {
  creation: [
    { id: 'view' }, { id: 'render' }, { id: 'script' },
  ],
  materials: [
    { id: 'view' }, { id: 'render' }, { id: 'graph' },
  ],
  animation: [
    { id: 'view' },
    { id: 'render', placement: { direction: 'right', size: 380 } },
    { id: 'script', placement: { direction: 'below', size: 300 } },
  ],
  render: [
    { id: 'view' }, { id: 'render', placement: { direction: 'left', size: 440 } },
  ],
};

const STYLE = `
#workbench { position: relative; flex: 1; min-width: 0; min-height: 0; }
#workbench .dv-dockview { --dv-background-color: #101014; --dv-group-view-background-color: #14141b;
  --dv-tabs-and-actions-container-background-color: #18181f; --dv-activegroup-visiblepanel-tab-background-color: #22222c;
  --dv-tabs-and-actions-container-font-size: 12px; }
.mx-workbench-content { position: relative; width: 100%; height: 100%; display: flex; overflow: hidden; }
.mx-workbench-content > * { flex: 1; min-width: 0; min-height: 0; }
.mx-workbench-actions { display: flex; align-items: center; gap: 2px; height: 100%; padding: 0 4px; }
.mx-workbench-actions button { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 22px;
  padding: 0; color: #a8a8b8; background: none; border: 0; border-radius: 6px; cursor: pointer; }
.mx-workbench-actions button:hover { color: #fff; background: #2c2c38; }
.mx-workbench-actions svg { width: 15px; height: 15px; }
`;

class PanelContent implements IContentRenderer {
  readonly element = Object.assign(document.createElement('div'), { className: 'mx-workbench-content' });

  constructor(id: string, content: Promise<HTMLElement>) {
    const loading = document.createElement('div');
    loading.setAttribute('role', 'status');
    loading.textContent = 'Loading panel…';
    this.element.append(loading);
    void content.then(child => {
      this.element.replaceChildren(child);
      if (id === 'graph' && child instanceof HTMLDialogElement && !child.open && this.element.isConnected) child.show();
    }, (error: unknown) => {
      loading.setAttribute('role', 'alert');
      loading.textContent = `Failed to load panel: ${error instanceof Error ? error.message : String(error)}`;
      console.error('Failed to load panel', error);
    });
  }

  init(): void {}
}

/** Header buttons of a group: minimize, float / dock, maximize / restore. */
class GroupActions implements IHeaderActionsRenderer {
  readonly element = Object.assign(document.createElement('div'), { className: 'mx-workbench-actions' });
  readonly #group: DockviewGroupPanel;
  readonly #workbench: Workbench;
  readonly #disposables: { dispose(): void }[] = [];

  constructor(group: DockviewGroupPanel, workbench: Workbench) {
    this.#group = group;
    this.#workbench = workbench;
  }

  init(): void {
    const render = (): void => this.#render();
    this.#disposables.push(this.#group.api.onDidLocationChange(render), this.#workbench.api.onDidMaximizedGroupChange(render));
    render();
  }

  #button(name: IconName, label: string, action: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = icon(name);
    button.title = label;
    button.setAttribute('aria-label', label);
    button.addEventListener('pointerdown', event => event.stopPropagation());
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      action();
    });
    return button;
  }

  #render(): void {
    const group = this.#group;
    const active = (): IDockviewPanel | undefined => group.activePanel;
    const floating = group.api.location.type === 'floating';
    const maximized = group.api.isMaximized();
    this.element.replaceChildren(
      this.#button('minimize', 'Minimize: hide the panel (reopen it from the sidebar)', () => {
        const panel = active();
        if (panel) this.#workbench.hide(panel.id);
      }),
      this.#button(floating ? 'dock' : 'float', floating ? 'Dock panel' : 'Detach into a floating window', () => {
        const panel = active();
        if (!panel) return;
        if (floating) group.api.moveTo({ position: 'right' });
        else this.#workbench.api.addFloatingGroup(panel, { width: 640, height: 480, position: { top: 60, left: 120 } });
      }),
      this.#button(maximized ? 'restore' : 'maximize', maximized ? 'Restore' : 'Maximize', () => {
        if (maximized) this.#workbench.api.exitMaximizedGroup();
        else {
          const panel = active();
          if (panel) this.#workbench.api.maximizeGroup(panel);
        }
      }),
    );
    // A floating group cannot be maximized.
    if (floating) this.element.lastElementChild!.remove();
  }

  dispose(): void {
    for (const disposable of this.#disposables) disposable.dispose();
  }
}

export class Workbench {
  readonly api: DockviewApi;
  readonly #panels = new Map<string, WorkbenchPanel>();
  readonly #contents = new Map<string, Promise<HTMLElement>>();
  readonly #listeners = new Set<(id: string, visible: boolean) => void>();
  readonly #navigationListeners = new Set<() => void>();
  readonly #backHistory: string[] = [];
  #activePanel: string | undefined;
  #trackingNavigation = false;
  #goingBack = false;
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  #restoring = false;
  #rebuilding = false;
  #defaultLayout = false;
  #multiWindow = false;
  #compact: { desktop: SerializedDockview; selected: string } | undefined;

  constructor(host: HTMLElement, panels: readonly WorkbenchPanel[]) {
    if (!document.getElementById('mx-workbench-style')) {
      document.head.append(Object.assign(document.createElement('style'), { id: 'mx-workbench-style', textContent: STYLE }));
    }
    for (const panel of panels) this.#panels.set(panel.id, panel);
    this.api = createDockview(host, {
      theme: themeAbyss,
      createComponent: ({ name }) => new PanelContent(name, this.#content(name)),
      createRightHeaderActionComponent: group => new GroupActions(group, this),
      getTabContextMenuItems: () => ['maximize', 'float', 'separator', 'close'],
    });
    this.api.onDidAddPanel(panel => this.#notify(panel.id, true));
    this.api.onDidRemovePanel(panel => this.#notify(panel.id, false));
    this.api.onDidLayoutChange(() => this.#save());
    this.api.onDidActivePanelChange(({ panel }) => {
      if (!this.#rebuilding && !this.#restoring) this.#recordNavigation(panel?.id);
    });
    if (!this.#restore()) {
      this.#defaultLayout = true;
      for (const panel of panels) if (panel.visible) this.show(panel.id, false);
    }
    // Documentation and camera settings no longer live in restored dock panels.
    for (const id of ['nodes', 'camera']) {
      const legacy = !this.#panels.has(id) && this.api.getPanel(id);
      if (legacy) this.api.removePanel(legacy);
    }
    if (!this.api.activePanel) this.api.panels[0]?.api.setActive();
    this.#activePanel = this.api.activePanel?.id;
    this.#trackingNavigation = true;
  }

  get canGoBack(): boolean {
    return this.#backHistory.length > 0;
  }

  goBack(): void {
    const id = this.#backHistory.pop();
    if (!id) return;
    this.#goingBack = true;
    try {
      this.show(id);
    } finally {
      this.#goingBack = false;
      this.#notifyNavigation();
    }
  }

  onNavigationChange(listener: () => void): void {
    this.#navigationListeners.add(listener);
  }

  #recordNavigation(id: string | undefined): void {
    if (!this.#trackingNavigation || !id || id === this.#activePanel) return;
    if (!this.#goingBack && this.#activePanel) {
      this.#backHistory.push(this.#activePanel);
      if (this.#backHistory.length > 100) this.#backHistory.shift();
    }
    this.#activePanel = id;
    this.#notifyNavigation();
  }

  #notifyNavigation(): void {
    for (const listener of this.#navigationListeners) listener();
  }

  /** Adds a panel spec after creation (e.g. a lazily attached editor). */
  register(panel: WorkbenchPanel): void {
    this.#panels.set(panel.id, panel);
    this.api.getPanel(panel.id)?.api.setTitle(panel.title);
    this.#waiting.get(panel.id)?.(panel);
    this.#waiting.delete(panel.id);
    if (this.#compact) {
      if (this.#defaultLayout && panel.visible && !this.#hiddenPending.has(panel.id) && !this.#pending.has(panel.id)) {
        this.#pending.set(panel.id, undefined);
      }
      if (this.#compact.selected === panel.id) this.showCompact(panel.id);
      return;
    }
    if (this.#pending.has(panel.id)) {
      this.#flushPending();
    } else if (this.#defaultLayout && panel.visible && !this.#hiddenPending.has(panel.id)) {
      this.show(panel.id, false);
    }
  }

  /** Requested panels whose specs are registered later. */
  readonly #pending = new Map<string, PanelPlacement | undefined>();
  readonly #hiddenPending = new Set<string>();

  isVisible(id: string): boolean {
    return this.api.getPanel(id) !== undefined;
  }

  isPanelShown(id: string): boolean {
    return this.api.getPanel(id)?.api.isVisible ?? false;
  }

  show(id: string, focus = true): void {
    if (this.#compact) {
      this.showCompact(id);
      return;
    }
    this.#hiddenPending.delete(id);
    this.#show(id, focus);
  }

  #show(id: string, focus: boolean, placement?: PanelPlacement): void {
    const existing = this.api.getPanel(id);
    if (existing) {
      if (focus) existing.api.setActive();
      return;
    }
    const spec = this.#panels.get(id);
    if (!spec) {
      this.#pending.set(id, placement);
      return;
    }
    const otherEditor = id === 'graph' ? 'script' : id === 'script' ? 'graph' : undefined;
    const editorPlacement: PanelPlacement | undefined = this.#multiWindow && otherEditor && this.isVisible(otherEditor)
      ? { direction: 'within', reference: otherEditor } : undefined;
    const viewAnchor = this.isVisible('script') ? 'script' : this.isVisible('graph') ? 'graph' : undefined;
    const viewPlacement: PanelPlacement | undefined = this.#multiWindow && id === 'view' && viewAnchor
      ? { direction: 'left', reference: viewAnchor, size: Math.floor(this.api.width / 2) } : undefined;
    const { direction, reference = 'view', size } = placement ?? editorPlacement ?? viewPlacement ?? spec.placement;
    if (reference !== id && this.#pending.has(reference)) {
      this.#pending.set(id, placement);
      return;
    }
    const anchor = reference !== id ? this.api.getPanel(reference) : undefined;
    const sized = size === undefined ? {} : direction === 'left' || direction === 'right' ? { initialWidth: size } : { initialHeight: size };
    this.api.addPanel({
      id, component: id, title: spec.title,
      ...(anchor ? { position: { referencePanel: anchor, direction } } : {}),
      ...sized,
      inactive: !focus,
    });
  }

  #flushPending(): void {
    let progress: boolean;
    do {
      progress = false;
      for (const [id, placement] of this.#pending) {
        const spec = this.#panels.get(id);
        const reference = (placement ?? spec?.placement)?.reference ?? 'view';
        if (!spec || (reference !== id && this.#pending.has(reference))) continue;
        this.#pending.delete(id);
        this.#show(id, false, placement);
        progress = true;
      }
    } while (progress);
  }

  hide(id: string): void {
    if (this.#compact?.selected === id) {
      if (id !== 'view') this.showCompact('view');
      return;
    }
    this.#pending.delete(id);
    this.#hiddenPending.add(id);
    const panel = this.api.getPanel(id);
    if (panel) this.api.removePanel(panel);
  }

  toggle(id: string): void {
    if (this.isVisible(id)) this.hide(id);
    else this.show(id);
  }

  /** Apply a desktop layout, retaining the panel contents for subsequent layouts. */
  applyPreset(preset: WorkbenchPreset): void {
    this.setCompactMode(false);
    this.#defaultLayout = false;
    this.#replaceLayout(PRESETS[preset]);
  }

  /** Restore the registered panels marked visible, using their original placements. */
  resetLayout(): void {
    this.setCompactMode(false);
    this.#defaultLayout = true;
    this.#replaceLayout([...this.#panels.values()].filter(panel => panel.visible).map(panel => ({ id: panel.id })));
  }

  /** Switch between the single-panel workspace and a render/editor split. */
  setMultiWindowMode(enabled: boolean): void {
    if (enabled === this.#multiWindow) return;
    if (enabled) {
      const editor = this.isVisible('graph') ? 'graph' : 'script';
      this.#multiWindow = true;
      this.#compact = undefined;
      this.#defaultLayout = false;
      this.#replaceLayout([
        { id: 'view' },
        { id: editor, placement: { direction: 'right', size: Math.floor(this.api.width / 2) } },
      ]);
    } else {
      this.#multiWindow = false;
      this.setCompactMode(true);
    }
  }

  #replaceLayout(panels: readonly { id: string; placement?: PanelPlacement }[]): void {
    this.#pending.clear();
    this.#hiddenPending.clear();
    this.#changeLayout(() => {
      this.api.clear();
      for (const { id, placement } of panels) this.#show(id, false, placement);
    });
  }

  /** Enter/leave single-panel mode without overwriting the desktop layout. */
  setCompactMode(enabled: boolean): void {
    if (enabled === !!this.#compact) return;
    if (enabled) {
      const desktop = this.api.toJSON();
      const selected = this.isVisible('view') ? 'view' : this.api.activePanel?.id ?? this.api.panels[0]?.id ?? 'view';
      clearTimeout(this.#saveTimer);
      try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(desktop)); } catch { /* not remembered */ }
      this.#compact = { desktop, selected };
      this.showCompact(selected);
    } else {
      const desktop = this.#compact!.desktop;
      this.#compact = undefined;
      this.#changeLayout(() => {
        this.api.clear();
        this.api.fromJSON(desktop);
        this.#syncTitles();
        this.#flushPending();
      });
    }
  }

  /** Show a single maximized panel in compact mode, waiting for late registration if necessary. */
  showCompact(id: string): void {
    if (this.#multiWindow) {
      this.show(id);
      return;
    }
    if (!this.#compact) this.setCompactMode(true);
    this.#compact!.selected = id;
    if (this.api.panels.length === 1 && this.isVisible(id) && this.api.getPanel(id)!.group.api.isMaximized()) return;
    this.#changeLayout(() => {
      this.api.clear();
      if (this.#panels.has(id)) {
        this.#show(id, false, { direction: 'within', reference: id });
        const panel = this.api.getPanel(id);
        if (panel) this.api.maximizeGroup(panel);
      }
    });
  }

  #changeLayout(change: () => void): void {
    const before = new Set(this.api.panels.map(panel => panel.id));
    this.#rebuilding = true;
    this.#restoring = true;
    try {
      change();
    } finally {
      this.#restoring = false;
      this.#rebuilding = false;
      this.#save();
    }
    const after = new Set(this.api.panels.map(panel => panel.id));
    for (const id of before) if (!after.has(id)) this.#notify(id, false);
    for (const id of after) if (!before.has(id)) this.#notify(id, true);
    this.#recordNavigation(this.api.activePanel?.id);
  }

  onVisibilityChange(listener: (id: string, visible: boolean) => void): void {
    this.#listeners.add(listener);
  }

  #content(id: string): Promise<HTMLElement> {
    let content = this.#contents.get(id);
    if (!content) {
      const spec = this.#panels.get(id);
      // A restored panel whose spec is registered later waits for it.
      content = spec ? Promise.resolve(spec.create())
        : new Promise<WorkbenchPanel>((resolve) => { this.#waiting.set(id, resolve); }).then(registered => registered.create());
      this.#contents.set(id, content);
    }
    return content;
  }

  readonly #waiting = new Map<string, (panel: WorkbenchPanel) => void>();

  #notify(id: string, visible: boolean): void {
    if (this.#rebuilding) return;
    for (const listener of this.#listeners) listener(id, visible);
  }

  #save(): void {
    if (this.#restoring || this.#compact) return;
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(this.api.toJSON())); } catch { /* not remembered */ }
    }, 300);
  }

  #syncTitles(): void {
    for (const panel of this.api.panels) {
      const title = this.#panels.get(panel.id)?.title;
      if (title !== undefined && panel.title !== title) panel.api.setTitle(title);
    }
  }

  /** The layout of the last visit, when it is valid and has the render view. */
  #restore(): boolean {
    let layout: SerializedDockview | undefined;
    try { layout = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null') as SerializedDockview | undefined; } catch { layout = undefined; }
    if (!layout?.panels?.view) return false;
    this.#restoring = true;
    try {
      this.api.fromJSON(layout);
      this.#syncTitles();
      return true;
    } catch {
      this.api.clear();
      return false;
    } finally {
      this.#restoring = false;
    }
  }
}
