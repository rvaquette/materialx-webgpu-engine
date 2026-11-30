import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { reconstructionApi } from '../tools/reconstruction-api.mjs';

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
