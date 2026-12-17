import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerStatus } from '../src/render/viewer.ts';
import type { ViewerUiState, ViewerUiActions } from '../src/viewer-ui.ts';
import type { ShaderCompilationError } from '../src/gpu/shader-diagnostics.ts';

const state = vi.hoisted(() => ({
  onStatus: undefined as ((status: ViewerStatus) => void) | undefined,
  onShaderErrors: undefined as ((errors: readonly ShaderCompilationError[]) => void) | undefined,
  gpuError: undefined as ((event: Event) => void) | undefined,
  load: vi.fn(),
  ui: undefined as ViewerUiState | undefined,
  actions: undefined as ViewerUiActions | undefined,
  environment: vi.fn(),
  adaptive: vi.fn(),
  limits: vi.fn(),
  restart: vi.fn(),
}));
vi.mock('../src/render/viewer.ts', () => ({
  InteractiveViewer: class {
    constructor(options: { onStatus: (status: ViewerStatus) => void; onShaderErrors: (errors: readonly ShaderCompilationError[]) => void }) {
      state.onStatus = options.onStatus;
      state.onShaderErrors = options.onShaderErrors;
      const members: Record<string, unknown> = {
        objects: [], lights: [], variantSets: [], timeline: undefined, sceneCameras: [], sceneLights: [], objectStates: [],
        selectedCameraPath: undefined, sceneOrbit: undefined, time: 0, canEditSceneStructure: false, hasTimeDependentMaterial: false,
        backend: 'raster', rasterQuality: 'interactive', pathTracingDepth: 8, pathTracingTemporalHistory: 0,
        pathTracingView: 'beauty', pathTracingPaused: false, pathTracingAdaptive: false,
        pathTracingLimits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.05 },
        gpuMemory: { buffers: 0, textures: 0, total: 0, textureLimit: 0 },
        load: state.load, setBackend: vi.fn(), setEnvironmentEnabled: state.environment, setPathTracingAdaptive: state.adaptive,
        setPathTracingLimits: state.limits, restartPathTracing: state.restart, snapshotState: vi.fn(() => ({ scene: undefined })),
      };
      // Any other member is a spy, so the viewer API can grow without breaking this harness.
      return new Proxy(members, {
        get(target, key) {
          if (typeof key === 'symbol' || key in target || key === 'then') return target[key as string];
          const method = vi.fn();
          target[key] = method;
          return method;
        },
      });
    }
  },
}));
vi.mock('../src/ui/render-settings.ts', async (original) => ({
  ...await original<typeof import('../src/ui/render-settings.ts')>(),
  // lil-gui needs a real DOM; the panel receives the UI state and actions the tests drive.
  RenderSettingsPanel: class {
    update = vi.fn();
    constructor(_element: unknown, ui: ViewerUiState, actions: ViewerUiActions) {
      state.ui = ui;
      state.actions = actions;
    }
  },
}));
vi.mock('../src/ui/workbench.ts', () => ({
  Workbench: class {
    show = vi.fn();
    hide = vi.fn();
    toggle = vi.fn();
    isVisible = vi.fn(() => false);
    onVisibilityChange = vi.fn();
    onNavigationChange = vi.fn();
    canGoBack = vi.fn(() => false);
    goBack = vi.fn();
    showCompact = vi.fn();
    setCompactMode = vi.fn();
    applyPreset = vi.fn();
    resetLayout = vi.fn();
    init = vi.fn();
    dispose = vi.fn();
    register = vi.fn();
  },
}));
vi.mock('../src/materialx/node-reference-panel.ts', () => ({
  NodeReferencePanel: class {
    element = {};
    setPreviewRenderer = vi.fn();
    setVisible = vi.fn();
    open = vi.fn();
  },
}));
vi.mock('../src/materialx/script-editor.ts', () => ({
  attachScriptEditor: vi.fn(() => ({
    toggle: vi.fn(),
    refreshSelection: vi.fn(),
    editor: Promise.resolve({ script: '', focus: vi.fn() }),
  })),
}));
vi.mock('../src/materialx/script-api.ts', async (original) => {
  const actual = await original<typeof import('../src/materialx/script-api.ts')>();
  return {
    ...actual,
    loadScriptLibrary: vi.fn(async () => new actual.ScriptLibrary([])),
  };
});

/** Page elements the tests inspect, by id; `#id` selectors resolve to them too. */
let namedElements: Record<string, unknown> = {};
const byId = (id: string): any => namedElements[id] ?? element();
const select = (selector: string): any => selector.startsWith('#') ? byId(selector.slice(1)) : element();

