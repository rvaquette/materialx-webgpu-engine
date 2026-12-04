import { closeSync, existsSync, openSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { validateCompiledScenes } from './compiled-scene-validation.mjs';

const lfsHeader = Buffer.from('version https://git-lfs.github.com/spec/v1');

function assertHydrated(directory) {
  if (!existsSync(directory)) throw new Error(`Missing scene pack directory: ${directory}`);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      assertHydrated(path);
      continue;
    }
    if (!entry.isFile()) continue;
    const descriptor = openSync(path, 'r');
    try {
      const header = Buffer.alloc(lfsHeader.length);
      const bytesRead = readSync(descriptor, header, 0, header.length, 0);
      if (bytesRead === header.length && header.equals(lfsHeader)) {
        throw new Error(`Git LFS file was not hydrated: ${path}`);
      }
    } finally {
      closeSync(descriptor);
    }
  }
}

assertHydrated('scenes');
if (existsSync('examples/scenes')) assertHydrated('examples/scenes');
validateCompiledScenes('scenes');
console.log('Scene pack is hydrated and compiled-scene manifests are valid.');
