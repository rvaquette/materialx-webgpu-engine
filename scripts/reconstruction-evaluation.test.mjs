import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateReconstruction, reviewedReconstruction, rectangleIou, visibleRectangle } from './reconstruction-evaluation.mjs';

const sample = JSON.parse(readFileSync(new URL('../docs/reconstruction-p36-pilot.json', import.meta.url))).cases.p31;
const options = () => ({
  scene: structuredClone(sample.trials.at(-1).scene), targets: sample.targets, truth: sample.truth,
  bounds: Object.fromEntries(sample.targets.map(target => [target.id, target.rect])),
  blockRmse: 0.03, baselineBlockRmse: 0.065,
});

test('mesure les rectangles visibles en excluant fond blanc, autres objets et pixels transparents', () => {
  assert.deepEqual(visibleRectangle({ width: 3, height: 2, rgba: [
    255, 255, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255,
    255, 0, 0, 0, 255, 0, 0, 255, 255, 255, 255, 255,
  ] }), [1 / 3, 0, 1 / 3, 1]);
  assert.equal(visibleRectangle({ width: 1, height: 1, rgba: [255, 255, 255, 255] }), null);
  assert.equal(rectangleIou([0, 0, 0.5, 0.5], [0.25, 0, 0.5, 0.5]), 1 / 3);
  assert.throws(() => rectangleIou([0, 0, NaN, 1], null), /invalide/);
});

test('ne valide pas des annotations non revues, des matériaux erronés ni des budgets absents', () => {
  const result = evaluateReconstruction(options());
  assert.equal(result.gates.classes, true);
  assert.equal(result.indicativePositionsPass, true);
  assert.equal(result.gates.positions, null);
  assert.equal(result.gates.materials, false);
  assert.equal(result.gates.budget, null);
  assert.equal(result.numericalPass, false);
});

test('un objet absent échoue aussi aux matériaux et positions ; les seuils de budget restent exacts', () => {
  const input = options();
  const removed = input.scene.objects.shift();
  input.scene.unsupported.push({ id: removed.target, label: 'Absent', reason: 'Non reconstruit' });
  const result = evaluateReconstruction({ ...input, reviewed: true, measurements: {
    protocol: 'node-descendant-working-sets-v1', liveEndToEnd: true, includesBrowser: true,
    endToEndMs: 180_001, sampledWorkingSetPeakMiB: 3072, samples: 3,
  } });
  assert.equal(result.missing, 1);
  assert.equal(result.objects[0].iou, 0);
  assert.equal(result.objects[0].colorMae, null);
  assert.equal(result.gates.positions, false);
  assert.equal(result.gates.materials, false);
  assert.equal(result.gates.budget, false);
});

test('refuse une revue humaine associée à un autre rendu ou à des rectangles incomplets', () => {
  const annotation = { reviewed: true, referenceSha256: sample.referenceSha256, renderSha256: 'ancien', reference: {}, rendered: {} };
  assert.throws(() => reviewedReconstruction({ annotation, sample, renderSha256: 'nouveau', bounds: {} }), /périmée/);
  annotation.renderSha256 = 'nouveau';
  assert.throws(() => reviewedReconstruction({ annotation, sample, renderSha256: 'nouveau', bounds: {} }), /incomplète/);
});