/** Stand-in DOM element: the listed state, and a spy returning another stand-in for any other method. */
function element(): any {
  const children: unknown[] = [];
  const base = {
    hidden: false, textContent: '', value: '', checked: false, disabled: false, className: '', innerHTML: '', title: '',
    style: { setProperty: vi.fn(), removeProperty: vi.fn() }, dataset: {}, children,
    setAttribute: vi.fn(), removeAttribute: vi.fn(), getAttribute: vi.fn(() => null), toggleAttribute: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    append: vi.fn((...nodes: unknown[]) => { children.push(...nodes); }),
    appendChild: vi.fn((node: unknown) => { children.push(node); return node; }),
    replaceChildren: vi.fn((...nodes: unknown[]) => { children.splice(0, children.length, ...nodes); }),
    querySelector: vi.fn(select), querySelectorAll: vi.fn(() => []), closest: vi.fn(() => null),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }),
    classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn(), contains: vi.fn(() => false) },
  };
  // innerHTML is not parsed: markup children read through these are detached stand-ins. Not
  // enumerable, so spreading or comparing an element does not walk an endless chain of them.
  Object.defineProperties(base, {
    firstElementChild: { get: () => children[0] ?? element() },
    lastElementChild: { get: () => children.at(-1) ?? element() },
  });
  return new Proxy(base, {
    get(target, key, receiver) {
      if (typeof key === 'symbol' || key in target || key === 'then' || key === 'toJSON') return Reflect.get(target, key, receiver);
      const method = vi.fn(() => element());
      (target as Record<string, unknown>)[key] = method;
      return method;
    },
  });
}

