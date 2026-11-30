import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { reconstructionScript, validateSelectedScene } from '../tools/reconstruction-scene.mjs';
import { imageError } from './bench-engine.mjs';
import { decodePng } from './png.mjs';
import { evaluateReconstruction, reviewedReconstruction, visibleRectangle } from './reconstruction-evaluation.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
async function optionalJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** Replays the last recorded proposal, never the material/class evaluation annotations. */
export async function refinePilot(dataset, directory, { qualifyOnly = false } = {}) {
  await mkdir(directory, { recursive: true });
  const annotations = await optionalJson(join(directory, 'annotations.json'));
  if (annotations && annotations.version !== 1) throw new Error('Version des annotations non prise en charge.');
  const baseline = decodePng(await readFile(join('docs', 'images', 'p35', 'p35-reference-aveugle.png')));
  const server = await createServer({ logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, open: false, hmr: false, watch: null } });
  let browser;
  try {
    await server.listen();
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Adresse Vite indisponible.');
    browser = await chromium.launch({ channel: 'chrome', headless: true,
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
    for (const [name, sample] of Object.entries(dataset.cases)) {
      const bytes = await readFile(sample.reference);
      if (hash(bytes) !== sample.referenceSha256) throw new Error(`Référence modifiée : ${name}.`);
      const reference = decodePng(bytes);
      const trial = sample.trials.at(-1);
      validateSelectedScene(trial.scene, sample.targets);
      const started = performance.now();
      const page = await browser.newPage();
      try {
        await page.goto(`http://127.0.0.1:${address.port}/?res=256&backend=raster`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.waitForFunction(() => typeof globalThis.__mxRunScript === 'function', null, { timeout: 120_000 });
        page.on('console', message => { if (message.text().startsWith('[refine]')) console.log(`${name} ${message.text()}`); });
        const result = qualifyOnly ? JSON.parse(await readFile(join(directory, `${name}-refined.json`), 'utf8'))
          : await page.evaluate(async ({ scene, targets, reference }) => {
          const { fitReconstruction } = await import('/tools/reconstruction-fit.mjs');
          const { renderReconstruction } = await import('/tools/reconstruction-render.mjs');
          const { paintObjectMask } = await import('/tools/reconstruction-masks.mjs');
          const source = document.createElement('canvas');
          const exclusions = document.createElement('canvas');
          const selected = document.createElement('canvas');
          for (const canvas of [source, exclusions, selected]) {
            canvas.width = reference.width;
            canvas.height = reference.height;
          }
          source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(reference.rgba), reference.width, reference.height), 0, 0);
          for (const target of targets) selected.getContext('2d').drawImage(paintObjectMask({
            image: source, width: reference.width, height: reference.height, target, exclusions,
          }), 0, 0);
          const rgba = selected.getContext('2d').getImageData(0, 0, reference.width, reference.height).data;
          let last = 0;
          return fitReconstruction({
            scene, targets, reference: { width: reference.width, height: reference.height, rgba },
            render: candidate => renderReconstruction(window, candidate),
            onProgress(progress) {
              if (progress.elapsedMs - last > 10_000) {
                last = progress.elapsedMs;
                console.log(`[refine] ${progress.evaluations} rendus, RMSE ${progress.rmse.toFixed(5)}, ${(last / 1000).toFixed(1)} s`);
              }
            },
          });
        }, { scene: trial.scene, targets: sample.targets, reference: { width: reference.width, height: reference.height, rgba: [...reference.rgba] } });
        validateSelectedScene(result.scene, sample.targets);
        if (qualifyOnly && (result.case !== name || result.sourceTrial !== trial.version)) throw new Error(`Proposition affinée périmée : ${name}.`);
        let png;
        await page.exposeFunction('__mxCollectRefined', data => { png = Buffer.from(data, 'base64'); });
        await page.evaluate(() => { globalThis.__mxSaveFile = async (_name, data) => globalThis.__mxCollectRefined(data); });
        async function capture(code) {
          png = undefined;
          const rendered = await page.evaluate(code => globalThis.__mxRunScript(code), code);
          if (!rendered.ok || !png) throw new Error(rendered.message ?? 'Capture finale absente.');
          return png;
        }
        const script = reconstructionScript(result.scene, { capture: true });
        const finalPng = await capture(script);
        const localElapsedMs = performance.now() - started;
        const report = { case: name, sourceTrial: trial.version, ...result,
          imageError: imageError(decodePng(finalPng), reference), localElapsedMs,
          recordedRemoteMs: trial.elapsedSeconds * 1000,
          referenceMask: 'selection-rectangle-union',
          note: 'Rejeu local d’une proposition enregistrée, pas une mesure distante de bout en bout. Mémoire non mesurée.' };
        if (!qualifyOnly) {
          await writeFile(join(directory, `${name}-refined.json`), JSON.stringify(report, null, 2));
          await writeFile(join(directory, `${name}-refined.js`), script);
          await writeFile(join(directory, `${name}-refined.png`), finalPng);
          console.log(JSON.stringify({ ...report, scene: undefined }));
        }
        const bounds = {};
        for (const target of sample.targets) {
          const mask = await capture(reconstructionScript(result.scene, { capture: true, silhouetteTarget: target.id }));
          bounds[target.id] = visibleRectangle(decodePng(mask));
          await writeFile(join(directory, `${name}-silhouette-${target.id}.png`), mask);
        }
        const renderSha256 = hash(finalPng);
        const annotation = annotations?.cases?.[name];
        const measurements = await optionalJson(join(directory, `${name}-measurements.json`));
        const evaluation = evaluateReconstruction({
          scene: result.scene, truth: sample.truth,
          ...reviewedReconstruction({ annotation, sample, renderSha256, bounds }),
          blockRmse: report.imageError.blockRmse, baselineBlockRmse: imageError(reference, baseline).blockRmse, measurements,
        });
        const qualification = { case: name, sourceTrial: trial.version, referenceSha256: sample.referenceSha256,
          renderSha256, sceneSha256: hash(JSON.stringify(result.scene)), bounds, ...evaluation, measurements: measurements ?? null,
          sourceLocalElapsedMs: result.localElapsedMs ?? localElapsedMs, recordedRemoteMs: trial.elapsedSeconds * 1000,
          qualificationElapsedMs: performance.now() - started,
          note: 'Rectangles raster émissifs indicatifs. Sans annotations revues et mesures réelles complètes, aucune qualification finale. Aucun appel IA pendant ce rejeu.' };
        await writeFile(join(directory, `${name}-qualified.png`), finalPng);
        await writeFile(join(directory, `${name}-qualification.json`), JSON.stringify(qualification, null, 2));
        console.log(JSON.stringify(qualification));
      } finally { await page.close(); }
    }
  } finally { await browser?.close(); await server.close(); }
}
