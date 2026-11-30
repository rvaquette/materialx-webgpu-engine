import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { diagnoseHunyuan } from '../tools/reconstruction-hunyuan.mjs';
import { ReconstructionMesh } from '../tools/reconstruction-mesh.mjs';

async function installation(t) {
  const root = await mkdtemp(join(tmpdir(), 'mx-hunyuan-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = 'raise RuntimeError("The preparation diagnostic must not import Hunyuan")\n';
  for (const relative of [
    ['hy3dshape', 'hy3dshape', 'pipelines.py'],
    ['hy3dpaint', 'textureGenPipeline.py'],
    ['hy3dpaint', 'utils', 'multiview_utils.py'],
    ['hy3dpaint', 'DifferentiableRenderer', 'MeshRender.py'],
    ['hy3dpaint', 'cfgs', 'hunyuan-paint-pbr.yaml'],
    ['hy3dshape', 'LICENSE'], ['hy3dpaint', 'LICENSE'],
  ]) {
    const path = join(root, ...relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source);
  }
  return { root, source };
}

test('diagnostique une archive locale sans Git, import Hunyuan ou chargement de poids', async t => {
  const { root, source } = await installation(t);
  const calls = [];
  const report = await diagnoseHunyuan({ root, python: process.execPath }, undefined, async (command, args) => {
    calls.push({ command, args });
    return { stdout: command === 'nvidia-smi' ? 'NVIDIA T500, 2048\r\n' : JSON.stringify({
      python: '3.8.1', version: [3, 8], missing: ['torch', 'diffusers'],
    }) };
  });
  assert.equal(report.ready, false);
  assert.equal(report.inferenceEnabled, false);
  assert.equal(report.sources.length, 5);
  assert.ok(report.sources.every(item => item.sha256 === createHash('sha256').update(source).digest('hex')));
  assert.equal(report.licenses.length, 2);
  assert.deepEqual(report.gpus, [{ name: 'NVIDIA T500', memoryMiB: 2048 }]);
  assert.deepEqual(report.missingModules, ['torch', 'diffusers']);
  assert.match(report.issues.join('\n'), /Python 3.10/);
  assert.match(report.issues.join('\n'), /VRAM/);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args.slice(0, 2), ['-I', '-c']);
  assert.equal(calls[1].command, 'nvidia-smi');
});

test('des modules et un gros GPU présents ne débloquent jamais une inférence ou un repli TripoSR', async t => {
  const { root } = await installation(t);
  const report = await diagnoseHunyuan({ root, python: process.execPath }, undefined, async command => ({
    stdout: command === 'nvidia-smi' ? 'GPU, 49152\n'
      : JSON.stringify({ python: '3.11.15', version: [3, 11], missing: [] }),
  }));
  assert.equal(report.ready, false);
  assert.equal(report.inferenceEnabled, false);
  let launches = 0;
  const mesh = new ReconstructionMesh({
    env: { MX_RECONSTRUCTION_MESH_BACKEND: 'hunyuan3d21', MX_HUNYUAN_ROOT: root,
      MX_TRIPOSR_ROOT: root, MX_TRIPOSR_PYTHON: process.execPath,
      MX_TRIPOSR_MODEL: root, MX_TRIPOSR_WEIGHTS_SHA256: 'a'.repeat(64) },
    launch: () => { launches++; throw new Error('No inference is allowed'); },
  });
  assert.throws(() => mesh.start({}), /préparation uniquement/);
  assert.equal(mesh.job, undefined);
  assert.equal(launches, 0);
  assert.throws(() => mesh.result('unavailable'), /inconnue/);
  await mesh.close();
});

test('signale prérequis absents et échecs du diagnostic plutôt qu’une disponibilité supposée', async t => {
  const { root } = await installation(t);
  await rm(join(root, 'hy3dpaint', 'textureGenPipeline.py'));
  const report = await diagnoseHunyuan({ root }, undefined, async () => { throw new Error('nvidia-smi absent'); });
  assert.equal(report.python, null);
  assert.equal(report.missingModules, null);
  assert.match(report.issues.join('\n'), /Source absente/);
  assert.match(report.issues.join('\n'), /MX_HUNYUAN_PYTHON non défini/);
  assert.match(report.issues.join('\n'), /Diagnostic NVIDIA impossible.*nvidia-smi absent/);
  const mesh = new ReconstructionMesh({ env: { MX_RECONSTRUCTION_MESH_BACKEND: 'unknown' } });
  assert.throws(() => mesh.configuration(), /triposr ou hunyuan3d21/);
  const relative = new ReconstructionMesh({
    env: { MX_RECONSTRUCTION_MESH_BACKEND: 'hunyuan3d21', MX_HUNYUAN_ROOT: 'relative' },
  });
  assert.throws(() => relative.configuration(), /chemins absolus/);
});
