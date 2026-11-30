import { describe, expect, it } from 'vitest';
import { exportIssue, type ExportContext, type ExportRequest } from '../src/ui/export-assistant.ts';

const context: ExportContext = {
  backend: 'raster', width: 512, height: 512, outputFormat: 'bgra8unorm', busy: false,
  timeline: { start: 0, end: 24, fps: 24 },
};
const video: ExportRequest = { kind: 'video', format: 'mp4', name: 'animation', samples: 32, start: 0, end: 24, fps: 24 };

describe('export preflight', () => {
  it('rejects unsupported backends, fallback, browser and GPU capture formats', () => {
    expect(exportIssue(video, { ...context, backend: 'disney' }, true)).toContain('Disney');
    expect(exportIssue(video, { ...context, fallback: 'mémoire' }, true)).toContain('mémoire');
    expect(exportIssue(video, context, false)).toContain('OffscreenCanvas');
    expect(exportIssue(video, { ...context, outputFormat: 'rgba16float' }, true)).toContain('GPU');
    expect(exportIssue(video, { ...context, busy: true }, true)).toContain('occupé');
  });

  it('validates time codes and frame count with the scene timebase', () => {
    expect(exportIssue({ ...video, end: 0 }, context, true)).toContain('fin');
    expect(exportIssue({ ...video, fps: 121 }, context, true)).toContain('fréquence');
    expect(exportIssue({ ...video, end: 3601, fps: 24 }, context, true)).toContain('3600');
    expect(exportIssue({ ...video, end: 3600, fps: 24 }, context, true)).toBeUndefined();
    expect(exportIssue({ ...video, end: 3600, fps: 24 }, { ...context, timeline: { start: 0, end: 24, fps: 48 } }, true)).toBeUndefined();
  });

  it('validates relevant quality, formats and safe names', () => {
    const image = { ...video, kind: 'image' as const, format: 'png', samples: 0 };
    expect(exportIssue(image, { ...context, backend: 'pathtracing' }, true)).toContain('échantillons');
    expect(exportIssue(image, context, true)).toBeUndefined();
    expect(exportIssue({ ...video, name: '../image' }, context, true)).toContain('nom');
    expect(exportIssue({ ...video, format: 'png' }, context, true)).toContain('Format');
    expect(exportIssue({ ...video, kind: 'scene', format: 'usd.zip' }, context, false)).toBeUndefined();
  });

  it('only allows a Disney PNG after the first ready frame', () => {
    const image: ExportRequest = { ...video, kind: 'image', format: 'png' };
    const disney: ExportContext = { ...context, backend: 'disney' };
    expect(exportIssue(image, disney, true)).toContain('préparation');
    expect(exportIssue(image, { ...disney, disneyState: 'compiling' }, true)).toContain('préparation');
    expect(exportIssue(image, { ...disney, disneyState: 'error' }, true)).toContain('erreur');
    expect(exportIssue(image, { ...disney, disneyState: 'ready', disneySamples: 0 }, true)).toContain('première image');
    expect(exportIssue(image, { ...disney, disneyState: 'ready', disneySamples: 1 }, true)).toBeUndefined();
    expect(exportIssue({ ...video, kind: 'scene', format: 'glb' }, disney, true)).toBeUndefined();
  });
});
