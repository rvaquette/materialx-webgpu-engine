import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconstructionScript, validateSelectedScene } from '../tools/reconstruction-scene.mjs';
import { imageError } from './bench-engine.mjs';
import { decodePng } from './png.mjs';
import { evaluateReconstruction, reviewedReconstruction } from './reconstruction-evaluation.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataset = JSON.parse(await readFile(join(root, 'docs', 'reconstruction-p36-pilot.json'), 'utf8'));
const [action, directory, ...extra] = process.argv.slice(2);
if (!['generate', 'report', 'refine', 'qualify', 'report-refined', 'snapshot'].includes(action) || !directory || extra.length) {
  throw new Error('Usage: node scripts\\reconstruction-pilot.mjs generate|report|refine|qualify|report-refined|snapshot <dossier>');
}
const hash = data => createHash('sha256').update(data).digest('hex');
const baselineBytes = await readFile(join(root, 'docs', 'images', 'p35', 'p35-reference-aveugle.png'));
if (hash(baselineBytes) !== dataset.baselineSha256) throw new Error('Référence aveugle modifiée.');
const baseline = decodePng(baselineBytes);
async function optionalJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

if (action === 'refine' || action === 'qualify') {
  const { refinePilot } = await import('./reconstruction-refine.mjs');
  await refinePilot(dataset, resolve(directory), { qualifyOnly: action === 'qualify' });
}
if (action === 'generate') await mkdir(directory, { recursive: true });
const snapshots = {};
for (const [name, sample] of ['refine', 'qualify'].includes(action) ? [] : Object.entries(dataset.cases)) {
  const referenceBytes = await readFile(join(root, sample.reference));
  if (hash(referenceBytes) !== sample.referenceSha256) throw new Error(`Référence modifiée : ${name}.`);
  const reference = decodePng(referenceBytes);
  const blockLimit = imageError(reference, baseline).blockRmse * 0.8;
  if (action === 'report-refined' || action === 'snapshot') {
    const refined = JSON.parse(await readFile(join(directory, `${name}-refined.json`), 'utf8'));
    const previous = JSON.parse(await readFile(join(directory, `${name}-qualification.json`), 'utf8'));
    const png = await readFile(join(directory, `${name}-qualified.png`));
    if (previous.referenceSha256 !== sample.referenceSha256 || previous.renderSha256 !== hash(png)
      || previous.sceneSha256 !== hash(JSON.stringify(refined.scene))
      || refined.case !== name || refined.sourceTrial !== sample.trials.at(-1).version) {
      throw new Error(`Qualification périmée : ${name}.`);
    }
    const annotations = await optionalJson(join(directory, 'annotations.json'));
    if (annotations && annotations.version !== 1) throw new Error('Version des annotations non prise en charge.');
    const measurements = await optionalJson(join(directory, `${name}-measurements.json`));
    const result = evaluateReconstruction({
      scene: refined.scene, truth: sample.truth,
      ...reviewedReconstruction({ annotation: annotations?.cases?.[name], sample, renderSha256: hash(png), bounds: previous.bounds }),
      blockRmse: imageError(reference, decodePng(png)).blockRmse, baselineBlockRmse: blockLimit / 0.8, measurements,
    });
    const report = { ...previous, ...result, measurements: measurements ?? null };
    await writeFile(join(directory, `${name}-qualification.json`), JSON.stringify(report, null, 2));
    snapshots[name] = { sourceTrial: refined.sourceTrial, scene: refined.scene, fit: {
      method: refined.method, referenceMask: refined.referenceMask, evaluations: refined.evaluations, reason: refined.reason,
      initialRmse: refined.initialRmse, rmse: refined.rmse, elapsedMs: refined.elapsedMs,
    }, qualification: report };
    console.log(JSON.stringify(report));
    continue;
  }
  for (const trial of sample.trials) {
    const scene = validateSelectedScene(trial.scene, sample.targets);
    const scriptName = `${name}-v${trial.version}`;
    if (action === 'generate') {
      await writeFile(join(directory, `${scriptName}.js`), reconstructionScript(scene, { capture: true }), { flag: 'wx' });
      continue;
    }
    const png = await readFile(join(directory, scriptName, 'reconstruction.png'));
    const errors = imageError(reference, decodePng(png));
    const foreground = scene.objects.filter(item => Object.hasOwn(sample.truth, item.target));
    const matchedTargets = new Set();
    const matches = foreground.filter(item => {
      if (item.kind !== sample.truth[item.target].kind || matchedTargets.has(item.target)) return false;
      matchedTargets.add(item.target);
      return true;
    });
    const f1 = 2 * matches.length / (foreground.length + Object.keys(sample.truth).length);
    const materials = matches.map(item => {
      const truth = sample.truth[item.target];
      return {
        target: item.target,
        colorMae: item.color.reduce((sum, value, i) => sum + Math.abs(value - truth.color[i]), 0) / 3,
        roughnessError: Math.abs(item.roughness - truth.roughness),
      };
    });
    console.log(JSON.stringify({
      case: name, trial: trial.version, model: trial.model ?? dataset.model,
      sameRender: hash(png) === trial.renderSha256,
      blockRmse: errors.blockRmse, blockLimit, blockPass: errors.blockRmse <= blockLimit,
      f1, f1Pass: f1 >= 0.8,
      materials, materialsPass: matches.length === Object.keys(sample.truth).length
        && materials.every(item => item.colorMae <= 0.2 && item.roughnessError <= 0.2),
      note: 'IoU, temps complet et mémoire non évalués.',
    }));
  }
}
if (action === 'generate') console.log('Scripts générés ; rendez-les avant le rapport.');
if (action === 'snapshot') {
  const sources = {};
  for (const file of ['tools/reconstruction-fit.mjs', 'tools/reconstruction-render.mjs', 'tools/reconstruction-scene.mjs',
    'tools/reconstruction-masks.mjs', 'scripts/reconstruction-refine.mjs']) {
    sources[file] = hash(await readFile(join(root, file)));
  }
  await writeFile(join(root, 'docs', 'reconstruction-p36-local.json'), JSON.stringify({
    version: 1, sourceDataset: 'reconstruction-p36-pilot.json', sources,
    note: 'Calibration locale des dernières propositions enregistrées. Aucun nouvel appel IA, pas une validation indépendante ni une mesure complète des ressources.',
    cases: snapshots,
  }, null, 2) + '\n');
}
