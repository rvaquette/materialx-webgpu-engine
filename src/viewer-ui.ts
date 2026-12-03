import { ImGui, ImGuiImplOpenGL3, ImGuiImplWeb, ImVec2, ImVec4, ImGuiCol, ImGuiWindowFlags, ImGuiComboFlags, ImGuiConfigFlags, ImGuiMouseSource } from '@mori2003/jsimgui';
import type { ViewerStatus, BackendKind } from './render/viewer.ts';
import type { RasterQuality } from './render/raster/ir-forward.ts';
import { PATH_TRACE_VIEWS, parseCustomAov, type PathTraceView } from './render/pathtracing/display.ts';
import type { LightingPreset, LightingSource } from './render/lighting-presets.ts';
import type { TurntableTarget } from './render/turntable.ts';

export interface ViewerUiState {
  entry: string;
  scenes: Array<{ label: string; entry: string }>;
  resolution: number | '1024x768';
  pathTracingDepth: number;
  rasterQuality: RasterQuality;
  backend: BackendKind;
  environmentEnabled: boolean;
  lightingSource: LightingSource;
  denoise: boolean;
  exposure: number;
  tonemap: 'none' | 'reinhard' | 'acesFilmic';
  status: ViewerStatus | undefined;
  pathTracingStopped?: boolean;
  busy: boolean;
  busyMessage: string;
  error: string;
  shaderErrors: string;
  warnings: string;
  objectPath: string;
  objects: ReadonlyArray<{ path: string; material: string; assetPath?: string }>;
  materialPath: string;
  history?: { undo?: string; redo?: string; notice?: string; busy: boolean };
  turntable?: { lights: ReadonlyArray<{ path: string; type: string }>; running: boolean; message: string };
  /** Present when the scene has a time range or variant sets. */
  animation?: ViewerUiAnimation | undefined;
}

export interface ViewerUiAnimation {
  timeline?: { start: number; end: number; timeCodesPerSecond: number };
  time: number;
  playing: boolean;
  temporalHistory: number;
  variantSets: ReadonlyArray<{ path: string; set: string; variants: readonly string[]; selection?: string }>;
}

export interface ViewerUiActions {
  undo?: () => void;
  redo?: () => void;
  scene: (entry: string) => void;
  resolution: (size: number | '1024x768') => void;
  pathTracingDepth: (depth: number) => void;
  quality: (quality: RasterQuality) => void;
  backend: (backend: BackendKind) => void;
  environment: (enabled: boolean) => void;
  lightingPreset: (preset: LightingPreset | 'scene') => void;
  turntable?: (options: { target: TurntableTarget; path: string; angle: number; frames: number; samples: number }) => void;
  cancelTurntable?: () => void;
  denoise: (enabled: boolean) => void;
  compareDenoiser: (enabled: boolean) => void;
  adaptive: (enabled: boolean) => void;
  pathTracingView: (view: PathTraceView) => void;
  exportAov: () => void;
  exportAovHdr: () => void;
  limits: (limits: ViewerStatus['pathTracingLimits']) => void;
  restartPathTracing: () => void;
  exposure: (value: number) => void;
  tonemap: (value: 'none' | 'reinhard' | 'acesFilmic') => void;
  pause: () => void;
  openFiles: (folder: boolean) => void;
  object: (path: string) => void;
  material: (path: string) => void;
  time?: (time: number) => void;
  play?: (playing: boolean) => void;
  temporalHistory?: (samples: number) => void;
  variant?: (path: string, set: string, variant: string) => void;
}

function combo(label: string, value: string, options: readonly { label: string; value: string }[], change: (value: string) => void): void {
  const selected = options.find(option => option.value === value);
  ImGui.SetNextItemWidth(-1);
  ImGui.PushStyleColorImVec4(ImGuiCol.ScrollbarBg, new ImVec4(0.06, 0.06, 0.06, 0.95));
  ImGui.PushStyleColorImVec4(ImGuiCol.ScrollbarGrab, new ImVec4(0.48, 0.48, 0.48, 1));
  ImGui.PushStyleColorImVec4(ImGuiCol.ScrollbarGrabHovered, new ImVec4(0.64, 0.64, 0.64, 1));
  ImGui.PushStyleColorImVec4(ImGuiCol.ScrollbarGrabActive, new ImVec4(0.78, 0.78, 0.78, 1));
  if (ImGui.BeginCombo(label, selected?.label ?? value, ImGuiComboFlags.None)) {
    for (const option of options) {
      if (ImGui.Selectable(`${option.label}##${option.value}`, option.value === value, 0, new ImVec2(0, 0))) change(option.value);
      if (option.value === value) ImGui.SetItemDefaultFocus();
    }
    ImGui.EndCombo();
  }
  ImGui.PopStyleColor(4);
}

