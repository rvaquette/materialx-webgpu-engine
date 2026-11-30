import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { reconstructionApi } from '../tools/reconstruction-api.mjs';
import { reconstructionGlb } from '../tests/fixtures/reconstruction-glb.mjs';

test('exige origine locale et jeton avant toute opération Copilot', async () => {
  const calls = [];
  const agent = {
    listModels: async () => { calls.push('models'); return []; },
    analyse: async data => { calls.push(data); return { version: 1 }; },
    cancel: async () => { calls.push('cancel'); return true; },
  };
  let origin;
  const handler = reconstructionApi({ token: 'secret', origin: () => origin, agent });
  const server = createServer((req, res) => void handler(req, res, () => { res.writeHead(404); res.end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, headers, body = '{}') => fetch(`${origin}/__reconstruction/${path}`, { method: 'POST', headers, body });
  const headers = { origin, authorization: 'Bearer secret', 'content-type': 'application/json' };
  try {
    assert.equal((await request('models', {})).status, 403);
    assert.equal((await request('models', { ...headers, origin: 'https://other.example' })).status, 403);
    assert.equal(calls.length, 0);
    assert.equal((await request('models', headers)).status, 200);
    assert.deepEqual(calls, ['models']);
    assert.equal((await request('analyse', headers, '{"image":"!"}')).status, 400);
    assert.deepEqual(calls, ['models']);
    const body = JSON.stringify({ consent: true, image: 'iVBORw0KGgo=', mime: 'image/png', model: 'vision', targets: [] });
    assert.equal((await request('analyse', headers, body)).status, 200);
    assert.equal(calls[1].bytes.toString('hex'), '89504e470d0a1a0a');
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('protège également le worker local et livre son GLB sans chemin de fichier ni URL publique', async () => {
  const calls = [];
  const bytes = reconstructionGlb();
  const mesh = {
    diagnose: async () => { calls.push('diagnose'); return { dependencies: true }; },
    start: body => { calls.push(body); return { id: 'job', state: 'running' }; },
    status: id => { calls.push(id); return { id, state: 'succeeded' }; },
    result: id => { calls.push(id); return bytes; },
    cancel: async id => { calls.push(id); return true; },
  };
  let origin;
  const handler = reconstructionApi({ token: 'secret', origin: () => origin, agent: {}, mesh });
  const server = createServer((req, res) => void handler(req, res, () => { res.writeHead(404); res.end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin, authorization: 'Bearer secret', 'content-type': 'application/json' };
  const request = (path, body = {}, auth = headers) => fetch(`${origin}/__reconstruction/mesh/${path}`, {
    method: 'POST', headers: auth, body: JSON.stringify(body),
  });
  try {
    assert.equal((await request('diagnose', {}, {})).status, 403);
    assert.equal((await request('start', {}, { ...headers, origin: 'https://other.invalid' })).status, 403);
    assert.equal(calls.length, 0);
    assert.equal((await request('diagnose')).status, 200);
    assert.equal((await request('start', { confirmed: true, objects: [] })).status, 202);
    assert.equal((await request('status', { path: 'scene.glb' })).status, 400);
    assert.equal((await request('status', { id: 'job' })).status, 200);
    const result = await request('result', { id: 'job' });
    assert.equal(result.headers.get('content-type'), 'model/gltf-binary');
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
    assert.equal((await request('cancel', { id: 'job' })).status, 200);
    assert.equal(calls.filter(call => call === 'job').length, 3);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
