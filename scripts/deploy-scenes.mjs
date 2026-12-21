// Synchronises scenes/ and examples/scenes/ with the Azure Blob container serving them
// (SCENE_ASSET_BASE_URL). Only new or changed files are uploaded; --delete removes orphans.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const usage = `Usage: npm run deploy:scenes -- [options]
  --account <name>      storage account (default: from SCENE_ASSET_BASE_URL)
  --container <name>    blob container (default: from SCENE_ASSET_BASE_URL)
  --auth-mode <mode>    key (default, uses the account key) or login (needs Storage Blob Data Contributor)
  --delete              also delete remote blobs that no longer exist locally
  --method <m>          sync (default, incremental, needs azcopy which az downloads) or upload (re-uploads everything, no azcopy)
  --dry-run             show what would be uploaded
Environment: SCENE_ASSET_BASE_URL, e.g. https://account.blob.core.windows.net/container`;

const { values } = parseArgs({ options: {
  help: { type: 'boolean', short: 'h' }, account: { type: 'string' }, container: { type: 'string' },
  'auth-mode': { type: 'string', default: 'key' }, method: { type: 'string', default: 'sync' },
  delete: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
} });
if (values.help) { console.log(usage); process.exit(0); }

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const check = spawnSync(process.execPath, [join(root, 'scripts', 'validate-scene-pack.mjs')], { cwd: root, stdio: 'inherit' });
if (check.status !== 0) process.exit(check.status ?? 1);
let account = values.account;
let container = values.container;
const baseUrl = process.env.SCENE_ASSET_BASE_URL?.trim();
if ((!account || !container) && baseUrl) {
  const url = new URL(baseUrl);
  account ??= url.hostname.split('.')[0];
  container ??= url.pathname.split('/').filter(Boolean)[0];
}
if (!account || !container) { console.error(`Account and container are required.\n${usage}`); process.exit(1); }

const targets = [['scenes', 'scenes'], ['examples/scenes', 'examples/scenes']];
const az = process.platform === 'win32' ? 'az.cmd' : 'az';

function run(args, env) {
  const result = spawnSync(az, args, { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env } });
  if (result.status !== 0) { console.error(`az ${args[0]} ${args[1]} failed.`); process.exit(result.status ?? 1); }
}

// `blob sync` has no key auth mode: read the key once and pass it through the environment.
const env = {};
if (values['auth-mode'] === 'key' && !values['dry-run'] && !process.env.AZURE_STORAGE_KEY && !process.env.AZURE_STORAGE_CONNECTION_STRING) {
  const keys = spawnSync(az, ['storage', 'account', 'keys', 'list', '--account-name', account, '--query', '[0].value', '-o', 'tsv'],
    { encoding: 'utf8', shell: process.platform === 'win32' });
  if (keys.status !== 0 || !keys.stdout.trim()) { console.error(keys.stderr || 'Could not read the account key.'); process.exit(1); }
  env.AZURE_STORAGE_KEY = keys.stdout.trim();
}

for (const [local, remote] of targets) {
  const source = join(root, ...local.split('/'));
  if (!existsSync(source)) continue;
  console.log(`[deploy-scenes] ${local} -> ${account}/${container}/${remote}`);
  if (values['dry-run']) continue;
  if (values.method === 'upload') {
    const uploadArgs = ['storage', 'blob', 'upload-batch', '--account-name', account, '-d', container, '-s', source,
      '--destination-path', remote, '--overwrite', 'true'];
    if (values['auth-mode'] === 'login') uploadArgs.push('--auth-mode', 'login');
    run(uploadArgs, env);
    continue;
  }
  const syncArgs = ['storage', 'blob', 'sync', '--account-name', account, '-c', container, '-s', source, '-d', remote];
  if (values['auth-mode'] === 'login') syncArgs.push('--auth-mode', 'login');
  syncArgs.push('--delete-destination', values.delete ? 'true' : 'false');
  run(syncArgs, env);
}
console.log(values['dry-run'] ? '[deploy-scenes] dry run only.' : '[deploy-scenes] done.');
