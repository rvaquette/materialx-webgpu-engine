import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { normalizeAssetBaseUrl } from './remote-render-assets.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function execute(command, args, options = {}) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? done() : reject(new Error(`${command} failed (${code}).`)));
  });
}

async function npm(args) {
  const cli = process.env.npm_execpath;
  if (cli) return execute(process.execPath, [cli, ...args]);
  return platform() === 'win32'
    ? execute(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `npm ${args.join(' ')}`])
    : execute('npm', args);
}

export function installationSettings(values) {
  const url = new URL(values.url);
  if (url.username || url.password || url.search || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('--url must be HTTPS, or HTTP on localhost, without credentials, query or fragment.');
  }
  const port = Number(values.port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('--port must be 1–65535.');
  const origin = new URL(values.origin).origin;
  if (origin !== values.origin || !/^https?:\/\//.test(origin)) throw new Error('--origin must be a web origin without a path.');
  const gpu = values.gpu ?? 'high-performance';
  if (!['high-performance', 'low-power', 'default'].includes(gpu)) throw new Error('Invalid GPU preference.');
  const adapterLuid = values.adapterLuid ?? values['adapter-luid'];
  if (adapterLuid !== undefined && (platform() !== 'win32' || !/^-?\d+,\d+$/.test(adapterLuid))) throw new Error('Invalid Windows adapter LUID.');
  const android = values.android === true;
  const device = values.device;
  if (device !== undefined && (!android || typeof device !== 'string' || !/^[\w.:-]+$/.test(device))) {
    throw new Error('--device requires --android and an adb serial.');
  }
  if (android && (adapterLuid !== undefined || gpu === 'low-power')) throw new Error('--android uses the device GPU: no --adapter-luid or low-power.');
  const assetBase = values.assetBaseUrl ?? values['asset-base-url'];
  const assetCache = values.assetCache ?? values['asset-cache'];
  return {
    url: url.href, port, origin, dist: resolve(values.dist), gpu, ...(adapterLuid ? { adapterLuid } : {}),
    ...(android ? { android } : {}), ...(device ? { device } : {}),
    ...(assetBase ? { assetBaseUrl: normalizeAssetBaseUrl(assetBase) } : {}),
    ...(assetCache ? { assetCache: resolve(assetCache) } : {}),
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    url: { type: 'string' }, port: { type: 'string', default: '8787' },
    origin: { type: 'string', default: 'https://rvaquette.github.io' },
    dist: { type: 'string', default: 'dist' }, out: { type: 'string' },
    gpu: { type: 'string', default: 'high-performance' }, 'adapter-luid': { type: 'string' },
    'asset-base-url': { type: 'string' }, 'asset-cache': { type: 'string' },
    android: { type: 'boolean' }, device: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/install-render-grid.mjs --url https://render.example/ [--port 8787] [--origin https://rvaquette.github.io] [--dist dist] [--out folder]\n' +
      '  [--gpu high-performance|low-power|default] [--adapter-luid high,low (Windows)] [--android [--device serial]]\n' +
      '  [--asset-base-url https://account.blob.core.windows.net/container/versions/version] [--asset-cache folder]\n' +
      'Windows/Linux. Installs missing Node/browser dependencies, generates a private token and launchers,\n' +
      'checks GPU/grid readiness, then writes connection.json for import in the viewer. Requires an identical built dist and GPU drivers.\n' +
      'HTTPS tunnel/proxy setup is separate; no firewall changes, service installation or automatic privilege elevation.');
    return;
  }
  if (!['win32', 'linux'].includes(platform())) throw new Error('Only Windows and Linux are supported.');
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Install Node.js 20 or newer.');
  if (!values.url) throw new Error('Specify --url (the URL through which the viewer will contact this worker).');
  values['asset-base-url'] ??= process.env.MX_REMOTE_ASSET_BASE_URL;
  const settings = installationSettings(values);
  if (!existsSync(join(settings.dist, 'index.html'))) throw new Error('Copy the same complete dist build to this machine before installation.');
  const out = resolve(values.out ?? join(process.env.LOCALAPPDATA ?? join(homedir(), '.config'), 'materialx-render-grid', String(settings.port)));
  if (existsSync(join(out, 'worker.json'))) throw new Error(`${out} is already configured; use its launcher or choose another --out.`);
  let playwright;
  try { playwright = await import('@playwright/test'); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    await npm(['ci']);
    playwright = await import('@playwright/test');
  }
  if (!existsSync(playwright.chromium.executablePath())) await npm(['exec', '--', 'playwright', 'install', 'chromium']);
  await mkdir(out, { recursive: true, mode: 0o700 });
  if (platform() === 'win32') {
    await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; ' +
      `& icacls '${out.replaceAll("'", "''")}' /inheritance:r /grant:r ("\u002A" + $sid + ':(OI)(CI)F'); if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`]);
  } else await chmod(out, 0o700);
  const config = join(out, 'worker.json');
  const token = randomBytes(32).toString('hex');
  await writeFile(config, JSON.stringify({ ...settings, token, chrome: playwright.chromium.executablePath() }, null, 2), { mode: 0o600, flag: 'wx' });
  const launcher = join(root, 'scripts', 'render-grid-worker.mjs');
  const psQuote = value => `'${value.replaceAll("'", "''")}'`;
  const shQuote = value => `'${value.replaceAll("'", "'\\''")}'`;
  await writeFile(join(out, 'start-render-grid.ps1'), `& ${psQuote(process.execPath)} ${psQuote(launcher)} --config ${psQuote(config)}\nexit $LASTEXITCODE\n`, { mode: 0o700 });
  await writeFile(join(out, 'start-render-grid.sh'), `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(launcher)} --config ${shQuote(config)}\n`, { mode: 0o700 });
  console.log(`Private configuration and launchers: ${out}\nChecking local GPU and worker readiness...`);
  await execute(process.execPath, [launcher, '--config', config, '--check']);
  await writeFile(join(out, 'connection.json'), JSON.stringify({ url: settings.url, token }, null, 2), { mode: 0o600, flag: 'wx' });
  console.log(`Installed. Start with ${join(out, platform() === 'win32' ? 'start-render-grid.ps1' : 'start-render-grid.sh')}.\n` +
    `Import ${join(out, 'connection.json')} into the viewer's render grid. This file contains a secret: do not commit or share it.\n` +
    `Configure your HTTPS tunnel/proxy to 127.0.0.1:${settings.port}; the check validated local readiness, not the public URL.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`[grid-install] ${error.message}`); process.exitCode = 1; });
}
