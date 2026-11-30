import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { validateImage } from './reconstruction-agent.mjs';
import { validateTargets } from './reconstruction-scene.mjs';
import { diagnoseHunyuan } from './reconstruction-hunyuan.mjs';

const execute = promisify(execFile);
const COMMIT = '107cefdc244c39106fa830359024f6a2f1c78871';
const WORKER = fileURLToPath(new URL('./reconstruction-triposr.py', import.meta.url));
const MAX_GLB = 64 * 1024 * 1024;
const TIMEOUT = 180_000;

export function validateMeshRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).sort().join(',') !== 'confirmed,objects' || body.confirmed !== true
    || !Array.isArray(body.objects)) {
    throw new Error('Vérifiez et confirmez les masques de chaque objet avant la reconstruction locale.');
  }
  validateTargets(body.objects.map(object => ({
    id: object?.id, label: object?.label, rect: [0, 0, 1, 1],
  })));
  let total = 0;
  return body.objects.map(object => {
    if (Object.keys(object).sort().join(',') !== 'id,image,label'
      || typeof object.image !== 'string' || object.image.length > 2 * 1024 * 1024
      || object.image.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(object.image)) {
      throw new Error('Recadrage PNG invalide.');
    }
    const bytes = Buffer.from(object.image, 'base64');
    if (bytes.toString('base64') !== object.image) throw new Error('Encodage PNG base64 non canonique.');
    validateImage(bytes, 'image/png');
    total += bytes.length;
    if (total > 8 * 1024 * 1024) throw new Error('Les recadrages dépassent 8 Mio au total.');
    return { id: object.id, label: object.label, bytes };
  });
}

export function validateMeshGlb(bytes, ids) {
  if (bytes.length < 28 || bytes.length > MAX_GLB || bytes.toString('ascii', 0, 4) !== 'glTF'
    || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length
    || bytes.readUInt32LE(16) !== 0x4e4f534a) throw new Error('Le worker n’a pas produit un GLB 2.0 valide.');
  const jsonLength = bytes.readUInt32LE(12);
  if (jsonLength > 4 * 1024 * 1024 || 28 + jsonLength > bytes.length) throw new Error('En-tête GLB invalide.');
  const binaryOffset = 20 + jsonLength;
  if (bytes.readUInt32LE(binaryOffset + 4) !== 0x004e4942
    || binaryOffset + 8 + bytes.readUInt32LE(binaryOffset) !== bytes.length) throw new Error('Bloc binaire GLB invalide.');
  const gltf = JSON.parse(bytes.toString('utf8', 20, binaryOffset).trim());
  const nodes = gltf.nodes?.filter(node => node.mesh !== undefined) ?? [];
  if (nodes.length !== ids.length || new Set(nodes.map(node => node.name)).size !== ids.length
    || nodes.some(node => !ids.includes(node.name))
    || gltf.animations?.length || gltf.skins?.length
    || gltf.buffers?.length !== 1 || gltf.buffers[0].uri !== undefined
    || !gltf.images?.length || gltf.images.some(image => image.uri !== undefined || image.bufferView === undefined)) {
    throw new Error('Le GLB doit contenir exactement les objets choisis et leurs textures incorporées.');
  }
  for (const node of nodes) {
    const mesh = gltf.meshes?.[node.mesh];
    if (!mesh?.primitives?.length || mesh.primitives.some(primitive =>
      primitive.attributes?.POSITION === undefined || primitive.attributes?.TEXCOORD_0 === undefined
      || !gltf.materials?.[primitive.material]?.pbrMetallicRoughness?.baseColorTexture)) {
      throw new Error('Maillage sans géométrie, UV ou texture couleur.');
    }
  }
  return gltf;
}

export class ReconstructionMesh {
  constructor({ env = process.env, timeout = TIMEOUT, launch = spawn } = {}) {
    this.env = env;
    this.timeout = timeout;
    this.launch = launch;
    this.job = undefined;
  }

