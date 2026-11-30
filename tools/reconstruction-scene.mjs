const SHAPES = new Map([
  ['sphere', 'Sphere'],
  ['cube', 'Cube'],
  ['cylinder', 'Cylinder'],
  ['capsule', 'Capsule'],
  ['torus', 'Torus'],
  ['plane', 'Plane'],
]);

function fail(path, message) {
  throw new Error(`Reconstruction : ${path} ${message}.`);
}

function record(value, path, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'doit être un objet');
  const actual = Object.keys(value);
  if (actual.length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    fail(path, `doit contenir exactement : ${keys.join(', ')}`);
  }
}

function number(value, path, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(path, `doit être un nombre fini entre ${min} et ${max}`);
  }
}

function vector(value, path, min, max) {
  if (!Array.isArray(value) || value.length !== 3) fail(path, 'doit contenir trois nombres');
  value.forEach((v, index) => number(v, `${path}[${index}]`, min, max));
}

function text(value, path, max) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    fail(path, `doit être un texte non vide de ${max} caractères maximum`);
  }
}

/** Validate an untrusted JSON scene without executing any of its contents. */
export function validateReconstruction(scene) {
  record(scene, 'scène', ['version', 'camera', 'light', 'ground', 'objects', 'unsupported']);
  if (scene.version !== 1) fail('version', 'doit valoir 1');
  record(scene.camera, 'caméra', ['eye', 'target', 'fov']);
  vector(scene.camera.eye, 'camera.eye', -100, 100);
  vector(scene.camera.target, 'camera.target', -100, 100);
  number(scene.camera.fov, 'camera.fov', 10, 110);
  if (Math.hypot(...scene.camera.eye.map((v, i) => v - scene.camera.target[i])) < 0.01) {
    fail('caméra', 'ne peut pas viser sa propre position');
  }
  record(scene.light, 'lumière', ['position', 'color', 'intensity']);
  vector(scene.light.position, 'light.position', -100, 100);
  vector(scene.light.color, 'light.color', 0, 1);
  number(scene.light.intensity, 'light.intensity', 0, 1000);
  record(scene.ground, 'sol', ['enabled', 'color', 'size']);
  if (typeof scene.ground.enabled !== 'boolean') fail('ground.enabled', 'doit être un booléen');
  vector(scene.ground.color, 'ground.color', 0, 1);
  number(scene.ground.size, 'ground.size', 0.1, 100);
  if (!Array.isArray(scene.objects) || scene.objects.length > 16) fail('objects', 'doit être une liste de 0 à 16 objets');
  const ids = new Set();
  for (const [index, object] of scene.objects.entries()) {
    const path = `objects[${index}]`;
    record(object, path, ['id', 'target', 'kind', 'position', 'rotation', 'scale', 'color', 'roughness', 'metalness', 'confidence', 'reason']);
    if (typeof object.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(object.id) || ids.has(object.id)) {
      fail(`${path}.id`, 'doit être un identifiant ASCII unique');
    }
    ids.add(object.id);
    if (typeof object.target !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(object.target)) {
      fail(`${path}.target`, 'doit être un identifiant ASCII de sélection');
    }
    if (!SHAPES.has(object.kind)) fail(`${path}.kind`, 'est une forme non prise en charge');
    vector(object.position, `${path}.position`, -50, 50);
    vector(object.rotation, `${path}.rotation`, -3600, 3600);
    vector(object.scale, `${path}.scale`, 0.02, 20);
    vector(object.color, `${path}.color`, 0, 1);
    number(object.roughness, `${path}.roughness`, 0, 1);
    number(object.metalness, `${path}.metalness`, 0, 1);
    if (!['low', 'medium', 'high'].includes(object.confidence)) fail(`${path}.confidence`, 'doit être low, medium ou high');
    text(object.reason, `${path}.reason`, 300);
  }
  if (!Array.isArray(scene.unsupported) || scene.unsupported.length > 16) fail('unsupported', 'doit être une liste de 0 à 16 éléments');
  for (const [index, item] of scene.unsupported.entries()) {
    record(item, `unsupported[${index}]`, ['id', 'label', 'reason']);
    if (typeof item.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(item.id) || ids.has(item.id)) {
      fail(`unsupported[${index}].id`, 'doit être un identifiant ASCII unique');
    }
    ids.add(item.id);
    text(item.label, `unsupported[${index}].label`, 80);
    text(item.reason, `unsupported[${index}].reason`, 300);
  }
  return scene;
}

