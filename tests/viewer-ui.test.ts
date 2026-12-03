import { afterEach, describe, expect, it, vi } from 'vitest';
import { startViewerUi, type ViewerUiState, type ViewerUiActions } from '../src/viewer-ui.ts';
import { MaterialParameterEditor } from '../src/material-parameter-editor.ts';
import { ImGui, ImGuiImplOpenGL3 } from '@mori2003/jsimgui';
import type { MaterialParameter } from '../src/render/material-parameters.ts';
import { identifyLightingSource, lightingPreset } from '../src/render/lighting-presets.ts';

const controls = vi.hoisted(() => ({
  checkbox: '',
  selection: '',
  header: false,
  io: { ConfigFlags: 0, AddMouseSourceEvent: vi.fn(), AddMousePosEvent: vi.fn() },
  style: { ScrollbarSize: 14, GrabMinSize: 12, FramePadding: {}, ItemSpacing: {}, WindowPadding: { x: 8, y: 8 } },
  number: undefined as number | undefined,
  numberLabel: '',
  color: undefined as [number, number, number] | undefined,
}));
vi.mock('@mori2003/jsimgui', () => ({
  ImVec2: class { constructor(public x: number, public y: number) {} },
  ImVec4: class { constructor(public x: number, public y: number, public z: number, public w: number) {} },
  ImGuiCol: { ScrollbarBg: 14, ScrollbarGrab: 15, ScrollbarGrabHovered: 16, ScrollbarGrabActive: 17 },
  ImGuiWindowFlags: { NoMove: 1, NoResize: 2, NoCollapse: 4, NoSavedSettings: 8, AlwaysVerticalScrollbar: 16384 },
  ImGuiComboFlags: { None: 0, HeightLarge: 8 },
  ImGuiConfigFlags: { NavEnableKeyboard: 1 },
  ImGuiMouseSource: { _Mouse: 0, _TouchScreen: 1, _Pen: 2 },
  ImGuiImplOpenGL3: { Shutdown: vi.fn() },
  ImGuiImplWeb: { Init: vi.fn(async () => {}), BeginRender: vi.fn(), EndRender: vi.fn() },
  ImGui: {
    StyleColorsDark: vi.fn(), GetIO: () => controls.io, GetStyle: () => controls.style, SetNextWindowPos: vi.fn(), SetNextWindowSize: vi.fn(),
    PushStyleColorImVec4: vi.fn(), PopStyleColor: vi.fn(),
    Begin: () => true, End: vi.fn(), BeginDisabled: vi.fn(), EndDisabled: vi.fn(),
    SeparatorText: vi.fn(), Text: vi.fn(), TextWrapped: vi.fn(), SameLine: vi.fn(),
    SetNextItemWidth: vi.fn(), SetItemDefaultFocus: vi.fn(), EndCombo: vi.fn(), BeginCombo: vi.fn(() => true),
    GetContentRegionAvail: vi.fn(() => ({ x: 384, y: 600 })),
    GetTextLineHeightWithSpacing: () => 17,
    SetNextWindowSizeConstraints: vi.fn(), SetItemTooltip: vi.fn(),
    RadioButton: vi.fn(() => false), Button: vi.fn(() => false),
    Selectable: vi.fn((label: string) => {
      if (label !== controls.selection) return false;
      controls.selection = '';
      return true;
    }),
    Checkbox: vi.fn((label: string, value: [boolean]) => {
      if (label !== controls.checkbox) return false;
      value[0] = !value[0];
      return true;
    }),
    CollapsingHeader: vi.fn(() => controls.header), DestroyContext: vi.fn(),
    PushID: vi.fn(), PopID: vi.fn(), SliderFloat: () => false,
    ColorEdit3: vi.fn((_label: string, value: [number, number, number]) => {
      if (!controls.color) return false;
      value.splice(0, 3, ...controls.color);
      controls.color = undefined;
      return true;
    }),
    InputFloat: vi.fn((label: string, value: [number]) => {
      if (controls.number === undefined || (controls.numberLabel && controls.numberLabel !== label)) return false;
      value[0] = controls.number;
      controls.number = undefined;
      controls.numberLabel = '';
      controls.color = undefined;
      controls.style.ScrollbarSize = 14;
      return true;
    }),
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  controls.checkbox = '';
  controls.selection = '';
  controls.header = false;
  controls.number = undefined;
  controls.numberLabel = '';
  vi.useRealTimers();
});

describe('ImGui material parameter editing', () => {
  it('does not expose history controls and disposes the UI once', async () => {
    const f = fixture();
    f.state.history = { undo: 'Paramètres du matériau', busy: false };
    f.actions.undo = vi.fn();
    f.actions.redo = vi.fn();
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    try {
      f.render();
      expect(f.actions.undo).not.toHaveBeenCalled();
      expect(f.actions.redo).not.toHaveBeenCalled();
      expect(ImGui.Button).not.toHaveBeenCalledWith('Undo');
      expect(ImGui.Button).not.toHaveBeenCalledWith('Redo');
      stop();
      expect(ImGuiImplOpenGL3.Shutdown).toHaveBeenCalledOnce();
      expect(ImGui.DestroyContext).toHaveBeenCalledOnce();
      stop();
      expect(ImGuiImplOpenGL3.Shutdown).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it('sends color picker edits as linear uniform values', async () => {
    vi.useFakeTimers();
    const parameter: MaterialParameter = {
      id: 'tint', input: 'transmissionTint', label: 'Tint', type: 'color3',
      value: [1, 1, 1], initial: [1, 1, 1], update: 'uniform',
    };
    const apply = vi.fn(async () => {});
    const editor = new MaterialParameterEditor({ parameters: () => [parameter], apply, error: vi.fn() });
    controls.color = [0.5, 1, 0];
    editor.draw();
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).toHaveBeenCalledWith(new Map([['tint', [expect.closeTo(0.214041), 1, 0]]]));
  });

  describe('lookdev lighting controls', () => {
    it('distinguishes presets, scene envmap and custom environments', () => {
      expect(identifyLightingSource(undefined)).toBe('scene');
      expect(identifyLightingSource(lightingPreset('studio'))).toBe('studio');
      expect(identifyLightingSource(lightingPreset('exterior'))).toBe('exterior');
      expect(identifyLightingSource(lightingPreset('gradient'))).toBe('gradient');
      expect(identifyLightingSource({ ...lightingPreset('studio'), exposure: 1 })).toBe('custom');
    });
  });

  it('starts a turntable sequence for the chosen light and allows cancellation while busy', async () => {
    const f = fixture();
    f.state.backend = 'pathtracing';
    f.state.turntable = { lights: [{ path: '/Key', type: 'sphere' }], running: false, message: '' };
    f.actions.turntable = vi.fn();
    f.actions.cancelTurntable = vi.fn();
    vi.mocked(ImGui.CollapsingHeader).mockImplementation(label => label === 'Turntable / capture');
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    try {
      controls.selection = 'Light##light';
      f.render();
      vi.mocked(ImGui.Button).mockImplementation(label => label === 'Capture sequence (ZIP)');
      f.render();
      expect(vi.mocked(ImGui.Button).mock.calls.map(call => call[0])).toContain('Capture sequence (ZIP)');
      expect(f.actions.turntable).toHaveBeenCalledWith({ target: 'light', path: '/Key', angle: 0, frames: 12, samples: 16 });
      f.state.busy = true;
      f.state.turntable.running = true;
      f.state.turntable.message = 'Capture turntable : 1 / 12 images.';
      vi.mocked(ImGui.Button).mockImplementation(label => label === 'Cancel capture');
      f.render();
      expect(ImGui.TextWrapped).toHaveBeenCalledWith('Capture turntable : 1 / 12 images.');
      expect(f.actions.cancelTurntable).toHaveBeenCalledOnce();
    } finally {
      vi.mocked(ImGui.CollapsingHeader).mockImplementation(() => controls.header);
      stop();
    }
  });

  it('coalesces edits and cancels pending rebuilds when the selected object changes', async () => {
    vi.useFakeTimers();
    const parameter: MaterialParameter = {
      id: 'roughness', input: 'roughness', label: 'Roughness', type: 'float',
      value: [0.2], initial: [0.2], update: 'rebuild',
    };
    const apply = vi.fn(async () => {});
    const editor = new MaterialParameterEditor({ parameters: () => [parameter], apply, error: vi.fn() });
    controls.number = 0.4;
    editor.draw();
    controls.number = 0.7;
    editor.draw();
    expect(apply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(180);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]).toEqual([new Map([['roughness', [0.7]]])]);
    controls.number = 0.9;
    editor.draw();
    editor.refresh();
    await vi.advanceTimersByTimeAsync(180);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('surfaces failed edits and restores authoritative values instead of keeping a success-shaped draft', async () => {
    vi.useFakeTimers();
    const failure = new Error('Material compilation failed');
    const error = vi.fn();
    const parameter: MaterialParameter = {
      id: 'roughness', input: 'roughness', label: 'Roughness', type: 'float',
      value: [0.2], initial: [0.2], update: 'uniform',
    };
    const editor = new MaterialParameterEditor({
      parameters: () => [parameter], apply: vi.fn(async () => { throw failure; }), error,
    });
    controls.number = 0.8;
    editor.draw();
    await vi.advanceTimersByTimeAsync(0);
    expect(error).toHaveBeenCalledWith(failure);
    vi.mocked(ImGui.InputFloat).mockClear();
    editor.draw();
    expect(ImGui.InputFloat).toHaveBeenCalledWith('Valeur 1', [0.2], 0, 0, '%.6g');
  });
});

function fixture() {
  const state: ViewerUiState = {
    entry: 'books.usda', scenes: [{ label: 'Books', entry: 'books.usda' }, { label: 'Chair', entry: 'chair.usda' }],
    resolution: 256, pathTracingDepth: 12, rasterQuality: 'interactive', backend: 'raster', 
    environmentEnabled: true, lightingSource: 'scene', denoise: false, exposure: 0, tonemap: 'acesFilmic',
    status: undefined, busy: false, busyMessage: '', error: '', shaderErrors: '', warnings: '',
    objectPath: '/Book', objects: [{ path: '/Book', material: 'Paper' }], materialPath: '',
  };
  const actions: ViewerUiActions = {
    scene: vi.fn(), resolution: vi.fn(), pathTracingDepth: vi.fn(), quality: vi.fn(), backend: vi.fn(), environment: vi.fn(), lightingPreset: vi.fn(),
    denoise: vi.fn(), compareDenoiser: vi.fn(), adaptive: vi.fn(), exposure: vi.fn(), tonemap: vi.fn(), pause: vi.fn(), openFiles: vi.fn(), object: vi.fn(), material: vi.fn(),
    exportAov: vi.fn(), exportAovHdr: vi.fn(), limits: vi.fn(), restartPathTracing: vi.fn(), pathTracingView: vi.fn(),
  };
  let tick!: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { tick = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('devicePixelRatio', 2);
  const canvas = Object.assign(new EventTarget(), {
    width: 1, height: 1, clientWidth: 400, clientHeight: 700,
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
  }) as HTMLCanvasElement;
  return { state, actions, canvas, render: () => tick(0) };
}

describe('Dear ImGui viewer controls', () => {
  it('starts raw/denoised comparison only for a paused beauty accumulation', async () => {
    const f = fixture();
    f.state.backend = 'pathtracing';
    f.state.status = {
      backend: 'pathtracing', pathTracer: 'ready', pathTracingPaused: true, pathTracingAdaptive: false,
      pathTracingDenoise: true, pathTracingView: 'beauty', denoiser: { state: 'ready' }, rasterQuality: 'interactive',
      environmentEnabled: true, samples: 8, drawCount: 1, passes: [], warnings: 0,
      pathTracingLimits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.05 },
    };
    f.state.denoise = true;
    vi.mocked(ImGui.Button).mockImplementation(label => label === 'Compare raw / denoised');
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    f.render();
    expect(f.actions.compareDenoiser).toHaveBeenCalledWith(true);
    f.state.status.denoiserComparison = true;
    vi.mocked(ImGui.Button).mockImplementation(label => label === 'End comparison');
    f.render();
    expect(f.actions.compareDenoiser).toHaveBeenLastCalledWith(false);
    expect(ImGui.Button).toHaveBeenCalledWith('End comparison');
    vi.mocked(ImGui.Button).mockImplementation(() => false);
    stop();
  });

  it.each([[1.25, 0.0125], [30, 0.25], [0.2, 0.005]])(
    'updates the shared convergence target from the UI (%s%%)',
    async (percent, targetRelativeError) => {
      const f = fixture();
      f.state.backend = 'pathtracing';
      f.state.status = {
        backend: 'pathtracing', pathTracer: 'ready', pathTracingPaused: true, pathTracingAdaptive: false,
        pathTracingDenoise: false, pathTracingView: 'beauty', denoiser: { state: 'off' }, rasterQuality: 'interactive',
        environmentEnabled: true, samples: 80, drawCount: 1, passes: [], warnings: 0,
        pathTracingLimits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.05 },
      };
      controls.number = percent;
      controls.numberLabel = 'Noise target (%)';
      const stop = await startViewerUi(f.canvas, f.state, f.actions);
      f.render();
      expect(f.actions.limits).toHaveBeenLastCalledWith({
        stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError,
      });
      stop();
    },
  );

  it('toggles adaptive sampling and shows sweeps for adaptive convergence', async () => {
    const f = fixture();
    f.state.backend = 'pathtracing';
    f.state.status = {
      backend: 'pathtracing', pathTracer: 'ready', pathTracingPaused: false, pathTracingAdaptive: true,
      pathTracingDenoise: false, pathTracingView: 'beauty', denoiser: { state: 'off' }, rasterQuality: 'interactive',
      environmentEnabled: true, samples: 80, drawCount: 1, passes: [], warnings: 0,
      pathTracingLimits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.05 },
      convergence: { columns: 1, rows: 1, samples: 80, targetRelativeError: 0.05, zones: [
        { relativeError: 0.01, maximumRelativeError: 0.02, convergedFraction: 1, validFraction: 1 },
      ] },
    };
    controls.checkbox = 'Adaptive sampling';
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    f.render();
    expect(f.actions.adaptive).toHaveBeenCalledWith(false);
    expect(ImGui.Text).toHaveBeenCalledWith('80 sweeps');
    expect(ImGui.Text).toHaveBeenCalledWith('Convergence by zone (80 sweeps): 100% of measurable pixels');
    controls.selection = 'Normales (monde)##normal';
    f.render();
    expect(f.actions.pathTracingView).toHaveBeenCalledWith('normal');
    controls.selection = 'Émission primaire##emission';
    f.render();
    expect(f.actions.pathTracingView).toHaveBeenCalledWith('emission');
    controls.selection = 'Transmission matériau##transmission';
    f.render();
    expect(f.actions.pathTracingView).toHaveBeenCalledWith('transmission');
    controls.checkbox = 'Automatic stop (convergence)';
    f.render();
    expect(f.actions.limits).toHaveBeenLastCalledWith({ stopOnConvergence: true, timeBudgetSeconds: 0, targetRelativeError: 0.05 });
    controls.checkbox = '';
    controls.number = 12.5;
    f.render();
    expect(f.actions.limits).toHaveBeenLastCalledWith({ stopOnConvergence: false, timeBudgetSeconds: 12.5, targetRelativeError: 0.05 });
    f.state.status.pathTracingProgress = { elapsedSeconds: 12.6, stopReason: 'time-budget' };
    f.state.status.pathTracingMetrics = {
      sweepsPerSecond: 4, budgetRemainingSeconds: 0, relativeNoise: 0.01, maximumRelativeNoise: 0.02,
    };
    f.render();
    expect(ImGui.Text).toHaveBeenCalledWith('Active render time: 12.6 s');
    expect(ImGui.Text).toHaveBeenCalledWith('Auto stop: time budget reached');
    expect(ImGui.Text).toHaveBeenCalledWith('Average rate: 4.00 sweeps/s');
    expect(ImGui.Text).toHaveBeenCalledWith('Remaining budget: 0.0 active s');
    expect(ImGui.Text).toHaveBeenCalledWith('Target 5.0%: estimate unavailable (adaptive mode)');
    expect(ImGui.Text).toHaveBeenCalledWith('RMS noise (zones): 1.00%; max: 2.00%');
    f.state.status.pathTracingAdaptive = false;
    f.state.status.pathTracingMetrics = { sweepsPerSecond: 4, convergenceRemainingSeconds: 48, relativeVariance: 0.125 };
    f.render();
    expect(ImGui.Text).toHaveBeenCalledWith('Average rate: 4.00 spp/s');
    expect(ImGui.Text).toHaveBeenCalledWith('Target 5.0%: ~48.0 active s remaining');
    expect(ImGui.Text).toHaveBeenCalledWith('Normalized variance: 1.250e-1');
    expect(ImGui.Text).toHaveBeenCalledWith('Remaining budget: unlimited');
    vi.mocked(ImGui.Button).mockImplementation(() => false);
    stop();
  });

  it('offers export only for a selected path tracing AOV', async () => {
    const f = fixture();
    f.state.backend = 'pathtracing';
    f.state.status = {
      backend: 'pathtracing', pathTracer: 'ready', pathTracingPaused: false, pathTracingAdaptive: false,
      pathTracingDenoise: false, pathTracingView: 'beauty', denoiser: { state: 'off' }, rasterQuality: 'interactive',
      environmentEnabled: true, samples: 1, drawCount: 1, passes: [], warnings: 0,
      pathTracingLimits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.05 },
    };
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    f.render();
    expect(vi.mocked(ImGui.Button).mock.calls.some(([label]) =>
      label === 'Export displayed AOV (PNG)' || label === 'Export HDR (PFM)')).toBe(false);
    f.state.status.pathTracingView = 'transmission';
    vi.mocked(ImGui.Button).mockImplementation(label =>
      label === 'Export displayed AOV (PNG)' || label === 'Export HDR (PFM)');
    f.render();
    expect(f.actions.exportAov).toHaveBeenCalledOnce();
    expect(f.actions.exportAovHdr).toHaveBeenCalledOnce();
    vi.mocked(ImGui.Button).mockImplementation(() => false);
    stop();
  });

  it('omits controls provided by the scene and render views while retaining advanced settings', async () => {
    const f = fixture();
    f.state.animation = { timeline: { start: 0, end: 100, timeCodesPerSecond: 24 },
      time: 0, playing: false, temporalHistory: 0, variantSets: [] };
    controls.header = true;
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    f.render();
    const combos = vi.mocked(ImGui.BeginCombo).mock.calls.map(([label]) => label);
    expect(combos).not.toContain('##scene');
    expect(combos).not.toContain('##object');
    expect(combos).not.toContain('##resolution');
    expect(combos).not.toContain('##path-tracing-depth');
    expect(combos).not.toContain('##quality');
    expect(combos).not.toContain('##material');
    expect(combos).not.toContain('##tonemap');
    expect(combos).toContain('##temporal-history');
    expect(ImGui.CollapsingHeader).not.toHaveBeenCalledWith('Materials');
    expect(ImGui.Checkbox).not.toHaveBeenCalledWith('Envmap', expect.anything());
    expect(ImGui.Checkbox).not.toHaveBeenCalledWith('Denoiser JS (neural)', expect.anything());
    expect(ImGui.RadioButton).not.toHaveBeenCalled();
    expect(ImGui.Button).not.toHaveBeenCalledWith('Play');
    expect(ImGui.Button).not.toHaveBeenCalledWith('Pause');
    stop();
  });

  const pointer = (type: string, pointerType: string): Event => Object.assign(new Event(type), {
    pointerType, clientX: 45, clientY: 70,
  });

  it('lets the touch backend handle each gesture exactly once, including scrollbar drags', async () => {
    const f = fixture();
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    const backendPointer = vi.fn();
    const backendTouch = vi.fn();
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) f.canvas.addEventListener(type, backendPointer);
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) f.canvas.addEventListener(type, backendTouch);
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) f.canvas.dispatchEvent(pointer(type, 'touch'));
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) f.canvas.dispatchEvent(new Event(type));
    expect(backendPointer).not.toHaveBeenCalled();
    expect(backendTouch).toHaveBeenCalledTimes(4);
    expect(controls.io.AddMouseSourceEvent).toHaveBeenCalledWith(1);
    expect(controls.style.ScrollbarSize).toBe(28);
    f.render();
    expect(ImGui.SeparatorText).toHaveBeenCalledWith('Render');
    expect(controls.style.FramePadding).toEqual({});
    expect(controls.style.ItemSpacing).toEqual({});
    stop();
    f.canvas.dispatchEvent(pointer('pointerdown', 'touch'));
    expect(backendPointer).toHaveBeenCalledTimes(1);
  });

  it.each(['mouse', 'pen'])('sets the current %s position before the backend processes a press', async pointerType => {
    const f = fixture();
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    expect(controls.style.ScrollbarSize).toBe(20);
    expect(controls.style.GrabMinSize).toBe(24);
    const backend = vi.fn(() => {
      expect(controls.io.AddMousePosEvent).toHaveBeenLastCalledWith(35, 50);
    });
    f.canvas.addEventListener('pointerdown', backend);
    f.canvas.dispatchEvent(pointer('pointerdown', pointerType));
    expect(backend).toHaveBeenCalledTimes(1);
    expect(controls.io.AddMouseSourceEvent).toHaveBeenLastCalledWith(pointerType === 'pen' ? 2 : 0);
    stop();
  });

  it('keeps initial control heights and spacing with wider scrollbars on a coarse-pointer device', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const f = fixture();
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    f.render();
    expect(controls.style.ScrollbarSize).toBe(28);
    expect(ImGui.SeparatorText).toHaveBeenCalledWith('Render');
    expect(controls.style.FramePadding).toEqual({});
    expect(controls.style.ItemSpacing).toEqual({});
    stop();
  });

  it('renders the advanced controls without local import buttons', async () => {
    const f = fixture();
    const stop = await startViewerUi(f.canvas, f.state, f.actions);
    f.render();
    expect(ImGui.Button).not.toHaveBeenCalledWith('Ouvrir GLB/glTF + ressources');
    expect(ImGui.Button).not.toHaveBeenCalledWith('Ouvrir un dossier glTF');
    expect(f.canvas.width).toBe(800);
    expect(f.canvas.height).toBe(1400);
    expect(controls.io.ConfigFlags & 1).toBe(1);
    stop();
    expect(ImGui.DestroyContext).toHaveBeenCalled();
  });

});