  configuration() {
    const backend = this.env.MX_RECONSTRUCTION_MESH_BACKEND ?? 'triposr';
    if (backend === 'hunyuan3d21') {
      const { MX_HUNYUAN_ROOT: root, MX_HUNYUAN_PYTHON: python } = this.env;
      if (!root || !isAbsolute(root) || (python !== undefined && (!python || !isAbsolute(python)))) {
        throw new Error('Hunyuan3D non configuré : MX_HUNYUAN_ROOT et, si défini, MX_HUNYUAN_PYTHON doivent être des chemins absolus.');
      }
      return { backend, root, python };
    }
    if (backend !== 'triposr') throw new Error('MX_RECONSTRUCTION_MESH_BACKEND doit valoir triposr ou hunyuan3d21.');
    const { MX_TRIPOSR_PYTHON: python, MX_TRIPOSR_ROOT: root, MX_TRIPOSR_MODEL: model,
      MX_TRIPOSR_WEIGHTS_SHA256: weightsSha256 } = this.env;
    if (![python, root, model].every(value => value && isAbsolute(value))
      || !/^[a-f0-9]{64}$/i.test(weightsSha256 ?? '')) {
      throw new Error('TripoSR non configuré : définir MX_TRIPOSR_PYTHON, MX_TRIPOSR_ROOT, MX_TRIPOSR_MODEL (chemins absolus) et MX_TRIPOSR_WEIGHTS_SHA256. Voir docs/RECONSTRUCTION.md.');
    }
    const device = this.env.MX_TRIPOSR_DEVICE ?? 'cpu';
    if (!['cpu', 'cuda:0'].includes(device)) throw new Error('MX_TRIPOSR_DEVICE doit valoir cpu ou cuda:0.');
    const mcResolution = Number(this.env.MX_TRIPOSR_MC_RESOLUTION ?? '128');
    if (![64, 128, 256].includes(mcResolution)) throw new Error('MX_TRIPOSR_MC_RESOLUTION doit valoir 64, 128 ou 256.');
    return { python, root, model, weightsSha256: weightsSha256.toLowerCase(), device, mcResolution };
  }

  async diagnose(signal) {
    const config = this.configuration();
    if (config.backend === 'hunyuan3d21') return diagnoseHunyuan(config, signal);
    const { stdout } = await execute('git', ['-C', config.root, 'rev-parse', 'HEAD'], { timeout: 10_000, windowsHide: true, signal });
    if (stdout.trim() !== COMMIT) throw new Error(`Utiliser TripoSR au commit ${COMMIT}.`);
    const dirty = await execute('git', ['-C', config.root, 'status', '--porcelain', '--untracked-files=no'], { timeout: 10_000, windowsHide: true, signal });
    if (dirty.stdout.trim()) throw new Error('Le code TripoSR suivi par Git a été modifié ; utilisez une copie propre du commit prévu.');
    for (const name of ['config.yaml', 'model.ckpt']) {
      if (!(await stat(join(config.model, name))).isFile()) throw new Error(`Fichier modèle absent : ${name}.`);
    }
    const probe = await execute(config.python, [WORKER, '--probe', config.root], {
      timeout: 30_000, windowsHide: true, env: this.workerEnv(), signal,
    });
    const result = JSON.parse(probe.stdout);
    return { ...result, device: config.device, commit: COMMIT,
      warning: `Grille ${config.mcResolution}³, texture 512 px. Dépendances présentes uniquement : capacité mémoire et qualité non garanties. Aucun poids téléchargé automatiquement.` };
  }

