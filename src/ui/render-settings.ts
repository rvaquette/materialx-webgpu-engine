import type { BackendKind } from '../render/viewer.ts';
import type { RasterQuality } from '../render/raster/ir-forward.ts';
import type { ViewerUiActions, ViewerUiState } from '../viewer-ui.ts';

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

export function createRenderSettingsPanel(canvas?: HTMLCanvasElement, prefix = 'render'): HTMLElement {
  const root = document.createElement('section');
  root.className = 'mx-render-settings';
  root.setAttribute('aria-label', 'Render');
  root.innerHTML = `
    <style>
      .mx-render-settings { box-sizing: border-box; display: block; overflow: auto; padding: 12px; color: #eee; background: #14141b; }
      .mx-render-settings h2 { margin: 0 0 10px; font-size: 16px; }
      .mx-render-settings label { display: block; margin: 9px 0 4px; }
      .mx-render-settings select { width: 100%; min-height: 36px; }
      .mx-render-settings p { margin: 8px 0; font-size: 12px; line-height: 1.4; }
      .mx-render-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
      .mx-render-actions button { min-height: 44px; padding: 6px 12px; color: inherit; background: #333; border: 1px solid #555; border-radius: 6px; }
      .mx-render-settings details { margin-top: 12px; }
      .mx-render-settings summary { cursor: pointer; min-height: 36px; }
      .mx-render-settings #ui { width: 100%; height: 800px; }
      @media (max-width: 700px) { .mx-render-settings select, .mx-render-settings summary { min-height: 44px; } }
    </style>
    <h2>Render</h2>
    ${canvas ? `<div class="mx-render-actions">
      <button id="render-remote" type="button">Remote render and grid</button>
      <button id="render-tasks" type="button" aria-haspopup="dialog">Tasks</button>
      <button id="render-export" type="button" aria-haspopup="dialog" disabled>Export</button>
    </div>` : ''}
    <label for="${prefix}-backend">Engine</label>
    <select id="${prefix}-backend" data-setting="backend"><option value="raster">Raster</option><option value="pathtracing">Path tracing</option><option value="disney">Disney</option></select>
    <label for="${prefix}-preset">Preset</label>
    <select id="${prefix}-preset" data-setting="preset"><option value="">Custom</option><option value="draft">Draft</option><option value="balanced">Balanced</option><option value="final">Final</option></select>
    <p>A preset changes the resolution and raster quality or bounce depth; other settings are preserved. Changes may reset accumulation.</p>
    <label for="${prefix}-resolution">Interactive resolution</label>
    <select id="${prefix}-resolution" data-setting="resolution"><option value="128">128 × 128</option><option value="256">256 × 256</option><option value="512">512 × 512</option><option value="1024">1024 × 1024</option><option value="1024x768">1024 × 768</option></select>
    <div data-render="raster"><label for="${prefix}-quality">Raster quality</label><select id="${prefix}-quality" data-setting="quality"><option value="interactive">Interactive</option><option value="reference">Reference</option></select></div>
    <div data-render="tracer"><label for="${prefix}-depth">Bounce depth</label><select id="${prefix}-depth" data-setting="depth"></select></div>
    <p id="${prefix}-compatibility" data-setting="compatibility" role="status"></p>
    <details><summary>Advanced settings, scene and materials</summary></details>`;
  if (canvas) root.querySelector('details')!.append(canvas);
  return root;
}

export class RenderSettingsPanel {
  readonly #state: ViewerUiState;
  readonly #backend: HTMLSelectElement;
  readonly #preset: HTMLSelectElement;
  readonly #resolution: HTMLSelectElement;
  readonly #quality: HTMLSelectElement;
  readonly #depth: HTMLSelectElement;
  readonly #raster: HTMLElement;
  readonly #tracer: HTMLElement;
  readonly #compatibility: HTMLElement;

  constructor(root: HTMLElement, state: ViewerUiState, actions: ViewerUiActions, applyPreset: (preset: RenderPreset) => void) {
    const get = <T extends Element>(selector: string): T => {
      const element = root.querySelector<T>(selector);
      if (!element) throw new Error(`Missing render setting: ${selector}.`);
      return element;
    };
    this.#state = state;
    this.#backend = get('[data-setting="backend"]');
    this.#preset = get('[data-setting="preset"]');
    this.#resolution = get('[data-setting="resolution"]');
    this.#quality = get('[data-setting="quality"]');
    this.#depth = get('[data-setting="depth"]');
    this.#raster = get('[data-render="raster"]');
    this.#tracer = get('[data-render="tracer"]');
    this.#compatibility = get('[data-setting="compatibility"]');
    this.#backend.addEventListener('change', () => {
      const value = this.#backend.value;
      if (value === 'raster' || value === 'pathtracing' || value === 'disney') actions.backend(value);
    });
    this.#preset.addEventListener('change', () => {
      const value = this.#preset.value;
      if (value === 'draft' || value === 'balanced' || value === 'final') applyPreset(value);
    });
    this.#resolution.addEventListener('change', () => {
      const value = this.#resolution.value;
      actions.resolution(value === '1024x768' ? value : Number(value));
    });
    this.#quality.addEventListener('change', () => {
      const value = this.#quality.value;
      if (value === 'interactive' || value === 'reference') actions.quality(value);
    });
    this.#depth.addEventListener('change', () => actions.pathTracingDepth(Number(this.#depth.value)));
    this.update();
  }

  update(): void {
    const { backend, resolution, rasterQuality, pathTracingDepth, busy } = this.#state;
    this.#backend.value = backend;
    const size = String(resolution);
    if (![...this.#resolution.options].some(option => option.value === size)) {
      this.#resolution.add(new Option(`${size} × ${size}`, size));
    }
    this.#resolution.value = size;
    this.#quality.value = rasterQuality;
    const depths = [...new Set([pathTracingDepth, 1, 2, 4, 8, 12, 16, 24, 32, 48, 64])].sort((a, b) => a - b);
    if (this.#depth.options.length !== depths.length || depths.some((depth, index) => this.#depth.options[index]?.value !== String(depth))) {
      this.#depth.replaceChildren(...depths.map(depth => new Option(`${depth} bounces`, String(depth))));
    }
    this.#depth.value = String(pathTracingDepth);
    const match = (['draft', 'balanced', 'final'] as const).find(preset => {
      const settings = renderPreset(backend, preset);
      return resolution === settings.resolution && (backend === 'raster'
        ? rasterQuality === settings.quality : pathTracingDepth === settings.depth);
    });
    this.#preset.value = match ?? '';
    this.#raster.hidden = backend !== 'raster';
    this.#tracer.hidden = backend === 'raster';
    this.#compatibility.textContent = backend === 'raster'
      ? 'Bounces, denoising, and path tracing options do not apply to raster.'
      : backend === 'disney'
        ? 'Raster quality, neural denoising, and adaptive sampling do not apply to the Disney backend.'
        : 'Raster quality does not apply to path tracing. Advanced settings are preserved.';
    for (const control of [this.#backend, this.#preset, this.#resolution, this.#quality, this.#depth]) control.disabled = busy;
  }
}
