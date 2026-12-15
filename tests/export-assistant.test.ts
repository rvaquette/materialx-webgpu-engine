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
    expect(exportIssue(video, { ...context, busy: true }, true)).toContain('busy');
  });

  it('validates time codes and frame count with the scene timebase', () => {
    expect(exportIssue({ ...video, end: 0 }, context, true)).toContain('end');
    expect(exportIssue({ ...video, fps: 121 }, context, true)).toContain('rate');
    expect(exportIssue({ ...video, end: 10801, fps: 24 }, context, true)).toContain('10800');
    expect(exportIssue({ ...video, end: 10800, fps: 24 }, context, true)).toBeUndefined();
    expect(exportIssue({ ...video, end: 10368, fps: 25 }, context, true)).toBeUndefined();
    expect(exportIssue({ ...video, end: 10368.2, fps: 25 }, context, true)).toContain('10800');
    expect(exportIssue({ ...video, end: 4500, fps: 24 }, { ...context, timeline: { start: 0, end: 24, fps: 48 } }, true)).toBeUndefined();
  });

  it('validates relevant quality, formats and safe names', () => {
    const image = { ...video, kind: 'image' as const, format: 'png', samples: 0 };
    expect(exportIssue(image, { ...context, backend: 'pathtracing' }, true)).toContain('Samples');
    expect(exportIssue(image, context, true)).toBeUndefined();
    expect(exportIssue({ ...video, name: '../image' }, context, true)).toContain('name');
    expect(exportIssue({ ...video, format: 'png' }, context, true)).toContain('format');
    expect(exportIssue({ ...video, kind: 'scene', format: 'usd.zip' }, context, false)).toBeUndefined();
  });

  it('only allows a Disney PNG after the first ready frame', () => {
    const image: ExportRequest = { ...video, kind: 'image', format: 'png' };
    const disney: ExportContext = { ...context, backend: 'disney' };
    expect(exportIssue(image, disney, true)).toContain('preparing');
    expect(exportIssue(image, { ...disney, disneyState: 'compiling' }, true)).toContain('preparing');
    expect(exportIssue(image, { ...disney, disneyState: 'error' }, true)).toContain('failed');
    expect(exportIssue(image, { ...disney, disneyState: 'ready', disneySamples: 0 }, true)).toContain('first frame');
    expect(exportIssue(image, { ...disney, disneyState: 'ready', disneySamples: 1 }, true)).toBeUndefined();
    expect(exportIssue({ ...video, kind: 'scene', format: 'glb' }, disney, true)).toBeUndefined();
  });
});
