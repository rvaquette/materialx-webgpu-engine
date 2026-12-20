// Automated rendering with the public API: one headless engine renders a scene
// with its USD materials, then with each replacement material, and returns PNG
// images. Run from the command line with `npm run render:engine`.
import { MaterialXEngine, type EngineCaptureOptions, type PathTraceCaptureProgress } from '../../src/engine.ts';

export interface BatchJob {
  /** Scene URL, relative to the page. */
  scene: string;
  /** Replacement material URLs; each is rendered on `object` (the first object by default). */
  materials: readonly string[];
  object?: string;
  width: number;
  height: number;
  capture: EngineCaptureOptions;
  staticMaterials?: boolean;
  frameFromBounds?: boolean;
}

export interface BatchImage {
  /** `original` or the replacement material URL. */
  label: string;
  /** Base64 PNG, so the result can cross the browser boundary as JSON. */
  png: string;
}

async function encodePng(width: number, height: number, rgba: Uint8Array): Promise<string> {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function renderBatch(job: BatchJob): Promise<{ object: string; images: BatchImage[] }> {
  const engine = await MaterialXEngine.createHeadless({ width: job.width, height: job.height });
  try {
    console.info('Chargement de la scène et des matériaux…');
    await engine.loadUsd(new URL(job.scene, document.baseURI), {
      ...(job.staticMaterials ? { editableParameters: false } : {}),
      ...(job.frameFromBounds ? { frameFromBounds: true } : {}),
    });
    const object = job.object ?? engine.objects[0]?.path;
    if (!object) throw new Error(`${job.scene} has no renderable object.`);
    if (!engine.objects.some(candidate => candidate.path === object)) {
      throw new Error(`Unknown object ${object}. Objects: ${engine.objects.map(candidate => candidate.path).join(', ')}.`);
    }
    const images: BatchImage[] = [];
    for (const label of ['original', ...job.materials]) {
      if (label !== 'original') await engine.setMaterial(object, { url: label });
      let lastPercent = -1;
      const capture: EngineCaptureOptions = job.capture.backend === 'pathtracing'
        ? { ...job.capture, onProgress: (progress: PathTraceCaptureProgress) => {
          if (progress.phase === 'preparing') console.info(
            progress.detail ? `${progress.detail} (${label})…` : `Préparation du path tracing (${label})…`);
          else if (progress.phase === 'denoising') console.info(`Débruitage (${label})…`);
          else {
            const percent = Math.floor(progress.fraction * 100);
            if (percent !== lastPercent) {
              console.info(`Échantillonnage (${label}) : ${percent} %`);
              lastPercent = percent;
            }
          }
        } }
        : job.capture;
      const { width, height, rgba } = await engine.capture(capture);
      images.push({ label, png: await encodePng(width, height, rgba) });
      console.info(`Rendered ${label}.`);
    }
    return { object, images };
  } finally {
    engine.dispose();
  }
}
