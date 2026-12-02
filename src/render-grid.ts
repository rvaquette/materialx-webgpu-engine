import { openDB } from 'idb';
import { EventStreamParser, controlRemoteJob, remoteServerUrl, type RemoteRenderSettings } from './remote-render.ts';
import { resolvePixel, type Tonemap } from './render/output.ts';

export interface GridOptions {
  workers: RemoteRenderSettings[];
  width: number;
  height: number;
  samples: number;
  batchSize: number;
  resume: boolean;
}

export interface GridBatch { sampleOffset: number; samples: number }
export interface GridContribution extends GridBatch {
  width: number;
  height: number;
  sceneHash: string;
  exposure: number;
  tonemap: Tonemap;
  values: Float32Array;
}

export interface GridProgress {
  samples: number;
  target: number;
  workers: { url: string; state: string }[];
}

export function gridBatches(samples: number, batchSize: number): GridBatch[] {
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 4096
    || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 256) throw new Error('Grille : 1–4096 spp, lots de 1–256 spp.');
  return Array.from({ length: Math.ceil(samples / batchSize) }, (_, i) => ({
    sampleOffset: i * batchSize, samples: Math.min(batchSize, samples - i * batchSize),
  }));
}

class GridIntegrityError extends Error {}

export class GridAccumulator {
  readonly #sum: Float64Array;
  readonly #completed = new Map<number, number>();
  #reference: Pick<GridContribution, 'sceneHash' | 'exposure' | 'tonemap'> | undefined;
  samples = 0;

