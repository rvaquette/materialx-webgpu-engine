import type { ViewerStatus } from '../render/viewer.ts';
import type { TaskState } from './tasks.ts';

export function interactiveTaskState(
  status: ViewerStatus | undefined, stopped: boolean, deviceLost: boolean, resultReady: boolean, completionError: boolean,
): TaskState {
  if (deviceLost || completionError || status?.fallback || (status?.backend !== 'raster' && status?.pathTracer === 'error')) return 'error';
  if (!status || (status.backend !== 'raster' && status.pathTracer !== 'ready')) return 'queued';
  if (status.backend === 'raster') return 'running';
  if (stopped) return 'stopped';
  if (status.pathTracingProgress?.stopReason) return resultReady ? 'finished' : 'running';
  return status.pathTracingPaused ? 'paused' : 'running';
}

export function describeInteractiveRender(status: ViewerStatus | undefined, stopped: boolean): string {
  if (!status) return 'Rendu interactif : initialisation…';
  if (status.fallback) return `Rendu interactif : raster de remplacement — ${status.fallback.reason}`;
  if (status.backend === 'raster') return 'Rendu interactif : raster';
  const backend = status.backend === 'disney' ? 'Disney' : 'path tracing';
  if (status.pathTracer !== 'ready') {
    const phase = status.pathTracer === 'error' ? 'erreur' : status.pathTracer === 'compiling' ? 'compilation' : 'préparation';
    return `Rendu interactif : ${backend} — ${phase}`;
  }
  const unit = status.backend === 'pathtracing' && status.pathTracingAdaptive ? 'balayages' : 'spp';
  const reason = status.pathTracingProgress?.stopReason;
  const phase = stopped ? 'arrêté' : reason === 'convergence' ? 'convergence atteinte'
    : reason === 'time-budget' ? 'budget atteint' : status.pathTracingPaused ? 'en pause' : 'en cours';
  const elapsed = status.pathTracingProgress ? ` · ${status.pathTracingProgress.elapsedSeconds.toFixed(1)} s` : '';
  const estimates = [
    status.pathTracingLimits.stopOnConvergence ? status.pathTracingMetrics?.convergenceRemainingSeconds : undefined,
    status.pathTracingMetrics?.budgetRemainingSeconds,
  ]
    .filter((value): value is number => value !== undefined && Number.isFinite(value) && value >= 0);
  const remaining = estimates.length ? Math.min(...estimates) : undefined;
  const estimate = remaining === undefined || reason || status.pathTracingPaused || stopped ? '' : ` · ~${Math.ceil(remaining)} s restantes`;
  return `Rendu interactif : ${backend} — ${phase} · ${status.samples} ${unit}${elapsed}${estimate}`;
}

export class RenderControls {
  readonly #output: HTMLOutputElement;
  readonly #pause: HTMLButtonElement;
  readonly #stop: HTMLButtonElement;
  readonly #restart: HTMLButtonElement;
  readonly #notice: HTMLElement;
  #previous: ViewerStatus | undefined;

  constructor(root: HTMLElement, actions: { pause(): void; stop(): void; restart(): void }) {
    const output = root.querySelector<HTMLOutputElement>('#render-progress');
    const pause = root.querySelector<HTMLButtonElement>('#render-pause');
    const stop = root.querySelector<HTMLButtonElement>('#render-stop');
    const restart = root.querySelector<HTMLButtonElement>('#render-restart');
    const notice = root.querySelector<HTMLElement>('#render-notice');
    if (!output || !pause || !stop || !restart || !notice) throw new Error('Commandes du rendu interactif manquantes.');
    this.#output = output;
    this.#pause = pause;
    this.#stop = stop;
    this.#restart = restart;
    this.#notice = notice;
    pause.addEventListener('click', actions.pause);
    stop.addEventListener('click', actions.stop);
    restart.addEventListener('click', actions.restart);
  }

  update(status: ViewerStatus | undefined, stopped: boolean, busy: boolean): void {
    const previous = this.#previous;
    if (status && previous && previous.backend !== 'raster' && previous.samples > 1
      && (status.backend !== previous.backend || status.samples <= 1)) {
      this.#notice.textContent = 'Accumulation réinitialisée après une modification ou une relance.';
      this.#notice.hidden = false;
    }
    this.#previous = status;
    this.#output.textContent = describeInteractiveRender(status, stopped);
    const available = !!status && status.backend !== 'raster' && status.pathTracer === 'ready' && !status.fallback && !busy;
    this.#pause.disabled = !available || stopped || !!status?.pathTracingProgress?.stopReason;
    this.#pause.textContent = status?.pathTracingPaused ? 'Reprendre' : 'Pause';
    this.#stop.disabled = !available || stopped;
    this.#restart.disabled = !available;
  }
}
