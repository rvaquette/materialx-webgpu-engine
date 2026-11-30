import { validateSelectedScene } from './reconstruction-scene.mjs';

function pixels(image) {
  if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height)
    || image.width <= 0 || image.height <= 0 || image.width * image.height > 512 * 512
    || image.rgba?.length !== image.width * image.height * 4
    || !image.rgba.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) {
    throw new Error('Image de comparaison RGBA invalide (512 × 512 maximum).');
  }
}

function imageLoss(reference, rendered) {
  pixels(rendered);
  if (reference.width !== rendered.width || reference.height !== rendered.height) {
    throw new Error('Le rendu et la référence doivent avoir les mêmes dimensions.');
  }
  let sum = 0;
  let weight = 0;
  for (let i = 0; i < reference.rgba.length; i += 4) {
    const alpha = reference.rgba[i + 3] / 255;
    for (let channel = 0; channel < 3; channel++) {
      sum += alpha * ((reference.rgba[i + channel] - rendered.rgba[i + channel]) / 255) ** 2;
    }
    weight += 3 * alpha;
  }
  if (!weight) throw new Error('La référence ne contient aucun pixel sélectionné.');
  return sum / weight;
}

/** Pixel-only coordinate descent: neither training annotations nor hidden scene properties are inputs. */
export async function fitReconstruction({ scene, targets, reference, render, signal,
  maxEvaluations = 128, maxDurationMs = 60_000, onProgress = () => {} }) {
  validateSelectedScene(scene, targets);
  if (!scene.objects.length) throw new Error('Aucun objet reconstruit à affiner.');
  pixels(reference);
  if (typeof render !== 'function' || !Number.isInteger(maxEvaluations) || maxEvaluations < 1 || maxEvaluations > 512
    || !Number.isFinite(maxDurationMs) || maxDurationMs <= 0 || maxDurationMs > 180_000) {
    throw new Error('Budget d’affinage invalide.');
  }
  const started = performance.now();
  let best = structuredClone(scene);
  let loss;
  let initialLoss;
  let evaluations = 0;
  let reason = 'completed';
  const evaluate = async candidate => {
    signal?.throwIfAborted();
    const rendered = await render(candidate, signal);
    signal?.throwIfAborted();
    const value = imageLoss(reference, rendered);
    evaluations++;
    if (loss === undefined || value < loss) { best = candidate; loss = value; }
    initialLoss ??= loss;
    onProgress({ evaluations, rmse: Math.sqrt(loss), elapsedMs: performance.now() - started });
  };
  await evaluate(best);
  const steps = [];
  for (const [index, object] of scene.objects.entries()) {
    for (let channel = 0; channel < 3; channel++) {
      steps.push((candidate, amount) => {
        const material = candidate.objects[index];
        material.color[channel] = Math.max(0, Math.min(1, material.color[channel] + 0.32 * amount));
      });
    }
    for (let axis = 0; axis < 3; axis++) {
      steps.push((candidate, amount) => {
        const part = candidate.objects[index];
        part.position[axis] = Math.max(-50, Math.min(50, part.position[axis] + Math.max(...object.scale) * 0.08 * amount));
      });
    }
    steps.push((candidate, amount) => {
      const part = candidate.objects[index];
      part.scale = part.scale.map(value => Math.max(0.02, Math.min(20, value * (1 + 0.12 * amount))));
    });
    for (const key of ['roughness', 'metalness']) steps.push((candidate, amount) => {
      const material = candidate.objects[index];
      material[key] = Math.max(0, Math.min(1, material[key] + 0.2 * amount));
    });
  }
  steps.push((candidate, amount) => {
    candidate.light.intensity = Math.max(0, Math.min(1000, candidate.light.intensity * (1 + 0.15 * amount)));
  });
  search: for (const multiplier of [1, 0.5, 0.25, 0.125]) {
    for (const step of steps) for (const direction of [-1, 1]) for (let advance = 0; advance < 4; advance++) {
      signal?.throwIfAborted();
      if (evaluations >= maxEvaluations) { reason = 'evaluation-limit'; break search; }
      if (performance.now() - started >= maxDurationMs) { reason = 'time-limit'; break search; }
      const candidate = structuredClone(best);
      step(candidate, direction * multiplier);
      validateSelectedScene(candidate, targets);
      const previousLoss = loss;
      await evaluate(candidate);
      if (loss >= previousLoss) break;
    }
  }
  return { scene: best, evaluations, initialRmse: Math.sqrt(initialLoss), rmse: Math.sqrt(loss),
    elapsedMs: performance.now() - started, reason,
    method: { name: 'pixel-coordinate-descent-v1', maxEvaluations, maxDurationMs, colorStep: 0.32,
      levels: [1, 0.5, 0.25, 0.125], maxLineSteps: 4 } };
}
