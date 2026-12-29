import GUI, { type OptionController, type NumberController, type BooleanController } from 'three/examples/jsm/libs/lil-gui.module.min.js';
import type { BackendKind } from '../render/viewer.ts';
import type { RasterQuality } from '../render/raster/ir-forward.ts';
import type { LightingSource } from '../render/lighting-presets.ts';
import type { ViewerUiActions, ViewerUiState } from '../viewer-ui.ts';
import { parseResolution } from '../render/resolutions.ts';
import { AdvancedRenderSettings, type TurntableControls } from './advanced-render-settings.ts';

export type RenderPreset = 'draft' | 'balanced' | 'final';

export interface PresetSettings {
  resolution: number;
  quality?: RasterQuality;
  depth?: number;
}

export function renderPreset(backend: BackendKind, preset: RenderPreset): PresetSettings {
  const index = preset === 'draft' ? 0 : preset === 'balanced' ? 1 : 2;
  return backend === 'raster'
    ? { resolution: [256, 512, 1024][index]!, quality: index === 2 ? 'reference' : 'interactive' }
    : { resolution: [256, 512, 1024][index]!, depth: [4, 12, 24][index]! };
}

export function createRenderSettingsPanel(includeActions = true, prefix = 'render'): HTMLElement {
  const root = document.createElement('section');
  root.className = 'mx-render-settings';
  root.id = `${prefix}-settings-panel`;
  root.dataset.prefix = prefix;
  root.setAttribute('aria-label', 'Render');
  root.innerHTML = `
    <style>
      .mx-render-settings { box-sizing: border-box; display: block; overflow: auto; padding: 12px; color: #eee; background: #14141b; }
      .mx-render-settings h2 { margin: 0 0 10px; font-size: 16px; }
      .mx-render-settings p { margin: 8px 0; font-size: 12px; line-height: 1.4; }
      .mx-render-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
      .mx-render-actions button { min-height: 44px; padding: 6px 12px; color: inherit; background: #333; border: 1px solid #555; border-radius: 6px; }
      .mx-render-settings .lil-gui.root { width: 100%; --name-width: 46%; }
      .mx-render-settings .lil-gui.root > .title { display: none; }
      @media (max-width: 700px) {
        .mx-render-settings .lil-gui { --widget-height: 44px; }
      }
    </style>
    <h2>Render</h2>
    ${includeActions ? `<div class="mx-render-actions">
      <button id="${prefix}-remote" type="button">Remote render and grid</button>
      <button id="${prefix}-tasks" type="button" aria-haspopup="dialog">Tasks</button>
      <button id="${prefix}-export" type="button" aria-haspopup="dialog" disabled>Export</button>
    </div>` : ''}
    <div data-render-gui></div>`;
  return root;
}

type SettingsModel = {
  backend: BackendKind;
  preset: RenderPreset | '';
  resolution: string;
  quality: RasterQuality;
  depth: string;
  fireflyClamp: number;
  lighting: LightingSource | 'off';
  denoise: boolean;
  exposure: number;
  tonemap: ViewerUiState['tonemap'];
};

const RESOLUTIONS: Record<string, string> = {
  '128 × 128': '128', '256 × 256': '256', '512 × 512': '512',
  '1024 × 1024': '1024', '1024 × 768': '1024x768', '1280 × 720': '1280x720', '1920 × 1080': '1920x1080',
};
const LIGHTING: Record<string, SettingsModel['lighting']> = {
  'No environment': 'off', 'Envmap (scene)': 'scene', 'Procedural HDR studio': 'studio',
  'Procedural HDR exterior': 'exterior', 'Procedural HDR gradient': 'gradient',
  'Custom procedural environment': 'custom',
};

export class RenderSettingsPanel {
  readonly #state: ViewerUiState;
  readonly #actions: ViewerUiActions;
  readonly #gui: GUI;
  readonly #prefix: string;
  readonly #model: SettingsModel;
  readonly #backend: OptionController<SettingsModel, 'backend'>;
  readonly #preset: OptionController<SettingsModel, 'preset'>;
  #resolution: OptionController<SettingsModel, 'resolution'>;
  readonly #quality: OptionController<SettingsModel, 'quality'>;
  #depth: OptionController<SettingsModel, 'depth'>;
  readonly #fireflyClamp: NumberController<SettingsModel, 'fireflyClamp'>;
  readonly #lighting: OptionController<SettingsModel, 'lighting'>;
  readonly #denoise: BooleanController<SettingsModel, 'denoise'>;
  readonly #exposure: NumberController<SettingsModel, 'exposure'>;
  readonly #tonemap: OptionController<SettingsModel, 'tonemap'>;
  readonly #compatibility: HTMLElement;
  readonly #advanced: AdvancedRenderSettings;
  readonly #resolutions = { ...RESOLUTIONS };
  #depthOptions = '';
  #exposureEditing = false;
  #fireflyClampEditing = false;