function attachPointerInput(canvas: HTMLCanvasElement, enableTouch: () => void): () => void {
  const io = ImGui.GetIO();
  const pointer = (event: PointerEvent): void => {
    // jsimgui already handles touchstart/move/end (including the virtual keyboard).
    // Do not also enqueue the same gesture through its pointer listeners.
    if (event.pointerType === 'touch') {
      event.stopImmediatePropagation();
      return;
    }
    io.AddMouseSourceEvent(event.pointerType === 'pen' ? ImGuiMouseSource._Pen : ImGuiMouseSource._Mouse);
    const rect = canvas.getBoundingClientRect();
    io.AddMousePosEvent(event.clientX - rect.left, event.clientY - rect.top);
  };
  const touch = (): void => {
    enableTouch();
    io.AddMouseSourceEvent(ImGuiMouseSource._TouchScreen);
  };
  const capture = { capture: true };
  canvas.addEventListener('pointerdown', pointer, capture);
  canvas.addEventListener('pointermove', pointer, capture);
  canvas.addEventListener('pointerup', pointer, capture);
  canvas.addEventListener('touchstart', touch, capture);
  return () => {
    canvas.removeEventListener('pointerdown', pointer, capture);
    canvas.removeEventListener('pointermove', pointer, capture);
    canvas.removeEventListener('pointerup', pointer, capture);
    canvas.removeEventListener('touchstart', touch, capture);
  };
}

