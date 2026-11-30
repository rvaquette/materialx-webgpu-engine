export type ExportKind = 'image' | 'video' | 'scene';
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
  scene: [['glb', 'glTF binaire (.glb)'], ['usd.zip', 'USD et matériaux (.usd.zip)']],
};

export function fileNameIssue(name: string): string | undefined {
  if (!name.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /^\.+$/.test(name.trim())) return 'Choisissez un nom de fichier valide, sans chemin.';
  return;
}

export function disneyImageIssue(state: ExportContext['disneyState'], samples: number | undefined): string | undefined {
  if (state === 'error') return 'Le traceur Disney est en erreur ; l’image n’est pas disponible.';
  if (state !== 'ready') return 'Le traceur Disney est en préparation ; attendez qu’il soit prêt.';
  if (!(samples !== undefined && samples > 0)) return 'Le traceur Disney est prêt ; attendez la première image.';
  return;
}

export function exportIssue(request: ExportRequest, context: ExportContext, offscreen: boolean): string | undefined {
  if (context.busy) return 'Le viewer est occupé ou le périphérique est perdu.';
  if (!formats[request.kind]?.some(([format]) => format === request.format)) return 'Format d’export inconnu.';
  const nameIssue = fileNameIssue(request.name);
  if (nameIssue) return nameIssue;
  if (request.kind === 'scene') return;
  if (context.fallback) return `Le rendu utilise un raster de remplacement : ${context.fallback}`;
  if (request.kind === 'image' && context.backend === 'disney') {
    const issue = disneyImageIssue(context.disneyState, context.disneySamples);
    if (issue) return issue;
  }
  if ((request.kind === 'video' || context.backend === 'raster' || context.backend === 'pathtracing') &&
      context.outputFormat !== 'rgba8unorm' && context.outputFormat !== 'bgra8unorm') return `Format GPU non pris en charge : ${context.outputFormat}.`;
  if ((request.kind === 'video' || context.backend === 'raster' || context.backend === 'pathtracing') && !offscreen) {
    return 'Ce navigateur ne prend pas en charge OffscreenCanvas, requis pour cette capture.';
  }
  if ((request.kind === 'image' && context.backend === 'pathtracing') || (request.kind === 'video' && context.backend === 'pathtracing')) {
    if (!Number.isSafeInteger(request.samples) || request.samples < 1) return 'Les échantillons doivent être un entier positif.';
  }
  if (request.kind === 'video') {
    if (context.backend !== 'raster' && context.backend !== 'pathtracing') return 'La vidéo exige le backend raster ou path tracing ; Disney n’est pas pris en charge.';
    if (!Number.isFinite(request.start) || !Number.isFinite(request.end) || request.end <= request.start) return 'La fin doit être supérieure au début.';
    if (!Number.isFinite(request.fps) || request.fps <= 0 || request.fps > 120) return 'La fréquence doit être supérieure à 0 et au plus 120 i/s.';
    const count = Math.ceil((request.end - request.start) * request.fps / (context.timeline?.fps ?? 24));
    if (!Number.isSafeInteger(count) || count < 1 || count > 3600) return 'La vidéo doit contenir entre 1 et 3600 images.';
  }
  return;
}

export interface ExportAssistantHost {
  tasks?: TaskCenter;
  context(): ExportContext;
  resize(size: number | '1024x768'): Promise<void>;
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
    resolution.value = context.width === 1024 && context.height === 768 ? '1024x768' : String(context.width);
    resolution.disabled = running || get('export-resolution-label').hidden || context.busy;
    const details = value.kind === 'video'
      ? `Backend ${context.backend}. Vidéo sans audio, ${value.format === 'mp4' ? 'AVC/H.264' : 'VP9'}, débit fixe 8 Mbit/s ; encodage en mémoire, 3600 images maximum. Les temps utilisent ${context.timeline?.fps ?? 24} codes/s.`
      : value.kind === 'image'
        ? `Backend ${context.backend}. PNG : ${context.backend === 'pathtracing' ? 'capture recalculée aux échantillons choisis' : 'rendu actuel, qualité des réglages de rendu'}.`
        : `Scène visible à l’instant courant, matériaux cuits ; fidélité complète des shaders non garantie.${value.format === 'glb'
          ? ' Le GLB ne conserve pas l’éclairage ambiant ni les animations : seule la direction actuelle de la lumière principale est exportée.'
          : ' L’USD conserve les échantillons des lumières de la scène source quand ils existent ; les modifications interactives et les animations de géométrie ne sont pas garanties.'}`;
    let issue = exportIssue(value, context, captureAvailable());
    submit.disabled = true;
    capabilities.textContent = `${details} ${issue ?? (value.kind === 'video' ? 'Vérification du codec…' : '')}`;
    if (!issue && value.kind === 'video') {
      try {
        if (!await host.codec(value.format, context.width, context.height, value.fps)) issue = 'Codec indisponible pour cette résolution et cette fréquence dans ce navigateur.';
      } catch (error) {
        issue = `Vérification du codec impossible : ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    if (version !== generation) return false;
    const current = host.context();
    if (JSON.stringify(context) !== JSON.stringify(current)) {
      issue = 'Le contexte a changé pendant la vérification. Vérifiez à nouveau les options.';
    }
    capabilities.textContent = `${details}${issue ? ` ${issue}` : ' Disponible.'}`;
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
    const size = resolution.value === '1024x768' ? '1024x768' : Number(resolution.value);
    void (async () => {
      running = true;
      resizing = true;
      close.disabled = submit.disabled = resolution.disabled = true;
      for (const control of [kind, format, name, start, end, fps, samples]) control.disabled = true;
      status.textContent = 'Changement de résolution du rendu…';
      try {
        await host.resize(size);
        status.textContent = 'Résolution du rendu modifiée.';
      } catch (error) {
        status.textContent = `Échec du changement de résolution : ${error instanceof Error ? error.message : String(error)}`;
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
  const mobileExport = get<HTMLButtonElement>('mobile-export');
  mobileExport.disabled = false;
  mobileExport.onclick = () => get<HTMLButtonElement>('open-export').click();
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
    status.textContent = 'Annulation en cours…';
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
          value.kind === 'video' ? 'Arrêt possible ; la reprise du fichier partiel n’est pas disponible. Relancer depuis Exporter.'
            : 'Cette opération ne peut pas être interrompue ; relancer depuis Exporter.');
        task?.update({ state: 'running', progress: 'Export en cours…',
          actions: value.kind === 'video' ? [{ label: 'Arrêter', run: stop }] : [] });
        cancel.hidden = value.kind !== 'video';
        cancel.disabled = false;
        status.textContent = 'Export en cours…';
        await host.run(value, controller.signal);
        status.textContent = `Export terminé : téléchargement de ${value.name}.${value.format} lancé.`;
        task?.update({ state: 'finished', progress: '', result: status.textContent });
      } catch (error) {
        status.textContent = controller?.signal.aborted ? 'Export vidéo annulé ; aucun fichier téléchargé.'
          : `Échec de l’export : ${error instanceof Error ? error.message : String(error)}`;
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