export function validateTargets(targets) {
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > 16) {
    throw new Error('Sélectionnez entre 1 et 16 objets dans l’image.');
  }
  const ids = new Set();
  for (const target of targets) {
    if (!target || typeof target !== 'object' || Array.isArray(target)
      || Object.keys(target).sort().join(',') !== 'id,label,rect'
      || typeof target.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(target.id) || ids.has(target.id)
      || typeof target.label !== 'string' || !target.label.trim() || target.label.length > 80 || /[\u0000-\u001f\u007f]/.test(target.label)
      || !Array.isArray(target.rect) || target.rect.length !== 4
      || target.rect.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
      || target.rect[2] < 0.005 || target.rect[3] < 0.005
      || target.rect[0] + target.rect[2] > 1.000001 || target.rect[1] + target.rect[3] > 1.000001) {
      throw new Error('Sélection invalide : identifiant, nom ou rectangle incorrect.');
    }
    ids.add(target.id);
  }
  return targets;
}

export function validateSelectedScene(scene, targets) {
  validateReconstruction(scene);
  validateTargets(targets);
  if (scene.ground.enabled) throw new Error('Un sol non sélectionné ne peut pas être ajouté.');
  const ids = new Set(targets.map(target => target.id));
  const represented = new Set(scene.objects.map(item => item.target));
  const missing = new Set(scene.unsupported.map(item => item.id));
  if ([...represented, ...missing].some(id => !ids.has(id))
    || [...ids].some(id => !represented.has(id) && !missing.has(id))
    || [...missing].some(id => represented.has(id))) {
    throw new Error('La proposition doit contenir exactement les objets sélectionnés, ou les signaler non pris en charge.');
  }
  return scene;
}

/** Generate only fixed engine instructions and validated numeric literals. */
export function reconstructionScript(input, { capture = false, exposeParameters = false, silhouetteTarget } = {}) {
  const scene = validateReconstruction(input);
  if (!scene.objects.length && !scene.ground.enabled) throw new Error('Aucun objet reconstruit à rendre ou à exporter.');
  const literal = value => JSON.stringify(value);
  const lines = ['// Scène reconstruite : les paramètres sont des hypothèses modifiables.'];
  for (const object of scene.objects) {
    const material = `material_${object.id}`;
    lines.push(`${material} = new StandardSurface();`);
    lines.push(`${material}.base_color = ${literal(object.color)};`);
    lines.push(`${material}.specular_roughness = ${object.roughness};`);
    lines.push(`${material}.metalness = ${object.metalness};`);
    if (silhouetteTarget !== undefined) {
      lines.push(`${material}.base = 0;`, `${material}.specular = 0;`, `${material}.metalness = 0;`,
        `${material}.emission = 1;`, `${material}.emission_color = ${object.target === silhouetteTarget ? '[1,0,0]' : '[0,1,0]'};`);
    }
    if (exposeParameters) {
      for (const input of ['base_color', 'specular_roughness', 'metalness']) lines.push(`expose(${material}, "${input}");`);
    }
    lines.push(`object_${object.id} = new ${SHAPES.get(object.kind)}();`);
    lines.push(`object_${object.id}.translate = ${literal(object.position)};`);
    lines.push(`object_${object.id}.rotate = ${literal(object.rotation)};`);
    lines.push(`object_${object.id}.scale = ${literal(object.scale)};`);
    lines.push(`object_${object.id}.material = ${material};`);
  }
  if (scene.ground.enabled) {
    lines.push('groundMaterial = new StandardSurface();');
    lines.push(`groundMaterial.base_color = ${literal(scene.ground.color)};`);
    lines.push(`ground = new Plane({ width: ${scene.ground.size}, length: ${scene.ground.size}, material: groundMaterial });`);
  }
  lines.push(`light = new PointLight({ translate: ${literal(scene.light.position)}, color: ${literal(scene.light.color)}, intensity: ${scene.light.intensity}, radius: 0.4 });`);
  lines.push(`setCamera({ eye: ${literal(scene.camera.eye)}, target: ${literal(scene.camera.target)}, fov: ${scene.camera.fov}, projection: "perspective" });`);
  lines.push('render.backend = "raster";', 'render.resolution = 256;', 'await render();');
  if (capture) lines.push('await save("reconstruction.png");');
  return `${lines.join('\n')}\n`;
}
