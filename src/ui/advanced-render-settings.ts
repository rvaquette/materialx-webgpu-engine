import type GUI from 'three/examples/jsm/libs/lil-gui.module.min.js';
import type { OptionController } from 'three/examples/jsm/libs/lil-gui.module.min.js';
import { PATH_TRACE_VIEWS, parseCustomAov, type PathTraceView } from '../render/pathtracing/display.ts';
import type { TurntableTarget } from '../render/turntable.ts';
import type { ViewerUiActions, ViewerUiState } from '../viewer-ui.ts';

export interface TurntableControls {
  target: TurntableTarget;
  path: string;
  angle: number;
  frames: number;
  samples: number;
}

type AdvancedModel = {
  view: PathTraceView;
  adaptive: boolean;
  stopOnConvergence: boolean;
  budget: number;
  target: number;
  temporalHistory: string;
  compare: () => void;
  exportPng: () => void;
  exportHdr: () => void;
  captureFrame: () => void;
  captureSequence: () => void;
  cancelCapture: () => void;
};

type VariantControl = {
  path: string;
  set: string;
  model: { value: string };
  controller: OptionController<{ value: string }, 'value'>;
};

export class AdvancedRenderSettings {
  readonly #state: ViewerUiState;
  readonly #actions: ViewerUiActions;
  readonly #gui: GUI;
  readonly #prefix: string;
  readonly #turntable: TurntableControls;
  readonly #model: AdvancedModel;
  #view: OptionController<AdvancedModel, 'view'>;
  #viewOptions = '';
  readonly #compare;
  readonly #exportPng;
  readonly #exportHdr;
  readonly #adaptive;
  readonly #stopOnConvergence;
  readonly #budget;
  readonly #target;
  readonly #viewHelp: HTMLElement;
  readonly #progress: HTMLElement;
  readonly #animation: GUI;
  readonly #timelineInfo: HTMLElement;
  readonly #temporalHistory;
  #variants: VariantControl[] = [];
  #variantOptions = '';
  readonly #turntableGui: GUI;
  readonly #turntableTarget;
  #turntablePath: OptionController<TurntableControls, 'path'>;
  #turntablePaths = '';
  readonly #turntableAngle;
  readonly #turntableFrames;
  readonly #turntableSamples;
  readonly #captureFrame;
  readonly #captureSequence;
  readonly #cancelCapture;
  readonly #captureMessage: HTMLElement;
  #budgetEditing = false;
  #targetEditing = false;

