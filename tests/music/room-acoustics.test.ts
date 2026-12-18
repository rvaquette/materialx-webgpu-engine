import { describe, expect, it } from 'vitest';
import { buildBvh } from '../../src/geometry/bvh.ts';
import {
  acousticMaterial, reverberationTime, roomImpulseResponse, ROOM_BIN_SECONDS, surfaceAcoustics, traceRoom, type AcousticMaterial, type AcousticMesh,
} from '../../src/music/room-acoustics.ts';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Closed box [0, size] (12 triangles) with one material. */
function box(size: readonly [number, number, number], material: AcousticMaterial): AcousticMesh {
  const [x, y, z] = size;
  const positions = new Float32Array([0, 0, 0, x, 0, 0, x, y, 0, 0, y, 0, 0, 0, z, x, 0, z, x, y, z, 0, y, z]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]);
  return { positions, indices, bvh: buildBvh(positions, indices), transform: IDENTITY, material };
}

const uniform = (alpha: number): AcousticMaterial => ({ absorption: [alpha, alpha, alpha], scattering: 0.3 });

describe('room acoustics', () => {
  it('decays like Sabine and Eyring predict in a closed room, longer in a bigger one', () => {
    // 10 × 4 × 6 m, absorption 0.1: Eyring 0.161 V / (-S ln(1 - α) + 4 m V) ≈ 1.43 s at 1 kHz with the air.
    const size = [10, 4, 6] as const;
    const volume = 240, surface = 248;
    const room = traceRoom([box(size, uniform(0.1))], { source: [3, 1.5, 2], listener: [7, 1.6, 4], rays: 3000 });
    const eyring = 0.161 * volume / (-surface * Math.log(0.9) + 4 * 0.001 * volume);
    const sabine = 0.161 * volume / (surface * 0.1 + 4 * 0.001 * volume);
    expect(room.rt60[1]).toBeGreaterThan(0.85 * eyring);
    expect(room.rt60[1]).toBeLessThan(1.15 * sabine);
    // The air dulls the high band.
    expect(room.rt60[2]).toBeLessThan(room.rt60[1]);
    expect(room.lineOfSight).toBe(true);
    expect(room.escaped).toBe(0);
    const hall = traceRoom([box([30, 12, 20], uniform(0.1))], { source: [10, 2, 8], listener: [20, 2, 12], rays: 1500, seconds: 4 });
    expect(hall.rt60[1]).toBeGreaterThan(2 * room.rt60[1]);
  });

  it('lets the energy escape from an open space and shapes the impulse response from the histogram', () => {
    const floor: AcousticMesh = (() => {
      const positions = new Float32Array([-50, 0, -50, 50, 0, -50, 50, 0, 50, -50, 0, 50]);
      const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
      return { positions, indices, bvh: buildBvh(positions, indices), transform: IDENTITY, material: uniform(0.05) };
    })();
    const open = traceRoom([floor], { source: [0, 1.7, 0], listener: [2, 1.7, 0], rays: 2000 });
    expect(open.escaped).toBeGreaterThan(1900);
    // Only the floor reflection arrives (about 3.8 m of path, 11 ms).
    const arrivals = [...open.histogram[1].keys()].filter(i => open.histogram[1][i]! > 0);
    expect(arrivals.length).toBeGreaterThan(0);
    expect(Math.min(...arrivals) * ROOM_BIN_SECONDS).toBeCloseTo(Math.hypot(2, 3.4) / 343, 2);
    expect(reverberationTime(new Float32Array(10))).toBe(0);

    const room = traceRoom([box([6, 3, 5], uniform(0.2))], { source: [1, 1.5, 1], listener: [4, 1.5, 3], rays: 1500, seconds: 1.5 });
    const [left, right] = roomImpulseResponse(room, 8000);
    // Energy of each ear's response ≈ the reflected energy relative to the direct sound, summed over the bands.
    const expected = room.histogram.reduce((sum, band) => sum + band.reduce((s, value) => s + value, 0), 0) / room.direct;
    for (const channel of [left, right]) {
      const energy = channel.reduce((sum, value) => sum + value * value, 0);
      expect(energy / expected).toBeGreaterThan(0.6);
      expect(energy / expected).toBeLessThan(1.4);
    }
    // Decorrelated ears.
    let dot = 0, ll = 0, rr = 0;
    for (let i = 0; i < left.length; i++) { dot += left[i]! * right[i]!; ll += left[i]! ** 2; rr += right[i]! ** 2; }
    expect(Math.abs(dot) / Math.sqrt(ll * rr)).toBeLessThan(0.2);
    // Aligned on the direct sound: the first reflection comes after the direct path's delay only.
    const firstBin = room.histogram[1].findIndex(value => value > 0);
    const onset = left.findIndex(value => Math.abs(value) > 1e-4) / 8000;
    expect(room.delay).toBeCloseTo(Math.hypot(3, 0, 2) / 343, 6);
    expect(onset).toBeGreaterThan(firstBin * ROOM_BIN_SECONDS - room.delay - 0.002);
    expect(onset).toBeLessThan(firstBin * ROOM_BIN_SECONDS - room.delay + 0.003);
    // Distinct early reflections: sparse impulses (high crest factor) early, a dense tail later.
    const [sharp] = roomImpulseResponse(room, 48_000);
    const crest = (from: number, to: number): number => {
      const slice = sharp.subarray(from, to);
      const peak = slice.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
      return peak / Math.sqrt(slice.reduce((sum, value) => sum + value * value, 0) / slice.length);
    };
    const early = Math.round(onset * 48_000);
    expect(crest(early, early + 480)).toBeGreaterThan(1.5 * crest(early + 14_400, early + 14_880));
  });

  it('absorbs more on soft, rough surfaces than on hard ones', () => {
    expect(acousticMaterial({ metalness: 1 }).absorption[1]).toBeLessThan(0.05);
    expect(acousticMaterial({ roughness: 0.95, color: [0.5, 0.2, 0.2] }).absorption[1]).toBeGreaterThan(0.4);
    expect(acousticMaterial({ sheen: 1, roughness: 0.4 }).absorption[2]).toBeGreaterThan(0.5);
    expect(acousticMaterial({ color: [0.45, 0.28, 0.14], roughness: 0.6 })).toEqual(acousticMaterial({ color: [0.5, 0.3, 0.15], roughness: 0.5 }));
    // Read from a resolved MaterialX surface: literal inputs only, plastic without surface.
    const surface = (inputs: Record<string, number[]>) => new Map(Object.entries(inputs).map(([name, value]) => [name, { source: { kind: 'value', value } }]));
    expect(surfaceAcoustics(surface({ base_metalness: [1] }))).toEqual(acousticMaterial({ metalness: 1 }));
    expect(surfaceAcoustics(surface({ fuzz_weight: [0.8] }))).toEqual(acousticMaterial({ sheen: 0.8 }));
    expect(surfaceAcoustics(undefined)).toEqual(acousticMaterial({}));
  });
});
