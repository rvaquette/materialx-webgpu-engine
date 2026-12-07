import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const GRID_PROTOCOL = 1;

export function validateGridRequest(value) {
  if (!value || typeof value.script !== 'string' || !value.script.trim()) throw new Error('Expected a scene setup script.');
  for (const name of ['width', 'height', 'samples', 'sampleOffset']) {
    if (!Number.isSafeInteger(value[name])) throw new Error(`Grid ${name} must be an integer.`);
  }
  if (value.width < 1 || value.height < 1 || value.width > 2048 || value.height > 2048
    || value.samples < 1 || value.samples > 4096 || value.sampleOffset < 0
    || value.sampleOffset + value.samples > 16777216) throw new Error('Grid dimensions or sample range exceed limits.');
  if (value.protocol !== GRID_PROTOCOL || !/^[a-f0-9]{64}$/.test(value.buildHash ?? '')) throw new Error('Invalid grid protocol or build hash.');
  return { script: value.script, width: value.width, height: value.height, samples: value.samples, sampleOffset: value.sampleOffset };
}

/** Assets and executable code must be identical on every worker, not merely their version labels. */
export async function hashRenderBuild(dist, assetBaseUrl) {
  const hash = createHash('sha256');
  if (assetBaseUrl) hash.update(JSON.stringify({ assetBaseUrl }));
  const files = [];
  async function visit(directory, prefix = '') {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      const name = `${prefix}${entry.name}`;
      const file = join(directory, entry.name);
      if (entry.isDirectory()) await visit(file, `${name}/`);
      else if (entry.isFile()) files.push({ name, file });
      else throw new Error(`Unsupported build entry: ${name}`);
    }
  }
  await visit(dist);
  const digests = new Array(files.length);
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (;;) {
      const index = next++;
      const entry = files[index];
      if (!entry) return;
      const content = createHash('sha256');
      for await (const chunk of createReadStream(entry.file)) content.update(chunk);
      digests[index] = content.digest();
    }
  }));
  for (const [index, entry] of files.entries()) {
    hash.update(JSON.stringify(entry.name));
    hash.update(digests[index]);
  }
  return hash.digest('hex');
}
