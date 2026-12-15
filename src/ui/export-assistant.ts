export type ExportKind = 'image' | 'video' | 'scene';
export const MAX_VIDEO_FRAMES = 10_800;
export interface ExportContext {
  backend: string;
  width: number;
  height: number;
  outputFormat: string;
  busy: boolean;
  disneyState?: 'idle' | 'compiling' | 'ready' | 'error';
  disneySamples?: number;
  fallback?: string;
  timeline?: { start: number; end: number; fps: number };
}
export interface ExportRequest {
  kind: ExportKind;
  format: string;
  name: string;
  samples: number;
  start: number;
  end: number;
  fps: number;
}

const formats: Record<ExportKind, readonly [string, string][]> = {
  image: [['png', 'PNG']],
  video: [['mp4', 'MP4 / AVC (H.264)'], ['webm', 'WebM / VP9']],
  scene: [['glb', 'Binary glTF (.glb)'], ['usd.zip', 'USD and materials (.usd.zip)']],
};

export function fileNameIssue(name: string): string | undefined {
  if (!name.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /^\.+$/.test(name.trim())) return 'Choose a valid file name without a path.';
  return;
}

export function disneyImageIssue(state: ExportContext['disneyState'], samples: number | undefined): string | undefined {
  if (state === 'error') return 'The Disney tracer has failed; the image is unavailable.';
  if (state !== 'ready') return 'The Disney tracer is preparing; wait until it is ready.';
  if (!(samples !== undefined && samples > 0)) return 'The Disney tracer is ready; wait for the first frame.';
  return;
}

export function exportIssue(request: ExportRequest, context: ExportContext, offscreen: boolean): string | undefined {
  if (context.busy) return 'The viewer is busy or the device is lost.';
  if (!formats[request.kind]?.some(([format]) => format === request.format)) return 'Unknown export format.';
  const nameIssue = fileNameIssue(request.name);
  if (nameIssue) return nameIssue;
  if (request.kind === 'scene') return;
  if (context.fallback) return `Rendering uses a raster fallback: ${context.fallback}`;
  if (request.kind === 'image' && context.backend === 'disney') {
    const issue = disneyImageIssue(context.disneyState, context.disneySamples);
    if (issue) return issue;
  }
  if ((request.kind === 'video' || context.backend === 'raster' || context.backend === 'pathtracing') &&
      context.outputFormat !== 'rgba8unorm' && context.outputFormat !== 'bgra8unorm') return `Unsupported GPU format: ${context.outputFormat}.`;
  if ((request.kind === 'video' || context.backend === 'raster' || context.backend === 'pathtracing') && !offscreen) {
    return 'This browser does not support OffscreenCanvas, which is required for this capture.';
  }
  if ((request.kind === 'image' && context.backend === 'pathtracing') || (request.kind === 'video' && context.backend === 'pathtracing')) {
    if (!Number.isSafeInteger(request.samples) || request.samples < 1) return 'Samples must be a positive integer.';
  }
  if (request.kind === 'video') {
    if (context.backend !== 'raster' && context.backend !== 'pathtracing') return 'Video requires the raster or path tracing backend; Disney is not supported.';
    if (!Number.isFinite(request.start) || !Number.isFinite(request.end) || request.end <= request.start) return 'The end must be greater than the start.';
    if (!Number.isFinite(request.fps) || request.fps <= 0 || request.fps > 120) return 'Frame rate must be greater than 0 and at most 120 fps.';
    const count = Math.ceil((request.end - request.start) * request.fps / (context.timeline?.fps ?? 24));
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_VIDEO_FRAMES) {
      return `Video must contain between 1 and ${MAX_VIDEO_FRAMES} frames.`;
    }
  }
  return;
}

export interface ExportAssistantHost {
  tasks?: TaskCenter;
  openButton?: HTMLButtonElement;
  context(): ExportContext;
  resize(size: ViewerResolution): Promise<void>;
  codec(format: string, width: number, height: number, fps: number): Promise<boolean>;
  run(request: ExportRequest, signal: AbortSignal): Promise<void>;
}

