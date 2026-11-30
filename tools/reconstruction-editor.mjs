import { validateSelectedScene } from './reconstruction-scene.mjs';

const SHAPES = [
  ['sphere', 'Sphère'], ['cube', 'Cube'], ['cylinder', 'Cylindre'],
  ['capsule', 'Capsule'], ['torus', 'Tore'], ['plane', 'Plan'],
];

export function renderReconstructionEditor(container, raw, targets, onChange, onError) {
  container.replaceChildren();
  if (!raw.trim()) {
    container.textContent = 'Aucune proposition à modifier.';
    return;
  }
  let scene;
  try {
    scene = validateSelectedScene(JSON.parse(raw), targets);
  } catch (error) {
    container.textContent = `Corrigez le JSON pour utiliser les commandes : ${error.message}`;
    return;
  }

  function group(title) {
    const section = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = title;
    section.append(legend);
    container.append(section);
    return section;
  }
  function edit(input, update) {
    input.addEventListener('change', () => {
      try {
        const next = structuredClone(scene);
        update(next, input);
        validateSelectedScene(next, targets);
        onChange(next);
      } catch (error) {
        onError(error);
        input.value = input.dataset.previous;
      }
    });
  }
  function numberField(parent, label, value, min, max, update) {
    const wrapper = document.createElement('label');
    wrapper.textContent = `${label} `;
    const input = document.createElement('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = 'any';
    input.value = String(value);
    input.dataset.previous = input.value;
    edit(input, (next, control) => {
      if (!control.value.trim() || !Number.isFinite(control.valueAsNumber)) {
        throw new Error(`${label} doit être un nombre.`);
      }
      update(next, control.valueAsNumber);
    });
    wrapper.append(input);
    parent.append(wrapper);
  }
  function vectorFields(parent, label, values, min, max, update, axes = ['X', 'Y', 'Z']) {
    const row = document.createElement('div');
    row.className = 'editor-vector';
    for (const [index, axis] of axes.entries()) {
      numberField(row, `${label} ${axis}`, values[index], min, max, (next, value) => update(next, index, value));
    }
    parent.append(row);
  }

  const camera = group('Caméra');
  vectorFields(camera, 'Position', scene.camera.eye, -100, 100, (next, index, value) => { next.camera.eye[index] = value; });
  vectorFields(camera, 'Cible', scene.camera.target, -100, 100, (next, index, value) => { next.camera.target[index] = value; });
  numberField(camera, 'Champ vertical', scene.camera.fov, 10, 110, (next, value) => { next.camera.fov = value; });
  const light = group('Lumière');
  vectorFields(light, 'Position', scene.light.position, -100, 100, (next, index, value) => { next.light.position[index] = value; });
  vectorFields(light, 'Couleur', scene.light.color, 0, 1, (next, index, value) => { next.light.color[index] = value; }, ['R', 'V', 'B']);
  numberField(light, 'Intensité', scene.light.intensity, 0, 1000, (next, value) => { next.light.intensity = value; });

  for (const object of scene.objects) {
    const target = targets.find(item => item.id === object.target);
    const part = group(`${target.label} — ${object.id}`);
    part.dataset.objectId = object.id;
    const reason = document.createElement('p');
    reason.textContent = `Confiance : ${object.confidence}. ${object.reason}`;
    part.append(reason);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Rejeter cette partie';
    remove.addEventListener('click', () => {
      try {
        const next = structuredClone(scene);
        next.objects = next.objects.filter(item => item.id !== object.id);
        if (!next.objects.some(item => item.target === object.target)) {
          next.unsupported.push({ id: object.target, label: target.label, reason: 'Hypothèse rejetée par l’utilisateur ; objet non reconstruit.' });
        }
        validateSelectedScene(next, targets);
        onChange(next);
      } catch (error) { onError(error); }
    });
    part.append(remove);
    const shapeLabel = document.createElement('label');
    shapeLabel.textContent = 'Forme ';
    const shape = document.createElement('select');
    for (const [value, label] of SHAPES) shape.add(new Option(label, value));
    shape.value = object.kind;
    shape.dataset.previous = object.kind;
    edit(shape, (next, control) => {
      next.objects.find(item => item.id === object.id).kind = control.value;
    });
    shapeLabel.append(shape);
    part.append(shapeLabel);
    for (const [key, label, min, max] of [
      ['position', 'Position', -50, 50], ['rotation', 'Rotation', -3600, 3600],
      ['scale', 'Échelle', 0.02, 20], ['color', 'Couleur', 0, 1],
    ]) {
      vectorFields(part, label, object[key], min, max, (next, index, value) => {
        next.objects.find(item => item.id === object.id)[key][index] = value;
      }, key === 'color' ? ['R', 'V', 'B'] : undefined);
    }
    for (const [key, label] of [['roughness', 'Rugosité'], ['metalness', 'Métallicité']]) {
      numberField(part, label, object[key], 0, 1, (next, value) => {
        next.objects.find(item => item.id === object.id)[key] = value;
      });
    }
  }
  for (const item of scene.unsupported) {
    const section = group(`Non pris en charge — ${item.label}`);
    const reason = document.createElement('p');
    reason.textContent = item.reason;
    section.append(reason);
  }
}
