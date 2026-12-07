import { describe, expect, it } from 'vitest';
import type { ViewerStatus } from '../src/render/viewer.ts';
import { describeInteractiveRender, interactiveTaskState } from '../src/ui/render-controls.ts';

function status(changes: Partial<ViewerStatus> = {}): ViewerStatus {
  return {
    backend: 'pathtracing', pathTracer: 'ready', pathTracingPaused: false,
    rasterQuality: 'interactive', environmentEnabled: true, pathTracingDenoise: false,
    pathTracingAdaptive: false, pathTracingView: 'beauty', denoiser: { state: 'off' },
    pathTracingLimits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.05 },
    drawCount: 1, passes: [], samples: 32, warnings: 0,
    pathTracingProgress: { elapsedSeconds: 5, stopReason: undefined },
    ...changes,
  };
}

describe('interactive render status', () => {
  it('distinguishes paused, stopped and converged accumulations', () => {
    expect(describeInteractiveRender(status({ pathTracingPaused: true }), false)).toContain('paused · 32 spp');
    expect(describeInteractiveRender(status({ pathTracingPaused: true }), true)).toContain('stopped · 32 spp');
    expect(describeInteractiveRender(status({
      pathTracingProgress: { elapsedSeconds: 5, stopReason: 'convergence' },
    }), false)).toContain('converged');
  });

  it('uses sweep units and shows an estimate only while running', () => {
    const adaptive = status({ pathTracingAdaptive: true, pathTracingMetrics: { budgetRemainingSeconds: 12.2, convergenceRemainingSeconds: 1 } });
    expect(describeInteractiveRender(adaptive, false)).toContain('32 sweeps · 5.0 s · ~13 s remaining');
    expect(describeInteractiveRender({ ...adaptive, pathTracingPaused: true }, false)).not.toContain('remaining');
  });

  it('reports a stopped raster render independently of path-tracer readiness', () => {
    const raster = status({ backend: 'raster', pathTracer: 'idle', samples: 0 });
    expect(describeInteractiveRender(raster, false)).toBe('Interactive render: raster');
    expect(describeInteractiveRender(raster, true)).toBe('Interactive render: raster — stopped');
    expect(interactiveTaskState(raster, true, false, false, false)).toBe('stopped');
    expect(interactiveTaskState(raster, false, false, false, false)).toBe('running');
  });

  it('identifies raster fallback and does not invent a Disney duration', () => {
    expect(describeInteractiveRender(status({
      fallback: { from: 'pathtracing', to: 'raster', reason: 'insufficient memory' },
    }), false)).toContain('raster fallback — insufficient memory');
    const { pathTracingProgress: _progress, ...disney } = status({ backend: 'disney' });
    expect(describeInteractiveRender(disney, false))
      .toBe('Interactive render: Disney — running · 32 spp');
  });

  it('only completes an interactive task after the GPU result is ready', () => {
    const converged = status({ pathTracingProgress: { elapsedSeconds: 5, stopReason: 'convergence' } });
    expect(interactiveTaskState(converged, false, false, false, false)).toBe('running');
    expect(interactiveTaskState(converged, false, false, true, false)).toBe('finished');
    expect(interactiveTaskState(converged, false, false, false, true)).toBe('error');
    expect(interactiveTaskState(converged, true, false, true, false)).toBe('stopped');
    expect(interactiveTaskState(status({ backend: 'raster', pathTracer: 'error' }), false, false, false, false)).toBe('running');
    expect(interactiveTaskState(status({ pathTracingPaused: true }), false, false, false, false)).toBe('paused');
    expect(interactiveTaskState(status(), false, true, false, false)).toBe('error');
  });
});
