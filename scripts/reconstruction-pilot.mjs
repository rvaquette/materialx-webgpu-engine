import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconstructionScript, validateSelectedScene } from '../tools/reconstruction-scene.mjs';
import { imageError } from './bench-engine.mjs';
import { decodePng } from './png.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataset = JSON.parse(await readFile(join(root, 'docs', 'reconstruction-p36-pilot.json'), 'utf8'));
const [action, directory, ...extra] = process.argv.slice(2);
if (!['generate', 'report'].includes(action) || !directory || extra.length) {
  throw new Error('Usage: node scripts\\reconstruction-pilot.mjs generate|report <dossier>');
}
const hash = data => createHash('sha256').update(data).digest('hex');
const baselineBytes = await readFile(join(root, 'docs', 'images', 'p35', 'p35-reference-aveugle.png'));
if (hash(baselineBytes) !== dataset.baselineSha256) throw new Error('Référence aveugle modifiée.');
const baseline = decodePng(baselineBytes);

if (action === 'generate') await mkdir(directory, { recursive: true });
for (const [name, sample] of Object.entries(dataset.cases)) {
  const referenceBytes = await readFile(join(root, sample.reference));
  if (hash(referenceBytes) !== sample.referenceSha256) throw new Error(`Référence modifiée : ${name}.`);
  const reference = decodePng(referenceBytes);
  const blockLimit = imageError(reference, baseline).blockRmse * 0.8;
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
