import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { installationSettings } from './install-render-grid.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WINSW_SHA256 = '05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da';
const HELP = `Windows render service (run from an elevated PowerShell):
  npm run render:service -- install --name MaterialXRender8787 --config worker.json --wrapper C:\\Tools\\WinSW-x64.exe [--mode grid|remote]
  npm run render:service -- start|stop|restart|status|check|uninstall --name MaterialXRender8787
  npm run render:service -- check --name MaterialXRender8787 --render

Uses WinSW 2.12.0 x64 (SHA-256 pinned), LocalService, delayed automatic startup,
restart on failure, private configuration under ProgramData and mandatory hardware WebGPU.
No privilege elevation, reboot, firewall or tunnel changes are performed.
Uninstall preserves configuration, cache and logs for diagnosis. See docs/WINDOWS_RENDER_SERVICE.md.`;

function serviceId(value) {
  if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(value ?? '')) throw new Error('Service name must be 1–64 ASCII letters/digits, starting with a letter.');
  return value;
}

function xml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

export function serviceXml({ name, home, node, runner, config }) {
  serviceId(name);
  for (const path of [home, node, runner, config]) {
    if (!path || /["%\r\n\0]/.test(path)) throw new Error('Service paths cannot contain quotes, percent signs or control characters.');
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<service>
  <id>${name}</id>
  <name>MaterialX renderer ${name}</name>
  <description>MaterialX hardware GPU render server. Configuration and logs: ${xml(home)}</description>
  <executable>${xml(node)}</executable>
  <arguments>${xml(`"${runner}" --config "${config}"`)}</arguments>
  <workingdirectory>${xml(home)}</workingdirectory>
  <startmode>Automatic</startmode>
  <delayedAutoStart>true</delayedAutoStart>
  <depend>Tcpip</depend>
  <serviceaccount><domain>NT AUTHORITY</domain><user>LocalService</user></serviceaccount>
  <onfailure action="restart" delay="30 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stopparentprocessfirst>true</stopparentprocessfirst>
  <stoptimeout>45 sec</stoptimeout>
  <env name="TEMP" value="%BASE%\\temp"/>
  <env name="TMP" value="%BASE%\\temp"/>
  <env name="LOCALAPPDATA" value="%BASE%\\profile"/>
  <logpath>%BASE%\\logs</logpath>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>
</service>
`;
}

export function serviceWorkerConfig(original, { name, home, mode }) {
  serviceId(name);
  if (!['grid', 'remote'].includes(mode)) throw new Error('--mode must be grid or remote.');
  const settings = installationSettings(original);
  if (typeof original.token !== 'string' || original.token.length < 32 || typeof original.chrome !== 'string') {
    throw new Error('worker.json must contain a private token (32+ characters) and an absolute Chrome executable path.');
  }
  if (!/^(?:[A-Za-z]:[\\/]|\\\\)/.test(original.chrome)) throw new Error('Chrome executable path must be absolute.');
  const limits = {};
  for (const [field, minimum] of [['timeout', 1], ['maxPause', 1], ['frameInterval', 250], ['maxQueue', 0]]) {
    if (original[field] === undefined) continue;
    if (!Number.isSafeInteger(original[field]) || original[field] < minimum) throw new Error(`Invalid ${field} in worker.json.`);
    limits[field] = original[field];
  }
  return {
    ...settings, ...limits, token: original.token, chrome: join(home, 'browser', win32.basename(original.chrome)),
    assetCache: join(home, 'cache'), serviceId: name, gridWorker: mode === 'grid', requireHardwareGpu: true,
  };
}

function execute(command, args) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let error = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? done(output.trim()) : reject(new Error(`${command} failed (${code}): ${error.trim() || output.trim()}`)));
  });
}

function powershell(script) {
  return execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`]);
}
const ps = value => `'${value.replaceAll("'", "''")}'`;

async function scmStatus(name) {
  const result = await powershell(`$s=Get-CimInstance Win32_Service -Filter ${ps(`Name='${name}'`)}; if ($s) { $s | Select-Object Name,State,StartName,StartMode,ProcessId | ConvertTo-Json -Compress }`);
  return result ? JSON.parse(result) : undefined;
}

export function assertServiceHealth({ name, service, health, processInfo }) {
  if (service?.State !== 'Running' || service.StartName?.toLowerCase() !== 'nt authority\\localservice') throw new Error('Windows service is not running as LocalService.');
  if (health.service !== name || !Number.isSafeInteger(health.pid) || health.pid < 1 || !health.gpu?.hardware) {
    throw new Error('Renderer identity or hardware GPU validation is missing.');
  }
  if (!processInfo || processInfo.ProcessId !== health.pid || processInfo.SessionId !== 0 || processInfo.ParentProcessId < 1) {
    throw new Error('Renderer is not a verified session-0 process.');
  }
}

async function renderCheck(config, home) {
  const script = await readFile(join(ROOT, 'examples', 'scripts', 'p40-windows-service.js'), 'utf8');
  const response = await fetch(`http://127.0.0.1:${config.port}/jobs`, {
    method: 'POST', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ script }), signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok || !response.body) throw new Error(`Render check failed (HTTP ${response.status}).`);
  let pending = '';
  let done;
  let frame;
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    pending += decoder.decode(chunk, { stream: true });
    let boundary;
    while ((boundary = pending.indexOf('\n\n')) >= 0) {
      const block = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (event === 'done' && data) done = JSON.parse(data);
      if (event === 'frame' && data) frame = JSON.parse(data).image;
    }
  }
  if (!done?.ok) throw new Error(`Service render failed: ${done?.message ?? 'event stream ended without a result'}`);
  if (typeof frame !== 'string' || !frame.startsWith('data:image/webp;base64,') || frame.length > 16 * 1024 ** 2) {
    throw new Error('Service render did not return a valid WebP frame.');
  }
  const image = Buffer.from(frame.slice(frame.indexOf(',') + 1), 'base64');
  if (image.toString('ascii', 0, 4) !== 'RIFF' || image.toString('ascii', 8, 12) !== 'WEBP') throw new Error('Invalid rendered WebP bytes.');
  await writeFile(join(home, 'validation.webp'), image);
  console.log(`Session-0 scene rendered successfully: ${join(home, 'validation.webp')}`);
}