export function bindExportAssistant(host: ExportAssistantHost): (message: string) => void {
  const get = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
  const dialog = get<HTMLDialogElement>('export-dialog');
  const form = get<HTMLFormElement>('export-form');
  const kind = get<HTMLSelectElement>('export-kind');
  const format = get<HTMLSelectElement>('export-format');
  const name = get<HTMLInputElement>('export-name');
  const start = get<HTMLInputElement>('export-start');
  const end = get<HTMLInputElement>('export-end');
  const fps = get<HTMLInputElement>('export-fps');
  const samples = get<HTMLInputElement>('export-samples');
  const resolution = get<HTMLSelectElement>('export-resolution');
  const submit = get<HTMLButtonElement>('export-submit');
  const cancel = get<HTMLButtonElement>('export-cancel');
  const close = get<HTMLButtonElement>('export-close');
  const status = get<HTMLOutputElement>('export-status');
  const capabilities = get<HTMLElement>('export-capabilities');
  let generation = 0;
  let running = false;
  let controller: AbortController | undefined;
  let contextKey = '';
  let contextTimer: ReturnType<typeof setInterval> | undefined;
  let task: TaskHandle | undefined;
  let resizing = false;
  const captureAvailable = (): boolean => {
    try { return typeof OffscreenCanvas !== 'undefined' && !!new OffscreenCanvas(1, 1).getContext('2d'); }
    catch { return false; }
  };
  const request = (): ExportRequest => ({
    kind: kind.value as ExportKind, format: format.value, name: name.value.trim(),
    samples: samples.valueAsNumber, start: start.valueAsNumber, end: end.valueAsNumber, fps: fps.valueAsNumber,
  });
  const refresh = async (): Promise<boolean> => {
    const version = ++generation;
    const value = request();
    const context = host.context();
    contextKey = JSON.stringify(context);
    get('export-video-options').hidden = value.kind !== 'video';
    get('export-samples-label').hidden = context.backend !== 'pathtracing' || (value.kind !== 'image' && value.kind !== 'video');
    for (const input of [start, end, fps]) input.disabled = running || value.kind !== 'video';
    samples.disabled = running || get('export-samples-label').hidden;
    kind.disabled = format.disabled = name.disabled = running;
    get('export-resolution-label').hidden = value.kind !== 'image' && value.kind !== 'video';
    resolution.value = String(resolutionOf(context.width, context.height));
    resolution.disabled = running || get('export-resolution-label').hidden || context.busy;
    const details = value.kind === 'video'
      ? `Backend ${context.backend}. Video without audio, ${value.format === 'mp4' ? 'AVC/H.264' : 'VP9'}, fixed 8 Mbit/s bitrate; in-memory encoding, maximum ${MAX_VIDEO_FRAMES} frames. Times use ${context.timeline?.fps ?? 24} codes/s.`
      : value.kind === 'image'
        ? `Backend ${context.backend}. PNG: ${context.backend === 'pathtracing' ? 'capture recalculated with the selected samples' : 'current render, using render quality settings'}.`
        : `Visible scene at the current time, with baked materials; full shader fidelity is not guaranteed.${value.format === 'glb'
          ? ' GLB does not preserve ambient lighting or animations: only the current direction of the main light is exported.'
          : ' USD preserves source scene light samples when available; interactive changes and geometry animations are not guaranteed.'}`;
    let issue = exportIssue(value, context, captureAvailable());
    submit.disabled = true;
    capabilities.textContent = `${details} ${issue ?? (value.kind === 'video' ? 'Checking codec…' : '')}`;
    if (!issue && value.kind === 'video') {
      try {
        if (!await host.codec(value.format, context.width, context.height, value.fps)) issue = 'Codec unavailable for this resolution and frame rate in this browser.';
      } catch (error) {
        issue = `Codec check failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    if (version !== generation) return false;
    const current = host.context();
    if (JSON.stringify(context) !== JSON.stringify(current)) {
      issue = 'The context changed during the check. Check the options again.';
    }
    capabilities.textContent = `${details}${issue ? ` ${issue}` : ' Available.'}`;
    submit.disabled = running || !!issue;
    return !issue;
  };
  const setFormats = (): void => {
    format.replaceChildren(...formats[kind.value as ExportKind].map(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      return option;
    }));
  };
  kind.addEventListener('change', () => { setFormats(); void refresh(); });
  form.addEventListener('input', event => { if (event.target !== resolution) void refresh(); });
  resolution.addEventListener('change', () => {
    if (running) return;
    const size = parseResolution(resolution.value) ?? 128;
    void (async () => {
      running = true;
      resizing = true;
      close.disabled = submit.disabled = resolution.disabled = true;
      for (const control of [kind, format, name, start, end, fps, samples]) control.disabled = true;
      status.textContent = 'Changing render resolution…';
      try {
        await host.resize(size);
        status.textContent = 'Render resolution changed.';
      } catch (error) {
        status.textContent = `Failed to change resolution: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        running = false;
        resizing = false;
        close.disabled = false;
        void refresh();
      }
    })();
  });
  get<HTMLButtonElement>('open-export').onclick = () => {
    if (!running) {
      const timeline = host.context().timeline;
      if (timeline) {
        if (timeline.end > timeline.start) { start.value = String(timeline.start); end.value = String(timeline.end); }
        fps.value = String(timeline.fps);
      }
      status.textContent = '';
      setFormats();
    }
    dialog.showModal();
    void refresh();
    contextTimer = setInterval(() => {
      if (!running && JSON.stringify(host.context()) !== contextKey) void refresh();
    }, 1000);
  };
  dialog.addEventListener('close', () => {
    if (contextTimer !== undefined) clearInterval(contextTimer);
    contextTimer = undefined;
    generation++;
  });
  get<HTMLButtonElement>('open-export').disabled = false;
  const openButton = host.openButton ?? get<HTMLButtonElement>('mobile-export');
  openButton.disabled = false;
  openButton.onclick = () => get<HTMLButtonElement>('open-export').click();
  close.onclick = () => { if (!resizing) dialog.close(); };
  get<HTMLButtonElement>('export-tasks').onclick = () => {
    if (resizing) return;
    dialog.close();
    document.getElementById('open-tasks')?.click();
  };
  dialog.addEventListener('cancel', event => { if (resizing) event.preventDefault(); });
  const stop = (): void => {
    controller?.abort();
    cancel.disabled = true;
    status.textContent = 'Cancelling…';
    task?.update({ progress: status.textContent, actions: [] });
  };
  cancel.onclick = stop;
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (running) return;
    void (async () => {
      running = true;
      submit.disabled = true;
      try {
        if (!await refresh()) return;
        const value = request();
        controller = new AbortController();
        task = host.tasks?.create(`Export ${value.kind} — ${value.name}.${value.format}`,
          value.kind === 'video' ? 'Can be stopped; resuming a partial file is not supported. Restart from Export.'
            : 'This operation cannot be interrupted; restart from Export.');
        task?.update({ state: 'running', progress: 'Exporting…',
          actions: value.kind === 'video' ? [{ label: 'Stop', run: stop }] : [] });
        cancel.hidden = value.kind !== 'video';
        cancel.disabled = false;
        status.textContent = 'Exporting…';
        await host.run(value, controller.signal);
        status.textContent = `Export complete: download of ${value.name}.${value.format} started.`;
        task?.update({ state: 'finished', progress: '', result: status.textContent });
      } catch (error) {
        status.textContent = controller?.signal.aborted ? 'Video export cancelled; no file downloaded.'
          : `Export failed: ${error instanceof Error ? error.message : String(error)}`;
        task?.update({ state: controller?.signal.aborted ? 'stopped' : 'error', progress: '', result: status.textContent });
      } finally {
        task = undefined;
        controller = undefined;
        running = false;
        close.disabled = false;
        cancel.hidden = true;
        void refresh();
      }
    })();
  });
  return message => {
    if (running && message) {
      status.textContent = message;
      task?.update({ progress: message });
    }
  };
}
import type { TaskCenter, TaskHandle } from './tasks.ts';
import { parseResolution, resolutionOf, type ViewerResolution } from '../render/resolutions.ts';

