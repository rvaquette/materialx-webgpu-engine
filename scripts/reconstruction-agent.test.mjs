import test from 'node:test';
import assert from 'node:assert/strict';
import { ReconstructionAgent, validateImage } from '../tools/reconstruction-agent.mjs';
import { validateSelectedScene } from '../tools/reconstruction-scene.mjs';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const proposal = {
  version: 1,
  camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 42 },
  light: { position: [-2, 4, 3], color: [1, 1, 1], intensity: 30 },
  ground: { enabled: false, color: [0.2, 0.2, 0.2], size: 5 },
  objects: [], unsupported: [{ id: 'obj1', label: 'complexe', reason: 'forme non disponible' }],
};
const targets = [{ id: 'obj1', label: 'complexe', rect: [0, 0, 1, 1] }];

function fixture(sendAndWait = async () => ({ data: { content: JSON.stringify(proposal) } })) {
  const calls = [];
  const session = {
    sessionId: 'test',
    sendAndWait: async (...args) => { calls.push(['send', ...args]); return sendAndWait(); },
    abort: async () => { calls.push(['abort']); },
    disconnect: async () => { calls.push(['disconnect']); },
  };
  const client = {
    start: async () => { calls.push(['start']); },
    listModels: async () => [{ id: 'vision', name: 'Vision', vendor: 'Vendor', capabilities: { supports: { vision: true } } }],
    createSession: async config => { calls.push(['session', config]); return session; },
    deleteSession: async id => { calls.push(['delete', id]); },
    stop: async () => { calls.push(['stop']); },
  };
  return { agent: new ReconstructionAgent({ makeClient: () => client }), calls };
}

test('exige un accord explicite et un modèle vision avant tout envoi', async () => {
  const { agent, calls } = fixture();
  await assert.rejects(agent.analyse({ bytes: png, mime: 'image/png', model: 'vision', consent: false, targets }), /accord explicite/);
  assert.equal(calls.length, 0);
  await agent.listModels();
  await assert.rejects(agent.analyse({ bytes: png, mime: 'image/png', model: 'autre', consent: true, targets }), /Modèle vision/);
  assert.equal(calls.some(([kind]) => kind === 'send'), false);
  assert.deepEqual(await agent.analyse({ bytes: png, mime: 'image/png', model: 'vision', consent: true, targets }), proposal);
  const session = calls.find(([kind]) => kind === 'session')[1];
  assert.deepEqual(session.tools.availableTools, []);
  assert.equal(session.instructions.skipCustomInstructions, true);
  assert.equal(session.git.enableHostGitOperations, false);
  assert.equal(session.skills.enabled, false);
  assert.equal(session.permissions.onRequest().kind, 'denied-no-approval-rule-and-could-not-request-from-user');
  assert.equal(calls.find(([kind]) => kind === 'send')[1].attachments[0].mimeType, 'image/png');
  await agent.close();
});

test('rejette une réponse invalide et nettoie la session', async () => {
  const { agent, calls } = fixture(async () => ({ data: { content: '{"version":1,"code":"evil()"}' } }));
  await agent.listModels();
  await assert.rejects(agent.analyse({ bytes: png, mime: 'image/png', model: 'vision', consent: true, targets }), /Reconstruction/);
  assert.ok(calls.some(([kind]) => kind === 'delete'));
  await agent.close();
});

test('annule une analyse et ne retourne pas de proposition après annulation', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const { agent, calls } = fixture(async () => { await pending; return { data: { content: JSON.stringify(proposal) } }; });
  await agent.listModels();
  const result = agent.analyse({ bytes: png, mime: 'image/png', model: 'vision', consent: true, targets });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await agent.cancel(), true);
  release();
  await assert.rejects(result, /annulée/);
  assert.ok(calls.some(([kind]) => kind === 'abort'));
  await agent.close();
});

test('refuse les formats différents de leur signature', () => {
  assert.throws(() => validateImage(png, 'image/jpeg'), /format déclaré/);
  assert.throws(() => validateImage(Buffer.alloc(0), 'image/png'), /Image non prise en charge/);
});

test('exclut toute proposition qui ajoute ou oublie un objet sélectionné', () => {
  assert.deepEqual(validateSelectedScene(proposal, targets), proposal);
  assert.throws(() => validateSelectedScene({ ...proposal, unsupported: [] }, targets), /exactement/);
  assert.throws(() => validateSelectedScene({ ...proposal, unsupported: [{ ...proposal.unsupported[0], id: 'other' }] }, targets), /exactement/);
  assert.throws(() => validateSelectedScene({ ...proposal, ground: { ...proposal.ground, enabled: true } }, targets), /sol non sélectionné/);
});

test('accepte plusieurs primitives pour un objet et refuse un élément étranger', () => {
  const part = {
    id: 'head', target: 'obj1', kind: 'sphere', position: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    color: [0.5, 0.5, 0.5], roughness: 0.5, metalness: 0, confidence: 'low', reason: 'une vue',
  };
  const scene = { ...proposal, objects: [part, { ...part, id: 'body', kind: 'capsule' }], unsupported: [] };
  assert.deepEqual(validateSelectedScene(scene, targets), scene);
  assert.throws(() => validateSelectedScene({ ...scene, objects: [...scene.objects, { ...part, id: 'other', target: 'obj2' }] }, targets), /exactement/);
  assert.throws(() => validateSelectedScene({ ...scene, unsupported: proposal.unsupported }, targets), /exactement/);
});
