import { reconstructionScript, validateSelectedScene, validateTargets } from './reconstruction-scene.mjs';
import { renderReconstructionEditor } from './reconstruction-editor.mjs';
import { shareLink } from '../src/materialx/script-store.ts';
import { paintObjectMask, cropObjectMask } from './reconstruction-masks.mjs';
import { fitReconstruction } from './reconstruction-fit.mjs';
import { renderReconstruction, resetReconstructionRenderer } from './reconstruction-render.mjs';

const $ = id => document.getElementById(id);
const token = location.hash.slice(1);
const hasToken = /^[a-f0-9]{64}$/.test(token);
history.replaceState(null, '', location.pathname);
const selection = $('selection');
const masked = $('masked');
const context = selection.getContext('2d');
const exclusions = document.createElement('canvas');
const exclusionContext = exclusions.getContext('2d');
const objectExclusions = new Map();
const composite = document.createElement('canvas');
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
let meshBusy = false;
let meshPreparationOnly = false;
let meshJob;
let meshCancelRequested = false;
let meshBlob;
let renderController;
let beforeFit;

function status(message) { $('status').textContent = message; }
function invalidateMesh() {
  if (meshBlob) $('mesh-status').textContent = 'Sélections ou masques modifiés ; reconstruisez le GLB avant de le télécharger ou de l’importer.';
  meshBlob = undefined;
}
function clearConsent() { $('consent').checked = false; $('mesh-confirm').checked = false; }
function invalidateComparison() {
  $('open-editor').hidden = true;
  $('comparison-state').textContent = 'Le rendu affiché n’est pas à jour. Relancez la comparaison.';
}
function canUndoFit() {
  return beforeFit && beforeFit.fitted === $('scene').value
    && beforeFit.targets === JSON.stringify(targets) && beforeFit.image === image;
}
function refreshEditor() {
  renderReconstructionEditor($('scene-editor'), $('scene').value, targets, scene => {
    $('scene').value = JSON.stringify(scene, null, 2);
    invalidateComparison();
    refreshEditor();
    status('Hypothèse modifiée. Relancez la comparaison.');
  }, error => status(`Modification impossible : ${error.message}`));
  buttonState();
}
function buttonState() {
  const locked = busy || rendering || meshBusy;
  $('analyse').disabled = !hasToken || busy || loadingModels || rendering;
  $('analyse').disabled ||= meshBusy;
  $('models').disabled = !hasToken || locked || loadingModels;
  $('cancel').disabled = !busy;
  for (const id of ['image', 'label', 'model', 'consent', 'scene', 'compare', 'fit', 'export', 'eraser-size', 'reset-mask', 'mask-target', 'mesh-confirm']) $(id).disabled = locked;
  $('stop-render').disabled = !renderController || renderController.signal.aborted;
  $('undo-fit').disabled = locked || !canUndoFit();
  $('consent').disabled ||= $('mask-target').value !== '';
  $('scene-controls').disabled = locked;
  $('mesh-diagnose').disabled = !hasToken || locked || loadingModels;
  $('mesh-start').disabled = !hasToken || locked || loadingModels || meshPreparationOnly;
  $('mesh-cancel').disabled = !meshBusy || !meshJob || meshCancelRequested;
  $('mesh-download').disabled = !meshBlob || locked;
  $('mesh-import').disabled = !meshBlob || locked;
}
async function api(path, body, signal, binary = false) {
  const response = await fetch(`/__reconstruction/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}), signal,
  });
  if (response.status === 404) {
    throw new Error('API de reconstruction absente : exécutez npm run reconstruct et ouvrez l’adresse affichée.');
  }
  if (binary && response.ok && response.headers.get('content-type')?.includes('model/gltf-binary')) return response.blob();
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
  for (const canvas of [masked, composite]) {
    const targetContext = canvas.getContext('2d');
    targetContext.fillStyle = '#808080';
    targetContext.fillRect(0, 0, canvas.width, canvas.height);
    for (const target of targets) {
      if (canvas === masked && $('mask-target').value && $('mask-target').value !== target.id) continue;
      targetContext.drawImage(objectMask(target), 0, 0);
    }
  }
  $('reference').src = composite.toDataURL('image/png');
}
function objectMask(target) {
  return paintObjectMask({ image, width: selection.width, height: selection.height, target,
    exclusions, objectExclusions: objectExclusions.get(target.id) });
}
function listTargets() {
  const active = $('mask-target').value;
  $('mask-target').replaceChildren(new Option('Ensemble des objets (gomme commune)', ''));
  for (const target of targets) $('mask-target').add(new Option(`${target.id} : ${target.label}`, target.id));
  if (targets.some(target => target.id === active)) $('mask-target').value = active;
  const list = $('targets');
  list.replaceChildren();
  for (const target of targets) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = `${target.id} : ${target.label} `;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Retirer cet objet';
    remove.disabled = busy || rendering || meshBusy;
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
        objectExclusions.delete(target.id);
        invalidateMesh();
        refreshEditor();
        clearConsent();
        invalidateComparison();
        listTargets();
        redraw();
        buttonState();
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
    if (busy || rendering || meshBusy) throw new Error('Attendez la fin de l’opération en cours.');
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
    composite.width = composite.height = masked.width;
    exclusions.width = masked.width;
    exclusions.height = masked.height;
    objectExclusions.clear();
    invalidateMesh();
    $('mesh-status').textContent = 'Nouvelle image ; masques locaux à vérifier.';
    targets.length = 0;
    nextId = 1;
    $('scene').value = '';
    refreshEditor();
    invalidateComparison();
    clearConsent();
    listTargets();
    redraw();
    buttonState();
    status('Image chargée localement. Nommez et sélectionnez les objets à conserver.');
  } catch (error) { status(error.message); }
});
selection.addEventListener('pointerdown', event => {
  if (!image || busy || rendering || meshBusy) return;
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
    invalidateMesh();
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
  const active = $('mask-target').value;
  let canvas = exclusions;
  if (active) {
    if (!objectExclusions.has(active)) {
      const layer = document.createElement('canvas');
      layer.width = layer.height = masked.width;
      objectExclusions.set(active, layer);
    }
    canvas = objectExclusions.get(active);
  }
  const eraseContext = canvas.getContext('2d');
  eraseContext.fillStyle = '#808080';
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    eraseContext.fillRect(
      Math.floor(previous[0] + (current[0] - previous[0]) * t - size / 2),
      Math.floor(previous[1] + (current[1] - previous[1]) * t - size / 2),
      size, size,
    );
  }
  previousErasePoint = current;
  invalidateMesh();
  clearConsent();
  invalidateComparison();
  redraw();
  buttonState();
}
masked.addEventListener('pointerdown', event => {
  if (!image || busy || rendering || meshBusy) return;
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
  const active = $('mask-target').value;
  if (active) objectExclusions.delete(active);
  else exclusionContext.clearRect(0, 0, exclusions.width, exclusions.height);
  invalidateMesh();
  clearConsent();
  invalidateComparison();
  redraw();
  buttonState();
  status('Coups de gomme effacés ; vérifiez l’aperçu avant de donner votre accord.');
});
$('mask-target').addEventListener('change', () => {
  erasePointer = undefined;
  previousErasePoint = undefined;
  clearConsent();
  redraw();
  buttonState();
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
  return new Promise((resolve, reject) => composite.toBlob(blob => blob ? resolve(blob) : reject(new Error('Encodage PNG impossible.')), 'image/png'));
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
    if ($('mask-target').value) throw new Error('Affichez l’ensemble des objets avant de confirmer l’envoi à Copilot.');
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
    renderController = new AbortController();
    start = undefined;
    drag = undefined;
    erasePointer = undefined;
    previousErasePoint = undefined;
    redraw();
    buttonState();
    listTargets();
    status('Rendu local en cours…');
    const result = await run(script);
    renderController.signal.throwIfAborted();
    if (!result.ok) throw new Error(result.message);
    const link = $('open-editor');
    link.href = await shareLink(script, new URL('/', location.href).href);
    link.hidden = false;
    $('comparison-state').textContent = 'Rendu correspondant aux hypothèses actuelles.';
    status('Rendu terminé. Les hypothèses restent modifiables ; relancez la comparaison après correction.');
  } catch (error) {
    status(renderController?.signal.aborted ? 'Comparaison arrêtée ; les corrections sont conservées.' : `Comparaison impossible : ${error.message}`);
  }
  finally { rendering = false; renderController = undefined; buttonState(); listTargets(); }
});
$('stop-render').addEventListener('click', () => {
  renderController?.abort();
  $('viewer').contentWindow?.__mxCancelScript?.();
  buttonState();
  status('Arrêt demandé ; attente de la fin de l’opération du moteur en cours…');
});
$('fit').addEventListener('click', async () => {
  try {
    if (!image) throw new Error('Choisissez une image.');
    const original = $('scene').value;
    const scene = validateSelectedScene(JSON.parse(original), targets);
    const reference = document.createElement('canvas');
    reference.width = reference.height = 256;
    const context = reference.getContext('2d');
    const union = document.createElement('canvas');
    union.width = composite.width;
    union.height = composite.height;
    for (const target of targets) union.getContext('2d').drawImage(objectMask(target), 0, 0);
    context.drawImage(union, 0, 0, 256, 256);
    const rgba = context.getImageData(0, 0, 256, 256).data;
    rendering = true;
    renderController = new AbortController();
    invalidateComparison();
    buttonState();
    listTargets();
    const frame = $('viewer').contentWindow;
    resetReconstructionRenderer(frame);
    const result = await fitReconstruction({
      scene, targets, reference: { width: 256, height: 256, rgba }, signal: renderController.signal,
      render: (candidate, signal) => renderReconstruction(frame, candidate, signal),
      onProgress: progress => status(`Affinage local : ${progress.evaluations}/128 rendus ; RMSE des pixels sélectionnés ${progress.rmse.toFixed(4)} ; ${(progress.elapsedMs / 1000).toFixed(1)} s. Aucun envoi distant.`),
    });
    renderController.signal.throwIfAborted();
    const shown = await frame.__mxRunScript(reconstructionScript(result.scene));
    renderController.signal.throwIfAborted();
    if (!shown.ok) throw new Error(shown.message);
    $('scene').value = JSON.stringify(result.scene, null, 2);
    beforeFit = { original, fitted: $('scene').value, targets: JSON.stringify(targets), image };
    refreshEditor();
    $('comparison-state').textContent = 'Affinage local appliqué ; paramètres physiques toujours hypothétiques.';
    status(`Affinage ${result.reason === 'completed' ? 'terminé' : 'arrêté à la limite du budget'} : ${result.evaluations} rendus, RMSE ${result.initialRmse.toFixed(4)} → ${result.rmse.toFixed(4)}. Résultat réversible, sans garantie de fidélité physique.`);
  } catch (error) {
    status(renderController?.signal.aborted ? 'Affinage arrêté ; la proposition précédente est conservée.' : `Affinage impossible : ${error.message}`);
  } finally { rendering = false; renderController = undefined; buttonState(); listTargets(); }
});
$('undo-fit').addEventListener('click', () => {
  if (!canUndoFit()) return;
  $('scene').value = beforeFit.original;
  beforeFit = undefined;
  refreshEditor();
  invalidateComparison();
  buttonState();
  status('Proposition antérieure restaurée. Relancez la comparaison.');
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

$('mesh-diagnose').addEventListener('click', async () => {
  meshBusy = true;
  buttonState();
  listTargets();
  $('mesh-status').textContent = 'Vérification locale des dépendances, sans image…';
  try {
    const result = await api('mesh/diagnose');
    meshPreparationOnly = result.inferenceEnabled === false;
    if (result.mode === 'preparation') {
      const gpus = result.gpus.map(gpu => `${gpu.name} (${gpu.memoryMiB} Mio)`).join(', ');
      $('mesh-status').textContent = `Hunyuan3D-2.1 — préparation uniquement. Sources : ${result.root}. ${gpus} ${result.issues.join(' ')} ${result.warning}`;
    } else {
      $('mesh-status').textContent = `Python ${result.python} ; périphérique demandé : ${result.device}. ${result.warning}`;
    }
  } catch (error) { $('mesh-status').textContent = `Backend local indisponible : ${error.message}`; }
  finally { meshBusy = false; buttonState(); listTargets(); }
});

$('mesh-start').addEventListener('click', async () => {
  try {
    if (!image) throw new Error('Choisissez une image.');
    validateTargets(targets);
    if (!$('mesh-confirm').checked) throw new Error('Inspectez puis confirmez les masques de chaque objet.');
    meshBusy = true;
    meshCancelRequested = false;
    meshJob = undefined;
    start = undefined;
    drag = undefined;
    erasePointer = undefined;
    previousErasePoint = undefined;
    buttonState();
    listTargets();
    $('mesh-status').textContent = 'Préparation locale des recadrages individuels…';
    const objects = [];
    for (const target of targets) {
      const crop = cropObjectMask(objectMask(target), target, selection.width, selection.height);
      objects.push({ id: target.id, label: target.label, image: crop.toDataURL('image/png').split(',')[1] });
    }
    let job = await api('mesh/start', { confirmed: true, objects });
    meshJob = job.id;
    buttonState();
    while (['running', 'cancelling'].includes(job.state)) {
      $('mesh-status').textContent = `${job.phase} — ${job.completed}/${job.total} objet(s), ${(job.elapsedMs / 1000).toFixed(1)} s. Aucun envoi distant.`;
      await new Promise(resolve => setTimeout(resolve, 500));
      job = await api('mesh/status', { id: meshJob });
    }
    if (job.state !== 'succeeded' || meshCancelRequested) throw new Error(job.error ?? 'Reconstruction annulée.');
    const result = await api('mesh/result', { id: meshJob }, undefined, true);
    if (meshCancelRequested) throw new Error('Reconstruction annulée.');
    meshBlob = result;
    $('mesh-status').textContent = `GLB texturé disponible (${job.total} objet(s), ${(job.elapsedMs / 1000).toFixed(1)} s). Téléchargez-le ou ouvrez-le dans le moteur ; le placement reste à corriger.`;
  } catch (error) {
    $('mesh-status').textContent = `Reconstruction locale impossible : ${error.message}`;
    if (meshJob) {
      try { await api('mesh/cancel', { id: meshJob }); }
      catch (cancelError) { $('mesh-status').textContent += ` Annulation non confirmée : ${cancelError.message}`; }
    }
  } finally {
    meshBusy = false;
    meshJob = undefined;
    $('mesh-confirm').checked = false;
    buttonState();
    listTargets();
  }
});
$('mesh-cancel').addEventListener('click', async () => {
  if (!meshJob) return;
  meshCancelRequested = true;
  buttonState();
  try {
    await api('mesh/cancel', { id: meshJob });
    $('mesh-status').textContent = 'Reconstruction locale annulée ; le résultat précédent est conservé.';
  } catch (error) { $('mesh-status').textContent = `Annulation locale impossible : ${error.message}`; }
});
$('mesh-download').addEventListener('click', () => {
  if (!meshBlob) { $('mesh-status').textContent = 'Aucun GLB disponible.'; return; }
  const url = URL.createObjectURL(meshBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'reconstruction.glb';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('mesh-import').addEventListener('click', async () => {
  try {
    if (!meshBlob) throw new Error('Aucun GLB disponible.');
    const frame = $('viewer').contentWindow;
    if (typeof frame?.__mxImportGltf !== 'function') throw new Error('Le moteur est indisponible ou encore en cours de chargement.');
    rendering = true;
    buttonState();
    listTargets();
    $('mesh-status').textContent = 'Import local du GLB et conversion des matériaux vers MaterialX…';
    const file = new frame.File([meshBlob], 'reconstruction.glb', { type: 'model/gltf-binary' });
    const result = await frame.__mxImportGltf([file]);
    if (!result.ok) throw new Error(result.message);
    invalidateComparison();
    $('comparison-state').textContent = 'Maillages locaux : présentation côte à côte, pas de placement reconstruit dans la photo.';
    $('mesh-status').textContent = 'GLB ouvert. Modifiez objets et matériaux dans le moteur, puis enregistrez le projet pour les conserver.';
  } catch (error) { $('mesh-status').textContent = `Import local impossible : ${error.message}`; }
  finally { rendering = false; buttonState(); listTargets(); }
});
window.addEventListener('pagehide', () => {
  if (meshJob && meshBusy) {
    void fetch('/__reconstruction/mesh/cancel', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: meshJob }), keepalive: true,
    }).catch(error => console.error('Annulation à la fermeture impossible :', error));
  }
});
if (!hasToken) {
  $('server-help').hidden = false;
  status('Connexion Copilot indisponible : démarrez npm run reconstruct et ouvrez l’adresse locale affichée avec son jeton.');
}
buttonState();
