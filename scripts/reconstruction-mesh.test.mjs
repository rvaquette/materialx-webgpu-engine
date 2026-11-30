import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { randomFillSync } from 'node:crypto';
import { ReconstructionMesh, validateMeshGlb, validateMeshRequest } from '../tools/reconstruction-mesh.mjs';
import { reconstructionGlb } from '../tests/fixtures/reconstruction-glb.mjs';
import { encodePng } from './png.mjs';

const request = { confirmed: true, objects: [{ id: 'objet1', label: 'tasse', image: 'iVBORw0KGgo=' }] };

test('exige des masques confirmés, des identités uniques et une configuration locale explicite', () => {
  assert.throws(() => validateMeshRequest({ ...request, confirmed: false }), /confirmez/);
  assert.throws(() => validateMeshRequest({ ...request, objects: [request.objects[0], request.objects[0]] }), /Sélection invalide/);
  assert.throws(() => validateMeshRequest({ ...request, objects: [{ ...request.objects[0], path: 'image.png' }] }), /invalide/);
  const worker = new ReconstructionMesh({ env: {} });
  assert.throws(() => worker.start(request), /non configuré/);
  assert.equal(worker.job, undefined);
  assert.throws(() => validateMeshRequest({ ...request, objects: [{ ...request.objects[0], image: 'iVBORw0KGgp=' }] }), /canonique/);
  const png = encodePng(512, 512, randomFillSync(new Uint8Array(512 * 512 * 4)));
  assert.deepEqual(validateMeshRequest({ ...request, objects: [{ ...request.objects[0], image: png.toString('base64') }] })[0].bytes, png);
});

test('refuse faux GLB, objets étrangers, UV ou textures absents et dépendances externes', () => {
  assert.throws(() => validateMeshGlb(Buffer.from('OBJ is not GLB'), ['objet1']), /GLB/);
  assert.throws(() => validateMeshGlb(reconstructionGlb(['autre']), ['objet1']), /objets choisis/);
  assert.throws(() => validateMeshGlb(reconstructionGlb(['objet1'], gltf => {
    delete gltf.meshes[0].primitives[0].attributes.TEXCOORD_0;
  }), ['objet1']), /UV/);
  assert.throws(() => validateMeshGlb(reconstructionGlb(['objet1'], gltf => {
    gltf.images[0].uri = 'https://example.invalid/texture.png';
  }), ['objet1']), /incorporées/);
  assert.equal(validateMeshGlb(reconstructionGlb(['objet1', 'objet2']), ['objet1', 'objet2']).nodes.length, 2);
});

async function workerFixture(t, script, timeout = 5_000) {
  const directory = await mkdtemp(join(tmpdir(), 'mx-triposr-test-'));
  const file = join(directory, 'fixture.glb');
  await writeFile(file, reconstructionGlb());
  let launched;
  const started = new Promise(resolve => { launched = resolve; });
  const worker = new ReconstructionMesh({
    env: { ...process.env, MX_TRIPOSR_PYTHON: process.execPath, MX_TRIPOSR_ROOT: directory,
      MX_TRIPOSR_MODEL: directory, MX_TRIPOSR_WEIGHTS_SHA256: 'a'.repeat(64) },
    timeout,
    launch: (_command, args, options) => {
      assert.equal(options.shell, false);
      assert.equal(options.env.HF_HUB_OFFLINE, '1');
      assert.equal(options.env.TRANSFORMERS_OFFLINE, '1');
      const child = spawn(process.execPath, ['-e', script, args.at(-1), file], options);
      launched({ child, work: args.at(-1) });
      return child;
    },
  });
  worker.diagnose = async () => ({ dependencies: true });
  t.after(async () => { await worker.close(); await rm(directory, { recursive: true, force: true }); });
  return { worker, started };
}

test('rapporte la progression, publie seulement un GLB validé et nettoie les fichiers temporaires', async t => {
  const { worker, started } = await workerFixture(t, `
    const fs = require('node:fs'); const path = require('node:path');
    console.log('MX_PROGRESS {"phase":"Cuisson","completed":0}');
    fs.copyFileSync(process.argv[2], path.join(process.argv[1], 'scene.glb'));
  `);
  const job = worker.start(request);
  assert.throws(() => worker.result(job.id), /pas disponible/);
  assert.throws(() => worker.start(request), /déjà en cours/);
  const { work } = await started;
  await worker.job.done;
  assert.equal(worker.status(job.id).state, 'succeeded');
  assert.deepEqual(worker.result(job.id), reconstructionGlb());
  await assert.rejects(access(work), /ENOENT/);
  assert.throws(() => worker.status('other'), /inconnue/);
});

test('annule le processus concerné sans publier de résultat et permet une relance', async t => {
  const { worker, started } = await workerFixture(t, `
    console.log('MX_PROGRESS {"phase":"Inference","completed":0}');
    setInterval(() => {}, 1000);
  `);
  const job = worker.start(request);
  const { child, work } = await started;
  await once(child.stdout, 'data');
  assert.equal(worker.status(job.id).phase, 'Inference');
  assert.equal(await worker.cancel(job.id), true);
  assert.equal(worker.status(job.id).state, 'cancelled');
  assert.throws(() => worker.result(job.id), /pas disponible/);
  await assert.rejects(access(work), /ENOENT/);
  const next = worker.start(request);
  assert.notEqual(next.id, job.id);
  await worker.cancel(next.id);
});

test('borne le temps de calcul et refuse une sortie invalide plutôt qu’un succès vide', async t => {
  const { worker } = await workerFixture(t, 'setInterval(() => {}, 1000);', 200);
  const job = worker.start(request);
  await worker.job.done;
  assert.equal(worker.status(job.id).state, 'failed');
  assert.match(worker.status(job.id).error, /Délai/);
  assert.throws(() => worker.result(job.id), /pas disponible/);
  const invalid = await workerFixture(t, `
    require('node:fs').writeFileSync(require('node:path').join(process.argv[1], 'scene.glb'), 'not glb');
  `);
  const bad = invalid.worker.start(request);
  await invalid.worker.job.done;
  assert.equal(invalid.worker.status(bad.id).state, 'failed');
  assert.match(invalid.worker.status(bad.id).error, /GLB/);
});
