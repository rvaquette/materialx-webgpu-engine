import { describe, expect, it } from 'vitest';
import { validateParticleSimulation, type ParticleSimulation } from '../../src/render/particle-compute.ts';

const settings: ParticleSimulation = {
  count: 10, seed: 7, emission: { kind: 'continuous', rate: 5 }, lifetime: 2,
  origin: [0, 1, 0], positionSpread: [0, 0, 0], velocity: [0, 0, 0], velocitySpread: [1, 1, 1],
  gravity: [0, -9.8, 0], wind: [0, 0, 0], turbulence: 0,
  step: 0.02, restitution: 0.5,
};

describe('particle simulation settings', () => {
  it('rejects insufficient slots and bounded integration overflow', () => {
    expect(() => validateParticleSimulation(settings)).not.toThrow();
    expect(() => validateParticleSimulation({ ...settings, count: 9 })).toThrow(/enough slots/);
    expect(() => validateParticleSimulation({ ...settings, step: 0.001 })).toThrow(/256 steps/);
    expect(() => validateParticleSimulation({ ...settings, emission: { kind: 'continuous', rate: 1e-100 } })).toThrow(/positive rate/);
  });

  it('rejects invalid vectors, seed and collider', () => {
    expect(() => validateParticleSimulation({ ...settings, gravity: [0, NaN, 0] })).toThrow(/gravity/);
    expect(() => validateParticleSimulation({ ...settings, seed: -1 })).toThrow(/seed/);
    expect(() => validateParticleSimulation({ ...settings, sphere: { center: [0, 0, 0], radius: 0 } })).toThrow(/radius/);
  });
});
