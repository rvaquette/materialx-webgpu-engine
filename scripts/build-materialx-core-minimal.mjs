import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = resolve(process.env.MX_SOURCE_DIR ?? 'D:/WebGL2/MaterialX/MaterialX-rva');
const pinnedRevision = '670d0928feb760bdc7c52f86690aa0837afe35cd';
const emsdkRoot = resolve(process.env.EMSDK ?? 'D:/emsdk');
const cmakeFile = join(sourceRoot, 'source', 'JsMaterialX', 'CMakeLists.txt');
const bindingFile = join(sourceRoot, 'source', 'JsMaterialX', 'JsMaterialXCore', 'JsMaterialXCoreMinimal.cpp');
const formatBindingFile = join(sourceRoot, 'source', 'JsMaterialX', 'JsMaterialXFormat', 'JsMaterialXFormatMinimal.cpp');
const coreTemplate = join(projectRoot, 'scripts', 'materialx-core-minimal.cpp');
const formatTemplate = join(projectRoot, 'scripts', 'materialx-format-minimal.cpp');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with exit code ${result.status}.`);
}

function git(args, options = {}) {
  const result = spawnSync('git', args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

const coreDeps = /set\(CORE_DEPS[\s\S]*?\)/;
const formatDeps = /set\(FORMAT_DEPS[\s\S]*?\)/;
const cmakeRelative = 'source/JsMaterialX/CMakeLists.txt';
const bindingRelative = 'source/JsMaterialX/JsMaterialXCore/JsMaterialXCoreMinimal.cpp';
const formatBindingRelative = 'source/JsMaterialX/JsMaterialXFormat/JsMaterialXFormatMinimal.cpp';

function patchCmake(source) {
  if (!coreDeps.test(source) || !formatDeps.test(source)) {
    throw new Error('Could not locate the MaterialX Core and Format dependency declarations.');
  }
  return source.replace(
    coreDeps,
    'set(CORE_DEPS ${CORE}JsMaterialXCoreMinimal.cpp\n    ${CORE}JsExceptions.cpp)',
  ).replace(
    formatDeps,
    'set(FORMAT_DEPS ${FORMAT}JsMaterialXFormatMinimal.cpp\n    ${FORMAT}JsUtil.cpp\n    ${FORMAT}JsEnviron.cpp)',
  );
}

function lines(output) {
  return output === '' ? [] : output.split(/\r?\n/);
}

const normalizeEol = (text) => text.replace(/\r\n/g, '\n').trimEnd();

// An interrupted run (e.g. Ctrl+C during cmake) skips the cleanup below and leaves the
// temporary patch behind. Undo it only when the leftovers are exactly our own files.
function recoverInterruptedRun() {
  const staged = lines(git(['-C', sourceRoot, 'diff', '--cached', '--name-only']));
  const modified = lines(git(['-C', sourceRoot, 'diff', '--name-only']));
  const untracked = lines(git(['-C', sourceRoot, 'ls-files', '--others', '--exclude-standard']));
  if (staged.length === 0 && modified.length === 0 && untracked.length === 0) return;
  const temporaryFiles = new Map([
    [bindingRelative, [bindingFile, coreTemplate]],
    [formatBindingRelative, [formatBindingFile, formatTemplate]],
  ]);
  const isLeftover = staged.length === 0
    && modified.every((file) => file === cmakeRelative)
    && untracked.every((file) => temporaryFiles.has(file))
    && untracked.every((file) => {
      const [path, template] = temporaryFiles.get(file);
      return readFileSync(path).equals(readFileSync(template));
    })
    && (modified.length === 0 || normalizeEol(readFileSync(cmakeFile, 'utf8'))
      === normalizeEol(patchCmake(git(['-C', sourceRoot, 'show', `HEAD:${cmakeRelative}`]))));
  if (!isLeftover) {
    throw new Error('MaterialX source must be clean before applying the temporary minimal-binding patch.');
  }
  console.warn('Removing the temporary minimal-binding patch left by an interrupted build.');
  if (modified.length > 0) git(['-C', sourceRoot, 'checkout', '--', cmakeRelative]);
  for (const file of untracked) unlinkSync(temporaryFiles.get(file)[0]);
  if (git(['-C', sourceRoot, 'status', '--porcelain', '--untracked-files=all']) !== '') {
    throw new Error('MaterialX source must be clean before applying the temporary minimal-binding patch.');
  }
}

if (!existsSync(cmakeFile) || !existsSync(coreTemplate) || !existsSync(formatTemplate)) {
  throw new Error('MaterialX source or binding template is missing.');
}
const revision = git(['-C', sourceRoot, 'rev-parse', 'HEAD']);
const upstreamBase = git(['-C', sourceRoot, 'merge-base', pinnedRevision, 'HEAD']);
if (upstreamBase !== pinnedRevision) {
  throw new Error(`MaterialX source must include upstream ${pinnedRevision}; found ${revision}.`);
}
recoverInterruptedRun();
if (existsSync(bindingFile) || existsSync(formatBindingFile)) {
  throw new Error('Refusing to overwrite an existing minimal binding file.');
}
const originalCmake = readFileSync(cmakeFile, 'utf8');
const patchedCmake = patchCmake(originalCmake);
const buildRoot = mkdtempSync(join(tmpdir(), 'materialx-core-minimal-'));
const env = {
  ...process.env,
  MX_CORE_DIR: join(buildRoot, 'bin'),
  MX_LIB_ROOT: join(sourceRoot, 'libraries'),
};

// Ctrl+C also stops the running child; keep Node alive so the finally block restores the source.
process.on('SIGINT', () => {});

try {
  writeFileSync(cmakeFile, patchedCmake);
  writeFileSync(bindingFile, readFileSync(coreTemplate));
  writeFileSync(formatBindingFile, readFileSync(formatTemplate));
  run('cmake', [
    '-S', sourceRoot, '-B', buildRoot, '-G', 'Ninja',
    '-DMATERIALX_BUILD_JS=ON',
    `-DMATERIALX_EMSDK_PATH=${emsdkRoot}`,
    '-DMATERIALX_BUILD_GEN_GLSL=OFF',
    '-DMATERIALX_BUILD_GEN_OSL=OFF',
    '-DMATERIALX_BUILD_GEN_MDL=OFF',
    '-DMATERIALX_BUILD_GEN_MSL=OFF',
    '-DMATERIALX_BUILD_GEN_SLANG=OFF',
    '-DMATERIALX_BUILD_RENDER=OFF',
    '-DMATERIALX_BUILD_SHARED_LIBS=OFF',
    '-DCMAKE_BUILD_TYPE=Release',
  ], { cwd: projectRoot });
  run('cmake', ['--build', buildRoot, '--target', 'JsMaterialXCore', '--parallel', '2'], { cwd: projectRoot });
  if (process.platform === 'win32') {
    run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'npm run build:static'], { cwd: projectRoot, env });
  } else {
    run('npm', ['run', 'build:static'], { cwd: projectRoot, env });
  }
} finally {
  try {
    writeFileSync(cmakeFile, originalCmake);
  } finally {
    try {
      rmSync(buildRoot, { recursive: true, force: true });
    } finally {
      try {
        if (existsSync(bindingFile)) unlinkSync(bindingFile);
      } finally {
        if (existsSync(formatBindingFile)) unlinkSync(formatBindingFile);
      }
    }
  }
  if (existsSync(bindingFile) || existsSync(formatBindingFile)) {
    throw new Error('Temporary MaterialX binding files were not removed.');
  }
  const cleanupStatus = git(['-C', sourceRoot, 'status', '--porcelain', '--untracked-files=all']);
  if (cleanupStatus !== '') {
    throw new Error(`MaterialX source cleanup was incomplete:\n${cleanupStatus}`);
  }
}
