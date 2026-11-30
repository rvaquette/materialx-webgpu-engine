import { reconstructionScript, validateSelectedScene, validateTargets } from './reconstruction-scene.mjs';
import { renderReconstructionEditor } from './reconstruction-editor.mjs';
import { shareLink } from '../src/materialx/script-store.ts';

const $ = id => document.getElementById(id);
const token = location.hash.slice(1);
const hasToken = /^[a-f0-9]{64}$/.test(token);
history.replaceState(null, '', location.pathname);
const selection = $('selection');
const masked = $('masked');
const context = selection.getContext('2d');
const maskContext = masked.getContext('2d');
const exclusions = document.createElement('canvas');
const exclusionContext = exclusions.getContext('2d');
const targets = [];
let image;
let nextId = 1;
let start;
let drag;
let models = [];
let busy = false;
let loadingModels = false;
let rendering = false;
let cancelRequested = false;
let activeRequest;
let erasePointer;
let previousErasePoint;

function status(message) { $('status').textContent = message; }
function clearConsent() { $('consent').checked = false; }
function invalidateComparison() {
  $('open-editor').hidden = true;
  $('comparison-state').textContent = 'Le rendu affiché n’est pas à jour. Relancez la comparaison.';
}
function refreshEditor() {
  renderReconstructionEditor($('scene-editor'), $('scene').value, targets, scene => {
    $('scene').value = JSON.stringify(scene, null, 2);
    invalidateComparison();
    refreshEditor();
    status('Hypothèse modifiée. Relancez la comparaison.');
  }, error => status(`Modification impossible : ${error.message}`));
}
function buttonState() {
  $('analyse').disabled = !hasToken || busy || loadingModels || rendering;
  $('models').disabled = !hasToken || busy || loadingModels || rendering;
  $('cancel').disabled = !busy;
  for (const id of ['image', 'label', 'model', 'consent', 'scene', 'compare', 'export', 'eraser-size', 'reset-mask']) $(id).disabled = busy || rendering;
  $('scene-controls').disabled = busy || rendering;
}
async function api(path, body, signal) {
  const response = await fetch(`/__reconstruction/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}), signal,
  });
  if (response.status === 404) {
    throw new Error('API de reconstruction absente : exécutez npm run reconstruct et ouvrez l’adresse affichée.');
  }
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`Réponse inattendue du serveur (HTTP ${response.status}). Exécutez npm run reconstruct.`);
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Erreur HTTP ${response.status}`);
  return result;
}
function framedTargets() {
  const xOffset = (masked.width - selection.width) / 2;
  const yOffset = (masked.height - selection.height) / 2;
  return targets.map(({ id, label, rect: [x, y, width, height] }) => ({
    id, label,
    rect: [(xOffset + x * selection.width) / masked.width, (yOffset + y * selection.height) / masked.height,
      width * selection.width / masked.width, height * selection.height / masked.height],
  }));
}
function redraw() {
  if (!image) return;
  context.clearRect(0, 0, selection.width, selection.height);
  context.drawImage(image, 0, 0, selection.width, selection.height);
  context.lineWidth = Math.max(2, selection.width / 300);
  context.font = `${Math.max(14, selection.width / 35)}px sans-serif`;
  for (const item of [...targets, ...(drag ? [{ id: '', rect: drag }] : [])]) {
    const [x, y, w, h] = item.rect;
    context.strokeStyle = '#ffdb24';
    context.strokeRect(x * selection.width, y * selection.height, w * selection.width, h * selection.height);
    context.fillStyle = '#ffdb24';
    context.fillText(item.id, x * selection.width + 3, y * selection.height + 18);
  }
  maskContext.fillStyle = '#808080';
  maskContext.fillRect(0, 0, masked.width, masked.height);
  maskContext.save();
  maskContext.beginPath();
  for (const { rect: [x, y, w, h] } of framedTargets()) maskContext.rect(x * masked.width, y * masked.height, w * masked.width, h * masked.height);
  maskContext.clip();
  maskContext.drawImage(image, (masked.width - selection.width) / 2, (masked.height - selection.height) / 2, selection.width, selection.height);
  maskContext.restore();
  maskContext.drawImage(exclusions, 0, 0);
  $('reference').src = masked.toDataURL('image/png');
}
function listTargets() {
  const list = $('targets');
  list.replaceChildren();
  for (const target of targets) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = `${target.id} : ${target.label} `;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Retirer cet objet';
    remove.disabled = busy || rendering;
    remove.addEventListener('click', () => {
      try {
        let scene;
        if ($('scene').value.trim()) scene = JSON.parse($('scene').value);
        const index = targets.indexOf(target);
        if (scene) {
          validateSelectedScene(scene, targets);
          scene.objects = scene.objects.filter(item => item.target !== target.id);
          scene.unsupported = scene.unsupported.filter(item => item.id !== target.id);
          $('scene').value = JSON.stringify(scene, null, 2);
        }
        targets.splice(index, 1);
        refreshEditor();
        clearConsent();
        invalidateComparison();
        listTargets();
        redraw();
        status('Objet retiré ; les autres corrections sont conservées.');
      } catch (error) { status(`Corrigez d’abord le JSON : ${error.message}`); }
    });
    li.append(name, remove);
    list.append(li);
  }
}
function point(event, canvas = selection) {
  const r = canvas.getBoundingClientRect();
  return [Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)),
    Math.max(0, Math.min(1, (event.clientY - r.top) / r.height))];
}
function rectangle(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
}