  constructor(readonly width: number, readonly height: number, readonly target: number) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
      || width > 2048 || height > 2048 || !Number.isSafeInteger(target) || target < 1 || target > 4096) {
      throw new Error('Grille : dimensions de 1 à 2048 et budget de 1 à 4096 spp requis.');
    }
    this.#sum = new Float64Array(width * height * 3);
  }

  validate(value: GridContribution): void {
    if (value.width !== this.width || value.height !== this.height || value.values.length !== this.width * this.height * 4
      || !Number.isSafeInteger(value.sampleOffset) || !Number.isSafeInteger(value.samples) || value.sampleOffset < 0
      || value.samples < 1 || value.sampleOffset + value.samples > this.target
      || !/^[a-f0-9]{64}$/.test(value.sceneHash) || !Number.isFinite(value.exposure)
      || !['none', 'reinhard', 'acesFilmic'].includes(value.tonemap)) throw new GridIntegrityError('Contribution de grille invalide.');
    if (this.#reference && (this.#reference.sceneHash !== value.sceneHash
      || this.#reference.exposure !== value.exposure || this.#reference.tonemap !== value.tonemap)) {
      throw new GridIntegrityError('Les serveurs ont produit des scènes ou réglages différents ; assemblage refusé.');
    }
    for (const [offset, count] of this.#completed) {
      if (offset === value.sampleOffset && count === value.samples) continue;
      if (value.sampleOffset < offset + count && offset < value.sampleOffset + value.samples) {
        throw new GridIntegrityError('Plages d’échantillons superposées ; assemblage refusé.');
      }
    }
    for (let i = 0; i < value.values.length; i++) {
      if (!Number.isFinite(value.values[i]) || (i % 4 === 3 && value.values[i] !== 1)) {
        throw new GridIntegrityError('Contribution HDR non finie ou incomplète.');
      }
    }
  }

  add(value: GridContribution): boolean {
    this.validate(value);
    if (this.#completed.has(value.sampleOffset)) return false;
    this.#reference ??= { sceneHash: value.sceneHash, exposure: value.exposure, tonemap: value.tonemap };
    for (let pixel = 0; pixel < this.width * this.height; pixel++) {
      for (let c = 0; c < 3; c++) this.#sum[pixel * 3 + c]! += value.values[pixel * 4 + c]! * value.samples;
    }
    this.#completed.set(value.sampleOffset, value.samples);
    this.samples += value.samples;
    return true;
  }

  has(batch: GridBatch): boolean { return this.#completed.get(batch.sampleOffset) === batch.samples; }
  get complete(): boolean { return this.samples === this.target; }

  linear(): Float32Array {
    if (!this.samples) throw new Error('Aucune contribution disponible.');
    return Float32Array.from(this.#sum, value => value / this.samples);
  }

  rgba(): Uint8ClampedArray {
    if (!this.#reference) throw new Error('Aucune contribution disponible.');
    const output = new Uint8ClampedArray(this.width * this.height * 4);
    for (let pixel = 0; pixel < this.width * this.height; pixel++) {
      const index = pixel * 3;
      const color = resolvePixel([[this.#sum[index]! / this.samples, this.#sum[index + 1]! / this.samples, this.#sum[index + 2]! / this.samples]],
        { exposureEv: this.#reference.exposure, tonemap: this.#reference.tonemap }).color;
      output.set([color[0] * 255, color[1] * 255, color[2] * 255, 255], pixel * 4);
    }
    return output;
  }
}

interface Capability { protocol: number; buildHash: string; maxDimension: number; gpu: Record<string, string> }
interface Worker {
  settings: RemoteRenderSettings;
  state: string;
  id?: string;
}

export class RenderGrid {
  readonly #controller = new AbortController();
  readonly #workers: Worker[];
  #paused = false;
  #release: (() => void) | undefined;
  #wait: Promise<void> | undefined;
  readonly accumulator: GridAccumulator;

  constructor(readonly options: GridOptions, readonly progress: (progress: GridProgress) => void, readonly log: (message: string) => void) {
    this.accumulator = new GridAccumulator(options.width, options.height, options.samples);
    gridBatches(options.samples, options.batchSize);
    if (!options.workers.length || options.workers.length > 16) throw new Error('Grille : configurer de 1 à 16 serveurs.');
    const urls = options.workers.map(worker => remoteServerUrl(worker.url).href);
    if (new Set(urls).size !== urls.length) throw new Error('Grille : chaque URL de serveur doit être unique.');
    this.#workers = options.workers.map((settings, i) => ({ settings: { ...settings, url: urls[i]! }, state: 'connexion' }));
  }

  get paused(): boolean { return this.#paused; }
  cancel(): void {
    this.#controller.abort(new Error('Rendu de grille annulé ; les lots validés restent disponibles pour une reprise.'));
    this.#release?.();
  }

  async control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    if (action === 'cancel') { this.cancel(); return; }
    this.#paused = action === 'pause';
    if (this.#paused && !this.#wait) this.#wait = new Promise(resolve => { this.#release = resolve; });
    if (!this.#paused) { this.#release?.(); this.#wait = undefined; this.#release = undefined; }
    const results = await Promise.allSettled(this.#workers.filter(worker => worker.id).map(worker =>
      controlRemoteJob(worker.settings, worker.id!, action)));
    this.#emit();
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') {
      this.log(`Commande de grille partiellement appliquée : ${String(failure.reason)}. Les nouveaux lots restent ${this.#paused ? 'en pause' : 'actifs'}.`);
      throw failure.reason;
    }
  }

  #emit(): void {
    this.progress({ samples: this.accumulator.samples, target: this.options.samples,
      workers: this.#workers.map(worker => ({ url: worker.settings.url, state: this.#paused && worker.id ? 'pause demandée' : worker.state })) });
  }

  async run(script: string): Promise<GridAccumulator> {
    const signal = this.#controller.signal;
    if (!script.trim()) throw new Error('Grille : script vide.');
    const capabilities = await Promise.all(this.#workers.map(async worker => {
      try {
        const response = await fetch(new URL('status', worker.settings.url), {
          credentials: 'include', headers: worker.settings.token ? { Authorization: `Bearer ${worker.settings.token}` } : {},
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body: unknown = await response.json();
        if (!body || typeof body !== 'object' || !('grid' in body)) throw new Error('Activer --grid-worker sur ce serveur.');
        const grid = body.grid as Capability;
        if (!grid || grid.protocol !== 1 || !/^[a-f0-9]{64}$/.test(grid.buildHash)
          || grid.maxDimension < Math.max(this.options.width, this.options.height)) throw new Error('Protocole ou capacités incompatibles.');
        worker.state = 'prêt';
        return grid;
      } catch (error) {
        signal.throwIfAborted();
        worker.state = 'indisponible';
        this.log(`${worker.settings.url} : ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      } finally { this.#emit(); }
    }));
    const available = capabilities.filter((capability): capability is Capability => capability !== undefined);
    if (!available.length) throw new Error('Aucun serveur de grille disponible.');
    const buildHash = available[0]!.buildHash;
    if (available.some(capability => capability.buildHash !== buildHash)) {
      throw new GridIntegrityError('Les builds et ressources diffèrent ; installer le même dist sur tous les serveurs.');
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({
      script, buildHash, width: this.options.width, height: this.options.height, samples: this.options.samples, batch: this.options.batchSize,
    }))));
    const key = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    const db = await openDB('mx-render-grid', 1, { upgrade(database) { database.createObjectStore('batches'); } });
    const batches = gridBatches(this.options.samples, this.options.batchSize);
    const pending: GridBatch[] = [];
    let inFlight = 0;
    let commit = Promise.resolve();
    try {
      for (const batch of batches) {
        const saved = this.options.resume ? await db.get('batches', `${key}:${batch.sampleOffset}`) as GridContribution | undefined : undefined;
        if (saved) {
          if (saved.sampleOffset !== batch.sampleOffset || saved.samples !== batch.samples) throw new GridIntegrityError('Lot de reprise invalide.');
          this.accumulator.add(saved);
        } else {
          if (!this.options.resume) await db.delete('batches', `${key}:${batch.sampleOffset}`);
          pending.push(batch);
        }
      }
      this.#emit();
      const results = await Promise.allSettled(this.#workers.map(async (worker, index) => {
        if (!capabilities[index]) return;
        try { for (;;) {
          await this.#wait;
          signal.throwIfAborted();
          const batch = pending.shift();
          if (!batch) {
            if (inFlight) { await new Promise(resolve => setTimeout(resolve, 100)); continue; }
            worker.state = 'terminé'; this.#emit(); return;
          }
          inFlight++;
          worker.state = `lot ${batch.sampleOffset + 1}–${batch.sampleOffset + batch.samples}`;
          this.#emit();
          let contribution: GridContribution;
          try { try {
            contribution = await this.#render(worker, { script, ...batch, width: this.options.width, height: this.options.height, protocol: 1, buildHash });
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof GridIntegrityError) throw error;
            pending.unshift(batch);
            worker.state = 'en échec';
            this.log(`${worker.settings.url} : ${error instanceof Error ? error.message : String(error)} ; lot réattribué à un autre serveur.`);
            this.#emit();
            return;
          }
          commit = commit.then(async () => {
            signal.throwIfAborted();
            this.accumulator.validate(contribution);
            try { await db.put('batches', contribution, `${key}:${batch.sampleOffset}`); }
            catch (error) { throw new Error(`Impossible de conserver le lot pour reprise : ${String(error)}`); }
            this.accumulator.add(contribution);
            this.#emit();
          });
          await commit;
          } finally { inFlight--; }
        } } catch (error) {
          this.#controller.abort(error);
          this.#release?.();
          throw error;
        }
      }));
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      signal.throwIfAborted();
      if (!this.accumulator.complete) throw new Error(`Grille incomplète : ${this.accumulator.samples}/${this.options.samples} spp. Corriger les serveurs puis reprendre.`);
      return this.accumulator;
    } catch (error) {
      this.#controller.abort(error);
      this.#release?.();
      throw error;
    } finally { db.close(); }
  }

  async #render(worker: Worker, request: GridBatch & { script: string; width: number; height: number; protocol: number; buildHash: string }): Promise<GridContribution> {
    const signal = this.#controller.signal;
    const response = await fetch(new URL('grid/jobs', worker.settings.url), {
      method: 'POST', credentials: 'include', signal,
      headers: { 'Content-Type': 'application/json', ...(worker.settings.token ? { Authorization: `Bearer ${worker.settings.token}` } : {}) },
      body: JSON.stringify(request),
    });
    if (!response.ok || !response.body) throw new Error(`Serveur : HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const parser = new EventStreamParser(Math.ceil(request.width * request.height * 16 / 3) * 4 + 64 * 1024);
    let contribution: GridContribution | undefined;
    try {
      for (;;) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const next = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Connexion de grille inactive depuis 60 s.')), 60_000); }),
        ]).finally(() => clearTimeout(timer));
        if (next.done) throw new Error('Connexion interrompue avant la confirmation du lot.');
        for (const { event, data } of parser.push(next.value)) {
          const value = JSON.parse(data) as Record<string, unknown>;
          if (event === 'job') {
            if (typeof value['id'] !== 'string') throw new GridIntegrityError('Identifiant de lot invalide.');
            worker.id = value['id'];
          } else if (event === 'log') this.log(`${worker.settings.url} : ${String(value['message']).slice(0, 2000)}`);
          else if (event === 'status') {
            worker.state = `${String(value['stage'])} — lot ${request.sampleOffset + 1}`;
            this.#emit();
            if (value['stage'] === 'running' && this.#paused) await controlRemoteJob(worker.settings, worker.id!, 'pause');
          } else if (event === 'contribution') {
            if (contribution || value['width'] !== request.width || value['height'] !== request.height
              || value['samples'] !== request.samples || value['sampleOffset'] !== request.sampleOffset
              || typeof value['data'] !== 'string' || value['data'].length !== Math.ceil(request.width * request.height * 16 / 3) * 4
              || typeof value['sceneHash'] !== 'string' || typeof value['exposure'] !== 'number'
              || (value['tonemap'] !== 'none' && value['tonemap'] !== 'reinhard' && value['tonemap'] !== 'acesFilmic')) {
              throw new GridIntegrityError('Métadonnées de contribution invalides.');
            }
            const bytes = Uint8Array.from(atob(value['data']), char => char.charCodeAt(0));
            contribution = { ...request, sceneHash: value['sceneHash'], exposure: value['exposure'], tonemap: value['tonemap'],
              values: new Float32Array(bytes.buffer) };
            this.accumulator.validate(contribution);
          } else if (event === 'done') {
            if (value['ok'] !== true) throw new Error(String(value['message'] ?? 'Échec du rendu de grille.'));
            if (!contribution) throw new GridIntegrityError('Lot terminé sans contribution HDR.');
            return contribution;
          }
        }
      }
    } finally {
      delete worker.id;
      await reader.cancel().catch(error => this.log(`Fermeture du flux de grille : ${String(error)}`));
    }
  }
}
