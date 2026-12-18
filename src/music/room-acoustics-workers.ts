// Room acoustics on several cores: the rays are split among Web Workers (room-acoustics-worker.ts)
// and their energy added up. Each ray has its own random sequence, so the response is the same as one
// pass on the main thread, which is also the fallback without workers (tests, restricted hosts).
import { roomResponse, traceRoom, type AcousticMesh, type RoomOptions, type RoomRays, type RoomResponse, ROOM_DEFAULTS } from './room-acoustics.ts';

/** Rays per worker below which splitting costs more than it saves. */
const MIN_RAYS_PER_WORKER = 500;

function traceInWorker(meshes: readonly AcousticMesh[], options: RoomOptions, first: number, count: number): Promise<RoomRays> {
  const worker = new Worker(new URL('./room-acoustics-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<RoomRays>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<{ error?: string } & Partial<RoomRays>>) => {
      const { histogram, escaped, error } = event.data;
      if (error !== undefined || !histogram || escaped === undefined) reject(new Error(error ?? 'Room acoustics worker failed.'));
      else resolve({ histogram, escaped });
    };
    worker.onerror = event => {
      event.preventDefault();
      reject(new Error(`Room acoustics worker failed: ${event.message}`));
    };
    worker.postMessage({ id: 0, meshes, options, first, count });
  }).finally(() => worker.terminate());
}

/** traceRoom split among up to `workers` Web Workers (default: the cores but one, at most 8). */
export async function traceRoomInWorkers(meshes: readonly AcousticMesh[], options: RoomOptions,
  workers = Math.min(8, Math.max(1, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1))): Promise<RoomResponse> {
  const rays = Math.max(1, Math.round(options.rays ?? ROOM_DEFAULTS.rays));
  const parts = Math.min(workers, Math.floor(rays / MIN_RAYS_PER_WORKER));
  if (typeof Worker === 'undefined' || parts < 2) return traceRoom(meshes, options);
  const share = Math.ceil(rays / parts);
  try {
    const traced = await Promise.all(Array.from({ length: parts }, (_, i) => traceInWorker(meshes, options, i * share, share)));
    return roomResponse(meshes, options, traced);
  } catch {
    // A worker that cannot load (CSP, packaging) leaves the work to this thread.
    return traceRoom(meshes, options);
  }
}