async function check(home, name, render) {
  const config = JSON.parse(await readFile(join(home, 'worker.json'), 'utf8'));
  const deadline = Date.now() + 180_000;
  let lastError;
  let report;
  while (Date.now() < deadline) {
    try {
      const service = await scmStatus(name);
      if (service?.State !== 'Running') throw new Error(`SCM state: ${service?.State ?? 'not installed'}`);
      const response = await fetch(`http://127.0.0.1:${config.port}/status`, {
        headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error(`Health HTTP ${response.status}`);
      const health = await response.json();
      if (!Number.isSafeInteger(health.pid) || health.pid < 1) throw new Error('Invalid renderer PID.');
      const processInfo = JSON.parse(await powershell(`Get-CimInstance Win32_Process -Filter 'ProcessId=${health.pid}' | Select-Object ProcessId,ParentProcessId,SessionId | ConvertTo-Json -Compress`));
      assertServiceHealth({ name, service, health, processInfo });
      const parent = JSON.parse(await powershell(`Get-CimInstance Win32_Process -Filter 'ProcessId=${processInfo.ParentProcessId}' | Select-Object ParentProcessId | ConvertTo-Json -Compress`));
      if (parent.ParentProcessId !== service.ProcessId) throw new Error('Renderer does not belong to this SCM service process tree.');
      console.log(`Service ${name}: hardware GPU ready in session 0 (${health.gpu.vendor} ${health.gpu.description}).`);
      report = { name, checkedAt: new Date().toISOString(), sessionId: processInfo.SessionId, pid: health.pid, gpu: health.gpu };
      break;
    } catch (error) {
      lastError = error;
      await new Promise(done => setTimeout(done, 1000));
    }
  }
  if (!report) throw new Error(`Service check failed: ${lastError?.message}. Inspect ${join(home, 'logs')}.`);
  if (render) await renderCheck(config, home);
  await writeFile(join(home, 'validation.json'), JSON.stringify({ ...report, renderChecked: !!render }, null, 2));
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    name: { type: 'string', default: 'MaterialXRender8787' }, config: { type: 'string' }, wrapper: { type: 'string' },
    mode: { type: 'string', default: 'grid' }, render: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(HELP); return; }
  const command = positionals[0];
  if (positionals.length !== 1 || !['install', 'start', 'stop', 'restart', 'status', 'check', 'uninstall'].includes(command)) throw new Error(HELP);
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 is required.');
  const name = serviceId(values.name);
  const home = join(process.env.ProgramData ?? 'C:\\ProgramData', 'MaterialXRender', name);
  const wrapper = join(home, `${name}.exe`);
  if (command === 'status') { console.log(JSON.stringify(await scmStatus(name) ?? { State: 'Not installed' })); return; }
  const elevated = await powershell('$p=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)');
  if (elevated !== 'True') throw new Error('Run this command from an elevated PowerShell. No automatic elevation is performed.');
  if (command === 'install') {
    if (!values.config || !values.wrapper) throw new Error('Install requires --config worker.json and --wrapper WinSW-x64.exe (2.12.0).');
    if (await scmStatus(name)) throw new Error(`Service ${name} already exists. Stop/uninstall it before changing its installation.`);
    const original = JSON.parse(await readFile(resolve(values.config), 'utf8'));
    const config = serviceWorkerConfig(original, { name, home, mode: values.mode });
    const binary = await readFile(resolve(values.wrapper));
    if (createHash('sha256').update(binary).digest('hex') !== WINSW_SHA256) throw new Error('WinSW SHA-256 mismatch; use the official 2.12.0 WinSW-x64.exe.');
    const parent = dirname(home);
    await mkdir(parent, { recursive: true });
    await powershell(`$path=${ps(parent)}; $item=Get-Item -LiteralPath $path;
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Service directory cannot be a reparse point.' };
      $acl=New-Object Security.AccessControl.DirectorySecurity;
      $acl.SetAccessRuleProtection($true,$false);
      $acl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')));
      foreach ($rule in @(@('S-1-5-18','FullControl'),@('S-1-5-32-544','FullControl'),@('S-1-5-19','ReadAndExecute'))) {
        $sid=New-Object Security.Principal.SecurityIdentifier($rule[0]);
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,$rule[1],'ContainerInherit,ObjectInherit','None','Allow')));
      }; Set-Acl -LiteralPath $path -AclObject $acl`);
    await mkdir(home);
    await execute('icacls.exe', [home, '/inheritance:r', '/grant:r',
      '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-19:(OI)(CI)M']);
    for (const directory of ['logs', 'temp', 'profile', 'cache']) await mkdir(join(home, directory), { recursive: true });
    await cp(dirname(original.chrome), join(home, 'browser'), { recursive: true });
    const node = join(home, 'node.exe');
    await cp(process.execPath, node);
    await writeFile(wrapper, binary);
    const configPath = join(home, 'worker.json');
    await writeFile(configPath, JSON.stringify(config, null, 2));
    await writeFile(join(home, `${name}.xml`), serviceXml({ name, home, node, runner: join(ROOT, 'scripts', 'render-grid-worker.mjs'), config: configPath }));
    await execute(wrapper, ['install']);
    console.log(`Installed ${name} as LocalService. Configuration, cache and logs: ${home}`);
    console.log('Run start, then check --render from an elevated PowerShell; repeat check after reboot without signing in.');
    return;
  }
  if (command === 'check') { await check(home, name, values.render); return; }
  if (command === 'uninstall' && (await scmStatus(name))?.State !== 'Stopped') await execute(wrapper, ['stop']);
  await execute(wrapper, [command]);
  if (command === 'start' || command === 'restart') await check(home, name, false);
  console.log(`${name}: ${command} complete.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`[render-service] ${error.message}`); process.exitCode = 1; });
}
