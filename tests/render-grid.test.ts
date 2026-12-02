import { afterEach, describe, expect, it, vi } from 'vitest';
import { GridAccumulator, RenderGrid, gridBatches, type GridContribution } from '../src/render-grid.ts';

const store = vi.hoisted(() => new Map<string, GridContribution>());
vi.mock('idb', () => ({ openDB: async () => ({
  get: async (_store: string, key: string) => store.get(key),
  put: async (_store: string, value: GridContribution, key: string) => { store.set(key, structuredClone(value)); },
  delete: async (_store: string, key: string) => { store.delete(key); },
  close: () => {},
}) }));

const hash = 'a'.repeat(64);
function contribution(offset: number, samples: number, color = 2): GridContribution {
  return { width: 1, height: 1, sampleOffset: offset, samples, sceneHash: hash,
    exposure: 0, tonemap: 'reinhard', values: new Float32Array([color, color, color, 1]) };
}

afterEach(() => { vi.unstubAllGlobals(); store.clear(); });

describe('grid HDR assembly', () => {
  it('weights uneven batches in HDR before tonemapping and ignores duplicate batches', () => {
    const image = new GridAccumulator(1, 1, 4);
    expect(image.add(contribution(0, 3, 2))).toBe(true);
    expect(image.add(contribution(0, 3, 2))).toBe(false);
    expect(image.complete).toBe(false);
    image.add(contribution(3, 1, 6));
    expect(image.samples).toBe(4);
    expect(image.complete).toBe(true);
    expect(Array.from(image.linear())).toEqual([3, 3, 3]);
    expect(image.rgba()[0]).toBe(225);
  });

  it('rejects overlapping ranges, changed scenes, truncated and non-finite contributions without changing the image', () => {
    const image = new GridAccumulator(1, 1, 4);
    image.add(contribution(0, 2));
    expect(() => image.add(contribution(1, 2))).toThrow(/superposées/);
    expect(() => image.add({ ...contribution(2, 2), sceneHash: 'b'.repeat(64) })).toThrow(/différents/);
    expect(() => image.add({ ...contribution(2, 2), values: new Float32Array([1]) })).toThrow(/invalide/);
    expect(() => image.add({ ...contribution(2, 2), values: new Float32Array([NaN, 1, 1, 1]) })).toThrow(/non finie/);
    expect(image.samples).toBe(2);
  });

  it('creates exact disjoint ranges including the last partial batch', () => {
    expect(gridBatches(7, 3)).toEqual([{ sampleOffset: 0, samples: 3 }, { sampleOffset: 3, samples: 3 }, { sampleOffset: 6, samples: 1 }]);
    expect(() => gridBatches(0, 3)).toThrow();
  });
});

function stream(value: GridContribution, done = true): Response {
  const data = btoa(String.fromCharCode(...new Uint8Array(value.values.buffer)));
  const events = `event: job\ndata: {"id":"12345678-1234-1234-1234-123456789abc"}\n\n` +
    `event: contribution\ndata: ${JSON.stringify({ ...value, values: undefined, data })}\n\n` +
    (done ? 'event: done\ndata: {"ok":true}\n\n' : '');
  return new Response(events, { headers: { 'Content-Type': 'text/event-stream' } });
}

function options() {
  return { workers: [{ url: 'http://localhost:8001', token: '' }, { url: 'http://localhost:8002', token: '' }],
    width: 1, height: 1, samples: 2, batchSize: 1, resume: false };
}

describe('grid scheduling and recovery', () => {
  it('reassigns a late failed batch after another worker finishes, and resumes without re-rendering completed batches', async () => {
    let renders = 0;
    const offsets: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init?: RequestInit) => {
      if (url.pathname === '/status') return Response.json({ grid: { protocol: 1, buildHash: hash, maxDimension: 2048, gpu: {} } });
      const request = JSON.parse(String(init?.body)) as { sampleOffset: number; samples: number };
      renders++;
      offsets.push(request.sampleOffset);
      if (url.port === '8002') {
        await new Promise(resolve => setTimeout(resolve, 30));
        throw new Error('worker disconnected');
      }
      return stream(contribution(request.sampleOffset, request.samples));
    }));
    const log = vi.fn();
    const first = new RenderGrid(options(), () => {}, log);
    expect((await first.run('setup')).complete).toBe(true);
    expect(offsets).toEqual([0, 1, 1]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('réattribué'));
    const resumed = new RenderGrid({ ...options(), resume: true }, () => {}, log);
    expect((await resumed.run('setup')).samples).toBe(2);
    expect(renders).toBe(3);
  });

  it('does not commit a contribution if the stream is interrupted before done', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init?: RequestInit) => {
      if (url.pathname === '/status') return Response.json({ grid: { protocol: 1, buildHash: hash, maxDimension: 2048, gpu: {} } });
      const request = JSON.parse(String(init?.body)) as { sampleOffset: number };
      return stream(contribution(request.sampleOffset, 1), false);
    }));
    const grid = new RenderGrid(options(), () => {}, () => {});
    await expect(grid.run('setup')).rejects.toThrow(/incomplète/);
    expect(grid.accumulator.samples).toBe(0);
    expect(store.size).toBe(0);
  });

  it('refuses different builds before rendering any work', async () => {
    const fetcher = vi.fn(async (url: URL) => Response.json({
      grid: { protocol: 1, buildHash: url.port === '8001' ? hash : 'b'.repeat(64), maxDimension: 2048, gpu: {} },
    }));
    vi.stubGlobal('fetch', fetcher);
    await expect(new RenderGrid(options(), () => {}, () => {}).run('setup')).rejects.toThrow(/builds/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('cancels paused scheduling without submitting another batch', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ grid: { protocol: 1, buildHash: hash, maxDimension: 2048, gpu: {} } })));
    const grid = new RenderGrid(options(), () => {}, () => {});
    await grid.control('pause');
    const run = grid.run('setup');
    grid.cancel();
    await expect(run).rejects.toThrow(/annulé/);
  });
});