$('image').addEventListener('change', async event => {
  try {
    if (busy || rendering) throw new Error('Attendez la fin de l’opération en cours.');
    const file = event.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
      throw new Error('Choisissez un PNG, JPEG ou WebP de 8 Mio maximum.');
    }
    const bitmap = await createImageBitmap(file);
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 16_777_216) {
      bitmap.close();
      throw new Error('Image trop grande : 16 millions de pixels maximum.');
    }
    image?.close();
    image = bitmap;
    const ratio = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    selection.width = Math.max(1, Math.round(bitmap.width * ratio));
    selection.height = Math.max(1, Math.round(bitmap.height * ratio));
    masked.width = masked.height = Math.max(selection.width, selection.height);
    exclusions.width = masked.width;
    exclusions.height = masked.height;
    targets.length = 0;
    nextId = 1;
    $('scene').value = '';
    refreshEditor();
    invalidateComparison();
    clearConsent();
    listTargets();
    redraw();
    status('Image chargée localement. Nommez et sélectionnez les objets à conserver.');
  } catch (error) { status(error.message); }
});
selection.addEventListener('pointerdown', event => {
  if (!image || busy || rendering) return;
  if (!$('label').value.trim()) { status('Saisissez le nom de l’objet avant de tracer son rectangle.'); return; }
  start = point(event);
  selection.setPointerCapture(event.pointerId);
});
selection.addEventListener('pointermove', event => {
  if (!start) return;
  drag = rectangle(start, point(event));
  redraw();
});
selection.addEventListener('pointerup', event => {
  if (!start) return;
  const target = { id: `objet${nextId}`, label: $('label').value.trim(), rect: rectangle(start, point(event)) };
  start = undefined;
  drag = undefined;
  try {
    if ($('scene').value.trim()) throw new Error('Pour ajouter une sélection, recommencez avec une nouvelle image afin de ne pas écraser les corrections.');
    validateTargets([...targets, target]);
    targets.push(target);
    nextId++;
    $('label').value = '';
    clearConsent();
    invalidateComparison();
    listTargets();
    status('Objet sélectionné. Répétez pour les autres objets à conserver.');
  } catch (error) { status(error.message); }
  redraw();
});
selection.addEventListener('pointercancel', () => { start = undefined; drag = undefined; redraw(); });

