// Traces a range of a room's sound rays off the main thread (room-acoustics-workers.ts).
import { traceRoomRays, type AcousticMesh, type RoomOptions } from './room-acoustics.ts';

interface Request { id: number; meshes: AcousticMesh[]; options: RoomOptions; first: number; count: number }

self.onmessage = (event: MessageEvent<Request>) => {
  const { id, meshes, options, first, count } = event.data;
  try {
    const { histogram, escaped } = traceRoomRays(meshes, options, first, count);
    (self as unknown as Worker).postMessage({ id, histogram, escaped }, histogram.map(band => band.buffer));
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
