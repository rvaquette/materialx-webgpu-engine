// CodeMirror 6 editor for material scripts (docs/SCRIPTING.md): NodeDef-aware highlighting,
// completions, hover documentation and diagnostics; value helpers; local runs with pause, stop
// and a debugger (breakpoints, step, variables); console, live graph and XML tabs; script library,
// share links, templates; and remote rendering (docs/REMOTE_RENDER.md).

import { Compartment, EditorState, Prec, RangeSet, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration, drawSelection, EditorView, gutter, GutterMarker, highlightActiveLine, highlightActiveLineGutter,
  hoverTooltip, keymap, lineNumbers, ViewPlugin, type DecorationSet, type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import {
  autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion as CmCompletion, type CompletionContext,
} from '@codemirror/autocomplete';
import { forceLinting, linter, lintGutter, lintKeymap, type Diagnostic } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import {
  acceptsValue, fromResolvedGraph, fromXml, inlineIncludes, isColorspaceAttribute, MATERIALX_COLORSPACES, runScript, ScriptError,
  toScript, toXml, type ScriptLibrary, type ScriptNode, type ScriptPortDef, type ScriptRun, type ScriptValue, type ScriptVariable,
} from './script-api.ts';
import {
  ASSIGNMENT, DEFAULT_SCRIPT, escapeHtml, formatValue, fromHex, parseLiteral, scriptCompletions, scriptHover, scriptLiteral, scriptTokens,
  scriptVariables, setScriptInput, addScriptDownstream, addScriptUpstream, toHex, type ScriptEditorOptions,
} from './script-editor.ts';
import { layoutScriptGraph } from './script-graph-layout.ts';
import {
  addGeneralSceneCommand, addGeneralSceneNode, compactGeneralSceneGraphView, compileGeneralSceneGraph, exportGeneralSceneIdentityManifest, generalSceneCommandTemplate,
  generalSceneGraphInputSource, generalSceneGraphTypes, generalSceneGraphView, generalSceneResultOutput, generalSceneResultSchema,
  generalSceneShaderTarget, GeneralSceneGraphError,
  importGeneralSceneGraph, isGeneralSceneCommandName, isGeneralSceneShaderNode, restoreGeneralSceneIdentityManifest,
  moveGeneralSceneInstruction, removeGeneralSceneGraphLink, removeGeneralSceneNode, setGeneralSceneGraphLink,
  setGeneralSceneGraphValue, validateGeneralSceneGraph, type GeneralSceneCommandField, type GeneralSceneGraph,
  type GeneralSceneResultSchema, type GeneralSceneValue,
} from './scene-graph-general.ts';
import { loadDraft, saveDraft, ScriptStore } from './script-store.ts';
import { validateStoredSceneGraph, type StoredSceneGraph } from './scene-graph-persistence.ts';
import { SCRIPT_TEMPLATES } from './script-templates.ts';
import { LoadedSceneGraphView, type LoadedSceneGraphHost } from './loaded-scene-graph.ts';
import { isScriptLight, SCRIPT_PRIMITIVES } from './script-scene.ts';
import { importMaterialXLight, type ImportedLight } from './light-import.ts';
import type { SceneStructureEdit } from '../scene/structural-edit.ts';
import { requestNodeReference } from './node-reference.ts';
import { downloadBlob } from '../assets/download.ts';
import type { TaskHandle } from '../ui/tasks.ts';
import {
  controlRemoteJob, describeRemoteProgress, loadRemoteSettings, RemoteRenderView, runRemoteScript, saveRemoteSettings,
  type RemoteJobAction, type RemoteRenderSettings,
} from '../remote-render.ts';
import { RenderGrid, type GridOptions } from '../render-grid.ts';
import { ICON_BUTTON_STYLE, iconButton, setIconButton } from '../ui/icons.ts';
import { NodeGraphView, type GraphInput, type GraphLink, type GraphNode, type GraphValue, type GraphWidget, type PickerGroup } from '../ui/node-graph-view.ts';

const STYLE = `
#script-editor-panel { position: fixed; top: 0; right: 0; bottom: 0; width: min(600px, 100vw); z-index: 1000;
  display: flex; flex-direction: column; gap: 6px; padding: 8px; box-sizing: border-box; background: #1e1e1e; color: #ddd;
  font: 13px system-ui, sans-serif; box-shadow: -4px 0 16px rgba(0, 0, 0, 0.5); }
#script-editor-panel[hidden] { display: none; }
.mx-script-panel { display: flex; flex-direction: column; gap: 6px; padding: 8px; box-sizing: border-box;
  min-width: 0; min-height: 0; overflow: auto; background: #1e1e1e; color: #ddd; font: 13px system-ui, sans-serif; }
#script-results-panel { width: min(94vw, 760px); height: min(80dvh, 680px); max-height: 90dvh;
  border: 1px solid #596278; border-radius: 8px; }
#script-results-panel:not([open]) { display: none; }
#script-results-panel::backdrop { background: #0008; }
.mx-script-panel .mx-toolbar { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; flex-shrink: 0; }
.mx-script-panel .mx-toolbar strong { margin-right: auto; }
.mx-script-panel .mx-separator { width: 1px; align-self: stretch; background: #444; margin: 0 4px; }
#script-editor-panel .mx-bar { display: flex; gap: 6px; align-items: center; }
#script-editor-panel .mx-bar[hidden] { display: none; }
.mx-script-panel select, .mx-script-panel input[type="text"], .mx-script-panel input[type="url"],
.mx-script-panel input[type="password"] { flex: 1; min-width: 0; background: #252526; color: #eee; border: 1px solid #555;
  border-radius: 8px; padding: 4px 6px; }
.mx-script-panel .mx-remote[hidden] { display: none; }
.mx-script-panel .mx-remote div { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
.mx-script-panel .mx-remote textarea { width: 100%; min-width: 0; box-sizing: border-box; background: #252526; color: #eee; }
.mx-script-panel .mx-remote input[type="number"] { width: 65px; }
.mx-script-panel .mx-remote input[data-testid="script-grid-size"] { width: 90px; }
#script-editor-panel :where(.mx-script-options) { display: contents; }
#script-editor-panel :where(.mx-mobile-views, .mx-mobile-more) { display: none; }
.mx-code { flex: 3; min-height: 160px; border: 1px solid #444; border-radius: 8px; overflow: hidden; display: flex; }
.mx-code .cm-editor { flex: 1; min-width: 0; height: 100%; }
.mx-code .cm-scroller { font: 13px/18px Consolas, 'Courier New', monospace; }
.tok-comment { color: #6a9955; } .tok-string { color: #ce9178; } .tok-number { color: #b5cea8; }
.tok-keyword { color: #569cd6; } .tok-node { color: #4ec9b0; } .tok-var { color: #9cdcfe; } .tok-builtin { color: #4fc1ff; font-weight: 600; }
.tok-input { color: #dcdcaa; } .tok-output { color: #c586c0; } .tok-member { color: #d4d4d4; }
.tok-error { color: #f48771; text-decoration: wavy underline; }
.cm-breakpoint-gutter { width: 16px; cursor: pointer; }
.cm-breakpoint-gutter .cm-gutterElement:empty:hover::after { content: '●'; color: #e5140066; }
.cm-breakpoint { color: #e51400; font-size: 14px; line-height: 18px; }
.cm-exec-line { background: rgba(255, 210, 0, 0.12) !important; }
.cm-paused-line { background: rgba(255, 210, 0, 0.32) !important; outline: 1px solid #c8a400; }
.mx-hover { max-width: 420px; padding: 4px 8px; font: 12px system-ui, sans-serif; }
.mx-hover b { display: block; font-family: Consolas, monospace; color: #4ec9b0; margin-bottom: 2px; }
.mx-helper { display: flex; gap: 8px; align-items: center; min-height: 28px; padding: 2px 8px; border-radius: 8px; background: #252526; }
.mx-helper[hidden] { display: none; }
.mx-helper code { color: #dcdcaa; }
.mx-helper input[type="number"] { width: 72px; }
.mx-status { min-height: 18px; max-height: 6em; overflow: auto; flex-shrink: 0; color: #89d185; white-space: pre-wrap; }
.mx-status.error { color: #f48771; }
.mx-tabs { display: flex; gap: 2px; border-bottom: 1px solid #444; }
.mx-script-panel[hidden] { display: none; }
.mx-tabs button { background: none; color: #aaa; border: 0; border-bottom: 2px solid transparent; padding: 4px 10px; cursor: pointer; }
.mx-tabs button[aria-selected="true"] { color: #fff; border-bottom-color: #0e639c; }
.mx-tab-panel { flex: 2; min-height: 100px; overflow: auto; border: 1px solid #444; border-radius: 8px; background: #1a1a1a; }
.mx-tab-panel[hidden] { display: none; }
.mx-console { margin: 0; padding: 4px; list-style: none; font: 12px/16px Consolas, monospace; }
.mx-console li { display: flex; gap: 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.mx-console time { color: #777; flex: none; }
.mx-console .error { color: #f48771; } .mx-console .info { color: #89d185; }
.mx-console button { background: none; border: 0; padding: 0; color: #4fc1ff; text-decoration: underline; cursor: pointer; font: inherit; }
.mx-variables { width: 100%; border-collapse: collapse; font: 12px Consolas, monospace; }
.mx-variables td { border-bottom: 1px solid #333; padding: 2px 6px; vertical-align: top; overflow-wrap: anywhere; }
.mx-variables td:first-child { color: #9cdcfe; white-space: nowrap; }
.mx-empty { color: #888; padding: 6px; }
.mx-parameters { padding: 6px; }
.mx-parameters label { display: block; padding: 5px 0; border-bottom: 1px solid #333; }
.mx-parameters label > span { display: block; margin-bottom: 3px; }
.mx-parameters input[type="number"] { width: 80px; margin-right: 4px; }
.mx-parameters input, .mx-parameters select { background: #252526; color: #eee; border: 1px solid #555; padding: 4px; }
.mx-graph { display: flex; flex-direction: column; overflow: hidden; }
.mx-graph[hidden] { display: none; }
.mx-graph-help { margin: 0; padding: 3px 6px; color: #888; font-size: 11px; }
.mx-graph-canvas { flex: 1; min-height: 160px; }
.mx-scene-graph { display: flex; flex-direction: column; overflow: hidden; }
.mx-scene-graph[hidden] { display: none; }
.mx-scene-graph-toolbar { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; padding: 4px 6px; }
.mx-scene-graph-toolbar p { margin: 0 auto 0 0; color: #888; font-size: 11px; }
.mx-scene-graph-canvas { flex: 1; min-height: 160px; }
.mx-sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.mx-xml { width: 100%; height: 100%; min-height: 100px; box-sizing: border-box; resize: none; padding: 8px; border: 0;
  background: #1a1a1a; color: #ce9178; font: 12px/16px Consolas, monospace; white-space: pre; }
`;

const editorTheme = EditorView.theme({
  '&': { color: '#d4d4d4', backgroundColor: '#1e1e1e' },
  '.cm-content': { caretColor: '#fff' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#fff' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: '#264f78' },
  '.cm-gutters': { backgroundColor: '#1e1e1e', color: '#858585', border: 'none' },
  '.cm-activeLine': { backgroundColor: '#ffffff0a' },
  '.cm-activeLineGutter': { backgroundColor: '#ffffff12' },
  '.cm-tooltip': { backgroundColor: '#252526', border: '1px solid #454545', color: '#ddd' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: '#04395e', color: '#fff' },
  '.cm-completionDetail': { color: '#888', marginLeft: '12px', fontStyle: 'normal' },
  '.cm-panels': { backgroundColor: '#252526', color: '#ddd' },
}, { dark: true });

// --- Breakpoints and execution line -------------------------------------------------

const toggleBreakpoint = StateEffect.define<number>();
const breakpointMarker = new class extends GutterMarker {
  override toDOM(): Node {
    return Object.assign(document.createElement('span'), { className: 'cm-breakpoint', textContent: '●' });
  }
}();
const breakpoints = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, transaction) {
    let next = set.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(toggleBreakpoint)) continue;
      let exists = false;
      next.between(effect.value, effect.value, () => { exists = true; });
      next = exists ? next.update({ filter: from => from !== effect.value })
        : next.update({ add: [breakpointMarker.range(effect.value)] });
    }
    return next;
  },
});
const breakpointGutter: Extension = [breakpoints, gutter({
  class: 'cm-breakpoint-gutter',
  renderEmptyElements: true,
  markers: view => view.state.field(breakpoints),
  initialSpacer: () => breakpointMarker,
  domEventHandlers: {
    mousedown(view, line) {
      view.dispatch({ effects: toggleBreakpoint.of(line.from) });
      return true;
    },
  },
})];

const setExecution = StateEffect.define<{ line: number; paused: boolean } | null>();
const executionLine = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setExecution)) continue;
      const target = effect.value;
      if (!target || target.line < 1 || target.line > transaction.state.doc.lines) next = Decoration.none;
      else {
        const line = transaction.state.doc.line(target.line);
        next = Decoration.set([Decoration.line({ class: target.paused ? 'cm-paused-line' : 'cm-exec-line' }).range(line.from)]);
      }
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field),
});

/** Lines with a breakpoint (1-based). */
function breakpointLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  state.field(breakpoints).between(0, state.doc.length, from => { lines.add(state.doc.lineAt(from).number); });
  return lines;
}

// --- Editor -----------------------------------------------------------------------

type RunState = 'idle' | 'running' | 'paused';
type Tab = 'console' | 'variables' | 'parameters' | 'graph' | 'scene-graph' | 'xml';
type MobileView = 'code' | 'parameters' | 'graph' | 'console';

interface LocalRun {
  controller: AbortController;
  debug: boolean;
  /** Pause in the next statement (step) instead of only at breakpoints. */
  stepping: boolean;
  /** Resolves a debugger pause. */
  release?: (() => void) | undefined;
  /** Editor-held pause when the viewer offers no run control. */
  hold?: { promise: Promise<void>; release: () => void } | undefined;
  userPaused: boolean;
  task?: TaskHandle | undefined;
}

interface RemoteRun {
  settings: RemoteRenderSettings;
  controller: AbortController;
  id?: string;
  paused: boolean;
  view: RemoteRenderView;
  stage: 'queued' | 'loading' | 'running' | 'paused';
  task?: TaskHandle | undefined;
  grid?: RenderGrid;
}

export class MaterialXScriptEditor {
  readonly element: HTMLElement;
  readonly graphPanel: HTMLElement;
  readonly sceneGraphPanel: HTMLElement;
  readonly resultsPanel: HTMLDialogElement;
  readonly remotePanel: HTMLElement;
  readonly #roots: readonly HTMLElement[];
  readonly #options: ScriptEditorOptions;
  readonly #view: EditorView;
  readonly #tokens = new Compartment();
  #library: ScriptLibrary | undefined;
  readonly #helper: HTMLElement;
  readonly #status: HTMLElement;
  readonly #xml: HTMLTextAreaElement;
  readonly #console: HTMLOListElement;
  readonly #variables: HTMLElement;
  readonly #parameters: HTMLElement;
  #parameterRun: ScriptRun | undefined;
  #parameterObject: string | undefined;
  #parameterBusy = false;
  readonly #graph: HTMLElement;
  readonly #graphSummary: HTMLElement;
  #graphView: NodeGraphView | undefined;
  #graphNodes: readonly ScriptNode[] = [];
  readonly #sceneGraphCanvas: HTMLElement;
  readonly #sceneGraphSummary: HTMLElement;
  readonly #sceneGraphError: HTMLElement;
  readonly #sceneGraphTypes: HTMLSelectElement;
  readonly #sceneGraphName: HTMLInputElement;
  #sceneGraphView: NodeGraphView | undefined;
  #loadedSceneGraphView: LoadedSceneGraphView | undefined;
  readonly #loadedSceneGraphCanvas: HTMLElement;
  #sceneGraphModel: GeneralSceneGraph | undefined;
  #sceneGraphSource: string | undefined;
  #sceneGraphSelection: string | undefined;
  #pendingSceneGraph: { source: string; state: StoredSceneGraph } | undefined;
  #restoredScenePositions: StoredSceneGraph['positions'] | undefined;
  #sceneGraphInvalidated = false;
  readonly #library_: HTMLSelectElement;
  readonly #scriptName: HTMLInputElement;
  readonly #remoteUrl: HTMLInputElement;
  readonly #remoteToken: HTMLInputElement;
  readonly #gridMode: HTMLInputElement;
  readonly #gridWorkers: HTMLTextAreaElement;
  readonly #gridSamples: HTMLInputElement;
  readonly #gridBatch: HTMLInputElement;
  readonly #gridSize: HTMLInputElement;
  readonly #gridResume: HTMLInputElement;
  readonly #importFile: HTMLInputElement;
  readonly #buttons: Record<string, HTMLButtonElement[]>;
  readonly #store = new ScriptStore();
  readonly #documents = new Map<string, Promise<string>>();
  #validation = 0;
  #helperLine = -1;
  #draftTimer: ReturnType<typeof setTimeout> | undefined;
  #draftDirty = false;
  #local: LocalRun | undefined;
  #remote: RemoteRun | undefined;
  #remoteFrames: RemoteRenderView | undefined;
  #pendingLine: { line: number; paused: boolean } | null | undefined;
  #lineFrame = 0;
  /** Message kept above validation results until the script is edited (e.g. opened from a link). */
  #notice: string | undefined;