function eraseAt(event) {
  const [x, y] = point(event, masked);
  const current = [x * masked.width, y * masked.height];
  const previous = previousErasePoint ?? current;
  const size = Number($('eraser-size').value);
  const steps = Math.max(1, Math.ceil(Math.hypot(current[0] - previous[0], current[1] - previous[1]) / (size / 2)));
  exclusionContext.fillStyle = '#808080';
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    exclusionContext.fillRect(
      Math.floor(previous[0] + (current[0] - previous[0]) * t - size / 2),
      Math.floor(previous[1] + (current[1] - previous[1]) * t - size / 2),
      size, size,
    );
  }
  previousErasePoint = current;
  clearConsent();
  invalidateComparison();
  redraw();
}
masked.addEventListener('pointerdown', event => {
  if (!image || busy || rendering) return;
  if ($('scene').value.trim()) {
    status('Chargez une nouvelle image pour modifier le masquage après une analyse.');
    return;
  }
  erasePointer = event.pointerId;
  previousErasePoint = undefined;
  masked.setPointerCapture(event.pointerId);
  eraseAt(event);
  status('Pixels exclus en gris ; vérifiez l’aperçu avant de donner votre accord.');
});
masked.addEventListener('pointermove', event => {
  if (event.pointerId === erasePointer) eraseAt(event);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  masked.addEventListener(type, event => {
    if (event.pointerId === erasePointer) {
      erasePointer = undefined;
      previousErasePoint = undefined;
    }
  });
}
$('reset-mask').addEventListener('click', () => {
  if ($('scene').value.trim()) {
    status('Chargez une nouvelle image pour modifier le masquage après une analyse.');
    return;
  }
  exclusionContext.clearRect(0, 0, exclusions.width, exclusions.height);
  clearConsent();
  invalidateComparison();
  redraw();
  status('Coups de gomme effacés ; vérifiez l’aperçu avant de donner votre accord.');
});

$('models').addEventListener('click', async () => {
  loadingModels = true;
  buttonState();
  try {
    status('Chargement du catalogue Copilot, sans envoi de l’image…');
    const result = await api('models');
    models = result.models;
    $('model').replaceChildren(new Option('Choisir un modèle…', ''));
    for (const model of models) $('model').add(new Option(`${model.name} — ${model.vendor}`, model.id));
    clearConsent();
    status(models.length ? 'Choisissez un modèle vision et vérifiez les données envoyées.' : 'Aucun modèle vision disponible pour ce compte.');
  } catch (error) { status(`Copilot indisponible : ${error.message}`); }
  finally { loadingModels = false; buttonState(); }
});
$('model').addEventListener('change', () => {
  clearConsent();
  const model = models.find(item => item.id === $('model').value);
  $('model-info').textContent = model ? `Modèle : ${model.name} ; fournisseur : ${model.vendor} ; service : ${model.provider}. ${model.warning}` : '';
});

function maskedPng() {
  return new Promise((resolve, reject) => masked.toBlob(blob => blob ? resolve(blob) : reject(new Error('Encodage PNG impossible.')), 'image/png'));
}
async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
$('analyse').addEventListener('click', async () => {
  try {
    if (!image) throw new Error('Choisissez une image.');
    validateTargets(targets);
    if (!$('model').value) throw new Error('Choisissez un modèle vision.');
    if (!$('consent').checked) throw new Error('L’accord explicite pour cet envoi est requis.');
    if ($('scene').value.trim()) throw new Error('Une proposition existe déjà : vos corrections ne seront pas écrasées. Chargez une nouvelle image pour recommencer.');
    const model = $('model').value;
    const selected = structuredClone(targets);
    const framed = framedTargets();
    try { validateTargets(framed); }
    catch { throw new Error('Sélection trop petite dans le cadrage carré : agrandissez son rectangle.'); }
    busy = true;
    start = undefined;
    drag = undefined;
    erasePointer = undefined;
    previousErasePoint = undefined;
    redraw();
    cancelRequested = false;
    activeRequest = new AbortController();
    buttonState();
    listTargets();
    status('Préparation de l’image masquée…');
    const imageData = await base64(await maskedPng());
    if (cancelRequested) throw new Error('Analyse annulée avant l’envoi.');
    status('Analyse en cours : image masquée et sélections envoyées à Copilot…');
    const result = await api('analyse', {
      consent: true, model, mime: 'image/png', image: imageData, targets: framed,
    }, activeRequest.signal);
    if (cancelRequested) throw new Error('Analyse annulée ; l’image a pu être transmise.');
    validateSelectedScene(result.scene, selected);
    $('scene').value = JSON.stringify(result.scene, null, 2);
    refreshEditor();
    status('Proposition reçue. Examinez les objets, les incertitudes et les éléments non pris en charge.');
  } catch (error) {
    status(cancelRequested ? 'Analyse annulée ; l’image a pu être transmise.' : `Analyse impossible : ${error.message}`);
  }
  finally { busy = false; activeRequest = undefined; buttonState(); listTargets(); clearConsent(); }
});
$('cancel').addEventListener('click', async () => {
  cancelRequested = true;
  activeRequest?.abort();
  try {
    await api('cancel');
    status('Annulation demandée ; l’image a pu être transmise.');
  } catch (error) { status(`Annulation impossible : ${error.message}`); }
});
$('scene').addEventListener('input', () => { invalidateComparison(); refreshEditor(); });
function currentScript() {
  const scene = JSON.parse($('scene').value);
  validateSelectedScene(scene, targets);
  return reconstructionScript(scene);
}
$('compare').addEventListener('click', async () => {
  try {
    const script = currentScript();
    const frame = $('viewer');
    const run = frame.contentWindow?.__mxRunScript;
    if (typeof run !== 'function') throw new Error('Le moteur est indisponible ou encore en cours de chargement.');
    invalidateComparison();
    rendering = true;
    start = undefined;
    drag = undefined;
    erasePointer = undefined;
    previousErasePoint = undefined;
    redraw();
    buttonState();
    listTargets();
    status('Rendu local en cours…');
    const result = await run(script);
    if (!result.ok) throw new Error(result.message);
    const link = $('open-editor');
    link.href = await shareLink(script, new URL('/', location.href).href);
    link.hidden = false;
    $('comparison-state').textContent = 'Rendu correspondant aux hypothèses actuelles.';
    status('Rendu terminé. Les hypothèses restent modifiables ; relancez la comparaison après correction.');
  } catch (error) { status(`Comparaison impossible : ${error.message}`); }
  finally { rendering = false; buttonState(); listTargets(); }
});
$('export').addEventListener('click', () => {
  try {
    const script = currentScript();
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'reconstruction.js';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status('Script téléchargé ; importez-le dans l’éditeur pour modifier la scène et les matériaux.');
  } catch (error) { status(`Export impossible : ${error.message}`); }
});
if (!hasToken) {
  $('server-help').hidden = false;
  status('Connexion Copilot indisponible : démarrez npm run reconstruct et ouvrez l’adresse locale affichée avec son jeton.');
}
buttonState();
