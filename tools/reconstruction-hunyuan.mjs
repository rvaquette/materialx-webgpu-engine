import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const execute = promisify(execFile);
const SOURCES = [
  ['hy3dshape', 'hy3dshape', 'pipelines.py'],
  ['hy3dpaint', 'textureGenPipeline.py'],
  ['hy3dpaint', 'utils', 'multiview_utils.py'],
  ['hy3dpaint', 'DifferentiableRenderer', 'MeshRender.py'],
  ['hy3dpaint', 'cfgs', 'hunyuan-paint-pbr.yaml'],
];
const PYTHON_PROBE = `
import importlib.util, json, sys
modules = ["torch", "diffusers", "transformers", "accelerate", "safetensors",
           "numpy", "PIL", "trimesh", "omegaconf", "xatlas", "realesrgan", "cv2"]
print(json.dumps({"python": sys.version.split()[0], "version": list(sys.version_info[:2]),
                  "missing": [name for name in modules if importlib.util.find_spec(name) is None]}))
`;

async function fileExists(path) {
  try { return (await stat(path)).isFile(); }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function diagnoseHunyuan(config, signal, run = execute) {
  const issues = [
    'Mode préparation uniquement : aucun worker Hunyuan ni chargement de poids activé.',
    'Poids Shape, Paint et DINO, extensions natives et droits applicables restent à vérifier.',
  ];
  const sources = [];
  for (const parts of SOURCES) {
    const path = join(config.root, ...parts);
    if (!await fileExists(path)) {
      issues.push(`Source absente : ${parts.join('/')}.`);
      continue;
    }
    if ((await stat(path)).size > 4 * 1024 * 1024) throw new Error(`Source trop volumineuse : ${path}.`);
    sources.push({ path: parts.join('/'), sha256: createHash('sha256').update(await readFile(path)).digest('hex') });
  }
  const licenses = [];
  for (const part of ['hy3dshape', 'hy3dpaint']) {
    if (await fileExists(join(config.root, part, 'LICENSE'))) licenses.push(`${part}/LICENSE`);
  }
  if (!licenses.length) issues.push('Licences locales non trouvées ; leur absence ne vaut pas autorisation.');
  const realesrganPresent = await fileExists(join(config.root, 'hy3dpaint', 'ckpt', 'RealESRGAN_x4plus.pth'));
  if (!realesrganPresent) issues.push('Poids RealESRGAN_x4plus.pth absents du dossier hy3dpaint/ckpt.');

  let python = null;
  let missingModules = null;
  if (!config.python) {
    issues.push('MX_HUNYUAN_PYTHON non défini : prévoir un Python dédié, version 3.10 ou supérieure.');
  } else {
    try {
      const { stdout } = await run(config.python, ['-I', '-c', PYTHON_PROBE], {
        timeout: 15_000, windowsHide: true, signal, maxBuffer: 64 * 1024,
      });
      const probe = JSON.parse(stdout);
      if (typeof probe.python !== 'string' || !Array.isArray(probe.version)
        || probe.version.length !== 2 || !probe.version.every(Number.isInteger)
        || !Array.isArray(probe.missing) || !probe.missing.every(name => typeof name === 'string')) {
        throw new Error('Réponse du diagnostic Python invalide.');
      }
      python = probe.python;
      missingModules = probe.missing;
      if (probe.version[0] < 3 || (probe.version[0] === 3 && probe.version[1] < 10)) {
        issues.push('Python 3.10 ou supérieur requis.');
      }
      if (missingModules.length) issues.push(`Modules Python absents : ${missingModules.join(', ')}.`);
    } catch (error) {
      if (signal?.aborted) throw error;
      issues.push(`Diagnostic Python impossible : ${error.message}`);
    }
  }

  const gpus = [];
  try {
    const { stdout } = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], {
      timeout: 10_000, windowsHide: true, signal, maxBuffer: 64 * 1024,
    });
    for (const line of stdout.trim().split(/\r?\n/).filter(Boolean)) {
      const match = /^(.*),\s*(\d+)$/.exec(line);
      if (!match) throw new Error('Réponse nvidia-smi invalide.');
      gpus.push({ name: match[1].trim(), memoryMiB: Number(match[2]) });
    }
    if (!gpus.length) issues.push('Aucun GPU NVIDIA détecté.');
    else if (gpus.every(gpu => gpu.memoryMiB * 1024 * 1024 < 21_000_000_000)) {
      issues.push('VRAM inférieure aux 21 Go annoncés pour Paint ; aucune compatibilité low_vram_mode établie.');
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    issues.push(`Diagnostic NVIDIA impossible : ${error.message}`);
  }
  return {
    backend: 'hunyuan3d21', mode: 'preparation', ready: false, inferenceEnabled: false,
    root: config.root, python, missingModules, sources, licenses, realesrganPresent, gpus, issues,
    requirements: { shapeVramGB: 10, paintVramGB: 21, combinedVramGB: 29 },
    warning: 'Diagnostic en lecture seule : ni import du code Hunyuan, ni installation, téléchargement ou inférence. La présence des modules ne valide pas CUDA.',
  };
}
