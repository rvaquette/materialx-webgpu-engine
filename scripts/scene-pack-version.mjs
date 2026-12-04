import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function git(args) {
  const result = spawnSync('git', args, { cwd: projectRoot, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

const dirty = git(['status', '--porcelain', '--', 'scenes', 'examples/scenes']);
if (dirty) throw new Error('Commit scene changes before calculating the scene pack version.');

const treeIds = ['scenes', 'examples/scenes']
  .map(path => git(['rev-parse', `HEAD:${path}`]));
console.log(createHash('sha256').update(`${treeIds.join('\n')}\n`).digest('hex'));