  constructor(gui: GUI, state: ViewerUiState, actions: ViewerUiActions, prefix: string, turntable: TurntableControls) {
    this.#gui = gui;
    this.#state = state;
    this.#actions = actions;
    this.#prefix = prefix;
    this.#turntable = turntable;
    this.#model = {
      view: 'beauty', adaptive: false, stopOnConvergence: false, budget: 0, target: 5, temporalHistory: '0',
      compare: () => actions.compareDenoiser(!state.status?.denoiserComparison),
      exportPng: () => actions.exportAov(),
      exportHdr: () => actions.exportAovHdr(),
      captureFrame: () => this.#capture(1),
      captureSequence: () => this.#capture(turntable.frames),
      cancelCapture: () => actions.cancelTurntable?.(),
    };
    gui.close();
    this.#compare = gui.add(this.#model, 'compare').name('Compare raw / denoised');
    this.#label(this.#compare.$button, 'compare', 'Compare raw / denoised');
    this.#view = this.#addView('beauty');
    this.#exportPng = gui.add(this.#model, 'exportPng').name('Export displayed AOV (PNG)');
    this.#exportHdr = gui.add(this.#model, 'exportHdr').name('Export HDR (PFM)');
    this.#label(this.#exportPng.$button, 'export-aov', 'Export displayed AOV (PNG)');
    this.#label(this.#exportHdr.$button, 'export-aov-hdr', 'Export HDR (PFM)');
    this.#viewHelp = this.#text(gui);
    this.#adaptive = gui.add(this.#model, 'adaptive').name('Adaptive sampling').onChange(value => actions.adaptive(value));
    this.#label(this.#adaptive.$input, 'adaptive', 'Adaptive sampling');
    this.#stopOnConvergence = gui.add(this.#model, 'stopOnConvergence').name('Automatic stop (convergence)')
      .onChange(value => { if (state.status) actions.limits({ ...state.status.pathTracingLimits, stopOnConvergence: value }); });
    this.#label(this.#stopOnConvergence.$input, 'auto-stop', 'Automatic stop (convergence)');
    this.#budget = gui.add(this.#model, 'budget').name('Active budget (seconds)')
      .onChange(() => { this.#budgetEditing = true; })
      .onFinishChange(value => {
        this.#budgetEditing = false;
        if (state.status) actions.limits({ ...state.status.pathTracingLimits, timeBudgetSeconds: value });
      });
    this.#label(this.#budget.$input, 'budget', 'Active budget (seconds)');
    this.#budget.domElement.title = '0 = unlimited; completed GPU batch time, excluding pauses and compilation.';
    this.#target = gui.add(this.#model, 'target', 0.5, 25, 0.1).name('Noise target (%)')
      .onChange(() => { this.#targetEditing = true; })
      .onFinishChange(value => {
        this.#targetEditing = false;
        if (state.status) actions.limits({ ...state.status.pathTracingLimits, targetRelativeError: value / 100 });
      });
    this.#label(this.#target.$input, 'noise-target', 'Noise target (%)');
    this.#target.domElement.title = 'Relative 95% confidence threshold. Applies to adaptive sampling and automatic stop.';
    this.#progress = this.#text(gui);
    this.#animation = gui.addFolder('Animation').close();
    this.#timelineInfo = this.#text(this.#animation);
    this.#temporalHistory = this.#animation.add(this.#model, 'temporalHistory', {
      'Path tracing: restart on each frame': '0',
      'Path tracing: retain 4 spp of history': '4',
      'Path tracing: retain 16 spp of history': '16',
      'Path tracing: retain 64 spp of history': '64',
    }).name('Temporal history').onChange(value => actions.temporalHistory?.(Number(value)));
    this.#label(this.#temporalHistory.$select, 'temporal-history', 'Temporal history');
    this.#temporalHistory.domElement.title = 'Temporal accumulation can cause trails.';
    this.#turntableGui = gui.addFolder('Turntable / capture').close();
    this.#turntableTarget = this.#turntableGui.add(turntable, 'target', { Object: 'object', Light: 'light' })
      .name('Target type').onChange(() => { turntable.path = ''; });
    this.#label(this.#turntableTarget.$select, 'turntable-target', 'Turntable target type');
    this.#turntablePath = this.#addTurntablePath([]);
    this.#turntableAngle = this.#turntableGui.add(turntable, 'angle', {
      '0°': 0, '45°': 45, '90°': 90, '135°': 135, '180°': 180, '225°': 225, '270°': 270, '315°': 315,
    }).name('Initial angle');
    this.#label(this.#turntableAngle.$select, 'turntable-angle', 'Initial angle');
    this.#turntableFrames = this.#turntableGui.add(turntable, 'frames', { '8 frames': 8, '12 frames': 12, '24 frames': 24, '36 frames': 36 }).name('Sequence');
    this.#label(this.#turntableFrames.$select, 'turntable-frames', 'Sequence');
    this.#turntableSamples = this.#turntableGui.add(turntable, 'samples', {
      '1 sample': 1, '4 samples': 4, '16 samples': 16, '64 samples': 64, '256 samples': 256,
    }).name('Samples / frame');
    this.#label(this.#turntableSamples.$select, 'turntable-samples', 'Samples per frame');
    this.#captureFrame = this.#turntableGui.add(this.#model, 'captureFrame').name('Capture frame');
    this.#captureSequence = this.#turntableGui.add(this.#model, 'captureSequence').name('Capture sequence (ZIP)');
    this.#cancelCapture = this.#turntableGui.add(this.#model, 'cancelCapture').name('Cancel capture');
    this.#label(this.#captureFrame.$button, 'capture-frame', 'Capture frame');
    this.#label(this.#captureSequence.$button, 'capture-sequence', 'Capture sequence (ZIP)');
    this.#label(this.#cancelCapture.$button, 'cancel-capture', 'Cancel capture');
    this.#captureMessage = this.#text(this.#turntableGui);
    this.#turntableGui.domElement.title = 'Path tracing capture; Y rotation, scene restored after capture.';
    this.update();
  }

  #label(element: HTMLElement, suffix: string, label: string): void {
    element.id = `${this.#prefix}-${suffix}`;
    element.setAttribute('aria-label', label);
  }

  #text(gui: GUI): HTMLElement {
    const element = document.createElement('p');
    element.style.whiteSpace = 'pre-wrap';
    gui.$children.append(element);
    return element;
  }

  #capture(frames: number): void {
    this.#actions.turntable?.({ target: this.#turntable.target, path: this.#turntable.path,
      angle: this.#turntable.angle, frames, samples: this.#turntable.samples });
  }

  #addView(value: PathTraceView): OptionController<AdvancedModel, 'view'> {
    const custom = parseCustomAov(value);
    const options: Record<string, PathTraceView> = Object.fromEntries(PATH_TRACE_VIEWS.map(view => [view.label, view.value]));
    if (custom) options[`AOV : ${custom.name}`] = value;
    this.#viewOptions = custom ? value : '';
    const control = this.#gui.add(this.#model, 'view', options).name('Display AOV')
      .onChange(view => this.#actions.pathTracingView(view));
    this.#label(control.$select, 'aov', 'Display AOV');
    control.domElement.title = 'Only one AOV is stored (+16 bytes/pixel). Selecting it resets accumulation; resume if paused. Beauty and variance do not add a sidecar.';
    return control;
  }

  #addTurntablePath(paths: string[]): OptionController<TurntableControls, 'path'> {
    this.#turntablePaths = JSON.stringify(paths);
    const options = paths.length ? Object.fromEntries(paths.map(path => [path, path])) : { 'No target': '' };
    const control = this.#turntableGui.add(this.#turntable, 'path', options).name('Target');
    this.#label(control.$select, 'turntable-path', 'Turntable target');
    return control;
  }

  update(): void {
    const { status, backend, busy, animation, turntable } = this.#state;
    const ready = backend === 'pathtracing' && status?.pathTracer === 'ready';
    const view = status?.pathTracingView ?? 'beauty';
    const custom = parseCustomAov(view) ? view : '';
    if (custom !== this.#viewOptions) {
      const next = this.#view.domElement.nextSibling;
      this.#view.destroy();
      this.#view = this.#addView(view);
      this.#gui.$children.insertBefore(this.#view.domElement, next);
    }
    this.#model.view = view;
    this.#view.show(ready).disable(busy).updateDisplay();
    const comparing = ready && status.denoiserComparison === true;
    const canCompare = comparing || (ready && status.pathTracingPaused && status.pathTracingDenoise
      && view === 'beauty' && status.samples > 0);
    this.#compare.name(comparing ? 'End comparison' : 'Compare raw / denoised').show(ready).disable(busy || !canCompare);
    this.#compare.domElement.title = comparing ? 'Show only the denoised render.'
      : 'Enable the denoiser and pause rendering to compare the same beauty accumulation.';
    const canExport = ready && view !== 'beauty' && status.samples > 0;
    this.#exportPng.show(canExport).disable(busy);
    this.#exportHdr.show(canExport).disable(busy);
    const descriptions: Partial<Record<PathTraceView, string>> = {
      albedo: 'Diffuse albedo: purely specular surfaces are black.',
      depth: 'Distance from ray origin: gray = 1 / (1 + distance).',
      variance: 'HDR variance: gray = V / (1 + V), magenta = fewer than 2 samples.',
      emission: 'Primary surface emission only; compressed HDR range.',
      transmission: 'Sum of weighted transmission lobe colors, without Fresnel or transmitted lighting.',
    };
    this.#viewHelp.textContent = ready ? descriptions[view] ?? '' : '';
    if (ready) {
      const limits = status.pathTracingLimits;
      this.#model.adaptive = status.pathTracingAdaptive;
      this.#model.stopOnConvergence = limits.stopOnConvergence;
      if (!this.#budgetEditing) this.#model.budget = limits.timeBudgetSeconds;
      if (!this.#targetEditing) this.#model.target = limits.targetRelativeError * 100;
      this.#adaptive.domElement.title = `Target ${(limits.targetRelativeError * 100).toFixed(1)}%, minimum 64 samples/pixel, checks every 8 sweeps. Restarts the render.`;
      this.#stopOnConvergence.domElement.title = 'All pixels below target after 64 sweeps and 3 consecutive measurements; an estimate, not a guarantee.';
    }
    for (const control of [this.#adaptive, this.#stopOnConvergence, this.#budget, this.#target]) {
      control.show(ready).disable(busy).updateDisplay();
    }
    this.#progress.textContent = this.#describeProgress();
    this.#animation.show(!!animation);
    this.#timelineInfo.textContent = animation?.timeline ? `${animation.timeline.timeCodesPerSecond} frames/s` : '';
    this.#temporalHistory.show(!!animation?.timeline).disable(busy);
    if (animation) {
      this.#model.temporalHistory = String(animation.temporalHistory);
      this.#temporalHistory.updateDisplay();
      const signature = JSON.stringify(animation.variantSets.map(set => [set.path, set.set, set.variants, set.selection !== undefined]));
      if (signature !== this.#variantOptions) {
        for (const item of this.#variants) item.controller.destroy();
        this.#variants = animation.variantSets.map(set => {
          const model = { value: set.selection ?? '' };
          const options = Object.fromEntries([...(set.selection === undefined ? [['No variant', '']] : []),
            ...set.variants.map(value => [value, value])]);
          const controller = this.#animation.add(model, 'value', options).name(`${set.path.split('/').at(-1)} : ${set.set}`)
            .onChange(value => { if (value) this.#actions.variant?.(set.path, set.set, value); });
          return { path: set.path, set: set.set, model, controller };
        });
        this.#variantOptions = signature;
      }
      for (const item of this.#variants) {
        item.model.value = animation.variantSets.find(set => set.path === item.path && set.set === item.set)?.selection ?? '';
        item.controller.disable(busy).updateDisplay();
      }
    }
    this.#turntableGui.show(!!turntable && !!this.#actions.turntable);
    if (turntable) {
      const targets = this.#turntable.target === 'object' ? this.#state.objects : turntable.lights;
      const paths = targets.map(target => target.path);
      if (!paths.includes(this.#turntable.path)) this.#turntable.path = paths[0] ?? '';
      if (JSON.stringify(paths) !== this.#turntablePaths) {
        const next = this.#turntablePath.domElement.nextSibling;
        this.#turntablePath.destroy();
        this.#turntablePath = this.#addTurntablePath(paths);
        this.#turntableGui.$children.insertBefore(this.#turntablePath.domElement, next);
      }
      for (const control of [this.#turntableTarget, this.#turntablePath, this.#turntableAngle, this.#turntableFrames, this.#turntableSamples]) {
        control.disable(busy).updateDisplay();
      }
      const captureDisabled = busy || !this.#turntable.path || backend !== 'pathtracing';
      this.#captureFrame.disable(captureDisabled);
      this.#captureSequence.disable(captureDisabled);
      this.#cancelCapture.show(turntable.running).disable(false);
      this.#captureMessage.textContent = turntable.message;
    }
  }

  #describeProgress(): string {
    const { backend, status } = this.#state;
    if (!status || status.pathTracer !== 'ready' || (backend !== 'pathtracing' && backend !== 'disney')) return '';
    const unit = backend === 'pathtracing' && status.pathTracingAdaptive ? 'sweeps' : 'spp';
    const lines = [`${status.samples} ${unit}${status.pathTracingPaused ? ' (pause)' : ''}`];
    if (status.denoiserComparison && status.denoiser.state !== 'ready') lines.push('Preparing comparison...');
    if (backend !== 'pathtracing') return lines.join('\n');
    const target = status.pathTracingLimits.targetRelativeError * 100;
    const progress = status.pathTracingProgress;
    const metrics = status.pathTracingMetrics;
    if (progress) {
      lines.push(`Active render time: ${progress.elapsedSeconds.toFixed(1)} s`);
      lines.push(metrics?.sweepsPerSecond === undefined ? 'Average rate: pending'
        : `Average rate: ${metrics.sweepsPerSecond.toFixed(2)} ${status.pathTracingAdaptive ? 'sweeps/s' : 'spp/s'}`);
      lines.push(metrics?.budgetRemainingSeconds === undefined ? 'Remaining budget: unlimited'
        : `Remaining budget: ${metrics.budgetRemainingSeconds.toFixed(1)} active s`);
      lines.push(metrics?.convergenceRemainingSeconds === undefined
        ? `Target ${target.toFixed(1)}%: estimate unavailable (${status.pathTracingAdaptive ? 'adaptive mode' : 'mature measurement required'})`
        : `Target ${target.toFixed(1)}%: ~${metrics.convergenceRemainingSeconds.toFixed(1)} active s remaining`);
      if (metrics?.relativeNoise !== undefined && metrics.maximumRelativeNoise !== undefined) {
        lines.push(`RMS noise (zones): ${(metrics.relativeNoise * 100).toFixed(2)}%; max: ${(metrics.maximumRelativeNoise * 100).toFixed(2)}%`);
      }
      if (metrics?.relativeVariance !== undefined) lines.push(`Normalized variance: ${metrics.relativeVariance.toExponential(3)}`);
      if (progress.stopReason) lines.push(progress.stopReason === 'convergence' ? 'Auto stop: estimated convergence' : 'Auto stop: time budget reached');
    }
    const convergence = status.convergence;
    if (status.convergenceError) lines.push(`Convergence unavailable: ${status.convergenceError}`);
    else if (convergence) {
      const weighted = convergence.zones.reduce((sum, zone) => sum + zone.convergedFraction * zone.validFraction, 0);
      const valid = convergence.zones.reduce((sum, zone) => sum + zone.validFraction, 0);
      lines.push(`Convergence by zone (${convergence.samples} ${unit}): ${valid > 0 ? Math.round(100 * weighted / valid) : 0}% of measurable pixels`);
      for (let row = 0; row < convergence.rows; row++) {
        lines.push(convergence.zones.slice(row * convergence.columns, (row + 1) * convergence.columns).map(zone => {
          if (zone.validFraction === 0) return '?';
          if (zone.relativeError <= convergence.targetRelativeError * 0.25) return '.';
          if (zone.relativeError <= convergence.targetRelativeError * 0.5) return ':';
          if (zone.relativeError <= convergence.targetRelativeError) return '+';
          return '#';
        }).join(''));
      }
      lines.push(`Legend: . < ${(target * 0.25).toFixed(2)}%, : < ${(target * 0.5).toFixed(2)}%, + < ${target.toFixed(1)}%, # >= ${target.toFixed(1)}%, ? insufficient samples`);
    }
    return lines.join('\n');
  }
}
