import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitReconstruction } from '../tools/reconstruction-fit.mjs';

const targets = [{ id: 'selection', label: 'Objet', rect: [0, 0, 1, 1] }];
function scene() {
  return {
    version: 1, camera: { eye: [3, 2, 4], target: [0, 0.5, 0], fov: 42 },
    light: { position: [-2, 4, 3], color: [1, 1, 1], intensity: 30 },
    ground: { enabled: false, color: [0.2, 0.2, 0.2], size: 5 },
    objects: [{ id: 'part', target: 'selection', kind: 'sphere', position: [0, 0.5, 0],
      rotation: [0, 0, 0], scale: [1, 1, 1], color: [0.2, 0.4, 0.7],
      roughness: 0.3, metalness: 0, confidence: 'low', reason: 'une vue' }],
    unsupported: [],
  };
}
const image = rgba => ({ width: 2, height: 1, rgba: Uint8Array.from(rgba) });
const reference = image([133, 102, 179, 255, 0, 255, 0, 0]);

test('réduit l’erreur des pixels sélectionnés sans modifier la proposition initiale', async () => {
  const original = scene();
  const before = structuredClone(original);
  const result = await fitReconstruction({
    scene: original, targets, reference, maxEvaluations: 80,
    render: async candidate => image([...candidate.objects[0].color.map(value => Math.round(value * 255)), 255, 255, 0, 255, 255]),
  });
  assert.deepEqual(original, before);
  assert.ok(result.rmse < 0.01, `${result.rmse}`);
  assert.ok(result.rmse < result.initialRmse);
  assert.equal(result.scene.objects[0].target, 'selection');
  assert.equal(result.scene.objects[0].kind, 'sphere');
  assert.ok(result.evaluations <= 80);
});

test('conserve le meilleur candidat plutôt que le dernier rendu rejeté', async () => {
  const original = scene();
  const expected = image([51, 102, 179, 255, 0, 0, 0, 0]);
  const result = await fitReconstruction({
    scene: original, targets, reference: expected, maxEvaluations: 3,
    render: async candidate => image([...candidate.objects[0].color.map(value => Math.round(value * 255)), 255, 0, 0, 0, 255]),
  });
  assert.deepEqual(result.scene, original);
  assert.equal(result.rmse, 0);
  assert.equal(result.reason, 'evaluation-limit');
  assert.equal(result.evaluations, 3);
});

test('propage les erreurs, dimensions invalides et annulations sans résultat de remplacement', async () => {
  const options = { scene: scene(), targets, reference };
  await assert.rejects(fitReconstruction({ ...options, render: async () => { throw new Error('GPU perdu'); } }), /GPU perdu/);
  await assert.rejects(fitReconstruction({ ...options, render: async () => ({ width: 1, height: 1, rgba: [0, 0, 0, 255] }) }), /mêmes dimensions/);
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(fitReconstruction({ ...options, signal: controller.signal, render: async () => {
    calls++;
    controller.abort(new Error('Arrêt demandé'));
    return reference;
  } }), /Arrêt demandé/);
  assert.equal(calls, 1);
});
