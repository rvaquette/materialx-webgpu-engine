import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { argsHandler, ARGS_ROUTE, parseScriptArgs } from './script-args.mjs';

test('--arg serves the folders it names and keeps other values', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mx-args-'));
  const server = createServer();
  try {
    await mkdir(join(root, 'Oak', '2k'), { recursive: true });
    await writeFile(join(root, 'Oak', '2k', 'Oak DIF.png'), 'png');
    await writeFile(join(root, 'secret.txt'), 'secret');
    const { args, mounts } = await parseScriptArgs([`textures=${join(root, 'Oak')}`, 'quality=2k', 'note=a=b']);
    assert.deepEqual(args, { textures: `${ARGS_ROUTE}/0`, quality: '2k', note: 'a=b' });
    await assert.rejects(parseScriptArgs(['textures']), /name=value/);

    const handler = argsHandler(mounts);
    server.on('request', (request, response) => handler(request, response));
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${server.address().port}/0`;
    assert.deepEqual(await (await fetch(url)).json(), { files: ['Oak/2k/Oak DIF.png'] });
    const image = await fetch(`${url}/2k/Oak%20DIF.png`);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal(await image.text(), 'png');
    assert.equal((await fetch(`${url}/%2e%2e%2fsecret.txt`)).status, 404);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
