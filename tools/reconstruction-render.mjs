import { reconstructionScript } from './reconstruction-scene.mjs';

const cache = new WeakMap();

export function resetReconstructionRenderer(frame) { cache.delete(frame); }

/** Capture through the engine's existing script sink, without downloading temporary images. */
export async function renderReconstruction(frame, scene, signal) {
  signal?.throwIfAborted();
  if (typeof frame?.__mxRunScript !== 'function') throw new Error('Le moteur est indisponible ou encore en cours de chargement.');
  const previous = frame.__mxSaveFile;
  let image;
  const cancel = () => frame.__mxCancelScript?.();
  signal?.addEventListener('abort', cancel, { once: true });
  frame.__mxSaveFile = async (name, data) => {
    if (name !== 'reconstruction.png') throw new Error(`Capture inattendue : ${name}.`);
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      image = { width: bitmap.width, height: bitmap.height,
        rgba: context.getImageData(0, 0, bitmap.width, bitmap.height).data };
    } finally { bitmap.close(); }
  };
  try {
    const structure = JSON.stringify({ ...scene, objects: scene.objects.map(({ color, roughness, metalness, ...object }) => object) });
    const previousScene = cache.get(frame);
    let result;
    if (previousScene?.structure === structure) {
      const changes = [];
      for (const object of scene.objects) {
        for (const [input, value] of [['base_color', object.color], ['specular_roughness', object.roughness], ['metalness', object.metalness]]) {
          const parameter = previousScene.parameters.find(parameter => parameter.node === `material_${object.id}` && parameter.input === input);
          if (!parameter) throw new Error(`Paramètre exposé absent : ${object.id}.${input}.`);
          if (JSON.stringify(parameter.value) !== JSON.stringify(value)) changes.push({ id: parameter.id, value });
        }
      }
      if (changes.length) {
        const updated = await frame.__mxSetScriptParameters(changes);
        signal?.throwIfAborted();
        if (!updated.ok) throw new Error(updated.message);
        for (const change of changes) previousScene.parameters.find(parameter => parameter.id === change.id).value = structuredClone(change.value);
      }
      result = await frame.__mxRunScript('await render();\nawait save("reconstruction.png");');
    } else {
      cache.delete(frame);
      result = await frame.__mxRunScript(reconstructionScript(scene, { capture: true, exposeParameters: true }));
      if (result.ok) cache.set(frame, { structure, parameters: structuredClone(result.parameters) });
    }
    signal?.throwIfAborted();
    if (!result.ok) throw new Error(result.message);
    if (!image) throw new Error('Le moteur n’a pas produit l’image attendue.');
    return image;
  } catch (error) {
    cache.delete(frame);
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (previous === undefined) delete frame.__mxSaveFile;
    else frame.__mxSaveFile = previous;
  }
}
