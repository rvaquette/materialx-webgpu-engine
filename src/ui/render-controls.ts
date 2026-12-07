import type { ViewerStatus } from '../render/viewer.ts';
import type { TaskState } from './tasks.ts';
import { ICON_BUTTON_STYLE, setIconButton } from './icons.ts';

export function interactiveTaskState(
  status: ViewerStatus | undefined, stopped: boolean, deviceLost: boolean, resultReady: boolean, completionError: boolean,
): TaskState {
  if (deviceLost || completionError || status?.fallback || (status?.backend !== 'raster' && status?.pathTracer === 'error')) return 'error';
  if (!status || (status.backend !== 'raster' && status.pathTracer !== 'ready')) return 'queued';
  if (stopped) return 'stopped';
  if (status.backend === 'raster') return 'running';
  if (status.pathTracingProgress?.stopReason) return resultReady ? 'finished' : 'running';
  return status.pathTracingPaused ? 'paused' : 'running';
}

export function describeInteractiveRender(status: ViewerStatus | undefined, stopped: boolean): string {
  if (!status) return 'Interactive render: initializing…';
  if (status.fallback) return `Interactive render: raster fallback — ${status.fallback.reason}`;
  if (status.backend === 'raster') return `Interactive render: raster${stopped ? ' — stopped' : ''}`;
  const backend = status.backend === 'disney' ? 'Disney' : 'path tracing';
  if (status.pathTracer !== 'ready') {
    const phase = status.pathTracer === 'error' ? 'error' : status.pathTracer === 'compiling' ? 'compiling' : 'preparing';
    return `Interactive render: ${backend} — ${phase}`;
  }
  const unit = status.backend === 'pathtracing' && status.pathTracingAdaptive ? 'sweeps' : 'spp';
  const reason = status.pathTracingProgress?.stopReason;
  const phase = stopped ? 'stopped' : reason === 'convergence' ? 'converged'
    : reason === 'time-budget' ? 'budget reached' : status.pathTracingPaused ? 'paused' : 'running';
  const elapsed = status.pathTracingProgress ? ` · ${status.pathTracingProgress.elapsedSeconds.toFixed(1)} s` : '';
  const estimates = [
    status.pathTracingLimits.stopOnConvergence ? status.pathTracingMetrics?.convergenceRemainingSeconds : undefined,
    status.pathTracingMetrics?.budgetRemainingSeconds,
  ]
    .filter((value): value is number => value !== undefined && Number.isFinite(value) && value >= 0);
  const remaining = estimates.length ? Math.min(...estimates) : undefined;
  const estimate = remaining === undefined || reason || status.pathTracingPaused || stopped ? '' : ` · ~${Math.ceil(remaining)} s remaining`;
  return `Interactive render: ${backend} — ${phase} · ${status.samples} ${unit}${elapsed}${estimate}`;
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
    if (!output || !pause || !stop || !restart || !notice) throw new Error('Interactive render controls are missing.');
    this.#output = output;
    this.#pause = pause;
    this.#stop = stop;
    this.#restart = restart;
    this.#notice = notice;
    if (!document.getElementById('mx-render-controls-style')) {
      document.head.append(Object.assign(document.createElement('style'), { id: 'mx-render-controls-style', textContent: ICON_BUTTON_STYLE }));
    }
    setIconButton(pause, 'pause', 'Pause interactive accumulation', 'Pause');
    setIconButton(stop, 'stop', 'Stop interactive rendering; restarting clears accumulation', 'Stop');
    setIconButton(restart, 'restart', 'Clear accumulation and restart', 'Restart');
    pause.addEventListener('click', actions.pause);
    stop.addEventListener('click', actions.stop);
    restart.addEventListener('click', actions.restart);
  }

  update(status: ViewerStatus | undefined, stopped: boolean, busy: boolean): void {
    const previous = this.#previous;
    if (status && previous && previous.backend !== 'raster' && previous.samples > 1
      && (status.backend !== previous.backend || status.samples <= 1)) {
      this.#notice.textContent = 'Accumulation reset after a change or restart.';
      this.#notice.hidden = false;
    }
    this.#previous = status;
    this.#output.textContent = describeInteractiveRender(status, stopped);
    const available = !!status && (status.backend === 'raster' || status.pathTracer === 'ready') && !status.fallback && !busy;
    this.#pause.disabled = !available || status?.backend === 'raster' || stopped || !!status?.pathTracingProgress?.stopReason;
    const paused = !!status?.pathTracingPaused;
    const pauseLabel = paused ? 'Resume interactive accumulation' : 'Pause interactive accumulation';
    if (this.#pause.getAttribute('aria-label') !== pauseLabel) {
      setIconButton(this.#pause, paused ? 'play' : 'pause', pauseLabel, paused ? 'Resume' : 'Pause');
    }
    this.#stop.disabled = !available || stopped;
    this.#restart.disabled = !available;
  }
}