describe('viewer loading indicator', () => {
  const indicator = element();
  const status = element();
  const spp = element();
  const shaderMessages = element();
  const shaderDiagnostics = element();
  const importMessages = element();
  const importDiagnostics = element();
  const canvas = Object.assign(element(), { getContext: () => ({ configure: vi.fn() }) });
  let finishLoad: () => void;

  beforeEach(() => {
    vi.resetModules();
    state.onStatus = undefined;
    state.onShaderErrors = undefined;
    state.gpuError = undefined;
    state.ui = undefined;
    state.actions = undefined;
    state.environment.mockClear();
    state.load.mockReset().mockImplementation(() => new Promise<void>(resolve => { finishLoad = resolve; }));
    indicator.hidden = false;
    status.hidden = true;
    status.textContent = '';
    for (const output of [shaderMessages, shaderDiagnostics, importMessages, importDiagnostics]) {
      output.hidden = true;
      output.textContent = '';
    }
    canvas.setAttribute.mockClear();
    vi.stubGlobal('location', { origin: 'http://localhost', search: '' });
    namedElements = {
      view: canvas, ui: canvas, status, 'busy-indicator': indicator, 'pathtracing-spp': spp,
      'shader-messages': shaderMessages, 'shader-diagnostics': shaderDiagnostics,
      'import-messages': importMessages, 'import-diagnostics': importDiagnostics,
    };
    vi.stubGlobal('document', {
      baseURI: 'http://localhost/',
      getElementById: byId,
      addEventListener: vi.fn(),
      createElement: () => element(),
      createElementNS: () => element(),
      createTextNode: (text: string) => ({ textContent: text }),
      createDocumentFragment: () => element(),
      body: element(),
      documentElement: element(),
      querySelector: select,
      querySelectorAll: () => [],
    });
    vi.stubGlobal('HTMLButtonElement', class {});
    vi.stubGlobal('Option', class { constructor(public text = '', public value = '') {} });
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 0));
    vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); });
    vi.stubGlobal('window', Object.assign(element(), {
      devicePixelRatio: 1, innerWidth: 1280, innerHeight: 800, visualViewport: null,
      matchMedia: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, String(value)); },
      removeItem: (key: string) => { stored.delete(key); }, clear: () => stored.clear(),
      key: (index: number) => [...stored.keys()][index] ?? null, get length() { return stored.size; },
    });
    const device = { addEventListener: vi.fn((type: string, handler: (event: Event) => void) => {
      if (type === 'uncapturederror') state.gpuError = handler;
    }), lost: new Promise(() => {}) };
    vi.stubGlobal('navigator', { gpu: {
      requestAdapter: async () => ({
        limits: { maxStorageBufferBindingSize: 1 << 28, maxBufferSize: 1 << 28, maxStorageBuffersPerShaderStage: 8 },
        requestDevice: async () => device,
      }),
      getPreferredCanvasFormat: () => 'bgra8unorm',
    } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const emit = (pathTracer: ViewerStatus['pathTracer'], backend: ViewerStatus['backend'] = 'pathtracing', samples = 0, paused = true, adaptive = false) => {
    state.onStatus!({
      backend, pathTracer, pathTracingPaused: paused, rasterQuality: 'interactive',
      environmentEnabled: true,
      pathTracingDenoise: false, pathTracingAdaptive: adaptive, pathTracingView: 'beauty', denoiser: { state: 'off' }, drawCount: 2, passes: [],
      pathTracingLimits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.05 },
      samples, warnings: 0,
    });
  };

  it('defaults to 128x128', async () => {
    await import('../src/main.ts');
    await settle();
    expect(state.ui?.resolution).toBe(128);
    expect(canvas).toMatchObject({ width: 128, height: 128 });
    finishLoad();
    await settle();
  }, 30000);

  it('accepts 1024x768 from the URL without making the canvas square', async () => {
    vi.stubGlobal('location', { origin: 'http://localhost', search: '?res=1024x768' });
    await import('../src/main.ts');
    await settle();
    expect(state.ui?.resolution).toBe('1024x768');
    expect(canvas).toMatchObject({ width: 1024, height: 768 });
    finishLoad();
    await settle();
  });

  it('stays busy throughout loading and hides the normal descriptive status after success', async () => {
    await import('../src/main.ts');
    await settle();
    expect(state.load).toHaveBeenCalled();
    expect(indicator.textContent).toContain('Chargement de ');
    emit('idle', 'raster');
    expect(indicator.hidden).toBe(false);
    expect(indicator.textContent).toContain('Chargement de ');
    expect(status.hidden).toBe(true);
    finishLoad();
    await settle();
    expect(indicator.hidden).toBe(true);
    expect(status.textContent).toBe('');
    expect(canvas.setAttribute).toHaveBeenLastCalledWith('aria-busy', 'false');
  });

  it('tracks lazy path tracer compilation even while paused, without showing a Backend line', async () => {
    await import('../src/main.ts');
    await settle();
    finishLoad();
    await settle();
    emit('idle');
    expect(indicator.hidden).toBe(false);
    expect(indicator.textContent).toBe('Préparation du path tracer...');
    emit('compiling');
    expect(indicator.hidden).toBe(false);
    expect(indicator.textContent).toBe('Compilation des shaders du path tracer...');
    emit('ready');
    expect(indicator.hidden).toBe(true);
    expect(status.hidden).toBe(true);
    expect(status.textContent).not.toContain('Backend');
  });

  it('stops the indicator on compilation failure and keeps the error visible', async () => {
    await import('../src/main.ts');
    await settle();
    finishLoad();
    await settle();
    emit('compiling');
    emit('error');
    expect(indicator.hidden).toBe(true);
    expect(status.hidden).toBe(false);
    expect(status.textContent).toContain('Echec de preparation ou de compilation');
  });

  it('clears scene diagnostics and ignores the old tracer status while switching scenes', async () => {
    await import('../src/main.ts');
    await settle();
    finishLoad();
    await settle();
    state.onShaderErrors!([{ shader: 'Disney', message: 'Unsupported material', line: 0, column: 0, source: '' }]);
    emit('error', 'disney');
    expect(shaderDiagnostics.hidden).toBe(false);
    expect(status.hidden).toBe(false);

    state.actions!.scene('/scenes/pathtracer/ajax.usda');
    // Loading first stops the camera timeline, then clears the previous scene's diagnostics.
    await settle();
    expect(shaderDiagnostics.hidden).toBe(true);
    expect(shaderMessages.textContent).toBe('');
    expect(state.ui?.shaderErrors).toBe('');
    expect(status.hidden).toBe(true);
    emit('error', 'disney');
    expect(status.hidden).toBe(true);
    finishLoad();
    await settle();
    expect(status.hidden).toBe(true);
    expect(indicator.hidden).toBe(true);

    emit('error', 'disney');
    expect(status.hidden).toBe(false);
  });

  it('reports a new scene load failure after clearing the previous diagnostics', async () => {
    await import('../src/main.ts');
    await settle();
    finishLoad();
    await settle();
    state.onShaderErrors!([{ shader: 'Disney', message: 'Old error', line: 0, column: 0, source: '' }]);
    state.load.mockRejectedValueOnce(new Error('New scene unavailable'));
    state.actions!.scene('/scenes/pathtracer/ajax.usda');
    await settle();
    expect(shaderDiagnostics.hidden).toBe(true);
    expect(status.hidden).toBe(false);
    expect(status.textContent).toContain('New scene unavailable');
  });

  it('shows live spp only for a ready path tracer and preserves its count in pause', async () => {
    await import('../src/main.ts');
    await settle();
    emit('compiling');
    expect(spp.hidden).toBe(true);
    emit('ready', 'pathtracing', 8, false);
    expect(spp.hidden).toBe(false);
    expect(spp.textContent).toBe('8 spp');
    emit('ready', 'pathtracing', 8);
    expect(spp.textContent).toBe('8 spp (pause)');
    emit('ready', 'pathtracing', 9, false);
    expect(spp.textContent).toBe('9 spp');
    emit('ready', 'raster');
    expect(spp.hidden).toBe(true);
    expect(status.hidden).toBe(true);
    finishLoad();
    await settle();
  });

  it('stops the initial indicator when WebGPU is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    await import('../src/main.ts');
    expect(indicator.hidden).toBe(true);
    expect(status.hidden).toBe(false);
    expect(status.textContent).toContain('WebGPU is not available');
  });

  it('wires adaptive sampling and labels its counter as sweeps, not per-pixel samples', async () => {
    await import('../src/main.ts');
    await settle();
    state.actions!.adaptive(true);
    await settle();
    expect(state.adaptive).toHaveBeenLastCalledWith(true);
    emit('ready', 'pathtracing', 80, false, true);
    expect(spp.textContent).toBe('80 sweeps');
    emit('ready', 'disney', 80, false, true);
    expect(spp.textContent).toBe('80 spp');
    finishLoad();
    await settle();
  });

  it('wires render limits and explicit restart to the renderer', async () => {
    await import('../src/main.ts');
    await settle();
    const limits = { stopOnConvergence: true, timeBudgetSeconds: 30, targetRelativeError: 0.05 };
    state.actions!.limits(limits);
    await settle();
    expect(state.limits).toHaveBeenLastCalledWith(limits);
    state.actions!.restartPathTracing();
    expect(state.restart).toHaveBeenCalled();
    finishLoad();
    await settle();
  });

  it('wires the ImGui environment checkbox to the renderer and keeps its state', async () => {
    await import('../src/main.ts');
    await settle();
    finishLoad();
    await settle();
    expect(state.ui?.environmentEnabled).toBe(true);
    state.actions!.environment(false);
    await settle();
    expect(state.environment).toHaveBeenLastCalledWith(false);
    expect(state.ui?.environmentEnabled).toBe(false);
    state.actions!.environment(true);
    await settle();
    expect(state.environment).toHaveBeenLastCalledWith(true);
    expect(state.ui?.environmentEnabled).toBe(true);
  });

  it('displays pipeline failures without fake source coordinates and keeps genuine WGSL locations', async () => {
    await import('../src/main.ts');
    await settle();
    const limit = 'Scene requires 80 sampled textures and 75 samplers; device limits are 48 textures and 16 samplers.';
    state.onShaderErrors!([{ shader: 'Path tracing - preparation / pipeline', message: limit, line: 0, column: 0, source: '' }]);
    emit('error');
    expect(state.ui?.shaderErrors).toContain(limit);
    expect(state.ui?.shaderErrors).not.toContain('(0:0)');
    expect(state.ui?.error).toContain('preparation ou de compilation');
    expect(shaderDiagnostics.hidden).toBe(false);
    expect(shaderMessages.textContent).toContain(limit);
    state.onShaderErrors!([{ shader: 'Path tracing', message: 'Invalid call', line: 12, column: 3, source: '  invalid();' }]);
    expect(state.ui?.shaderErrors).toBe('Path tracing (12:3)\nInvalid call\n>   invalid();');
    state.onShaderErrors!([]);
    expect(state.ui?.shaderErrors).toBe('');
    expect(shaderDiagnostics.hidden).toBe(true);
    expect(shaderMessages.textContent).toBe('');
    finishLoad();
    await settle();
  });

  it('includes uncaptured WebGPU validation errors in the diagnostics panel', async () => {
    await import('../src/main.ts');
    await settle();
    state.gpuError!(Object.assign(new Event('uncapturederror'), { error: { message: 'Invalid bind group layout' } }));
    expect(state.ui?.shaderErrors).toContain('WebGPU - validation\nInvalid bind group layout');
    expect(shaderMessages.textContent).toContain('WebGPU - validation\nInvalid bind group layout');
    expect(shaderDiagnostics.hidden).toBe(false);
    expect(status.textContent).toContain('Invalid bind group layout');
    finishLoad();
    await settle();
  });
});