  constructor(root: HTMLElement, state: ViewerUiState, actions: ViewerUiActions, applyPreset: (preset: RenderPreset) => void,
    turntable: TurntableControls) {
    const container = root.querySelector<HTMLElement>('[data-render-gui]');
    if (!container || !root.dataset.prefix) throw new Error('Missing render settings container.');
    this.#state = state;
    this.#actions = actions;
    this.#prefix = root.dataset.prefix;
    this.#model = {
      backend: state.backend, preset: '', resolution: String(state.resolution), quality: state.rasterQuality,
      depth: String(state.pathTracingDepth), fireflyClamp: state.pathTracingFireflyClamp, lighting: 'scene', denoise: state.denoise,
      exposure: state.exposure, tonemap: state.tonemap,
    };
    this.#gui = new GUI({ container, autoPlace: false, title: 'Render settings' });
    this.#backend = this.#gui.add(this.#model, 'backend', {
      Raster: 'raster', 'Path tracing': 'pathtracing',
    }).name('Engine').onChange(value => actions.backend(value));
    this.#label(this.#backend.$select, 'backend', 'Engine');
    this.#preset = this.#gui.add(this.#model, 'preset', {
      Custom: '', Draft: 'draft', Balanced: 'balanced', Final: 'final',
    }).name('Preset').onChange(value => { if (value) applyPreset(value); });
    this.#label(this.#preset.$select, 'preset', 'Preset');
    const presetHelp = document.createElement('p');
    presetHelp.textContent = 'A preset changes the resolution and raster quality or bounce depth; other settings are preserved. Changes may reset accumulation.';
    this.#gui.$children.append(presetHelp);
    this.#resolution = this.#addResolution();
    this.#quality = this.#gui.add(this.#model, 'quality', {
      Interactive: 'interactive', Reference: 'reference',
    }).name('Raster quality').onChange(value => actions.quality(value));
    this.#label(this.#quality.$select, 'quality', 'Raster quality');
    this.#depth = this.#addDepth(state.pathTracingDepth);
    this.#fireflyClamp = this.#gui.add(this.#model, 'fireflyClamp', 0).name('Firefly clamp (0 = off)')
      .onChange(() => { this.#fireflyClampEditing = true; })
      .onFinishChange(value => { this.#fireflyClampEditing = false; actions.pathTracingFireflyClamp(value); });
    this.#label(this.#fireflyClamp.$input, 'firefly-clamp', 'Firefly clamp (0 = off)');
    this.#fireflyClamp.domElement.title = 'Limits per-sample luminance in the MaterialX path tracer. Lower values reduce fireflies but can bias the image.';
    this.#compatibility = document.createElement('p');
    this.#compatibility.id = `${this.#prefix}-compatibility`;
    this.#compatibility.setAttribute('role', 'status');
    this.#gui.$children.append(this.#compatibility);
    this.#lighting = this.#gui.add(this.#model, 'lighting', LIGHTING).name('Lighting').onChange(value => {
      if (value === 'off') actions.environment(false);
      else if (value === this.#state.lightingSource) actions.environment(true);
      else if (value === 'scene' || value === 'studio' || value === 'exterior' || value === 'gradient') actions.lightingPreset(value);
    });
    this.#label(this.#lighting.$select, 'lighting', 'Lighting');
    this.#denoise = this.#gui.add(this.#model, 'denoise').name('Denoiser JS (neural)').onChange(value => actions.denoise(value));
    this.#label(this.#denoise.$input, 'denoise', 'Denoiser JS (neural)');
    this.#exposure = this.#gui.add(this.#model, 'exposure', -5, 5, 0.01).name('Exposure (EV)')
      .onChange(() => { this.#exposureEditing = true; })
      .onFinishChange(value => { this.#exposureEditing = false; actions.exposure(value); });
    this.#label(this.#exposure.$input, 'exposure', 'Exposure (EV)');
    this.#tonemap = this.#gui.add(this.#model, 'tonemap', {
      'None (linear)': 'none', Reinhard: 'reinhard', 'ACES Filmic (default)': 'acesFilmic',
    }).name('Tone mapping').onChange(value => actions.tonemap(value));
    this.#label(this.#tonemap.$select, 'tonemap', 'Tone mapping');
    this.#advanced = new AdvancedRenderSettings(this.#gui.addFolder('Advanced settings'), state, actions, this.#prefix, turntable);
    this.update();
  }

  #label(input: HTMLElement, suffix: string, label: string): void {
    input.id = `${this.#prefix}-${suffix}`;
    input.setAttribute('aria-label', label);
  }

  #addResolution(): OptionController<SettingsModel, 'resolution'> {
    const controller = this.#gui.add(this.#model, 'resolution', this.#resolutions).name('Interactive resolution')
      .onChange(value => this.#actions.resolution(parseResolution(value) ?? 128));
    this.#label(controller.$select, 'resolution', 'Interactive resolution');
    return controller;
  }

  #addDepth(current: number): OptionController<SettingsModel, 'depth'> {
    const depths = [...new Set([current, 1, 2, 4, 8, 12, 16, 24, 32, 48, 64])].sort((a, b) => a - b);
    this.#depthOptions = depths.join(',');
    const options = Object.fromEntries(depths.map(depth => [`${depth} bounces`, String(depth)]));
    const controller = this.#gui.add(this.#model, 'depth', options).name('Bounce depth')
      .onChange(value => this.#actions.pathTracingDepth(Number(value)));
    this.#label(controller.$select, 'depth', 'Bounce depth');
    return controller;
  }

  update(): void {
    const { backend, resolution, rasterQuality, pathTracingDepth, pathTracingFireflyClamp, busy, environmentEnabled, lightingSource, denoise, exposure, tonemap } = this.#state;
    const size = String(resolution);
    if (!Object.values(this.#resolutions).includes(size)) {
      this.#resolutions[`${size} × ${size}`] = size;
      const next = this.#resolution.domElement.nextSibling;
      this.#resolution.destroy();
      this.#resolution = this.#addResolution();
      this.#gui.$children.insertBefore(this.#resolution.domElement, next);
    }
    const depths = [...new Set([pathTracingDepth, 1, 2, 4, 8, 12, 16, 24, 32, 48, 64])].sort((a, b) => a - b);
    if (depths.join(',') !== this.#depthOptions) {
      const next = this.#depth.domElement.nextSibling;
      this.#depth.destroy();
      this.#depth = this.#addDepth(pathTracingDepth);
      this.#gui.$children.insertBefore(this.#depth.domElement, next);
    }
    this.#model.backend = backend;
    this.#model.resolution = size;
    this.#model.quality = rasterQuality;
    this.#model.depth = String(pathTracingDepth);
    if (!this.#fireflyClampEditing) this.#model.fireflyClamp = pathTracingFireflyClamp;
    this.#model.lighting = environmentEnabled ? lightingSource : 'off';
    const customOption = [...this.#lighting.$select.options].find(option => option.textContent === 'Custom procedural environment');
    if (customOption) customOption.hidden = lightingSource !== 'custom';
    this.#model.denoise = denoise;
    if (!this.#exposureEditing) this.#model.exposure = exposure;
    this.#model.tonemap = tonemap;
    this.#model.preset = (['draft', 'balanced', 'final'] as const).find(preset => {
      const settings = renderPreset(backend, preset);
      return resolution === settings.resolution && (backend === 'raster'
        ? rasterQuality === settings.quality : pathTracingDepth === settings.depth);
    }) ?? '';
    this.#quality.show(backend === 'raster');
    this.#depth.show(backend !== 'raster');
    this.#fireflyClamp.show(backend === 'pathtracing');
    this.#fireflyClamp.disable(busy);
    if (!this.#fireflyClampEditing) this.#fireflyClamp.updateDisplay();
    this.#compatibility.textContent = backend === 'raster'
      ? 'Bounces, denoising, and path tracing options do not apply to raster.'
      : 'Raster quality does not apply to path tracing. Advanced settings are preserved.';
    for (const control of [this.#backend, this.#preset, this.#resolution, this.#quality, this.#depth,
      this.#lighting, this.#exposure, this.#tonemap]) {
      control.disable(busy);
      control.updateDisplay();
    }
    this.#denoise.disable(busy);
    this.#denoise.updateDisplay();
    this.#advanced.update();
  }
}
