import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function validateCompiledScenes(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      validateCompiledScenes(path);
      continue;
    }
    if (!entry.isFile() || entry.name !== 'scene.json') continue;
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    if (manifest.format !== 'materialx-compiled-scene' || manifest.version !== '2.0') continue;
    if (!Array.isArray(manifest.files) || manifest.files.length !== 3) {
      throw new Error(`Invalid grouped-scene manifest: ${path}`);
    }
    for (const file of manifest.files) {
      if (!['buffers.bin.zst', 'metadata.json.zst', 'shaders.wgsl.zst'].includes(file.path) ||
          !Number.isSafeInteger(file.byteLength) || file.byteLength < 0) {
        throw new Error(`Invalid grouped-scene file descriptor in ${path}`);
      }
      const packed = join(directory, file.location ?? file.path);
      const actual = statSync(packed).size;
      if (file.location === undefined ? actual !== file.byteLength : actual < file.byteLength) {
        throw new Error(`Compiled scene file is incomplete: ${packed} (${actual} bytes; expected ${file.byteLength}). ` +
          'Check that Git LFS files were hydrated before packaging.');
      }
    }
  }
}
