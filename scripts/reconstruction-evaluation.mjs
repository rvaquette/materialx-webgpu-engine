import { validateSelectedScene } from '../tools/reconstruction-scene.mjs';

function rectangle(rect) {
  if (!Array.isArray(rect) || rect.length !== 4 || rect.some(value => !Number.isFinite(value) || value < 0 || value > 1)
    || rect[2] <= 0 || rect[3] <= 0 || rect[0] + rect[2] > 1.000001 || rect[1] + rect[3] > 1.000001) {
    throw new Error('Rectangle normalisé invalide.');
  }
}

export function rectangleIou(a, b) {
  if (a !== null) rectangle(a);
  if (b !== null) rectangle(b);
  if (a === null || b === null) return 0;
  const width = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const height = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const intersection = width * height;
  return intersection / (a[2] * a[3] + b[2] * b[3] - intersection);
}

export function visibleRectangle(image) {
  const { width, height, rgba } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || rgba?.length !== width * height * 4) {
    throw new Error('Image de silhouette RGBA invalide.');
  }
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (rgba[i] > rgba[i + 1] + 64 && rgba[i] > rgba[i + 2] + 64 && rgba[i + 3] > 0) {
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    }
  }
  return right > left ? [left / width, top / height, (right - left) / width, (bottom - top) / height] : null;
}

export function reviewedReconstruction({ annotation, sample, renderSha256, bounds }) {
  if (annotation && (annotation.reviewed !== true || annotation.referenceSha256 !== sample.referenceSha256
    || annotation.renderSha256 !== renderSha256
    || Object.keys(sample.truth).some(id => !Object.hasOwn(annotation.reference ?? {}, id) || !Object.hasOwn(annotation.rendered ?? {}, id)))) {
    throw new Error('Annotation non revue, incomplète ou périmée.');
  }
  return {
    targets: sample.targets.map(target => ({ ...target, rect: annotation?.reference[target.id] ?? target.rect })),
    bounds: annotation?.rendered ?? bounds, reviewed: annotation?.reviewed === true,
  };
}

/** Evaluation only: synthetic ground truth must never be passed to the inference or fitting code. */
export function evaluateReconstruction({ scene, targets, truth, bounds, blockRmse, baselineBlockRmse,
  reviewed = false, measurements }) {
  validateSelectedScene(scene, targets);
  if (!Number.isFinite(blockRmse) || blockRmse < 0 || !Number.isFinite(baselineBlockRmse) || baselineBlockRmse <= 0) {
    throw new Error('Mesures image invalides.');
  }
  const foreground = scene.objects.filter(item => Object.hasOwn(truth, item.target));
  const matched = new Set();
  const matches = foreground.filter(item => {
    if (item.kind !== truth[item.target].kind || matched.has(item.target)) return false;
    matched.add(item.target);
    return true;
  });
  const count = Object.keys(truth).length;
  if (!count) throw new Error('Vérité synthétique vide.');
  const f1 = 2 * matches.length / (foreground.length + count);
  const objects = Object.entries(truth).map(([target, expected]) => {
    const object = matches.find(item => item.target === target);
    const reference = targets.find(item => item.id === target);
    if (!reference) throw new Error(`Sélection de référence absente : ${target}.`);
    return {
      target, matched: !!object,
      iou: rectangleIou(reference.rect, object ? bounds?.[target] ?? null : null),
      colorMae: object ? object.color.reduce((sum, value, i) => sum + Math.abs(value - expected.color[i]), 0) / 3 : null,
      roughnessError: object ? Math.abs(object.roughness - expected.roughness) : null,
    };
  });
  const completeBounds = objects.every(item => Object.hasOwn(bounds ?? {}, item.target));
  const materialPass = objects.every(item => item.matched && item.colorMae <= 0.2 && item.roughnessError <= 0.2);
  const budgetMeasured = measurements?.liveEndToEnd === true
    && measurements.protocol === 'node-descendant-working-sets-v1' && measurements.includesBrowser === true
    && Number.isFinite(measurements.endToEndMs) && measurements.endToEndMs > 0
    && Number.isFinite(measurements.sampledWorkingSetPeakMiB) && measurements.sampledWorkingSetPeakMiB > 0
    && Number.isInteger(measurements.samples) && measurements.samples >= 2;
  const gates = {
    classes: f1 >= 0.8,
    positions: completeBounds && reviewed ? objects.every(item => item.iou >= 0.5) : null,
    image: blockRmse <= baselineBlockRmse * 0.8,
    materials: materialPass,
    budget: budgetMeasured ? measurements.endToEndMs <= 180_000 && measurements.sampledWorkingSetPeakMiB <= 3072 : null,
  };
  return {
    f1, falsePositives: foreground.length - matches.length, missing: count - matches.length,
    objects, blockRmse, blockLimit: baselineBlockRmse * 0.8,
    indicativePositionsPass: completeBounds && objects.every(item => item.iou >= 0.5),
    reviewed, gates, numericalPass: Object.values(gates).every(value => value === true),
    note: 'Une IoU non revue ou un budget incomplet reste non qualifié. Édition/réouverture et revue visuelle restent à vérifier séparément.',
  };
}
