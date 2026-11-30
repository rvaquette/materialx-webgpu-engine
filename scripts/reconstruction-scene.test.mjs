import test from 'node:test';
import assert from 'node:assert/strict';
import { reconstructionScript, validateReconstruction } from '../tools/reconstruction-scene.mjs';

function scene() {
  return {
    version: 1,
    camera: { eye: [3, 2, 4], target: [0, 0, 0], fov: 42 },
    light: { position: [-2, 4, 3], color: [1, 1, 1], intensity: 30 },
    ground: { enabled: true, color: [0.2, 0.2, 0.2], size: 5 },
    objects: [{
      id: 'ball', target: 'ball', kind: 'sphere', position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
      color: [0.1, 0.4, 0.7], roughness: 0.3, metalness: 0, confidence: 'low', reason: 'Une seule vue',
    }],
    unsupported: [{ id: 'tree', label: 'arbre', reason: 'forme non prise en charge' }],
  };
}

test('génère des instructions fixes modifiables à partir des hypothèses', () => {
  const value = scene();
  const script = reconstructionScript(value, { capture: true });
  assert.match(script, /object_ball = new Sphere\(\)/);
  assert.match(script, /object_ball\.material = material_ball/);
  assert.match(script, /await save\("reconstruction\.png"\)/);
  assert.doesNotMatch(script, /arbre|forme non prise en charge/);
  value.objects[0].kind = 'torus';
  assert.match(reconstructionScript(value), /new Torus\(\)/);
});

test('refuse les valeurs hors bornes, propriétés inconnues et identifiants exécutables', () => {
  for (const change of [
    value => { value.objects[0].id = 'ball;evil()'; },
    value => { value.objects[0].scale[0] = Infinity; },
    value => { value.objects[0].color[0] = -1; },
    value => { value.objects[0].kind = 'eval'; },
    value => { value.objects[0].extra = 'unexpected'; },
    value => { value.objects.push({ ...value.objects[0] }); },
    value => { value.camera.target = [...value.camera.eye]; },
  ]) {
    const value = scene();
    change(value);
    assert.throws(() => validateReconstruction(value), /Reconstruction/);
  }
});

test('ne rend pas l’ancienne scène lorsqu’aucun objet n’est reconstruit', () => {
  const value = scene();
  value.objects = [];
  value.ground.enabled = false;
  assert.throws(() => reconstructionScript(value), /Aucun objet/);
});
