// Compare the fixed P35 blind scene with the checked-in calibration images.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageError } from './bench-engine.mjs';
import { compareGolden } from './golden.mjs';
import { decodePng } from './png.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  ['aveugle', 'p35', 'p35-reference-aveugle.png'],
  ['p30bis', 'p30bis', 'p30bis-graphe-scene.png'],
  ['p31', 'p31', 'p31-rendu-export.png'],
  ['p32', 'p32', 'p32-suivi-taches.png'],
];
const images = await Promise.all(files.map(async ([name, directory, file]) => {
  const bytes = await readFile(join(root, 'docs', 'images', directory, file));
  return { name, hash: createHash('sha256').update(bytes).digest('hex'), image: decodePng(bytes) };
}));
const baseline = images[0].image;
console.log(`aveugle sha256 ${images[0].hash}`);
for (const { name, hash, image } of images.slice(1)) {
  const errors = imageError(baseline, image);
  const comparison = compareGolden(baseline, image, {});
  console.log(`${name} sha256 ${hash}`);
  console.log(JSON.stringify({ ...errors, ...comparison.metrics }));
}