  workerEnv() {
    // Upstream imports rembg/pymatting, but our explicit masks never use their eager Numba kernels.
    return { ...this.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
      PYTHONUNBUFFERED: '1', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1', OMP_NUM_THREADS: '4', NUMBA_DISABLE_JIT: '1' };
  }

  start(body) {
    const config = this.configuration();
    if (config.backend === 'hunyuan3d21') {
      throw new Error('Hunyuan3D-2.1 est en préparation uniquement : utilisez le diagnostic local. Aucun worker d’inférence n’est activé ; aucun repli vers TripoSR.');
    }
    const objects = validateMeshRequest(body);
    if (this.job && ['running', 'cancelling'].includes(this.job.state)) throw new Error('Une reconstruction locale est déjà en cours.');
    const job = { id: randomUUID(), state: 'running', phase: 'Vérification de l’environnement',
      completed: 0, total: objects.length, started: Date.now(), cancelled: false, abort: new AbortController() };
    this.job = job;
    job.done = this.run(job, config, objects);
    return this.status(job.id);
  }

  status(id) {
    const job = this.get(id);
    return { id: job.id, state: job.state, phase: job.phase, completed: job.completed,
      total: job.total, elapsedMs: (job.finished ?? Date.now()) - job.started, error: job.error };
  }

  get(id) {
    if (!this.job || this.job.id !== id) throw new Error('Tâche locale inconnue ou expirée.');
    return this.job;
  }

  result(id) {
    const job = this.get(id);
    if (job.state !== 'succeeded') throw new Error('Le résultat local n’est pas disponible.');
    return job.result;
  }

  async cancel(id) {
    const job = this.get(id);
    if (job.state !== 'running' && job.state !== 'cancelling') return false;
    job.cancelled = true;
    job.state = 'cancelling';
    job.phase = 'Annulation en cours';
    job.abort.abort();
    job.child?.kill();
    await job.done;
    return true;
  }

  async run(job, config, objects) {
    let directory;
    let stderr = '';
    const check = () => {
      if (job.cancelled) throw new Error('Reconstruction annulée.');
      if (job.timedOut || Date.now() - job.started >= this.timeout) throw new Error('Délai de reconstruction dépassé (180 s maximum).');
    };
    const timer = setTimeout(() => {
      job.timedOut = true;
      job.abort.abort();
      job.child?.kill();
    }, this.timeout);
    try {
      await this.diagnose(job.abort.signal);
      check();
      directory = await mkdtemp(join(tmpdir(), 'mx-triposr-'));
      for (const object of objects) {
        await writeFile(join(directory, `${object.id}.png`), object.bytes, { flag: 'wx' });
        check();
      }
      await writeFile(join(directory, 'request.json'), JSON.stringify({
        objects: objects.map(({ id, label }) => ({ id, label })), model: config.model,
        weightsSha256: config.weightsSha256, device: config.device, commit: COMMIT,
        mcResolution: config.mcResolution,
      }), { flag: 'wx' });
      check();
      job.phase = 'Initialisation du worker Python';
      const child = this.launch(config.python, [WORKER, '--run', config.root, directory], {
        windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: this.workerEnv(),
      });
      job.child = child;
      let pending = '';
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-8192); });
      child.stdout.on('data', chunk => {
        pending = (pending + chunk.toString('utf8')).slice(-16_384);
        const lines = pending.split('\n');
        pending = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('MX_PROGRESS ')) continue;
          try {
            const event = JSON.parse(line.slice(12));
            if (!job.cancelled && typeof event.phase === 'string') {
              job.phase = event.phase.slice(0, 300);
              if (Number.isInteger(event.completed) && event.completed >= 0 && event.completed <= objects.length) job.completed = event.completed;
            }
          } catch (error) {
            stderr = `${stderr}\nProgression invalide : ${error.message}`.slice(-8192);
          }
        }
      });
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', code => {
          if (job.cancelled) reject(new Error('Reconstruction annulée.'));
          else if (job.timedOut) reject(new Error('Délai de reconstruction dépassé (180 s maximum).'));
          else if (code !== 0) reject(new Error(`Worker TripoSR en échec (${code}) : ${stderr.trim() || 'aucun diagnostic'}`));
          else resolve();
        });
      });
      check();
      const file = join(directory, 'scene.glb');
      if ((await stat(file)).size > MAX_GLB) throw new Error('Le GLB dépasse 64 Mio.');
      const bytes = await readFile(file);
      validateMeshGlb(bytes, objects.map(object => object.id));
      check();
      job.result = bytes;
      job.completed = objects.length;
      job.phase = 'GLB texturé disponible ; placement à vérifier dans le moteur';
    } catch (error) {
      job.state = job.cancelled ? 'cancelled' : 'failed';
      job.error = job.timedOut
        ? `Délai de reconstruction dépassé (180 s maximum). Dernière étape : ${job.phase}.${stderr.trim() ? `\n${stderr.trim().slice(-2048)}` : ''}`
        : error instanceof Error ? error.message : String(error);
      job.phase = job.error;
    } finally {
      clearTimeout(timer);
      job.child = undefined;
      if (directory) {
        try { await rm(directory, { recursive: true, force: true }); }
        catch (error) {
          console.error('Nettoyage TripoSR impossible :', error);
          job.error = `Nettoyage temporaire impossible : ${error.message}`;
          job.state = 'failed';
          job.result = undefined;
        }
      }
      if (['running', 'cancelling'].includes(job.state)) {
        if (job.cancelled || job.timedOut) {
          job.result = undefined;
          job.state = job.cancelled ? 'cancelled' : 'failed';
          job.error = job.cancelled ? 'Reconstruction annulée.' : 'Délai de reconstruction dépassé (180 s maximum).';
          job.phase = job.error;
        } else if (job.result) job.state = 'succeeded';
      }
      job.finished = Date.now();
    }
  }

  async close() {
    if (this.job && ['running', 'cancelling'].includes(this.job.state)) await this.cancel(this.job.id);
    this.job = undefined;
  }
}