/** Rendering/input backend is isolated here; controls and callbacks use plain engine state. */
export async function startViewerUi(
  canvas: HTMLCanvasElement, state: ViewerUiState, actions: ViewerUiActions, onFrame?: () => void,
): Promise<() => void> {
  await ImGuiImplWeb.Init({ canvas, backend: 'webgl2' });
  ImGui.StyleColorsDark();
  ImGui.GetIO().ConfigFlags |= ImGuiConfigFlags.NavEnableKeyboard;
  const style = ImGui.GetStyle();
  style.ScrollbarSize = 20;
  style.GrabMinSize = 24;
  let touchControls = false;
  const enableTouch = (): void => {
    if (touchControls) return;
    touchControls = true;
    style.ScrollbarSize = 28;
    style.GrabMinSize = 28;
  };
  if (globalThis.matchMedia?.('(pointer: coarse)').matches) enableTouch();
  const detachInput = attachPointerInput(canvas, enableTouch);
  let stopped = false;
  let frame = 0;
  let turntableTarget: TurntableTarget = 'object';
  let turntablePath = '';
  let turntableAngle = 0;
  let turntableFrames = 12;
  let turntableSamples = 16;
  const render = (): void => {
    if (stopped) return;
    try {
      onFrame?.();
      const dpr = devicePixelRatio || 1;
      const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ImGuiImplWeb.BeginRender();
      ImGui.SetNextWindowPos(new ImVec2(0, 0));
      ImGui.SetNextWindowSize(new ImVec2(canvas.clientWidth, canvas.clientHeight));
      if (ImGui.Begin('MaterialX', undefined, ImGuiWindowFlags.NoMove | ImGuiWindowFlags.NoResize | ImGuiWindowFlags.NoCollapse | ImGuiWindowFlags.NoSavedSettings)) {
        ImGui.BeginDisabled(state.busy);
        ImGui.SeparatorText('Render');
        if (state.backend === 'pathtracing' && state.status?.pathTracer === 'ready') {
          const comparing = state.status.denoiserComparison === true;
          const canCompare = comparing || (state.status.pathTracingPaused && state.status.pathTracingDenoise
            && state.status.pathTracingView === 'beauty' && state.status.samples > 0);
          ImGui.BeginDisabled(!canCompare);
          if (ImGui.Button(comparing ? 'End comparison' : 'Compare raw / denoised')) {
            actions.compareDenoiser(!comparing);
          }
          ImGui.SetItemTooltip(comparing
            ? 'Show only the denoised render. Resuming rendering also exits comparison.'
            : 'Enable the denoiser, pause rendering, then compare the same accumulation.');
          ImGui.EndDisabled();
          if (comparing && state.status.denoiser.state !== 'ready') {
            ImGui.Text('Preparing comparison...');
          }
        }
        if ((state.backend === 'pathtracing' || state.backend === 'disney') && state.status?.pathTracer === 'ready') {
          ImGui.SameLine();
          const unit = state.backend === 'pathtracing' && state.status.pathTracingAdaptive ? 'sweeps' : 'spp';
          ImGui.Text(`${state.status.samples} ${unit}${state.status.pathTracingPaused ? ' (pause)' : ''}`);
        }
        if (state.backend === 'pathtracing' && state.status?.pathTracer === 'ready') {
          const customAov = parseCustomAov(state.status.pathTracingView);
          const views: readonly { value: PathTraceView; label: string }[] = customAov
            ? [...PATH_TRACE_VIEWS, { value: state.status.pathTracingView, label: `AOV : ${customAov.name}` }] : PATH_TRACE_VIEWS;
          combo('##path-tracing-view', state.status.pathTracingView, views, value => {
            const option = views.find(option => option.value === value);
            if (option) actions.pathTracingView(option.value);
          });
          ImGui.SetItemTooltip('Only one AOV is stored (+16 bytes/pixel). Selecting it resets accumulation; resume if paused. Beauty and variance do not add a sidecar.');
          if (state.status.pathTracingView !== 'beauty' && state.status.samples > 0) {
            if (ImGui.Button('Export displayed AOV (PNG)')) actions.exportAov();
            const selectedView = views.find(option => option.value === state.status?.pathTracingView);
            ImGui.SetItemTooltip(`Export ${selectedView?.label ?? 'the selected AOV'} as displayed, as an 8-bit PNG.`);
            ImGui.SameLine();
            if (ImGui.Button('Export HDR (PFM)')) actions.exportAovHdr();
            ImGui.SetItemTooltip(`Export ${selectedView?.label ?? 'the selected AOV'} as raw floating-point values.`);
          }
          if (state.status.pathTracingView === 'albedo') {
            ImGui.Text('Diffuse albedo: purely specular surfaces are black.');
          } else if (state.status.pathTracingView === 'depth') {
            ImGui.Text('Distance from ray origin: gray = 1 / (1 + distance).');
          } else if (state.status.pathTracingView === 'variance') {
            ImGui.Text('HDR variance: gray = V / (1 + V), magenta = fewer than 2 samples.');
          } else if (state.status.pathTracingView === 'emission') {
            ImGui.Text('Primary surface emission only; compressed HDR range.');
          } else if (state.status.pathTracingView === 'transmission') {
            ImGui.Text('Sum of weighted transmission lobe colors, without Fresnel or transmitted lighting.');
          }
          const limits = state.status.pathTracingLimits;
          const targetValuePercent = limits.targetRelativeError * 100;
          const targetPercent = `${targetValuePercent.toFixed(1)}%`;
          const adaptive: [boolean] = [state.status.pathTracingAdaptive];
          if (ImGui.Checkbox('Adaptive sampling', adaptive)) actions.adaptive(adaptive[0]);
          ImGui.SetItemTooltip(`Target ${targetPercent}, minimum 64 samples/pixel, checks every 8 sweeps. Restarts the render.`);
          const stopOnConvergence: [boolean] = [limits.stopOnConvergence];
          if (ImGui.Checkbox('Automatic stop (convergence)', stopOnConvergence)) {
            actions.limits({ ...limits, stopOnConvergence: stopOnConvergence[0] });
          }
          ImGui.SetItemTooltip(`All pixels below ${targetPercent}, after 64 sweeps and 3 consecutive measurements. An estimate, not a guarantee.`);
          const budget: [number] = [limits.timeBudgetSeconds];
          if (ImGui.InputFloat('Active budget (seconds)', budget, 1, 10, '%.1f')) {
            actions.limits({ ...limits, timeBudgetSeconds: budget[0] });
          }
          ImGui.SetItemTooltip('0 = unlimited. Completed full-resolution batch time, excluding pauses and compilation. May exceed the budget by one GPU batch.');
          const target: [number] = [limits.targetRelativeError * 100];
          if (ImGui.InputFloat('Noise target (%)', target, 0.5, 1, '%.1f')) {
            actions.limits({ ...limits, targetRelativeError: Math.min(25, Math.max(0.5, target[0])) / 100 });
          }
          ImGui.SetItemTooltip('Relative 95% confidence threshold, between 0.5% and 25%. Applies to adaptive sampling and automatic stop.');
          const progress = state.status.pathTracingProgress;
          if (progress) {
            ImGui.Text(`Active render time: ${progress.elapsedSeconds.toFixed(1)} s`);
            const metrics = state.status.pathTracingMetrics;
            const rateUnit = state.status.pathTracingAdaptive ? 'sweeps/s' : 'spp/s';
            ImGui.Text(metrics?.sweepsPerSecond === undefined ? 'Average rate: pending'
              : `Average rate: ${metrics.sweepsPerSecond.toFixed(2)} ${rateUnit}`);
            ImGui.Text(metrics?.budgetRemainingSeconds === undefined ? 'Remaining budget: unlimited'
              : `Remaining budget: ${metrics.budgetRemainingSeconds.toFixed(1)} active s`);
            ImGui.Text(metrics?.convergenceRemainingSeconds === undefined
              ? `Target ${targetPercent}: estimate unavailable (${state.status.pathTracingAdaptive ? 'adaptive mode' : 'mature measurement required'})`
              : `Target ${targetPercent}: ~${metrics.convergenceRemainingSeconds.toFixed(1)} active s remaining`);
            ImGui.SetItemTooltip('Worst-pixel extrapolation using 1/sqrt(N), after 64 uniform spp. Excludes confirmation of 3 measurements; neither a guarantee nor wall-clock time.');
            if (metrics?.relativeNoise !== undefined && metrics.maximumRelativeNoise !== undefined) {
              ImGui.Text(`RMS noise (zones): ${(metrics.relativeNoise * 100).toFixed(2)}%; max: ${(metrics.maximumRelativeNoise * 100).toFixed(2)}%`);
            }
            if (metrics?.relativeVariance !== undefined) {
              ImGui.Text(`Normalized variance: ${metrics.relativeVariance.toExponential(3)}`);
              ImGui.SetItemTooltip('Mean luminance variance / max(|luminance|, 0.01)^2. Uniform measurement only; not absolute HDR variance.');
            }
            if (progress.stopReason) {
              ImGui.Text(progress.stopReason === 'convergence'
                ? 'Auto stop: estimated convergence' : 'Auto stop: time budget reached');
            }
          }
          const convergence = state.status.convergence;
          if (state.status.convergenceError) {
            ImGui.Text(`Convergence unavailable: ${state.status.convergenceError}`);
          } else if (convergence) {
            const convergedWeight = convergence.zones.reduce(
              (sum, zone) => sum + zone.convergedFraction * zone.validFraction, 0,
            );
            const validWeight = convergence.zones.reduce((sum, zone) => sum + zone.validFraction, 0);
            const convergedPercent = validWeight > 0 ? Math.round(100 * convergedWeight / validWeight) : 0;
            const unit = state.status.pathTracingAdaptive ? 'sweeps' : 'spp';
            ImGui.Text(`Convergence by zone (${convergence.samples} ${unit}): ${convergedPercent}% of measurable pixels`);
            for (let row = 0; row < convergence.rows; row++) {
              const cells = convergence.zones.slice(
                row * convergence.columns, (row + 1) * convergence.columns,
              ).map(zone => {
                if (zone.validFraction === 0) return '?';
                if (zone.relativeError <= convergence.targetRelativeError * 0.25) return '.';
                if (zone.relativeError <= convergence.targetRelativeError * 0.5) return ':';
                if (zone.relativeError <= convergence.targetRelativeError) return '+';
                return '#';
              }).join('');
              ImGui.Text(cells);
            }
            ImGui.Text(`Legend: . < ${(targetValuePercent * 0.25).toFixed(2)}%, : < ${(targetValuePercent * 0.5).toFixed(2)}%, `
              + `+ < ${targetPercent}, # >= ${targetPercent}, ? insufficient samples`);
          }
        }
        const animation = state.animation;
        if (animation && ImGui.CollapsingHeader('Animation')) {
          const timeline = animation.timeline;
          if (timeline) {
            ImGui.Text(`${timeline.timeCodesPerSecond} frames/s`);
            combo('##temporal-history', String(animation.temporalHistory), [
              { label: 'Path tracing: restart on each frame', value: '0' },
              ...[4, 16, 64].map(samples => ({ label: `Path tracing: retain ${samples} spp of history`, value: String(samples) })),
            ], value => actions.temporalHistory?.(Number(value)));
            ImGui.SetItemTooltip('Temporal accumulation: reuse some samples after a change (may cause trails).');
          }
          for (const variantSet of animation.variantSets) {
            ImGui.Text(`${variantSet.path.split('/').at(-1)} : ${variantSet.set}`);
            combo(`##variant-${variantSet.path}-${variantSet.set}`, variantSet.selection ?? '', [
              ...(variantSet.selection === undefined ? [{ label: 'No variant', value: '' }] : []),
              ...variantSet.variants.map(variant => ({ label: variant, value: variant })),
            ], value => { if (value && value !== variantSet.selection) actions.variant?.(variantSet.path, variantSet.set, value); });
          }
        }
        if (state.turntable && actions.turntable && ImGui.CollapsingHeader('Turntable / capture')) {
          combo('##turntable-target', turntableTarget, [
            { label: 'Object', value: 'object' }, { label: 'Light', value: 'light' },
          ], value => { turntableTarget = value as TurntableTarget; turntablePath = ''; });
          const targets = turntableTarget === 'object' ? state.objects : state.turntable.lights;
          if (!targets.some(item => item.path === turntablePath)) turntablePath = targets[0]?.path ?? '';
          combo('##turntable-path', turntablePath, targets.map(item => ({ label: item.path, value: item.path })),
            value => { turntablePath = value; });
          combo('##turntable-angle', String(turntableAngle), [0, 45, 90, 135, 180, 225, 270, 315]
            .map(value => ({ label: `Initial angle: ${value}°`, value: String(value) })), value => { turntableAngle = Number(value); });
          combo('##turntable-frames', String(turntableFrames), [8, 12, 24, 36]
            .map(value => ({ label: `Sequence: ${value} frames`, value: String(value) })), value => { turntableFrames = Number(value); });
          combo('##turntable-samples', String(turntableSamples), [1, 4, 16, 64, 256]
            .map(value => ({ label: `${value} samples / frame`, value: String(value) })), value => { turntableSamples = Number(value); });
          ImGui.TextWrapped('Path tracing capture; Y rotation, scene restored after capture.');
          ImGui.BeginDisabled(!turntablePath || state.backend !== 'pathtracing');
          const start = (frames: number): void => actions.turntable?.({
            target: turntableTarget, path: turntablePath, angle: turntableAngle, frames, samples: turntableSamples,
          });
          if (ImGui.Button('Capture frame')) start(1);
          if (ImGui.Button('Capture sequence (ZIP)')) start(turntableFrames);
          ImGui.EndDisabled();
        }
        ImGui.EndDisabled();
        if (state.turntable?.message) ImGui.TextWrapped(state.turntable.message);
        if (state.turntable?.running && ImGui.Button('Cancel capture')) actions.cancelTurntable?.();
      }
      ImGui.End();
      ImGuiImplWeb.EndRender();
      frame = requestAnimationFrame(render);
    } catch (error) {
      stopped = true;
      detachInput();
      console.error('ImGui rendering failed:', error);
      document.getElementById('app')?.classList.remove('ui-ready');
      const output = document.getElementById('status');
      if (output) { output.hidden = false; output.textContent = `ImGui failed: ${String(error)}`; }
    }
  };
  frame = requestAnimationFrame(render);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    stopped = true;
    cancelAnimationFrame(frame);
    detachInput();
    try {
      ImGuiImplOpenGL3.Shutdown();
    } finally {
      ImGui.DestroyContext();
    }
  };
}