  constructor(options: ScriptEditorOptions) {
    this.#options = options;
    if (!document.getElementById('mx-script-style')) {
      // Resolve the shared style after the static bundle's cyclic chunks have initialized.
      document.head.append(Object.assign(document.createElement('style'), { id: 'mx-script-style', textContent: ICON_BUTTON_STYLE + STYLE }));
    }
    this.element = document.createElement('aside');
    this.element.id = 'script-editor-panel';
    this.element.className = 'mx-script-panel';
    this.element.dataset['mobileView'] = 'code';
    this.element.setAttribute('aria-label', 'MaterialX script editor');
    const separator = '<span class="mx-separator" aria-hidden="true"></span>';
    const sharedControls = '<div class="mx-status" role="status" data-shared-status></div>';
    this.element.innerHTML = `
      <div class="mx-toolbar" role="toolbar" aria-label="Script MaterialX">
        ${iconButton('play', 'Apply / run (Ctrl+Enter)', { class: 'primary', 'data-action': 'apply', 'data-testid': 'script-apply' }, 'Run')}
        ${iconButton('bug', 'Debug: stop at breakpoints (F5)', { 'data-action': 'debug', 'data-testid': 'script-debug' }, 'Debug')}
        ${iconButton('pause', 'Pause the script and render (F6)', { 'data-action': 'pause', 'data-testid': 'script-pause', disabled: '' }, 'Pause')}
        ${iconButton('stepOver', 'Step to the next instruction (F10)', { 'data-action': 'step', 'data-testid': 'script-step', disabled: '' }, 'Step')}
        ${iconButton('stop', 'Stop the script (Shift+F5)', { class: 'danger', 'data-action': 'stop', 'data-testid': 'script-stop', disabled: '' }, 'Stop')}
        ${iconButton('pulse', 'Debug info', { 'data-action': 'debug-info', 'data-testid': 'script-debug-info',
          'aria-haspopup': 'dialog', 'aria-controls': 'script-results-panel' }, 'Debug info')}
        ${iconButton('play', 'Apply script to selected object (Ctrl+Enter)', { class: 'primary', 'data-action': 'apply-material', 'data-testid': 'script-apply-material' }, 'Apply')}
        ${iconButton('wand', 'Selected object material → script', { 'data-action': 'from-material', 'data-testid': 'script-from-material' }, 'Material')}
        ${iconButton('toXml', 'Script → XML MaterialX', { 'data-action': 'to-xml', 'data-testid': 'script-to-xml' }, '→ XML')}
        ${iconButton('fromXml', 'XML MaterialX → script', { 'data-action': 'from-xml', 'data-testid': 'script-from-xml' }, 'XML →')}
        ${iconButton('file', 'Edit MaterialX XML', { 'data-action': 'edit-xml', 'data-testid': 'script-edit-xml' }, 'XML')}
        ${iconButton('download', 'Export material (.mtlx)', { 'data-action': 'export', 'data-testid': 'script-export' }, '.mtlx')}
        ${separator}
        ${iconButton('save', 'Save to My scripts (Ctrl+S)', { 'data-action': 'save', 'data-testid': 'script-save' }, 'Save')}
        ${iconButton('upload', 'Import a script (.js)', { 'data-action': 'import', 'data-testid': 'script-import' }, 'Import')}
        ${iconButton('file', 'Export script (.js)', { 'data-action': 'export-js', 'data-testid': 'script-export-js' }, 'Export')}
        ${options.workbench ? '' : iconButton('close', 'Close (Escape)', { 'data-action': 'close', 'data-testid': 'script-close', style: 'margin-left:auto' }, 'Close')}
        <button type="button" class="mx-mobile-more" data-action="mobile-more" aria-expanded="false">+ Tools</button>
      </div>
      <div class="mx-script-options">
      <div class="mx-bar">
        <select aria-label="My scripts" data-testid="script-library"><option value="">My scripts…</option></select>
        <input type="text" placeholder="Script name" aria-label="Script name" data-testid="script-name">
        ${iconButton('trash', 'Remove from My scripts', { class: 'danger', 'data-action': 'delete', 'data-testid': 'script-delete' }, 'Delete')}
      </div>
      <div class="mx-bar">
        <select aria-label="Insert a template" data-testid="script-templates"><option value="">Insert a template…</option></select>
      </div>
      <section id="script-remote-panel" class="mx-script-panel" aria-label="Remote render">
      ${sharedControls}
      <div class="mx-toolbar" data-testid="script-remote-actions" hidden>
        ${iconButton('cloud', 'Remote render: run the script on the server and display progressive results', { 'data-action': 'remote', 'data-testid': 'script-remote-run' }, 'Remote')}
        ${options.onRemoteSettings ? iconButton('sliders', 'Remote render settings', { 'data-action': 'remote-settings', 'data-testid': 'script-remote-settings' }, 'Settings') : ''}
      </div>
      <details class="mx-remote" data-testid="script-remote" hidden open>
        <summary>Remote render</summary>
        <div>
          <label>Server URL <input type="url" placeholder="https://render-server.example/" aria-label="Render server URL" data-testid="script-remote-url"></label>
          <label>Token <input type="password" placeholder="Token" autocomplete="off" aria-label="Render server token" data-testid="script-remote-token"></label>
        </div>
        <label><input type="checkbox" data-testid="script-grid-mode"> Grille de rendu (path tracing statique)</label>
        <div>
          <textarea data-testid="script-grid-workers" aria-label="Serveurs de la grille (JSON)" placeholder='[{"url":"https://render.example/","token":""}]' rows="3"></textarea>
          <label>Importer les connexions <input type="file" data-testid="script-grid-import" accept=".json" multiple></label>
        </div>
        <div>
          <label>Résolution <input data-testid="script-grid-size" value="512x512" size="9"></label>
          <label>spp <input type="number" data-testid="script-grid-samples" value="64" min="1" max="4096"></label>
          <label>spp/lot <input type="number" data-testid="script-grid-batch" value="16" min="1" max="256"></label>
          <label><input type="checkbox" data-testid="script-grid-resume"> Reprendre les lots sauvegardés</label>
        </div>
      </details>
      </section>
      </div>
      <div class="mx-code" data-testid="script-code"></div>
      <div class="mx-helper" data-testid="script-value-helper" hidden></div>
      <div class="mx-status" role="status" data-testid="script-status"></div>
      <dialog id="script-results-panel" class="mx-script-panel" aria-label="Script results">
      <div class="mx-toolbar">
        <strong>Script results</strong>
        ${iconButton('close', 'Close Script results', { 'data-action': 'close-results' }, 'Close')}
      </div>
      ${sharedControls}
      <div class="mx-toolbar">
        ${iconButton('toXml', 'Script → XML MaterialX', { 'data-action': 'to-xml' }, '→ XML')}
        ${iconButton('fromXml', 'XML MaterialX → script', { 'data-action': 'from-xml' }, 'XML →')}
      </div>
      <div class="mx-tabs" role="tablist" aria-label="Script results">
        <button type="button" role="tab" data-tab="console" aria-selected="true" data-testid="script-tab-console">Console</button>
        <button type="button" role="tab" data-tab="variables" aria-selected="false" data-testid="script-tab-variables">Variables</button>
        <button type="button" role="tab" data-tab="parameters" aria-selected="false" data-testid="script-tab-parameters">Parameters</button>
        <button type="button" role="tab" data-tab="xml" aria-selected="false" data-testid="script-tab-xml">XML</button>
        ${iconButton('trash', 'Clear console', { 'data-action': 'clear-console', 'data-testid': 'script-clear-console', style: 'margin-left:auto' })}
      </div>
      <div class="mx-tab-panel" role="tabpanel" data-panel="console"><ol class="mx-console" data-testid="script-console" aria-live="polite"></ol></div>
      <div class="mx-tab-panel" role="tabpanel" data-panel="variables" data-testid="script-variables" hidden></div>
      <div class="mx-tab-panel mx-parameters" role="tabpanel" data-panel="parameters" data-testid="script-parameters" hidden></div>
      <div class="mx-tab-panel" role="tabpanel" data-panel="xml" hidden>
        <div class="mx-toolbar" role="toolbar" aria-label="MaterialX XML">
          ${iconButton('upload', 'Import MaterialX XML', { 'data-action': 'import-xml' }, 'Import XML')}
          ${iconButton('download', 'Export XML text', { 'data-action': 'export-xml' }, 'Export XML')}
          ${iconButton('file', 'Copy XML text', { 'data-action': 'copy-xml' }, 'Copy')}
          ${iconButton('file', 'Paste XML text', { 'data-action': 'paste-xml' }, 'Paste')}
        </div>
        <input type="file" accept=".mtlx,.xml,application/xml,text/xml" data-testid="script-import-xml-file" hidden>
        <textarea class="mx-xml" spellcheck="false" aria-label="Document MaterialX" data-testid="script-xml"
          placeholder="MaterialX document: use “Script → XML” to generate one, or paste a document and use “XML → Script”."></textarea>
      </div>
      </dialog>
      <section id="script-graph-panel" class="mx-script-panel" aria-label="Material graph">
      ${sharedControls}
      <div class="mx-toolbar" role="group" aria-label="Graph navigation">
        ${iconButton('template', 'Scene graph', { 'data-action': 'show-scene-graph', 'data-testid': 'script-tab-scene-graph' }, 'Scene graph')}
      </div>
      <div class="mx-tab-panel mx-graph" data-panel="graph">
        <p class="mx-graph-help">Drag from an output to an input to connect, edit values in nodes, and double-click to find the script line. Right-click to add an input.</p>
        <div class="mx-graph-canvas" data-testid="script-graph"></div>
        <p class="mx-sr-only" role="status" data-testid="script-graph-summary"></p>
      </div>
      </section>
      <section id="scene-graph-panel" class="mx-script-panel" aria-label="Scene graph">
      ${sharedControls}
      <div class="mx-toolbar" role="group" aria-label="Graph navigation">
        ${iconButton('graph', 'Selected material graph', { 'data-action': 'show-scene-material', 'data-testid': 'script-tab-graph', disabled: '' }, 'Material graph')}
      </div>
      <div class="mx-tab-panel mx-scene-graph" data-panel="scene-graph">
        <div class="mx-scene-graph-toolbar">
          <p>Edit the scene without running it.</p>
          ${iconButton('graph', 'Convert the current script to a scene graph without running it', { 'data-action': 'script-to-scene-graph', 'data-testid': 'script-to-scene-graph' }, 'Script → scene')}
          ${iconButton('file', 'Synchronize the graph with the script without running it', { 'data-action': 'scene-graph-to-script', 'data-testid': 'scene-graph-to-script' }, 'Generate script')}
          ${iconButton('restore', 'Start an empty scene', { 'data-action': 'scene-graph-reset', 'data-testid': 'scene-graph-reset' }, 'New')}
          <select aria-label="Scene node type" data-testid="scene-graph-type"><option value="">Node type…</option></select>
          <input type="text" aria-label="Node name" placeholder="Name (optional)" data-testid="scene-graph-name">
          ${iconButton('graph', 'Add the selected node', { 'data-action': 'scene-graph-add', 'data-testid': 'scene-graph-add' }, 'Add')}
          <button type="button" data-action="scene-graph-earlier" title="Move the selected instruction earlier" aria-label="Move earlier">↑</button>
          <button type="button" data-action="scene-graph-later" title="Move the selected instruction later" aria-label="Move later">↓</button>
          <div data-structural-controls style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">
            <input aria-label="New object or light name" placeholder="Name (optional)" data-testid="scene-new-name">
            <select aria-label="Engine object" data-testid="scene-object-type">
              ${Object.entries(SCRIPT_PRIMITIVES).filter(([, definition]) => !isScriptLight(definition))
                .map(([name]) => `<option value="${name}">${name}</option>`).join('')}
            </select>
            ${iconButton('graph', 'Add an engine object', { 'data-action': 'scene-object-add', 'data-testid': 'scene-object-add' }, 'Add object')}
            ${iconButton('file', 'Import an independent OBJ mesh (geometry only)', { 'data-action': 'scene-obj-import', 'data-testid': 'scene-obj-import' }, 'Import OBJ')}
            <select aria-label="Light type" data-testid="scene-light-type">
              ${Object.entries(SCRIPT_PRIMITIVES).filter(([, definition]) => isScriptLight(definition))
                .map(([name]) => `<option value="${name}">${name}</option>`).join('')}
            </select>
            ${iconButton('graph', 'Add a light', { 'data-action': 'scene-light-add', 'data-testid': 'scene-light-add' }, 'Add light')}
            ${iconButton('file', 'Create a light from MaterialX', { 'data-action': 'scene-light-import', 'data-testid': 'scene-light-import' }, 'Import light .mtlx')}
            ${iconButton('trash', 'Delete the selected object or light', { 'data-action': 'scene-node-delete', 'data-testid': 'scene-node-delete', disabled: '' }, 'Delete')}
            <input type="file" accept=".obj" data-testid="scene-obj-file" hidden>
            <input type="file" accept=".mtlx,application/xml,text/xml" data-testid="scene-light-file" hidden>
          </div>
        </div>
        <div class="mx-scene-graph-canvas" data-testid="scene-graph"></div>
        <div class="mx-scene-graph-canvas" data-testid="loaded-scene-graph" hidden></div>
        <p class="mx-graph-help" role="status" data-testid="scene-graph-summary"></p>
        <p class="mx-status error" role="alert" data-testid="scene-graph-error" hidden></p>
      </div>
      </section>
      <input type="file" accept=".js,text/javascript" hidden data-testid="script-import-file">`;
    this.graphPanel = this.element.querySelector<HTMLElement>('#script-graph-panel')!;
    this.sceneGraphPanel = this.element.querySelector<HTMLElement>('#scene-graph-panel')!;
    this.resultsPanel = this.element.querySelector<HTMLDialogElement>('#script-results-panel')!;
    this.remotePanel = this.element.querySelector<HTMLElement>('#script-remote-panel')!;
    if (options.executionControls) {
      const buttons = this.element.querySelectorAll<HTMLButtonElement>(
        '.mx-toolbar > button[data-action="apply"], .mx-toolbar > button[data-action="debug"], ' +
        '.mx-toolbar > button[data-action="pause"], .mx-toolbar > button[data-action="step"], .mx-toolbar > button[data-action="stop"]',
      );
      this.element.querySelector('.mx-toolbar .mx-separator')?.remove();
      const toolbar = document.createElement('div');
      toolbar.className = 'mx-toolbar';
      toolbar.setAttribute('role', 'toolbar');
      toolbar.setAttribute('aria-label', 'Script execution');
      toolbar.append(...buttons);
      const status = Object.assign(document.createElement('div'), { className: 'mx-status' });
      status.setAttribute('role', 'status');
      status.setAttribute('data-shared-status', '');
      options.executionControls.replaceChildren(toolbar, status);
    }
    this.#roots = [this.element, this.graphPanel, this.sceneGraphPanel, this.resultsPanel, this.remotePanel,
      ...(options.remoteSettingsContainer ? [options.remoteSettingsContainer] : []),
      ...(options.executionControls ? [options.executionControls] : [])];
    const $ = <T extends Element>(testId: string): T => this.element.querySelector<T>(`[data-testid="${testId}"]`)!;
    this.#helper = $('script-value-helper');
    this.#status = $('script-status');
    this.#xml = $('script-xml');
    this.#console = $('script-console');
    this.#variables = $('script-variables');
    this.#parameters = $('script-parameters');
    this.#showParameters();
    this.#graph = $('script-graph');
    this.#graphSummary = $('script-graph-summary');
    this.#sceneGraphCanvas = $('scene-graph');
    this.#loadedSceneGraphCanvas = $('loaded-scene-graph');
    this.#sceneGraphSummary = $('scene-graph-summary');
    this.#sceneGraphError = $('scene-graph-error');
    this.#sceneGraphTypes = $('scene-graph-type');
    this.#sceneGraphName = $('scene-graph-name');
    this.#sceneGraphTypes.addEventListener('change', () => {
      const name = this.#sceneGraphTypes.value.replace(/^command:/, '');
      this.#sceneGraphName.disabled = this.#sceneGraphTypes.value.startsWith('command:')
        && (!isGeneralSceneCommandName(name) || !generalSceneCommandTemplate(name).outputs.length);
      this.#refreshSceneGraphTab();
    });
    this.#library_ = $('script-library');
    this.#scriptName = $('script-name');
    this.#remoteUrl = $('script-remote-url');
    this.#remoteToken = $('script-remote-token');
    this.#gridMode = $('script-grid-mode');
    this.#gridWorkers = $('script-grid-workers');
    this.#gridSamples = $('script-grid-samples');
    this.#gridBatch = $('script-grid-batch');
    this.#gridSize = $('script-grid-size');
    this.#gridResume = $('script-grid-resume');
    $<HTMLInputElement>('script-grid-import').addEventListener('change', event => {
      const input = event.currentTarget as HTMLInputElement;
      void this.#guard('Connexions de grille importées.', async () => {
        const descriptors = await Promise.all(Array.from(input.files ?? []).map(async file => {
          const value: unknown = JSON.parse(await file.text());
          if (!value || typeof value !== 'object' || !('url' in value) || typeof value.url !== 'string'
            || !('token' in value) || typeof value.token !== 'string') throw new Error('Fichier de connexion de grille invalide.');
          return { url: value.url, token: value.token };
        }));
        this.#gridWorkers.value = JSON.stringify(descriptors, null, 2);
        this.#gridMode.checked = true;
        input.value = '';
      });
    });
    try { this.#gridWorkers.value = localStorage.getItem('mx-grid-workers') ?? ''; }
    catch (error) { this.#log('error', `Connexions de grille non restaurées : ${String(error)}`); }
    this.#importFile = $('script-import-file');
    this.#buttons = {};
    for (const button of this.element.querySelectorAll<HTMLButtonElement>('button[data-action]')) {
      (this.#buttons[button.dataset['action']!] ??= []).push(button);
    }
    for (const button of options.executionControls?.querySelectorAll<HTMLButtonElement>('button[data-action]') ?? []) {
      (this.#buttons[button.dataset['action']!] ??= []).push(button);
    }
    const templates = $<HTMLSelectElement>('script-templates');
    templates.addEventListener('change', () => {
      const template = templates.value ? SCRIPT_TEMPLATES[Number(templates.value)] : undefined;
      templates.value = '';
      if (template) this.insertTemplate(template.code);
    });
    $<HTMLElement>('script-remote').hidden = !options.remoteView;
    $<HTMLElement>('script-remote-actions').hidden = !options.remoteView;
    if (options.remoteView) {
      const settings = loadRemoteSettings();
      this.#remoteUrl.value = settings.url;
      this.#remoteToken.value = settings.token;
      // Kept as typed, so a page reload does not lose them before a first remote render.
      const save = () => saveRemoteSettings(this.#remoteSettings());
      this.#remoteUrl.addEventListener('input', save);
      this.#remoteToken.addEventListener('input', save);
    }
    if (options.remoteSettingsContainer) {
      options.remoteSettingsContainer.innerHTML = sharedControls;
      options.remoteSettingsContainer.append($<HTMLElement>('script-remote'));
    }

    let draft: ReturnType<typeof loadDraft>;
    let draftError: unknown;
    if (options.initialScript === undefined) {
      try { draft = loadDraft(); } catch (error) { draftError = error; }
    }
    if (draft?.sceneGraph) this.#pendingSceneGraph = { source: draft.code, state: draft.sceneGraph };
    this.#view = new EditorView({
      parent: $('script-code'),
      state: EditorState.create({
        doc: options.initialScript ?? draft?.code ?? DEFAULT_SCRIPT,
        extensions: this.#extensions(),
      }),
    });
    // Script text for automation and tests: `document.querySelector('#script-editor-panel').script`.
    Object.defineProperty(this.element, 'script', { get: () => this.script, set: (code: string) => { this.script = code; } });
    if (options.workbench) {
      this.graphPanel.remove();
      this.sceneGraphPanel.remove();
      this.remotePanel.remove();
    } else this.sceneGraphPanel.hidden = true;
    document.body.append(this.resultsPanel);
    let startedOutsideResults = false;
    const outsideResults = (event: MouseEvent): boolean => {
      const rect = this.resultsPanel.getBoundingClientRect();
      return event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
    };
    this.resultsPanel.addEventListener('pointerdown', event => { startedOutsideResults = outsideResults(event); });
    this.resultsPanel.addEventListener('click', event => {
      if (event.target === this.resultsPanel && startedOutsideResults && outsideResults(event)) this.resultsPanel.close();
      startedOutsideResults = false;
    });
    this.#bind();
    this.#refreshMaterialActions();
    window.addEventListener('pagehide', () => this.#saveDraft());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') this.#saveDraft(); });
    this.#setStatus('Chargement des NodeDefs MaterialX...');
    if (draftError) this.#reportSceneGraphError(draftError);
    void this.#refreshLibrary();
    options.library.then((library) => {
      this.#library = library;
      const groups = new Map<string, HTMLOptGroupElement>();
      const labels = { object: 'Objets', deformer: 'Déformeurs', command: 'Commandes' };
      for (const type of generalSceneGraphTypes(library)) {
        if (type.kind === 'shader') continue;
        let group = groups.get(type.kind);
        if (!group) {
          group = document.createElement('optgroup');
          group.label = labels[type.kind];
          groups.set(type.kind, group);
          this.#sceneGraphTypes.append(group);
        }
        group.append(new Option(type.definition.className ?? type.id, type.id));
      }
      this.#view.dispatch({ effects: this.#tokens.reconfigure(this.#tokenExtension()) });
      forceLinting(this.#view);
      if (this.#options.workbench?.isVisible('scene-graph') || (!this.#options.workbench && !this.sceneGraphPanel.hidden)) this.#showSceneGraph();
      this.#refreshSceneGraphTab();
    }, (error: unknown) => this.#setStatus(`Bibliothèque MaterialX indisponible : ${error instanceof Error ? error.message : String(error)}`, true));
  }

  #scriptKind: 'scene' | 'material' | undefined;
  #hasSceneCommands = false;

  setScriptKind(kind: 'scene' | 'material'): void {
    this.#scriptKind = kind;
    this.#refreshMaterialActions();
  }

  #refreshMaterialActions(): void {
    const scene = (this.#scriptKind ?? (this.#hasSceneCommands ? 'scene' : 'material')) === 'scene';
    const templates = this.element.querySelector<HTMLSelectElement>('[data-testid="script-templates"]')!;
    const templateKind = scene ? 'scene' : 'material';
    if (templates.dataset['kind'] !== templateKind) {
      templates.replaceChildren(new Option('Insert a template…', ''), ...SCRIPT_TEMPLATES.flatMap((template, index) =>
        scene || template.kind === 'material' ? [new Option(template.label, String(index))] : []));
      templates.dataset['kind'] = templateKind;
    }
    for (const root of [this.element, this.resultsPanel]) {
      for (const button of root.querySelectorAll<HTMLButtonElement>(
        '[data-action="apply-material"], [data-action="to-xml"], [data-action="from-xml"], [data-action="from-material"], [data-action="export"], [data-action="edit-xml"], [data-action="import-xml"], [data-action="export-xml"], [data-action="copy-xml"], [data-action="paste-xml"]',
      )) button.hidden = scene;
      for (const button of root.querySelectorAll<HTMLButtonElement>(
        '[data-action="apply"], [data-action="debug"], [data-action="pause"], [data-action="step"], [data-action="stop"], [data-action="debug-info"]',
      )) button.hidden = !scene;
    }
  }

  get script(): string {
    return this.#view.state.doc.toString();
  }

  set script(code: string) {
    this.#view.dispatch({ changes: { from: 0, to: this.#view.state.doc.length, insert: code } });
  }

  sceneGraphState(strict = true): StoredSceneGraph | undefined {
    if (this.#sceneGraphModel && this.#sceneGraphSource === this.script) {
      const ids = new Set(this.#sceneGraphModel.nodes.map(node => node.id));
      const positions: StoredSceneGraph['positions'] = [];
      for (const [id, point] of this.#sceneGraphView?.positions ?? []) {
        if (ids.has(id)) positions.push([id, point[0], point[1]]);
      }
      return { identity: exportGeneralSceneIdentityManifest(this.#sceneGraphModel), positions };
    }
    if (this.#pendingSceneGraph?.source === this.script) return this.#pendingSceneGraph.state;
    if (strict && (this.#sceneGraphInvalidated || (this.#sceneGraphModel && this.#sceneGraphSource !== this.script))) {
      throw new Error('Le script a changé : reconvertissez-le en graphe de scène avant de l’enregistrer.');
    }
    return undefined;
  }

  async validateSceneGraphState(code: string, state?: StoredSceneGraph): Promise<void> {
    if (!state) return;
    validateStoredSceneGraph(state, code);
    restoreGeneralSceneIdentityManifest(code, state.identity, this.#library ?? await this.#options.library);
  }

  restoreSceneGraphState(code: string, state?: StoredSceneGraph): void {
    if (state) validateStoredSceneGraph(state, code);
    this.#sceneGraphModel = undefined;
    this.#sceneGraphSource = undefined;
    this.#sceneGraphSelection = undefined;
    this.#sceneGraphInvalidated = false;
    this.#pendingSceneGraph = undefined;
    this.script = code;
    this.#pendingSceneGraph = state ? { source: code, state } : undefined;
    this.#restoredScenePositions = undefined;
    this.#sceneGraphView?.resetPositions();
    if (this.#options.workbench?.isVisible('scene-graph') || (!this.#options.workbench && !this.sceneGraphPanel.hidden)) this.#showSceneGraph();
  }

  focus(): void {
    this.#view.focus();
  }

  showSceneGraph(): void {
    this.#leaveLoadedSceneGraph();
    this.#selectTab('scene-graph');
  }

  showLoadedSceneGraph(host: LoadedSceneGraphHost): void {
    if (this.#loadedSceneGraphView?.host === host) {
      this.#selectTab('scene-graph');
      return;
    }
    this.#loadedSceneGraphView?.dispose();
    this.#loadedSceneGraphView = new LoadedSceneGraphView(this.#loadedSceneGraphCanvas, host, (message, error) => {
      this.#sceneGraphSummary.textContent = error ? '' : message;
      this.#sceneGraphError.textContent = error ? message : '';
      this.#sceneGraphError.hidden = !error;
    }, this.#options.onShowResult, () => this.#refreshSceneGraphTab());
    this.#sceneGraphCanvas.hidden = true;
    this.#loadedSceneGraphCanvas.hidden = false;
    const toolbar = this.sceneGraphPanel.querySelector<HTMLElement>('.mx-scene-graph-toolbar')!;
    for (const child of toolbar.children) {
      if (child instanceof HTMLElement) child.hidden = child.tagName !== 'P' && child.dataset['action'] !== 'script-to-scene-graph'
        && !child.hasAttribute('data-structural-controls');
    }
    toolbar.querySelector('p')!.textContent = 'Loaded scene: edits apply immediately. Script \u2192 scene returns to the script graph.';
    this.#selectTab('scene-graph');
  }

  refreshLoadedSceneGraph(): void {
    this.#loadedSceneGraphView?.refresh();
  }

  refreshSelectionActions(): void {
    this.#refreshButtons();
  }

  #leaveLoadedSceneGraph(): void {
    if (!this.#loadedSceneGraphView) return;
    this.#loadedSceneGraphView.dispose();
    this.#loadedSceneGraphView = undefined;
    this.#sceneGraphCanvas.hidden = false;
    this.#loadedSceneGraphCanvas.hidden = true;
    const toolbar = this.sceneGraphPanel.querySelector<HTMLElement>('.mx-scene-graph-toolbar')!;
    for (const child of toolbar.children) if (child instanceof HTMLElement) child.hidden = false;
    toolbar.querySelector('p')!.textContent = 'Edit the scene without running it.';
    this.#sceneGraphError.hidden = true;
  }

  /** Show a script opened from a share link; it is not run. */
  loadShared(code: string): void {
    this.script = code;
    this.#notice = 'Script ouvert depuis un lien de partage : le relire avant de l’exécuter.';
    this.#setStatus(this.#notice);
    this.#log('info', 'Script chargé depuis un lien de partage (non exécuté).');
  }

  report(error: unknown): void {
    this.#setStatus(this.#describe(error), true);
  }

  insertTemplate(code: string): void {
    const { from, to } = this.#view.state.selection.main;
    const line = this.#view.state.doc.lineAt(from);
    // A template replaces an empty script; otherwise it goes on its own lines at the caret.
    const empty = !this.script.trim();
    const insert = empty ? code : `${from === line.from ? '' : '\n'}${code}`;
    this.#view.dispatch({
      changes: empty ? { from: 0, to: this.#view.state.doc.length, insert } : { from, to, insert },
      selection: { anchor: (empty ? 0 : from) + insert.length },
      scrollIntoView: true,
    });
    this.#view.focus();
  }

  // --- CodeMirror setup ---------------------------------------------------------

  #extensions(): Extension[] {
    const run = (action: () => void) => (): boolean => { action(); return true; };
    return [
      breakpointGutter, lineNumbers(), foldGutter(), lintGutter(), highlightActiveLineGutter(), history(), drawSelection(),
      indentOnInput(), bracketMatching(), closeBrackets(), highlightActiveLine(), highlightSelectionMatches(), search({ top: true }),
      javascript(), editorTheme, executionLine, EditorState.tabSize.of(2),
      this.#tokens.of([]),
      autocompletion({ override: [context => this.#complete(context)], icons: false }),
      linter(view => this.#lint(view), { delay: 250 }),
      hoverTooltip((view, position) => {
        const hover = this.#library && scriptHover(view.state.doc.toString(), position, this.#library);
        if (!hover) return null;
        return {
          pos: hover.from, end: hover.to, above: true,
          create: () => {
            const dom = Object.assign(document.createElement('div'), { className: 'mx-hover' });
            dom.dataset['testid'] = 'script-hover';
            dom.innerHTML = `<b>${escapeHtml(hover.title)}</b>${hover.lines.map(line => `<div>${escapeHtml(line)}</div>`).join('')}`;
            return { dom };
          },
        };
      }),
      Prec.highest(keymap.of([
        { key: 'Mod-Enter', run: run(() => void this.apply()) },
        { key: 'F5', run: run(() => void (this.#local?.debug && this.#state() === 'paused' ? this.resume() : this.debug())) },
        { key: 'Shift-F5', run: run(() => this.stop()) },
        { key: 'F6', run: run(() => this.togglePause()) },
        { key: 'F8', run: run(() => this.resume()) },
        { key: 'F10', run: run(() => this.step()) },
        { key: 'Mod-s', run: run(() => void this.saveScript()) },
      ])),
      keymap.of([...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...lintKeymap,
        indentWithTab, ...defaultKeymap]),
      Prec.lowest(keymap.of([{
        key: 'Escape',
        run: run(() => this.element.dispatchEvent(new CustomEvent('script-editor-close', { bubbles: true }))),
      }])),
      EditorView.contentAttributes.of({ 'aria-label': 'Script', 'data-testid': 'script-content' }),
      EditorView.updateListener.of(update => this.#updated(update)),
    ];
  }

  /** NodeDef-aware coloring (nodes, variables, inputs, outputs, unknown members). */
  #tokenExtension(): Extension {
    const library = this.#library;
    const decorate = (state: EditorState): DecorationSet => Decoration.set(
      scriptTokens(state.doc.toString(), library).map(token => Decoration.mark({ class: `tok-${token.kind}` }).range(token.from, token.to)));
    return ViewPlugin.define(view => ({
      decorations: decorate(view.state),
      update(update: ViewUpdate) { if (update.docChanged) this.decorations = decorate(update.state); },
    }), { decorations: plugin => plugin.decorations });
  }

  #complete(context: CompletionContext) {
    if (!this.#library) return null;
    const code = context.state.doc.toString();
    const prefix = code.slice(0, context.pos);
    const result = scriptCompletions(prefix, code, this.#library);
    if (!result?.items.length) return null;
    if (!context.explicit && result.from === context.pos && !/(?:\bnew\s+|\.|\(\s*["'])$/.test(prefix)) return null;
    return {
      from: result.from,
      // Typing more of the word filters this list locally: Enter right after typing accepts, never inserts a line.
      validFor: /^[\w$]*$/,
      options: result.items.map((item, index): CmCompletion => ({
        label: item.label,
        detail: item.detail,
        ...(item.info ? { info: item.info } : {}),
        // Keep scriptCompletions' ranking (inputs before outputs, prefix matches first).
        boost: Math.max(-99, 99 - index),
        apply: (view, _completion, from, to) => {
          let end = to;
          const text = view.state.doc;
          while (end < text.length && /[\w$]/.test(text.sliceString(end, end + 1))) end++;
          const caret = from + item.insert.length - (item.insert.endsWith('()') ? 1 : 0);
          view.dispatch({ changes: { from, to: end, insert: item.insert }, selection: { anchor: caret } });
        },
      })),
    };
  }

  async #lint(view: EditorView): Promise<Diagnostic[]> {
    const library = this.#library;
    if (!library) return [];
    const validation = ++this.#validation;
    try {
      const run = await this.#dryRun(library, view.state.doc.toString());
      if (validation !== this.#validation) return [];
      const count = run.nodes.length;
      this.#hasSceneCommands = run.viewerCommands > 0;
      this.#refreshMaterialActions();
      const commands = run.viewerCommands ? `, ${run.viewerCommands} commande${run.viewerCommands > 1 ? 's' : ''} viewer` : '';
      if (!this.#local && !this.#remote) this.#setStatus(`${this.#notice ? `${this.#notice}\n` : ''}✓ Script valide : ${count} nœud${count > 1 ? 's' : ''}${commands}.`);
      this.#showGraph(run.nodes);
      return [];
    } catch (error) {
      if (validation !== this.#validation) return [];
      if (!this.#local && !this.#remote) this.#setStatus(this.#describe(error), true);
      const message = error instanceof Error ? error.message : String(error);
      const lineNumber = error instanceof ScriptError ? error.line : undefined;
      const doc = view.state.doc;
      if (lineNumber === undefined || lineNumber < 1 || lineNumber > doc.lines) return [{ from: 0, to: 0, severity: 'error', message }];
      const line = doc.line(lineNumber);
      const indent = /^\s*/.exec(line.text)![0].length;
      return [{ from: line.from + Math.min(indent, line.length), to: line.to, severity: 'error', message }];
    }
  }

  /** Dry run: viewer operations are only validated; loaded documents are cached between runs. */
  #dryRun(library: ScriptLibrary, code = this.script): Promise<ScriptRun> {
    const fetchText = (url: string): Promise<string> => {
      let text = this.#documents.get(url);
      if (!text) {
        text = fetch(url).then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
          return response.text();
        });
        text.catch(() => this.#documents.delete(url));
        this.#documents.set(url, text);
      }
      return text;
    };
    return runScript(code, library, { fetchText,
      ...(this.#options.resolveAssetUrl ? { resolveAssetUrl: this.#options.resolveAssetUrl } : {}),
      ...(this.#options.host ? { host: this.#options.host, dryRun: true } : {}) });
  }

  #updated(update: ViewUpdate): void {
    if (update.docChanged) {
      this.#notice = undefined;
      const code = update.state.doc.toString();
      const pendingChanged = this.#pendingSceneGraph !== undefined && this.#pendingSceneGraph.source !== code;
      if (pendingChanged) this.#pendingSceneGraph = undefined;
      if ((pendingChanged || (this.#sceneGraphModel && this.#sceneGraphSource !== code)) && !this.#sceneGraphInvalidated) {
        this.#sceneGraphInvalidated = true;
        this.#reportSceneGraphError(new Error('Le code a changé : reconvertissez le graphe pour retrouver une identité cohérente.'));
      }
      this.#draftDirty = true;
      clearTimeout(this.#draftTimer);
      this.#draftTimer = setTimeout(() => this.#saveDraft(), 500);
    }
    if (update.docChanged || update.selectionSet || update.focusChanged) this.#updateHelper();
  }

  #saveDraft(): void {
    if (!this.#draftDirty) return;
    clearTimeout(this.#draftTimer);
    try {
      saveDraft(this.script, this.sceneGraphState(false));
      this.#draftDirty = false;
    } catch (error) {
      const message = `Brouillon non enregistré : ${this.#describe(error)}. Exporter le script pour le conserver.`;
      this.#notice = message;
      this.#setStatus(message, true);
      this.#log('error', message);
    }
  }

  // --- Running --------------------------------------------------------------------

  #state(): RunState {
    if (this.#remote) return this.#remote.paused ? 'paused' : 'running';
    if (!this.#local) return 'idle';
    return this.#local.release || this.#local.userPaused ? 'paused' : 'running';
  }

  #refreshButtons(): void {
    const state = this.#state();
    const running = state !== 'idle';
    const busy = running || this.#parameterBusy;
    for (const action of ['apply', 'apply-material', 'debug', 'remote', 'from-material', 'from-xml']) {
      for (const button of this.#buttons[action] ?? []) button.disabled = busy;
    }
    for (const button of this.#buttons['from-material'] ?? []) {
      button.disabled = busy || !this.#options.currentMaterial
        || Boolean(this.#options.selectedObject && !this.#options.selectedObject());
    }
    this.#refreshSceneGraphTab();
    const paused = state === 'paused';
    for (const pause of this.#buttons['pause'] ?? []) {
      pause.disabled = !running || (this.#remote !== undefined && this.#remote.stage !== 'running' && this.#remote.stage !== 'paused');
      setIconButton(pause, paused ? 'play' : 'pause', paused ? 'Resume (F6, F8)' : 'Pause the script and render (F6)', paused ? 'Resume' : 'Pause');
    }
    for (const step of this.#buttons['step'] ?? []) step.disabled = !(this.#local?.debug && paused);
    for (const stop of this.#buttons['stop'] ?? []) stop.disabled = !running;
    const task = this.#local?.task ?? this.#remote?.task;
    if (task) {
      const remote = this.#remote;
      const canPause = !remote || remote.stage === 'running' || remote.stage === 'paused';
      task.update({ actions: this.#local?.controller.signal.aborted || remote?.controller.signal.aborted ? [] : [
        ...(canPause ? [{ label: paused ? 'Reprendre' : 'Pause',
          run: () => remote ? this.#controlRemote(paused ? 'resume' : 'pause') : this.togglePause() }] : []),
        { label: 'Arrêter', run: () => remote ? this.#controlRemote('cancel') : this.stop() },
      ] });
    }
  }

  /**
   * Execute the script on the viewer. A script that does not drive the viewer (`scene`, `assign`,
   * `render`, settings) applies its material to the selected object.
   */
  apply(): Promise<void> {
    return this.#runLocal(false);
  }

  /** Run with the debugger: pauses at breakpoints (click in the gutter), then step or continue. */
  debug(): Promise<void> {
    return this.#runLocal(true);
  }

  async #runLocal(debug: boolean): Promise<void> {
    if (this.#state() !== 'idle' || this.#parameterBusy) return;
    this.#parameterRun = undefined;
    this.#showParameters();
    const run: LocalRun = { controller: new AbortController(), debug, stepping: false, userPaused: false,
      task: this.#options.tasks?.create(debug ? 'Débogage local' : 'Script local',
        'La pause conserve l’accumulation interactive et suspend le script à la prochaine instruction, mais pas une capture ou vidéo déjà lancée. L’arrêt attend les opérations non interruptibles ; relancer depuis le script.') };
    run.task?.update({ state: 'running', progress: 'Exécution du script…' });
    this.#local = run;
    this.#refreshButtons();
    this.#setStatus(debug ? 'Débogage du script…' : 'Exécution du script…');
    this.#log('info', debug ? 'Débogage démarré.' : 'Exécution démarrée.');
    if (debug) this.#selectTab('variables');
    const logs: string[] = [];
    await this.#guard('Matériau appliqué.', async () => {
      try {
        const library = this.#library ?? await this.#options.library;
        const prefix = this.#options.filePrefix;
        const host = this.#options.host;
        const result = await runScript(this.script, library, {
          ...(host ? {
            host: {
              ...host,
              log: (message: string) => {
                host.log?.(message);
                logs.push(message);
                this.#log('log', message);
              },
            },
          } : {}),
          ...(prefix ? { filePrefix: prefix } : {}),
          ...(this.#options.resolveAssetUrl ? { resolveAssetUrl: this.#options.resolveAssetUrl } : {}),
          signal: run.controller.signal,
          hooks: { pausable: true, beforeLine: (line, variables) => this.#beforeLine(run, line, variables) },
        });
        this.#xml.value = toXml(result, library);
        this.#showGraph(result.nodes);
        const output = !host && result.logs.length ? `\n${result.logs.join('\n')}` : '';
        if (!result.viewerCommands) {
          this.#parameterObject = this.#options.selectedObject?.();
          await this.#options.onApply?.(toXml(result, library, {
            ...(prefix ? { filePrefix: prefix } : {}),
            ...(this.#options.resolveAssetUrl ? { resolveAssetUrl: this.#options.resolveAssetUrl } : {}),
          }));
        }
        this.#parameterRun = result;
        this.#showParameters();
        run.task?.update({ state: 'finished', progress: '', result: result.viewerCommands ? 'Script exécuté.' : 'Matériau appliqué.' });
        if (result.viewerCommands) return `Script exécuté.${output}`;
        return `Matériau appliqué.${output}`;
      } catch (error) {
        if (run.controller.signal.aborted) {
          const line = error instanceof ScriptError ? error.line : undefined;
          run.task?.update({ state: 'stopped', progress: '', result: `Script arrêté${line ? ` à la ligne ${line}` : ''}.` });
          return `Script arrêté${line ? ` à la ligne ${line}` : ''}.`;
        }
        run.task?.update({ state: 'error', progress: '', result: this.#describe(error) });
        // Keep the messages logged before the failure visible.
        if (error instanceof Error && logs.length) error.message += `\n${logs.slice(-12).join('\n')}`;
        throw error;
      } finally {
        if (run.userPaused) this.#options.runControl?.resume();
        this.#local = undefined;
        this.#markLine(null);
        this.#refreshButtons();
      }
    });
  }

  #beforeLine(run: LocalRun, line: number, variables: () => ScriptVariable[]): Promise<void> | undefined {
    const external = run.userPaused ? this.#options.runControl?.wait() ?? run.hold?.promise : undefined;
    const breakpoint = run.debug && (run.stepping || breakpointLines(this.#view.state).has(line));
    if (!breakpoint && !external) {
      this.#markLine({ line, paused: false });
      return undefined;
    }
    this.#markLine({ line, paused: true });
    this.#showVariables(variables(), line);
    run.task?.update({ state: 'paused', progress: `Pause ligne ${line}.` });
    const pauses: Promise<void>[] = external ? [external] : [];
    if (breakpoint) {
      run.stepping = false;
      pauses.push(new Promise<void>((resolve) => { run.release = resolve; }));
      this.#setStatus(`Pause ligne ${line}. Continuer (F8), pas à pas (F10) ou arrêter (Maj+F5).`);
      this.#log('info', `Pause ligne ${line}.`, line);
    }
    this.#refreshButtons();
    return Promise.all(pauses).then(() => {
      run.release = undefined;
      this.#markLine({ line, paused: false });
      this.#setStatus(run.debug ? 'Débogage du script…' : 'Exécution du script…');
      run.task?.update({ state: run.userPaused ? 'paused' : 'running', progress: 'Exécution du script…' });
      this.#refreshButtons();
    });
  }

  /** Throttled execution-line highlight (a loop may run thousands of statements per frame). */
  #markLine(target: { line: number; paused: boolean } | null): void {
    if (target?.paused || target === null) {
      cancelAnimationFrame(this.#lineFrame);
      this.#lineFrame = 0;
      this.#view.dispatch({ effects: setExecution.of(target) });
      return;
    }
    this.#pendingLine = target;
    this.#lineFrame ||= requestAnimationFrame(() => {
      this.#lineFrame = 0;
      if (this.#pendingLine !== undefined && this.#local) this.#view.dispatch({ effects: setExecution.of(this.#pendingLine) });
    });
  }

  /** Continue a debugger pause (or a user pause). */
  resume(): void {
    const run = this.#local;
    if (this.#remote) { if (this.#remote.paused) void this.#controlRemote('resume'); return; }
    if (!run) return;
    if (run.userPaused) this.#setUserPause(run, false);
    run.release?.();
  }

  step(): void {
    const run = this.#local;
    if (!run?.debug || !run.release) return;
    run.stepping = true;
    run.release();
  }

  togglePause(): void {
    if (this.#remote) { void this.#controlRemote(this.#remote.paused ? 'resume' : 'pause'); return; }
    const run = this.#local;
    if (!run) return;
    if (this.#state() === 'paused') this.resume();
    else this.#setUserPause(run, true);
  }

  #setUserPause(run: LocalRun, paused: boolean): void {
    run.userPaused = paused;
    const control = this.#options.runControl;
    if (paused) {
      if (control) control.pause();
      else {
        let release!: () => void;
        run.hold = { promise: new Promise<void>((resolve) => { release = resolve; }), release };
      }
      this.#setStatus('En pause : le script attend avant sa prochaine instruction et le path tracer n’accumule plus.');
      this.#log('info', 'Pause.');
      run.task?.update({ progress: 'Pause demandée ; attente de la prochaine instruction.' });
    } else {
      control?.resume();
      run.hold?.release();
      run.hold = undefined;
      this.#log('info', 'Reprise.');
      run.task?.update({ state: 'running', progress: 'Exécution du script…' });
    }
    this.#refreshButtons();
  }

  stop(): void {
    if (this.#remote) { void this.#controlRemote('cancel'); return; }
    const run = this.#local;
    if (!run) return;
    run.controller.abort();
    if (run.userPaused) this.#setUserPause(run, false);
    run.release?.();
    run.task?.update({ progress: 'Arrêt demandé ; attente des opérations en cours.', actions: [] });
    this.#log('info', 'Arrêt demandé.');
  }

  // --- Remote rendering ---------------------------------------------------------------

  #remoteSettings(): RemoteRenderSettings {
    return { url: this.#remoteUrl.value.trim(), token: this.#remoteToken.value.trim() };
  }

  async #controlRemote(action: RemoteJobAction): Promise<void> {
    const remote = this.#remote;
    if (!remote) return;
    if (remote.grid) {
      try {
        if (action === 'cancel') remote.controller.abort();
        const controlling = remote.grid.control(action);
        remote.paused = remote.grid.paused;
        remote.stage = remote.paused ? 'paused' : 'running';
        remote.task?.update({ state: remote.paused ? 'paused' : 'running' });
        remote.view.paused(remote.paused);
        this.#refreshButtons();
        await controlling;
      } catch (error) {
        this.#log('error', `Commande de grille : ${String(error)}`);
        this.#setStatus(`Commande de grille : ${String(error)}`, true);
      }
      return;
    }
    if (!remote.id) {
      if (action === 'cancel') remote.controller.abort();
      return;
    }
    try {
      await controlRemoteJob(remote.settings, remote.id, action);
      if (action === 'cancel') remote.task?.update({ progress: 'Arrêt demandé au serveur ; attente de confirmation.', actions: [] });
    } catch (error) {
      // Cancelling must work even when the control request fails: closing the stream cancels the job.
      if (action === 'cancel') remote.controller.abort();
      else {
        const message = `Commande distante impossible : ${error instanceof Error ? error.message : String(error)}`;
        remote.task?.update({ progress: message });
        this.#setStatus(message, true);
        this.#log('error', message);
      }
    }
  }

  /**
   * Run the script on the remote render server: its frames replace the viewer image while it
   * renders, `log` messages appear in the console and `save(...)` files are downloaded.
   */
  async renderRemote(): Promise<void> {
    const container = this.#options.remoteView;
    if (!container || this.#state() !== 'idle') return;
    const settings = this.#remoteSettings();
    const view = this.#remoteFrames ??= new RemoteRenderView(container);
    const remote: RemoteRun = { settings, controller: new AbortController(), paused: false, view, stage: 'queued',
      task: this.#options.tasks?.create('Script de rendu distant',
        'Pause et reprise possibles pendant la connexion. Une déconnexion annule le script : aucune reprise distante ; relancer depuis le script.') };
    remote.task?.update({ state: 'queued', progress: 'Envoi du script…' });
    this.#remote = remote;
    view.onAction = action => void this.#controlRemote(action);
    view.start();
    this.#refreshButtons();
    this.#selectTab('console');
    this.#log('info', `Rendu distant sur ${settings.url}.`);
    let files = 0;
    let progress = '';
    const show = (text: string) => {
      progress = text;
      view.status(text);
      this.#setStatus(`Rendu distant : ${text}`);
      remote.task?.update({ progress: text });
    };
    await this.#guard('Rendu distant terminé.', async () => {
      try {
        saveRemoteSettings(settings);
        if (this.#gridMode.checked) {
          const workers: unknown = JSON.parse(this.#gridWorkers.value);
          if (!Array.isArray(workers) || !workers.every(worker => worker && typeof worker === 'object'
            && typeof worker.url === 'string' && typeof worker.token === 'string')) throw new Error('Grille : fournir une liste JSON de { url, token }.');
          const size = /^(\d+)x(\d+)$/.exec(this.#gridSize.value.trim());
          if (!size) throw new Error('Grille : résolution au format largeurxhauteur.');
          const options: GridOptions = {
            workers, width: Number(size[1]), height: Number(size[2]), samples: Number(this.#gridSamples.value),
            batchSize: Number(this.#gridBatch.value), resume: this.#gridResume.checked,
          };
          let previewRevision = 0;
          let previewSamples = 0;
          const displayGrid = async (rgba: Uint8ClampedArray): Promise<Blob> => {
            const revision = ++previewRevision;
            const canvas = new OffscreenCanvas(options.width, options.height);
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Impossible de préparer l’image de grille.');
            context.putImageData(new ImageData(rgba, options.width, options.height), 0, 0);
            const blob = await canvas.convertToBlob({ type: 'image/png' });
            const dataUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Image de grille invalide.'));
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(blob);
            });
            if (revision === previewRevision) {
              view.frame(dataUrl);
            }
            return blob;
          };
          const grid = new RenderGrid(options, status => {
            show(`Grille : ${status.samples}/${status.target} spp\n${status.workers.map(worker => `${worker.url} : ${worker.state}`).join('\n')}`);
            if (status.samples > previewSamples) {
              previewSamples = status.samples;
              void displayGrid(grid.accumulator.rgba()).catch(error => this.#log('error', `Aperçu de grille : ${String(error)}`));
            }
          }, message => this.#log('info', message));
          remote.grid = grid;
          remote.stage = 'running';
          remote.task?.update({ state: 'running', progress: 'Connexion à la grille…' });
          view.controllable(true);
          this.#refreshButtons();
          localStorage.setItem('mx-grid-workers', JSON.stringify(workers));
          remote.controller.signal.addEventListener('abort', () => grid.cancel(), { once: true });
          const started = performance.now();
          const image = await grid.run(this.script);
          remote.controller.signal.throwIfAborted();
          const blob = await displayGrid(image.rgba());
          remote.controller.signal.throwIfAborted();
          downloadBlob(blob, 'grid-render.png');
          files++;
          const summary = `Grille terminée : ${options.samples} spp, ${((performance.now() - started) / 1000).toFixed(1)} s, image assemblée téléchargée.`;
          view.finish(summary);
          remote.task?.update({ state: 'finished', progress: '', result: summary });
          return summary;
        }
        const result = await runRemoteScript(settings, this.script, (event) => {
          if (event.type === 'job') {
            remote.id = event.id;
            this.#refreshButtons();
          } else if (event.type === 'status') {
            remote.stage = event.stage;
            remote.paused = event.stage === 'paused';
            view.controllable(event.stage === 'running' || event.stage === 'paused');
            remote.task?.update({ state: event.stage === 'paused' ? 'paused' : event.stage === 'queued' || event.stage === 'loading' ? 'queued' : 'running' });
            view.paused(remote.paused);
            this.#refreshButtons();
            show(event.stage === 'queued' ? `en file d’attente (${event.position ?? 1} avant)`
              : event.stage === 'loading' ? 'chargement du viewer distant…'
                : event.stage === 'paused' ? `en pause. ${progress}` : 'exécution du script…');
          } else if (event.type === 'progress') {
            if (!remote.paused) show(describeRemoteProgress(event.progress) || progress);
          } else if (event.type === 'frame') view.frame(event.image);
          else if (event.type === 'log') this.#log(event.level === 'error' ? 'error' : 'log', event.message);
          else {
            const bytes = Uint8Array.from(atob(event.data), char => char.charCodeAt(0));
            downloadBlob(new Blob([bytes]), event.name);
            this.#log('info', `Fichier reçu : ${event.name}`);
            files++;
          }
        }, remote.controller.signal);
        if (!result.ok) throw new ScriptError(result.message ?? 'Échec du script distant.', result.line);
        view.finish(`Terminé. ${progress}`);
        remote.task?.update({ state: 'finished', progress: '', result: `Script terminé. ${files} fichier(s) reçus et téléchargement(s) lancé(s).` });
        return `Rendu distant terminé.${files ? `\n${files} fichier(s) téléchargé(s).` : ''}`;
      } catch (error) {
        if (remote.controller.signal.aborted || (error instanceof Error && /Cancelled by the client/.test(error.message))) {
          view.finish(`Rendu distant arrêté. ${progress}`);
          remote.task?.update({ state: 'stopped', progress: '', result: `Script arrêté. ${files} fichier(s) déjà reçu(s).` });
          return 'Rendu distant arrêté.';
        }
        view.finish(`Échec : ${error instanceof Error ? error.message : String(error)}`);
        remote.task?.update({ state: 'error', progress: '', result: `${error instanceof Error ? error.message : String(error)} ${files} fichier(s) déjà reçu(s).` });
        throw error;
      } finally {
        this.#remote = undefined;
        this.#refreshButtons();
      }
    });
  }

  // --- Conversions --------------------------------------------------------------------

  /** Run the script without viewer side effects and return its MaterialX document. */
  async generateXml(options: { filePrefix?: string } = {}): Promise<string> {
    const library = this.#library ?? await this.#options.library;
    return toXml(await this.#dryRun(library), library, {
      ...options,
      ...(this.#options.resolveAssetUrl ? { resolveAssetUrl: this.#options.resolveAssetUrl } : {}),
    });
  }

  async scriptToXml(): Promise<void> {
    this.#selectTab('xml');
    this.showResults();
    await this.#guard('Document MaterialX généré.', async () => { this.#xml.value = await this.generateXml(); });
  }

  async xmlToScript(): Promise<void> {
    await this.#guard('Script généré depuis le document MaterialX.', async () => {
      const library = this.#library ?? await this.#options.library;
      const xml = await inlineIncludes(this.#xml.value, document.baseURI);
      this.script = toScript(fromXml(xml, library), library, this.#options.scriptAssetPath);
    });
  }

  async materialToScript(): Promise<void> {
    this.setScriptKind('material');
    await this.#guard('Script généré depuis le matériau de l’objet sélectionné.', async () => {
      const current = await this.#options.currentMaterial?.();
      if (!current) throw new Error('Aucun matériau disponible pour l’objet sélectionné.');
      const library = this.#library ?? await this.#options.library;
      const graph = fromResolvedGraph(current.graph, library, current.name);
      this.script = toScript(graph, library, this.#options.scriptAssetPath);
      this.#xml.value = toXml(graph, library);
    });
  }

  async export(): Promise<void> {
    await this.#guard('Document exporté.', async () => {
      const xml = await this.generateXml();
      this.#xml.value = xml;
      downloadBlob(new Blob([xml], { type: 'application/xml' }), 'material.mtlx');
    });
  }

  // --- Library, files and sharing ---------------------------------------------------------

  async #refreshLibrary(selected = this.#library_.value): Promise<void> {
    try {
      const scripts = await this.#store.list();
      this.#library_.replaceChildren(new Option('Mes scripts…', ''), ...scripts.map(script => new Option(script.name, script.name)));
      this.#library_.value = scripts.some(script => script.name === selected) ? selected : '';
    } catch {
      this.#library_.disabled = true;
      this.#library_.title = 'Stockage IndexedDB indisponible dans ce navigateur.';
    }
  }

  async saveScript(): Promise<void> {
    await this.#guard('', async () => {
      const name = this.#scriptName.value.trim() || this.#library_.value;
      if (!name) {
        this.element.dataset['mobileTools'] = 'open';
        const tools = this.element.querySelector<HTMLButtonElement>('[data-action="mobile-more"]');
        if (tools) { tools.setAttribute('aria-expanded', 'true'); tools.textContent = '- Tools'; }
        this.#scriptName.focus();
        throw new Error('Donner un nom au script avant de l’enregistrer.');
      }
      await this.#store.save(name, this.script, this.sceneGraphState());
      this.#scriptName.value = name;
      await this.#refreshLibrary(name);
      return `Script « ${name} » enregistré dans Mes scripts.`;
    });
  }

  async #openStored(name: string): Promise<void> {
    await this.#guard('', async () => {
      const stored = await this.#store.get(name);
      if (!stored) throw new Error(`Script « ${name} » introuvable.`);
      await this.validateSceneGraphState(stored.code, stored.sceneGraph);
      this.restoreSceneGraphState(stored.code, stored.sceneGraph);
      this.#scriptName.value = name;
      return `Script « ${name} » ouvert (Ctrl+Z pour revenir au précédent).`;
    });
  }

  async #deleteStored(): Promise<void> {
    const name = this.#library_.value;
    if (!name || !confirm(`Supprimer « ${name} » de Mes scripts ?`)) return;
    await this.#guard('', async () => {
      await this.#store.remove(name);
      await this.#refreshLibrary('');
      return `Script « ${name} » supprimé.`;
    });
  }

  async #importScript(file: File): Promise<void> {
    await this.#guard('', async () => {
      if (file.size > 512 * 1024) throw new Error('Script trop volumineux (512 Kio maximum).');
      this.script = await file.text();
      this.#scriptName.value = file.name.replace(/\.[^.]*$/, '');
      return `Script importé depuis ${file.name}.`;
    });
  }

  #exportScript(): void {
    if (this.sceneGraphState(false) && !confirm('Le fichier JavaScript ne conserve pas les identifiants ni la disposition du graphe. Continuer ?')) return;
    const name = (this.#scriptName.value.trim() || 'script').replace(/[\\/:*?"<>|]+/g, '_');
    downloadBlob(new Blob([this.script], { type: 'text/javascript' }), `${name}.js`);
  }

  // --- Panels -------------------------------------------------------------------------

  #showParameters(error?: string): void {
    this.#parameters.replaceChildren();
    if (error) {
      const message = document.createElement('p');
      message.className = 'mx-status error';
      message.setAttribute('role', 'alert');
      message.textContent = error;
      this.#parameters.append(message);
    }
    const run = this.#parameterRun;
    if (!run?.parameters().length) {
      const empty = document.createElement('p');
      empty.className = 'mx-empty';
      empty.textContent = 'Aucun paramètre déclaré par le dernier script exécuté.';
      this.#parameters.append(empty);
      return;
    }
    const fields = document.createElement('fieldset');
    fields.disabled = this.#parameterBusy;
    for (const parameter of run.parameters()) {
      const label = document.createElement('label');
      const title = document.createElement('span');
      title.textContent = `${parameter.label} (${parameter.type})`;
      label.append(title);
      const inputs: Array<HTMLInputElement | HTMLSelectElement> = [];
      const values = Array.isArray(parameter.value) ? parameter.value : [parameter.value];
      for (const value of values) {
        let input: HTMLInputElement | HTMLSelectElement;
        if (parameter.enum) {
          const select = document.createElement('select');
          for (const option of parameter.enum) select.add(new Option(option, option));
          select.value = String(value);
          input = select;
        } else {
          const element = document.createElement('input');
          element.type = typeof value === 'boolean' ? 'checkbox' : typeof value === 'number' ? 'number' : 'text';
          if (element.type === 'checkbox') element.checked = Boolean(value);
          else element.value = String(value);
          if (element.type === 'number') element.step = parameter.type === 'integer' ? '1' : 'any';
          input = element;
        }
        input.setAttribute('aria-label', parameter.label + (values.length > 1 ? ` ${inputs.length + 1}` : ''));
        input.dataset['parameterId'] = parameter.id;
        inputs.push(input);
        input.addEventListener('change', () => {
          const parsed = inputs.map(item => item instanceof HTMLSelectElement ? item.value
            : item.type === 'checkbox' ? item.checked : item.type === 'number' ? item.valueAsNumber : item.value);
          const next = Array.isArray(parameter.value) ? parsed : parsed[0];
          void this.#changeParameter(run, parameter.id, next);
        });
        label.append(input);
      }
      fields.append(label);
    }
    this.#parameters.append(fields);
  }

  async #changeParameter(run: ScriptRun, id: string, value: unknown): Promise<void> {
    if (this.#parameterBusy || run !== this.#parameterRun || this.#state() !== 'idle') return;
    const previous = run.parameters().find(parameter => parameter.id === id)?.value;
    let updated = false;
    this.#parameterBusy = true;
    this.#refreshButtons();
    this.#showParameters();
    try {
      await run.setParameter(id, value);
      updated = true;
      const library = this.#library ?? await this.#options.library;
      const xml = toXml(run, library, {
        ...(this.#options.filePrefix ? { filePrefix: this.#options.filePrefix } : {}),
        ...(this.#options.resolveAssetUrl ? { resolveAssetUrl: this.#options.resolveAssetUrl } : {}),
      });
      if (!run.viewerCommands) {
        if (this.#parameterObject && this.#options.host) {
          await this.#options.host.assignMaterial(this.#parameterObject, { xml });
        } else if (this.#options.onApply) await this.#options.onApply(xml);
        else throw new ScriptError('Aucune cible disponible pour appliquer le matériau.');
      }
      this.#xml.value = toXml(run, library);
      this.#parameterBusy = false;
      this.#refreshButtons();
      this.#showParameters();
    } catch (error) {
      if (updated && !run.viewerCommands && previous !== undefined) await run.setParameter(id, previous);
      this.#parameterBusy = false;
      this.#refreshButtons();
      this.#showParameters(this.#describe(error));
    }
  }

  showResults(): void {
    if (!this.resultsPanel.open) this.resultsPanel.showModal();
  }

  #selectTab(tab: Tab): void {
    const mobileView: MobileView = tab === 'parameters' ? 'parameters'
      : tab === 'graph' || tab === 'scene-graph' ? 'graph' : 'console';
    if (!this.#options.workbench) {
      this.element.dataset['mobileView'] = mobileView;
      for (const button of this.element.querySelectorAll<HTMLButtonElement>('[data-mobile-view]')) {
        button.setAttribute('aria-pressed', String(button.dataset['mobileView'] === mobileView));
      }
    }
    if (tab === 'graph' || tab === 'scene-graph') {
      if (this.#options.workbench) this.#options.workbench.show(tab === 'graph' ? 'script-graph' : 'scene-graph');
      else {
        this.graphPanel.hidden = tab !== 'graph';
        this.sceneGraphPanel.hidden = tab !== 'scene-graph';
      }
      if (tab === 'scene-graph') this.#showSceneGraph();
      this.#refreshSceneGraphTab();
      return;
    }
    const root = this.resultsPanel;
    for (const button of root.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
      button.setAttribute('aria-selected', String(button.dataset['tab'] === tab));
    }
    for (const panel of root.querySelectorAll<HTMLElement>('[role="tabpanel"]')) panel.hidden = panel.dataset['panel'] !== tab;
    this.showResults();
    this.#refreshSceneGraphTab();
  }

  #refreshSceneGraphTab(): void {
    const materialSelected = this.#loadedSceneGraphView ? this.#loadedSceneGraphView.canOpenMaterial
      : Boolean(this.#sceneGraphModel && this.#sceneGraphSelection
        && generalSceneShaderTarget(this.#sceneGraphModel, this.#sceneGraphSelection));
    this.sceneGraphPanel.querySelector<HTMLButtonElement>('[data-action="show-scene-material"]')!.disabled = !materialSelected;
    const graph = this.#sceneGraphModel;
    const idle = this.#state() === 'idle';
    const current = !this.#loadedSceneGraphView && graph !== undefined && this.#sceneGraphSource === this.script;
    const selected = graph?.nodes.findIndex(node => node.id === this.#sceneGraphSelection) ?? -1;
    const render = current && graph ? compactGeneralSceneGraphView(graph).render : undefined;
    const movable = current && graph?.editable && idle && selected >= 0
      && !isGeneralSceneShaderNode(graph, graph.nodes[selected]!.id)
      && !(render && render.id === this.#sceneGraphSelection && render.instructions.length > 1);
    const canMove = (direction: -1 | 1): boolean => {
      if (!movable || !graph || selected + direction < 0 || selected + direction >= graph.nodes.length) return false;
      const before = direction < 0 ? graph.nodes[selected - 1]!.id : graph.nodes[selected + 2]?.id;
      try { moveGeneralSceneInstruction(graph, graph.nodes[selected]!.id, before); return true; }
      catch (error) {
        if (error instanceof GeneralSceneGraphError) return false;
        throw error;
      }
    };
    const button = (action: string): HTMLButtonElement => this.sceneGraphPanel.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
    button('scene-graph-earlier').disabled = !canMove(-1);
    button('scene-graph-later').disabled = !canMove(1);
    button('scene-graph-add').disabled = !current || !graph?.editable || !idle || !this.#sceneGraphTypes.value;
    button('scene-graph-to-script').disabled = !current || !idle;
    button('script-to-scene-graph').disabled = !this.#library || !idle;
    button('scene-graph-reset').disabled = !this.#library || !idle;
    const structural = this.#loadedSceneGraphView ? this.#loadedSceneGraphView.canEditStructure : current && !!graph?.editable && idle;
    for (const action of ['scene-object-add', 'scene-obj-import', 'scene-light-add', 'scene-light-import']) button(action).disabled = !structural;
    const selectedNode = graph?.nodes.find(node => node.id === this.#sceneGraphSelection);
    const removable = selectedNode && (selectedNode.kind === 'create'
      && graph?.types.some(type => type.id === selectedNode.type && type.kind === 'object')
      || selectedNode.type === 'command:importMesh');
    button('scene-node-delete').disabled = this.#loadedSceneGraphView ? !this.#loadedSceneGraphView.canRemoveSelected : !structural || !removable;
  }

  #openSelectedSceneMaterial(): void {
    if (this.sceneGraphPanel.querySelector<HTMLButtonElement>('[data-action="show-scene-material"]')!.disabled) return;
    if (this.#loadedSceneGraphView) this.#loadedSceneGraphView.openSelectedMaterial();
    else if (this.#sceneGraphSelection) void this.#openSceneShader(this.#sceneGraphSelection);
  }

  #removeSceneObject(id: string): void {
    if (!confirm(`Supprimer « ${id} » et ses affectations ? Les dépendances doivent être retirées d’abord.`)) return;
    this.#updateSceneGraph(() => {
      let graph = this.#sceneGraphModel!;
      for (const assignment of graph.nodes.filter(node => node.kind === 'property' && node.target === id).reverse()) {
        graph = removeGeneralSceneNode(graph, assignment.id);
      }
      return removeGeneralSceneNode(graph, id);
    });
  }

  async #addSceneObject(type: string, light?: ImportedLight, obj?: File): Promise<void> {
    try {
      const source = this.script;
      const nameInput = this.sceneGraphPanel.querySelector<HTMLInputElement>('[data-testid="scene-new-name"]')!;
      let name = nameInput.value.trim() || (light?.name ?? obj?.name.replace(/\.obj$/i, '') ?? type).replace(/[^A-Za-z0-9_]/g, '_');
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) name = `node_${name}`;
      const loaded = this.#loadedSceneGraphView;
      if (loaded) {
        if (!nameInput.value.trim()) {
          const snapshot = loaded.host.read();
          const paths = new Set([...snapshot.objects, ...snapshot.lights ?? []].map(node => node.path));
          const base = name;
          let index = 1;
          while (paths.has(`/World/${name}`)) name = `${base}_${index++}`;
        }
        const edit: Extract<SceneStructureEdit, { kind: 'add' }> = {
          kind: 'add', type: obj ? 'ImportedMesh' : type, name,
          ...(light ? { properties: light.properties } : {}),
        };
        if (obj) {
          const { loadExternalMesh } = await import('../geometry/external-mesh.ts');
          edit.mesh = await loadExternalMesh('inline.obj', undefined, diagnostic => {
            this.#log(diagnostic.level === 'error' ? 'error' : 'info', diagnostic.message);
          }, async () => obj.arrayBuffer());
        }
        if (loaded !== this.#loadedSceneGraphView) throw new Error('Le graphe a changé pendant le chargement.');
        if (!await loaded.add(edit)) return;
      } else {
        let url: string | undefined;
        if (obj) {
          const { loadExternalMesh } = await import('../geometry/external-mesh.ts');
          await loadExternalMesh('inline.obj', undefined, diagnostic => this.#log('info', diagnostic.message), async () => obj.arrayBuffer());
          const bytes = new Uint8Array(await obj.arrayBuffer());
          let binary = '';
          for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
          url = `data:model/obj;base64,${btoa(binary)}`;
        }
        if (source !== this.script || this.#loadedSceneGraphView) throw new Error('Le script ou le graphe a changé pendant le chargement.');
        if (!this.#updateSceneGraph(() => {
          let graph = this.#sceneGraphModel!;
          const unique = (base: string): string => {
            let result = base, index = 1;
            while (graph.nodes.some(node => node.id === result)) result = `${base}_${index++}`;
            return result;
          };
          name = unique(name);
          const before = graph.nodes.find(node => node.kind === 'command' && /^command:(render|capture|save|video|export)/i.test(node.type))?.id;
          graph = url ? addGeneralSceneCommand(graph, 'importMesh', { url: this.#sceneGraphJson(url), primPath: this.#sceneGraphJson('/World/Mesh') }, { id: name, ...(before ? { before } : {}) })
            : addGeneralSceneNode(graph, { id: name, type, ...(before ? { before } : {}) });
          if (light) {
            for (const [key, value] of Object.entries(light.properties.parameters ?? {})) graph = setGeneralSceneGraphValue(graph, name, key, this.#sceneGraphJson(value));
            for (const key of ['color', 'translate', 'rotate', 'texture'] as const) {
              const value = light.properties[key];
              if (value !== undefined) graph = setGeneralSceneGraphValue(graph, name, key, this.#sceneGraphJson(value));
            }
          } else if (!isScriptLight(SCRIPT_PRIMITIVES[type])) {
            const shaderType = type === 'Volume' ? 'Clouds' : 'StandardSurface';
            const surface = graph.types.find(candidate => candidate.kind === 'shader' && candidate.definition.className === shaderType);
            if (!surface) throw new Error(`${shaderType} n’est pas disponible.`);
            const material = unique(`${name}_material`);
            graph = addGeneralSceneNode(graph, { id: material, type: surface.id, before: name });
            graph = setGeneralSceneGraphLink(graph, { from: material, output: 'out', to: name, input: 'material' });
          }
          return graph;
        })) return;
      }
      nameInput.value = '';
    } catch (error) { this.#reportSceneGraphError(error); }
  }

  #ensureSceneGraph(): void {
    if (this.#sceneGraphModel) return;
    if (!this.#library) throw new Error('La bibliothèque MaterialX n’est pas encore chargée.');
    const pending = this.#pendingSceneGraph?.source === this.script ? this.#pendingSceneGraph.state : undefined;
    this.#sceneGraphModel = pending
      ? restoreGeneralSceneIdentityManifest(this.script, pending.identity, this.#library)
      : importGeneralSceneGraph(this.script, this.#library);
    this.#restoredScenePositions = pending?.positions;
    this.#pendingSceneGraph = undefined;
    this.#sceneGraphSource = this.script;
    this.#sceneGraphInvalidated = false;
    this.#draftDirty = true;
    clearTimeout(this.#draftTimer);
    this.#draftTimer = setTimeout(() => this.#saveDraft(), 500);
  }

  #showSceneGraph(): void {
    if (this.#loadedSceneGraphView) {
      this.#loadedSceneGraphView.refresh();
      return;
    }
    if (!this.#library) {
      this.#sceneGraphSummary.textContent = 'Chargement de la bibliothèque MaterialX…';
      return;
    }
    try { this.#ensureSceneGraph(); }
    catch (error) { this.#reportSceneGraphError(error); return; }
    if (!this.#sceneGraphView) {
      this.#sceneGraphView = new NodeGraphView(this.#sceneGraphCanvas, {
        ...(this.#options.onShowResult ? { onShowResult: this.#options.onShowResult } : {}),
        onSelect: id => {
          this.#sceneGraphSelection = id;
          this.#refreshSceneGraphTab();
        },
        canActivate: id => Boolean(this.#sceneGraphModel && generalSceneShaderTarget(this.#sceneGraphModel, id)),
        onActivate: id => { void this.#openSceneShader(id); },
        onMove: () => {
          this.#draftDirty = true;
          clearTimeout(this.#draftTimer);
          this.#draftTimer = setTimeout(() => this.#saveDraft(), 500);
        },
        onValue: (id, input, value) => this.#updateSceneGraph(() => {
          const target = this.#sceneGraphRenderInput(id, input);
          return setGeneralSceneGraphValue(this.#sceneGraphModel!, target.id, target.name, this.#sceneGraphLiteral(value));
        }),
        onLink: link => this.#updateSceneGraph(() => {
          return setGeneralSceneGraphLink(this.#sceneGraphModel!, this.#sceneGraphRenderLink(link));
        }),
        onUnlink: (id, input) => this.#updateSceneGraph(() => {
          const target = this.#sceneGraphRenderInput(id, input);
          return removeGeneralSceneGraphLink(this.#sceneGraphModel!, target.id, target.name);
        }),
        canConnectIndexed: () => {
          const graph = this.#sceneGraphModel;
          if (!graph) return false;
          const hasArray = (schema: GeneralSceneResultSchema): boolean => Boolean(schema.items)
            || Object.values(schema.fields ?? {}).some(hasArray);
          return graph.nodes.some(node => {
            const schema = generalSceneResultSchema(graph, node.id);
            return schema !== undefined && hasArray(schema);
          });
        },
        onConnectIndexed: (id, input) => {
          const from = prompt('Nom du nœud de résultat :');
          if (from === null) return;
          const text = prompt('Chemin JSON, par exemple [0,"path"] :');
          if (text === null) return;
          try {
            const access: unknown = JSON.parse(text);
            if (!Array.isArray(access) || !access.length || !access.every(part =>
              (typeof part === 'string' && part.length > 0) || (typeof part === 'number' && Number.isInteger(part) && part >= 0))) {
              throw new Error('Le chemin doit être un tableau JSON de noms et d’indices positifs.');
            }
            this.#updateSceneGraph(() => setGeneralSceneGraphLink(this.#sceneGraphModel!, this.#sceneGraphRenderLink({
              from, output: generalSceneResultOutput(access), to: id, input,
            })));
          } catch (error) {
            this.#reportSceneGraphError(error);
          }
        },
        onRemove: id => {
          this.#removeSceneObject(id);
        },
        onAddInput: (id, input) => this.#updateSceneGraph(() => {
          const model = this.#sceneGraphModel!;
          const node = model.nodes.find(candidate => candidate.id === id && (candidate.kind === 'create' || candidate.kind === 'command'));
          if (!node) throw new Error('Sélectionner un objet.');
          generalSceneGraphInputSource(model, id, input);
          const type = model.types.find(candidate => candidate.id === (node.resultType ?? node.type));
          const ports = type?.kind === 'command' ? [...type.definition.inputs, ...(type.resultInputs ?? [])] : type?.definition.inputs;
          const value = ports?.find(port => port.name === input)?.default;
          if (value === undefined) throw new Error('Cette entrée nécessite une valeur ou une connexion explicite.');
          return setGeneralSceneGraphValue(model, id, input, this.#sceneGraphLiteral(value));
        }),
      });
    }
    if (this.#restoredScenePositions) {
      this.#sceneGraphView.restorePositions(new Map(this.#restoredScenePositions.map(([id, x, y]) => [id, [x, y]])));
      this.#restoredScenePositions = undefined;
    }
    const graph = compactGeneralSceneGraphView(this.#sceneGraphModel!);
    const selected = this.#sceneGraphSelection;
    const groupedSelection = selected && !graph.nodes.some(node => node.id === selected)
      ? Object.entries(graph.instructionGroups).find(([, ids]) => ids.includes(selected))?.[0] : undefined;
    const layout = new Map<string, readonly [number, number]>();
    graph.nodes.forEach((node, index) => layout.set(node.id, [(index % 3) * 300, Math.floor(index / 3) * 220]));
    this.#sceneGraphView.set(graph.nodes, graph.links, layout);
    if (groupedSelection) this.#sceneGraphView.select(groupedSelection);
    const diagnostics = validateGeneralSceneGraph(this.#sceneGraphModel!);
    const detail = diagnostics.map(diagnostic => `Ligne ${diagnostic.line} : ${diagnostic.message}`).join(' ');
    this.#sceneGraphSummary.textContent = this.#sceneGraphModel!.editable
      ? `Graphe éditable : ${graph.nodes.length} nœuds, ${graph.links.length} liens ; ` +
        `${graph.effectOrder.length} instructions conservées.${detail ? ` ${detail}` : ''}`
      : `Graphe en lecture seule : ${detail || 'instructions non représentables.'}`;
    this.#refreshSceneGraphTab();
  }

  #sceneGraphLiteral(value: GraphValue): GeneralSceneValue {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return { kind: 'literal', value };
    }
    return { kind: 'array', items: value.map(component => ({ kind: 'literal', value: component })) };
  }

  #sceneGraphRenderInput(id: string, input: string): { id: string; name: string } {
    const render = compactGeneralSceneGraphView(this.#sceneGraphModel!).render;
    if (render?.id !== id) return { id, name: input };
    const source = render.inputs.get(input);
    if (!source) throw new Error(`Entrée de rendu inconnue : ${input}.`);
    return source;
  }

  #sceneGraphRenderLink(link: GraphLink): GraphLink {
    const render = compactGeneralSceneGraphView(this.#sceneGraphModel!).render;
    const from = render?.id === link.from ? render.outputs.get(link.output) : { id: link.from, name: link.output };
    const to = render?.id === link.to ? render.inputs.get(link.input) : { id: link.to, name: link.input };
    if (!from || !to) throw new Error('Entrée ou sortie de rendu inconnue.');
    return { from: from.id, output: from.name, to: to.id, input: to.name };
  }

  async #openSceneShader(id: string): Promise<void> {
    const graph = this.#sceneGraphModel;
    const library = this.#library;
    const target = graph && generalSceneShaderTarget(graph, id);
    if (!graph || !library || !target) return;
    try {
      const source = this.script;
      if (source !== this.#sceneGraphSource) throw new Error('Le script a changé : reconvertissez le graphe de scène.');
      const run = await this.#dryRun(library, source);
      if (this.script !== source || this.#sceneGraphModel !== graph) {
        throw new Error('Le script a changé pendant l’ouverture du graphe shader.');
      }
      if (!run.nodes.some(node => node.name === target)) {
        throw new Error(`Le nœud shader « ${target} » est introuvable dans le graphe du script.`);
      }
      this.#showGraph(run.nodes);
      this.#sceneGraphView?.exitFullscreen();
      this.#selectTab('graph');
      this.#graphView?.select(target, true);
    } catch (error) {
      this.#reportSceneGraphError(error);
    }
  }

  #sceneGraphJson(value: unknown): GeneralSceneValue {
    if (value === null || typeof value === 'string' || typeof value === 'boolean'
        || (typeof value === 'number' && Number.isFinite(value))) return { kind: 'literal', value };
    if (Array.isArray(value)) return { kind: 'array', items: value.map(item => this.#sceneGraphJson(item)) };
    if (typeof value === 'object') {
      return { kind: 'record', entries: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.#sceneGraphJson(item)])) };
    }
    throw new Error('Valeur JSON non prise en charge.');
  }

  #sceneGraphCommandValue(field: GeneralSceneCommandField, answer: string): GeneralSceneValue {
    const graph = this.#sceneGraphModel!;
    const node = graph.nodes.find(candidate => candidate.id === answer);
    if (field.acceptsReference && node) {
      const output = field.name === 'node' || ['command:load', 'command:material'].includes(node.type) ? undefined
        : ['object', 'light', 'path'].includes(field.name) ? 'path'
          : generalSceneGraphView(graph).nodes.find(candidate => candidate.id === answer)
            ?.outputs.find(candidate => candidate.type === field.type)?.name ?? 'out';
      return { kind: 'reference', node: answer, ...(output ? { output } : {}) };
    }
    if (!field.acceptsLiteral) throw new Error(`${field.name} doit référencer un nœud existant.`);
    if (field.type === 'boolean') {
      if (answer !== 'true' && answer !== 'false') throw new Error(`${field.name} attend true ou false.`);
      return { kind: 'literal', value: answer === 'true' };
    }
    if (field.type === 'float' || field.type === 'integer') {
      const value = Number(answer);
      if (!Number.isFinite(value) || (field.type === 'integer' && !Number.isInteger(value))) {
        throw new Error(`${field.name} attend un nombre valide.`);
      }
      return { kind: 'literal', value };
    }
    if (field.type === 'object' || field.type === 'array' || field.type.startsWith('vector') || field.type.startsWith('color')) {
      let value: unknown;
      try { value = JSON.parse(answer); }
      catch { throw new Error(`${field.name} attend une valeur JSON valide.`); }
      return this.#sceneGraphJson(value);
    }
    return { kind: 'literal', value: answer };
  }

  #moveSceneGraphSelection(direction: -1 | 1): void {
    this.#updateSceneGraph(() => {
      const graph = this.#sceneGraphModel!;
      const index = graph.nodes.findIndex(node => node.id === this.#sceneGraphSelection);
      if (index < 0) throw new Error('Sélectionner une instruction à déplacer.');
      const render = compactGeneralSceneGraphView(graph).render;
      if (render?.id === graph.nodes[index]!.id && render.instructions.length > 1) {
        throw new Error('Le nœud Render regroupe plusieurs instructions : modifier leur ordre dans le code.');
      }
      if (isGeneralSceneShaderNode(graph, graph.nodes[index]!.id)) {
        throw new Error('Les instructions shader se modifient dans le graphe shader ou dans le code.');
      }
      const target = index + direction;
      if (target < 0 || target >= graph.nodes.length) throw new Error('Cette instruction est déjà en limite de séquence.');
      const before = direction < 0 ? graph.nodes[target]!.id : graph.nodes[target + 1]?.id;
      return moveGeneralSceneInstruction(graph, graph.nodes[index]!.id, before);
    });
  }

  #updateSceneGraph(update: () => GeneralSceneGraph): boolean {
    try {
      if (this.#state() !== 'idle') throw new Error('Modification impossible pendant une exécution.');
      if (!this.#sceneGraphModel || this.#sceneGraphSource !== this.script) {
        throw new Error('Le script a changé depuis sa conversion. Convertissez-le à nouveau avant de modifier le graphe.');
      }
      const next = update();
      const source = compileGeneralSceneGraph(next);
      this.#sceneGraphModel = next;
      this.#sceneGraphSource = source;
      this.script = source;
      this.#sceneGraphError.hidden = true;
      this.#showSceneGraph();
      return true;
    } catch (error) {
      this.#reportSceneGraphError(error);
      this.#showSceneGraph();
      return false;
    }
  }

  #reportSceneGraphError(error: unknown): void {
    const message = this.#describe(error);
    this.#sceneGraphError.textContent = message;
    this.#sceneGraphError.hidden = false;
    this.#setStatus(message, true);
    this.#log('error', message);
  }

  #sceneGraphToScript(): void {
    try {
      if (this.#state() !== 'idle') throw new Error('Conversion impossible pendant une exécution.');
      if (!this.#sceneGraphModel || this.script !== this.#sceneGraphSource) {
        throw new Error('Le script a changé depuis sa conversion. Convertissez-le à nouveau avant de générer.');
      }
      this.script = compileGeneralSceneGraph(this.#sceneGraphModel);
      this.#sceneGraphSource = this.script;
      this.#sceneGraphError.hidden = true;
      this.#notice = 'Script généré depuis le graphe ; il n’a pas été exécuté.';
      this.#setStatus(this.#notice);
      this.#log('info', 'Graphe de scène converti en script. Relire le code puis cliquer sur Exécuter.');
    } catch (error) {
      this.#reportSceneGraphError(error);
    }
  }

  #scriptToSceneGraph(): void {
    try {
      if (this.#state() !== 'idle') throw new Error('Conversion impossible pendant une exécution.');
      if (!this.#library) throw new Error('La bibliothèque MaterialX n’est pas encore chargée.');
      if (this.#sceneGraphSource !== this.script) {
        this.#sceneGraphModel = undefined;
        this.#sceneGraphSource = undefined;
        this.#sceneGraphView?.resetPositions();
      }
      this.#ensureSceneGraph();
      this.#sceneGraphError.hidden = true;
      this.#showSceneGraph();
      this.#setStatus('Script converti en graphe de scène sans exécution.');
      this.#log('info', 'Script converti en graphe de scène sans exécution.');
    } catch (error) {
      this.#reportSceneGraphError(error);
    }
  }

  #log(level: 'log' | 'info' | 'error', message: string, line?: number): void {
    const item = document.createElement('li');
    item.className = level;
    const time = new Date();
    const stamp = `${time.toLocaleTimeString('fr-FR', { hour12: false })}.${String(time.getMilliseconds()).padStart(3, '0')}`;
    item.append(Object.assign(document.createElement('time'), { textContent: stamp }));
    const text = document.createElement('span');
    text.textContent = message;
    item.append(text);
    if (line !== undefined) item.append(this.#lineLink(line));
    this.#console.append(item);
    while (this.#console.childElementCount > 500) this.#console.firstElementChild!.remove();
    item.scrollIntoView({ block: 'nearest' });
  }

  #lineLink(line: number): HTMLButtonElement {
    const link = Object.assign(document.createElement('button'), { type: 'button', textContent: `ligne ${line}` });
    link.addEventListener('click', () => this.#goToLine(line));
    return link;
  }

  #goToLine(line: number): void {
    const doc = this.#view.state.doc;
    if (line < 1 || line > doc.lines) return;
    const target = doc.line(line);
    this.#setMobileView('code');
    this.#view.dispatch({ selection: { anchor: target.from }, scrollIntoView: true });
    if (this.#options.workbench) requestAnimationFrame(() => this.#view.focus());
    else this.#view.focus();
  }

  #showVariables(variables: readonly ScriptVariable[], line: number): void {
    if (!variables.length) {
      this.#variables.innerHTML = `<p class="mx-empty">Aucune variable à la ligne ${line}.</p>`;
      return;
    }
    const table = document.createElement('table');
    table.className = 'mx-variables';
    table.innerHTML = `<caption class="mx-empty">Avant la ligne ${line}</caption>`;
    for (const variable of variables) {
      const row = table.insertRow();
      row.insertCell().textContent = variable.name;
      row.insertCell().textContent = variable.value;
    }
    this.#variables.replaceChildren(table);
  }

  #showGraph(nodes: readonly ScriptNode[]): void {
    this.#graphNodes = nodes;
    const library = this.#library;
    const variables = library ? scriptVariables(this.script, library) : new Map();
    const layout = layoutScriptGraph(nodes);
    const positions = new Map(layout.boxes.map(box => [box.node.name, [box.x, box.y] as const]));
    const widgetOf = (port: ScriptPortDef): GraphWidget | undefined => {
      if (port.type === 'float' || port.type === 'integer') {
        return { kind: 'number', integer: port.type === 'integer', ...(port.min !== undefined ? { min: port.min } : {}), ...(port.max !== undefined ? { max: port.max } : {}) };
      }
      if (port.type === 'boolean') return { kind: 'toggle' };
      if (port.enum?.length) return { kind: 'combo', values: port.enum };
      return acceptsValue(port.type) ? { kind: 'text' } : undefined;
    };
    const graphNodes: GraphNode[] = nodes.map((node) => {
      const assigned = new Set(node.inputs.keys());
      const inputs: GraphInput[] = [];
      for (const port of node.def.inputs) {
        const input = node.inputs.get(port.name);
        // Unassigned shader-type inputs stay visible so they can be connected.
        if (!input && acceptsValue(port.type)) continue;
        const widget = input && 'value' in input ? widgetOf(port) : undefined;
        inputs.push({ name: port.name, type: port.type, ...(input && 'value' in input ? { value: input.value } : {}), ...(widget ? { widget } : {}) });
      }
      return {
        id: node.name,
        title: `${node.name} : ${node.def.category}`,
        inputs,
        outputs: node.def.outputs.map(port => ({ name: port.name, type: port.type })),
        optionalInputs: node.def.inputs.filter(port => !assigned.has(port.name) && acceptsValue(port.type) && port.default !== undefined)
          .map(port => ({ name: port.name, type: port.type })),
        editable: variables.has(node.name),
      };
    });
    const links: GraphLink[] = nodes.flatMap(node => [...node.inputs].flatMap(([name, input]) =>
      'node' in input ? [{ from: input.node.name, output: input.output, to: node.name, input: name }] : []));
    if (!this.#graphView) {
      this.#graphView = new NodeGraphView(this.#graph, {
        ...(this.#options.onShowResult ? { onShowResult: this.#options.onShowResult } : {}),
        onActivate: id => this.#goToNode(id),
        onHelp: id => {
          const node = this.#graphNodes.find(candidate => candidate.name === id);
          if (node) requestNodeReference(node.def.category, node.def.name);
        },
        onValue: (id, input, value) => this.#editInput(id, input, scriptLiteral(value as ScriptValue)),
        onLink: (link) => {
          if (!this.#isVariable(link.from)) {
            this.#setStatus(`${link.from} n’a pas de variable dans le script : le connecter dans le code.`, true);
            this.#showGraph(this.#graphNodes);
            return;
          }
          this.#editInput(link.to, link.input, `${link.from}.${link.output}`);
        },
        onUnlink: (id, input) => this.#editInput(id, input, undefined),
        onAddInput: (id, input) => {
          const port = this.#graphNodes.find(node => node.name === id)?.def.inputs.find(candidate => candidate.name === input);
          if (port?.default !== undefined) this.#editInput(id, input, scriptLiteral(port.default));
        },
        upstreamChoices: (id, input) => this.#upstreamChoices(id, input),
        onPickUpstream: (id, input, value) => this.#pickUpstream(id, input, value),
        downstreamChoices: (id, output) => this.#downstreamChoices(id, output),
        onPickDownstream: (id, output, value) => this.#pickDownstream(id, output, value),
      });
    }
    this.#graphView.set(graphNodes, links, positions);
    this.#graphSummary.textContent = `Graphe : ${nodes.length} nœud${nodes.length > 1 ? 's' : ''}, ${links.length} lien${links.length > 1 ? 's' : ''}.`;
  }

  #isVariable(name: string): boolean {
    return !!this.#library && scriptVariables(this.script, this.#library).has(name);
  }

  /** Script variables and library NodeDefs whose output has the type of `id.input`. */
  #upstreamChoices(id: string, input: string): PickerGroup[] {
    const library = this.#library;
    const type = this.#graphNodes.find(node => node.name === id)?.def.inputs.find(port => port.name === input)?.type;
    if (!library || !type) return [];
    const variables = scriptVariables(this.script, library);
    const existing = this.#graphNodes.filter(node => node.name !== id && variables.has(node.name)).flatMap(node =>
      node.def.outputs.filter(port => port.type === type).map(port => ({
        label: `${node.name}.${port.name}`, detail: node.def.name, value: JSON.stringify({ existing: node.name, output: port.name }),
      })));
    const created = library.classNames.flatMap(className => library.variants(library.categoryOf(className)!).flatMap(def =>
      def.outputs.filter(port => port.type === type).map(port => ({
        label: `${className}${port.name !== 'out' ? `.${port.name}` : ''}`, detail: def.name,
        value: JSON.stringify({ def: def.name, category: def.category, className, output: port.name }),
      }))));
    return [{ label: 'Nœuds du script', items: existing }, { label: `Nouveau nœud (sortie ${type})`, items: created }];
  }

  /** Library NodeDefs with an input of the type of `id.output`. */
  #downstreamChoices(id: string, output: string): PickerGroup[] {
    const library = this.#library;
    const type = this.#graphNodes.find(node => node.name === id)?.def.outputs.find(port => port.name === output)?.type;
    if (!library || !type) return [];
    const items = library.classNames.flatMap(className => library.variants(library.categoryOf(className)!).flatMap(def =>
      def.inputs.filter(port => port.type === type).map(port => ({
        label: `${className}.${port.name}`, detail: def.name,
        value: JSON.stringify({ def: def.name, category: def.category, className, input: port.name }),
      }))));
    return [{ label: `Nouveau nœud (entrée ${type})`, items }];
  }

  #pickDownstream(id: string, output: string, value: string): void {
    const choice = JSON.parse(value) as { def: string; category: string; className: string; input: string };
    if (this.#state() !== 'idle' || !this.#isVariable(id)) {
      this.#setStatus(`${id} : ajout impossible ${this.#state() !== 'idle' ? 'pendant une exécution' : 'sans variable dans le script'}.`, true);
      return;
    }
    const line = this.#graphNodes.find(node => node.name === id)?.line;
    const { code, variable } = addScriptDownstream(this.script, id, output,
      { name: choice.def, category: choice.category, className: choice.className }, choice.input, line);
    this.#replaceScript(code);
    this.#log('info', `Graphe : ${variable} = new ${choice.className}() ajouté en aval de ${id}.${output}.`);
  }

  /** Replaces the script by `code` changing only the differing span (undo with Ctrl+Z). */
  #replaceScript(code: string): void {
    const before = this.script;
    let start = 0;
    while (start < before.length && start < code.length && before[start] === code[start]) start++;
    let end = 0;
    while (end < before.length - start && end < code.length - start && before[before.length - 1 - end] === code[code.length - 1 - end]) end++;
    this.#view.dispatch({ changes: { from: start, to: before.length - end, insert: code.slice(start, code.length - end) } });
  }

  #pickUpstream(id: string, input: string, value: string): void {
    const choice = JSON.parse(value) as { existing: string; output: string } | { def: string; category: string; className: string; output: string };
    if ('existing' in choice) {
      this.#editInput(id, input, `${choice.existing}.${choice.output}`);
      return;
    }
    if (this.#state() !== 'idle' || !this.#isVariable(id)) {
      this.#setStatus(`${id} : ajout impossible ${this.#state() !== 'idle' ? 'pendant une exécution' : 'sans variable dans le script'}.`, true);
      return;
    }
    const before = this.script;
    const line = this.#graphNodes.find(node => node.name === id)?.line;
    const { code, variable } = addScriptUpstream(before, id, input, { name: choice.def, category: choice.category, className: choice.className }, choice.output, line);
    let start = 0;
    while (start < before.length && start < code.length && before[start] === code[start]) start++;
    let end = 0;
    while (end < before.length - start && end < code.length - start && before[before.length - 1 - end] === code[code.length - 1 - end]) end++;
    this.#view.dispatch({ changes: { from: start, to: before.length - end, insert: code.slice(start, code.length - end) } });
    this.#log('info', `Graphe : ${variable} = new ${choice.className}() ajouté en amont de ${id}.${input}.`);
  }

  #goToNode(id: string): void {
    const line = this.#graphNodes.find(node => node.name === id)?.line;
    if (line) this.#goToLine(line);
  }

  /** Applies a graph edit to the script text; only the changed lines are replaced (undo with Ctrl+Z). */
  #editInput(id: string, input: string, expression: string | undefined): void {
    if (this.#state() !== 'idle') {
      this.#setStatus('Modification du graphe impossible pendant une exécution.', true);
      this.#showGraph(this.#graphNodes);
      return;
    }
    if (!this.#isVariable(id)) {
      this.#setStatus(`${id} n’a pas de variable dans le script : le modifier dans le code.`, true);
      this.#showGraph(this.#graphNodes);
      return;
    }
    const before = this.script;
    const line = this.#graphNodes.find(node => node.name === id)?.line;
    const after = setScriptInput(before, id, input, expression, line);
    if (after === before) return;
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = 0;
    while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
    this.#view.dispatch({ changes: { from: start, to: before.length - end, insert: after.slice(start, after.length - end) } });
    this.#log('info', expression === undefined ? `Graphe : ${id}.${input} supprimé.` : `Graphe : ${id}.${input} = ${expression}`);
  }

  // --- Status and events ----------------------------------------------------------------

  /** Run an editor action; it may return a status message replacing `success`. */
  async #guard(success: string, action: () => Promise<string | void | undefined>): Promise<void> {
    // Results of validations started before this action are obsolete.
    this.#validation++;
    try {
      const message = (await action()) ?? success;
      this.#setStatus(message);
      if (message) this.#log('info', message);
    } catch (error) {
      this.#setStatus(this.#describe(error), true);
      const line = error instanceof ScriptError ? error.line : undefined;
      this.#log('error', error instanceof Error ? error.message : String(error), line);
      this.#selectTab('console');
      this.#setMobileView('console');
    }
  }

  #describe(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return error instanceof ScriptError && error.line !== undefined ? `Ligne ${error.line} : ${message}` : message;
  }

  #setStatus(text: string, error = false): void {
    this.#status.textContent = text;
    this.#status.classList.toggle('error', error);
    for (const root of this.#roots.slice(1)) {
      const status = root.querySelector<HTMLElement>('[data-shared-status]')!;
      status.textContent = text;
      status.classList.toggle('error', error);
    }
  }

  #bind(): void {
    const onClick = (event: MouseEvent): void => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button');
      const mobileView = button?.dataset['mobileView'] as MobileView | undefined;
      if (mobileView) { this.#setMobileView(mobileView); return; }
      const tab = button?.dataset['tab'] as Tab | undefined;
      if (tab) { this.#selectTab(tab); return; }
      const action = button?.dataset['action'];
      if (action === 'apply' || action === 'apply-material') void this.apply();
      else if (action === 'debug') void this.debug();
      else if (action === 'debug-info') this.showResults();
      else if (action === 'pause') this.togglePause();
      else if (action === 'step') this.step();
      else if (action === 'stop') this.stop();
      else if (action === 'to-xml') void this.scriptToXml();
      else if (action === 'from-xml') void this.xmlToScript();
      else if (action === 'edit-xml') this.#selectTab('xml');
      else if (action === 'import-xml') this.resultsPanel.querySelector<HTMLInputElement>('[data-testid="script-import-xml-file"]')!.click();
      else if (action === 'export-xml') void this.#guard('Texte XML exporté.', async () => {
        downloadBlob(new Blob([this.#xml.value], { type: 'application/xml' }), 'material.mtlx', this.resultsPanel);
      });
      else if (action === 'copy-xml') void this.#guard('Texte XML copié.', async () => {
        await navigator.clipboard.writeText(this.#xml.value);
      });
      else if (action === 'paste-xml') void this.#guard('Texte XML collé.', async () => {
        this.#xml.value = await navigator.clipboard.readText();
      });
      else if (action === 'from-material') void this.materialToScript();
      else if (action === 'export') void this.export();
      else if (action === 'save') void this.saveScript();
      else if (action === 'import') this.#importFile.click();
      else if (action === 'export-js') this.#exportScript();
      else if (action === 'delete') void this.#deleteStored();
      else if (action === 'close-results') this.resultsPanel.close();
      else if (action === 'show-scene-graph') this.#selectTab('scene-graph');
      else if (action === 'show-scene-material') this.#openSelectedSceneMaterial();
      else if (action === 'script-to-scene-graph') {
        this.#leaveLoadedSceneGraph();
        this.#scriptToSceneGraph();
      }
      else if (action === 'scene-graph-to-script') this.#sceneGraphToScript();
      else if (action === 'scene-graph-add') {
        const type = this.#sceneGraphTypes.value;
        if (!type) this.#reportSceneGraphError(new Error('Choisir un type de nœud.'));
        else if (type.startsWith('command:')) {
          const name = type.slice('command:'.length);
          if (!isGeneralSceneCommandName(name)) {
            this.#reportSceneGraphError(new Error(`Commande inconnue : ${name}.`));
            return;
          }
          const inputs: Record<string, GeneralSceneValue> = {};
          try {
            for (const field of generalSceneCommandTemplate(name).requiredFields) {
              const answer = prompt(`${name} : ${field.name} (${field.type})${field.acceptsReference ? ' — nom de nœud possible' : ''}`);
              if (answer === null) return;
              if (!answer.trim()) throw new Error(`${field.name} est requis.`);
              inputs[field.name] = this.#sceneGraphCommandValue(field, answer.trim());
            }
          } catch (error) {
            this.#reportSceneGraphError(error);
            return;
          }
          const id = this.#sceneGraphName.disabled ? '' : this.#sceneGraphName.value.trim();
          if (this.#updateSceneGraph(() => {
            const graph = this.#sceneGraphModel!;
            const before = name === 'scene' ? graph.nodes[0]?.id
              : ['render', 'save', 'video', 'capture', 'converge', 'log', 'check'].includes(name) ? undefined
                : graph.nodes.find(node => node.kind === 'command' && /^command:(render|capture|save|video|export)/i.test(node.type))?.id;
            return addGeneralSceneCommand(graph, name, inputs, { ...(id ? { id } : {}), ...(before ? { before } : {}) });
          })) {
            this.#sceneGraphName.value = '';
          }
        } else if (this.#updateSceneGraph(() => {
          const graph = this.#sceneGraphModel!;
          const before = graph.nodes.find(node =>
            node.kind === 'command' && /^command:(render|capture|save|video|export)/i.test(node.type))?.id;
          let index = 1;
          while (graph.nodes.some(node => node.id === `node${index}`)) index++;
          return addGeneralSceneNode(graph, { type, id: this.#sceneGraphName.value.trim() || `node${index}`, ...(before ? { before } : {}) });
        })) this.#sceneGraphName.value = '';
      }
      else if (action === 'scene-graph-earlier') this.#moveSceneGraphSelection(-1);
      else if (action === 'scene-graph-later') this.#moveSceneGraphSelection(1);
      else if (action === 'scene-object-add') void this.#addSceneObject(this.sceneGraphPanel.querySelector<HTMLSelectElement>('[data-testid="scene-object-type"]')!.value);
      else if (action === 'scene-light-add') void this.#addSceneObject(this.sceneGraphPanel.querySelector<HTMLSelectElement>('[data-testid="scene-light-type"]')!.value);
      else if (action === 'scene-obj-import') this.sceneGraphPanel.querySelector<HTMLInputElement>('[data-testid="scene-obj-file"]')!.click();
      else if (action === 'scene-light-import') this.sceneGraphPanel.querySelector<HTMLInputElement>('[data-testid="scene-light-file"]')!.click();
      else if (action === 'scene-node-delete') {
        if (this.#loadedSceneGraphView) this.#loadedSceneGraphView.removeSelected();
        else if (this.#sceneGraphSelection) this.#removeSceneObject(this.#sceneGraphSelection);
      }
      else if (action === 'scene-graph-reset') {
        if (this.#state() !== 'idle') this.#reportSceneGraphError(new Error('Modification impossible pendant une exécution.'));
        else if (this.script.trim() && !confirm('Remplacer le script courant par une scène vide ?')) return;
        else if (!this.#library) this.#reportSceneGraphError(new Error('La bibliothèque MaterialX n’est pas encore chargée.'));
        else {
          this.script = '';
          this.#sceneGraphModel = importGeneralSceneGraph('', this.#library);
          this.#sceneGraphSource = '';
          this.#sceneGraphSelection = undefined;
          this.#sceneGraphError.hidden = true;
          this.#sceneGraphView?.resetPositions();
          this.#showSceneGraph();
        }
      }
      else if (action === 'remote') void this.renderRemote();
      else if (action === 'remote-settings') this.#options.onRemoteSettings?.();
      else if (action === 'clear-console') this.#console.replaceChildren();
      else if (action === 'mobile-more') {
        const open = this.element.dataset['mobileTools'] !== 'open';
        this.element.dataset['mobileTools'] = open ? 'open' : 'closed';
        button?.setAttribute('aria-expanded', String(open));
        if (button) button.textContent = open ? '- Tools' : '+ Tools';
      }
      else if (action === 'close') this.element.dispatchEvent(new CustomEvent('script-editor-close', { bubbles: true }));
    };
    const eventRoots = this.#options.workbench ? this.#roots
      : [this.element, this.resultsPanel, ...(this.#options.remoteSettingsContainer ? [this.#options.remoteSettingsContainer] : []),
        ...(this.#options.executionControls ? [this.#options.executionControls] : [])];
    for (const root of eventRoots) root.addEventListener('click', onClick);
    // Keep viewer shortcuts from reacting to typing in the editor.
    for (const root of eventRoots) {
      root.addEventListener('keydown', event => event.stopPropagation());
    }
    this.sceneGraphPanel.querySelector<HTMLInputElement>('[data-testid="scene-obj-file"]')!.addEventListener('change', event => {
      const input = event.currentTarget as HTMLInputElement;
      const file = input.files?.[0];
      input.value = '';
      if (file) void this.#addSceneObject('ImportedMesh', undefined, file);
    });
    this.sceneGraphPanel.querySelector<HTMLInputElement>('[data-testid="scene-light-file"]')!.addEventListener('change', async event => {
      const input = event.currentTarget as HTMLInputElement;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      try {
        const preferred = this.sceneGraphPanel.querySelector<HTMLSelectElement>('[data-testid="scene-light-type"]')!.value;
        const light = importMaterialXLight(await file.text(), preferred, new URL('./materialx/', document.baseURI).href);
        await this.#addSceneObject(light.type, light);
      } catch (error) { this.#reportSceneGraphError(error); }
    });
    this.#library_.addEventListener('change', () => { if (this.#library_.value) void this.#openStored(this.#library_.value); });
    this.#importFile.addEventListener('change', () => {
      const file = this.#importFile.files?.[0];
      this.#importFile.value = '';
      if (file) void this.#importScript(file);
    });
    const xmlInput = this.resultsPanel.querySelector<HTMLInputElement>('[data-testid="script-import-xml-file"]')!;
    xmlInput.addEventListener('change', () => {
      const file = xmlInput.files?.[0];
      xmlInput.value = '';
      if (file) void this.#guard('Texte XML importé. Utiliser XML → pour le convertir en script.', async () => {
        this.#xml.value = await file.text();
        this.#selectTab('xml');
      });
    });
  }

  #setMobileView(view: MobileView): void {
    if (view !== 'code') {
      this.#selectTab(view);
      if (view === 'graph') this.#options.workbench?.show('script-graph');
      return;
    }
    if (this.resultsPanel.open) this.resultsPanel.close();
    this.#options.workbench?.show('script');
    this.element.dataset['mobileView'] = view;
    for (const button of this.element.querySelectorAll<HTMLButtonElement>('[data-mobile-view]')) {
      button.setAttribute('aria-pressed', String(button.dataset['mobileView'] === view));
    }
  }

  // --- Value helpers ----------------------------------------------------------------------

  /** Show a value editor for the `node.input = value` line under the caret. */
  #updateHelper(): void {
    const library = this.#library;
    const state = this.#view.state;
    const text = state.doc.toString();
    const line = state.doc.lineAt(state.selection.main.head);
    const lineIndex = line.number - 1;
    const match = ASSIGNMENT.exec(line.text);
    const def = library && match ? scriptVariables(text, library).get(match[2]!) : undefined;
    const port = def && isColorspaceAttribute(def, match![3]!)
      ? { name: 'colorspace', type: 'string', default: '', enum: MATERIALX_COLORSPACES }
      : def?.inputs.find(input => input.name === match![3]);
    if (!port || !acceptsValue(port.type)) {
      this.#helper.hidden = true;
      this.#helperLine = -1;
      return;
    }
    const literal = parseLiteral(match![5]!);
    if (lineIndex === this.#helperLine && this.#helper.contains(document.activeElement)) return;
    this.#helperLine = lineIndex;
    const value = literal ?? port.default;
    this.#helper.replaceChildren();
    const label = document.createElement('code');
    label.textContent = `${match![2]}.${port.name} : ${port.type}`;
    this.#helper.append(label);
    if (literal === undefined && match![5]!.trim()) {
      const info = document.createElement('span');
      info.textContent = `expression : ${match![5]!.trim()}`;
      this.#helper.append(info);
      this.#helper.hidden = false;
      return;
    }
    const write = (next: ScriptValue): void => this.#writeValue(lineIndex, next);
    const input = (type: string, attributes: Record<string, string>, testId: string): HTMLInputElement => {
      const element = Object.assign(document.createElement('input'), { type });
      for (const [key, attribute] of Object.entries(attributes)) element.setAttribute(key, attribute);
      element.dataset['testid'] = testId;
      this.#helper.append(element);
      return element;
    };
    const vector = Array.isArray(value) ? value as readonly number[] : undefined;
    if ((port.type === 'color3' || port.type === 'color4') && vector) {
      const picker = input('color', { value: toHex(vector), title: 'Choisir la couleur' }, 'helper-color');
      picker.addEventListener('input', () => write([...fromHex(picker.value), ...vector.slice(3)]));
    } else if (port.type === 'boolean') {
      const box = input('checkbox', {}, 'helper-boolean');
      box.checked = value === true;
      box.addEventListener('change', () => write(box.checked));
    } else if (port.type === 'float' || port.type === 'integer') {
      const current = typeof value === 'number' ? value : 0;
      const min = port.min ?? (port.type === 'integer' ? 0 : Math.min(0, current));
      const max = port.max ?? Math.max(port.type === 'integer' ? 10 : 1, current);
      const step = port.type === 'integer' ? '1' : String((max - min) / 1000);
      const range = input('range', { min: String(min), max: String(max), step, value: String(current) }, 'helper-range');
      const number = input('number', { step: port.type === 'integer' ? '1' : 'any', value: String(current) }, 'helper-number');
      const update = (source: HTMLInputElement): void => {
        const next = port.type === 'integer' ? Math.round(Number(source.value)) : Number(source.value);
        if (!Number.isFinite(next)) return;
        range.value = number.value = String(next);
        write(next);
      };
      range.addEventListener('input', () => update(range));
      number.addEventListener('input', () => update(number));
    } else if (port.enum && typeof value === 'string') {
      const select = document.createElement('select');
      select.dataset['testid'] = 'helper-enum';
      for (const option of port.enum) select.append(new Option(option, option, false, option === value));
      select.addEventListener('change', () => write(select.value));
      this.#helper.append(select);
    } else if (vector) {
      const fields = vector.map((component, i) => input('number', { step: 'any', value: String(component), 'aria-label': `composante ${i}` }, 'helper-vector'));
      for (const field of fields) field.addEventListener('input', () => write(fields.map(f => Number(f.value) || 0)));
    } else {
      const field = input('text', { value: String(value ?? '') }, 'helper-text');
      field.addEventListener('change', () => write(field.value));
    }
    this.#helper.hidden = false;
  }

  #writeValue(lineIndex: number, value: ScriptValue): void {
    const doc = this.#view.state.doc;
    if (lineIndex + 1 > doc.lines) return;
    const line = doc.line(lineIndex + 1);
    const match = ASSIGNMENT.exec(line.text);
    if (!match) return;
    const text = `${match[1] ?? ''}${match[2]}.${match[3]}${match[4]}${formatValue(value)}${match[6] || ';'}`;
    this.#view.dispatch({ changes: { from: line.from, to: line.to, insert: text }, selection: { anchor: line.from + text.length } });
  }
}
