import type { MaterialCatalogEntry } from './scene/material-catalog.ts';
import type { RgbaCapture } from './gpu/capture.ts';
import { importMaterialFiles, loadExternalMaterialCatalog, resolveExternalMaterial } from './materialx/material-library-sources.ts';
import { FAST_MATERIAL_PREVIEW_SIZE } from './render/material-preview.ts';
import { icon } from './ui/icons.ts';

const favoritesKey = 'materialx-webgpu-engine.material-favorites.v1';
type LibrarySource = 'local' | 'ambientcg' | 'physicallybased' | 'imported';

export interface MaterialLibraryOptions {
  capturePreview?: (entry: MaterialCatalogEntry, signal: AbortSignal) => Promise<RgbaCapture>;
}

function searchKey(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[_/.-]+/g, ' ');
}

export function filterMaterials(
  catalog: readonly MaterialCatalogEntry[], query: string, favorites?: ReadonlySet<string>,
): MaterialCatalogEntry[] {
  const words = searchKey(query).trim().split(/\s+/).filter(Boolean);
  return catalog.filter(material => {
    if (favorites && !favorites.has(material.path)) return false;
    if (!words.length) return true;
    const relativePath = material.path.split('/mtlx-library/').at(-1) ?? material.path;
    const text = searchKey(`${material.label} ${material.group} ${material.source ?? ''} ${relativePath.replace(/\.mtlx$/i, '')}`);
    return words.every(word => text.includes(word));
  });
}

export function bindMaterialLibrary(
  dialog: HTMLDialogElement, catalog: readonly MaterialCatalogEntry[], apply: (path: string) => void,
  options: MaterialLibraryOptions = {},
): (object: string, selectedPath: string) => void {
  const search = dialog.querySelector<HTMLInputElement>('#material-library-search')!;
  const onlyFavorites = dialog.querySelector<HTMLInputElement>('#material-library-favorites')!;
  const sourceChooser = dialog.querySelector<HTMLSelectElement>('#material-library-source')!;
  const importButton = dialog.querySelector<HTMLButtonElement>('#material-library-import')!;
  const importInput = dialog.querySelector<HTMLInputElement>('#material-library-files')!;
  const results = dialog.querySelector<HTMLElement>('#material-library-results')!;
  const count = dialog.querySelector<HTMLElement>('#material-library-count')!;
  const moreButton = dialog.querySelector<HTMLButtonElement>('#material-library-more')!;
  const storageStatus = dialog.querySelector<HTMLElement>('#material-library-storage')!;
  const sourceStatus = dialog.querySelector<HTMLElement>('#material-library-source-status')!;
  const target = dialog.querySelector<HTMLElement>('#material-library-target')!;
  const restore = dialog.querySelector<HTMLButtonElement>('#material-library-restore')!;
  restore.addEventListener('click', () => {
    dialog.close();
    apply('');
  });
  const previewStart = dialog.querySelector<HTMLButtonElement>('#material-library-preview-start')!;
  const previewPause = dialog.querySelector<HTMLButtonElement>('#material-library-preview-pause')!;
  const previewStop = dialog.querySelector<HTMLButtonElement>('#material-library-preview-stop')!;
  const previewStateOutput = dialog.querySelector<HTMLOutputElement>('#material-library-preview-state')!;
  previewStart.innerHTML = icon('play');
  previewPause.innerHTML = icon('pause');
  previewStop.innerHTML = icon('stop');
  const favorites = new Set<string>();
  const imported: MaterialCatalogEntry[] = [];
  const external = new Map<'ambientcg' | 'physicallybased', MaterialCatalogEntry[]>();
  const storageError = 'Local storage unavailable: favorite changes may be lost on reload.';
  let selected = '';
  let object = '';
  let source: LibrarySource = 'local';
  let activeCatalog: readonly MaterialCatalogEntry[] = catalog;
  let visibleLimit = 100;
  type PreviewRequest = { entry: MaterialCatalogEntry; canvas: HTMLCanvasElement; status: HTMLElement; queued: boolean; complete: boolean };
  let previewState: 'stopped' | 'running' | 'paused' = 'stopped';
  let previewObserver: IntersectionObserver | undefined;
  let previewQueue: PreviewRequest[] = [];
  const previewTargets = new Map<Element, PreviewRequest>();
  let previewRunning = false;
  let activePreview: { request: PreviewRequest; controller: AbortController } | undefined;
  const applying = new Set<string>();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(favoritesKey) ?? '[]');
    if (!Array.isArray(saved) || !saved.every(path => typeof path === 'string')) throw new Error('Invalid favorites.');
    for (const path of saved) favorites.add(path);
  } catch {
    storageStatus.textContent = storageError;
  }

  function cancelPreviews(): void {
    previewObserver?.disconnect();
    for (const request of previewQueue) request.queued = false;
    previewQueue = [];
    if (activePreview) {
      activePreview.request.status.textContent = '';
      activePreview.controller.abort();
    }
  }

  function updatePreviewControls(): void {
    previewStart.disabled = !options.capturePreview || previewState === 'running';
    previewPause.disabled = previewState !== 'running';
    previewStop.disabled = previewState === 'stopped';
    previewStateOutput.textContent = !options.capturePreview ? 'Previews unavailable.'
      : previewState === 'running' ? 'Rendering previews.'
        : previewState === 'paused' ? 'Previews paused.' : 'Previews stopped.';
  }

  function queuePreview(request: PreviewRequest): void {
    if (request.complete || request.queued) return;
    request.queued = true;
    previewQueue.push(request);
  }

  function observePreviews(): void {
    for (const [element, request] of previewTargets) {
      if (request.complete || request.queued) continue;
      if (previewObserver) previewObserver.observe(element);
      else queuePreview(request);
    }
    void drainPreviews();
  }

  async function drainPreviews(): Promise<void> {
    if (previewRunning || previewState !== 'running' || !options.capturePreview) return;
    previewRunning = true;
    try {
      while (previewState === 'running' && previewQueue.length) {
        const request = previewQueue.shift()!;
        request.queued = false;
        if (!request.canvas.isConnected) continue;
        const controller = new AbortController();
        activePreview = { request, controller };
        request.status.textContent = 'Rendering thumbnail…';
        try {
          const image = await options.capturePreview(request.entry, controller.signal);
          if (!controller.signal.aborted && request.canvas.isConnected) {
            request.canvas.width = image.width;
            request.canvas.height = image.height;
            request.canvas.getContext('2d')?.putImageData(
              new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0,
            );
            request.complete = true;
            request.status.textContent = '';
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            request.status.textContent = `Preview unavailable: ${error instanceof Error ? error.message : String(error)}`;
          }
        } finally {
          if (activePreview?.controller === controller) activePreview = undefined;
        }
      }
    } finally {
      previewRunning = false;
      if (previewState === 'running' && previewQueue.length) void drainPreviews();
    }
  }

  previewStart.onclick = () => {
    if (!options.capturePreview) return;
    previewState = 'running';
    updatePreviewControls();
    observePreviews();
  };
  previewPause.onclick = () => {
    if (previewState !== 'running') return;
    previewState = 'paused';
    if (activePreview && !activePreview.controller.signal.aborted) {
      const { request, controller } = activePreview;
      request.status.textContent = '';
      request.queued = true;
      previewQueue.unshift(request);
      controller.abort();
    }
    updatePreviewControls();
  };
  previewStop.onclick = () => {
    previewState = 'stopped';
    cancelPreviews();
    updatePreviewControls();
  };
  dialog.addEventListener('close', () => {
    previewState = 'stopped';
    cancelPreviews();
    updatePreviewControls();
  });
  updatePreviewControls();

  async function choose(material: MaterialCatalogEntry): Promise<void> {
    if (applying.has(material.path)) return;
    applying.add(material.path);
    sourceStatus.textContent = material.provider ? `Importing ${material.label}…` : `Applying ${material.label}…`;
    render();
    try {
      const ready = material.provider ? await resolveExternalMaterial(material) : material;
      if (material.provider && !imported.some(item => item.path === ready.path)) imported.unshift(ready);
      dialog.close();
      apply(ready.path);
    } catch (error) {
      sourceStatus.textContent = `Import failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      applying.delete(material.path);
      if (dialog.open) render();
    }
  }

  function render(): void {
    cancelPreviews();
    previewTargets.clear();
    const matches = filterMaterials(activeCatalog, search.value, onlyFavorites.checked ? favorites : undefined);
    count.textContent = matches.length
      ? `Showing ${Math.min(matches.length, visibleLimit)} of ${matches.length} material${matches.length === 1 ? '' : 's'}`
      : 'No materials found.';
    moreButton.hidden = matches.length <= visibleLimit;
    const rows = matches.slice(0, visibleLimit).map(material => {
      const row = document.createElement('li');
      row.draggable = true;
      row.addEventListener('dragstart', (event) => {
        if (!event.dataTransfer) return;
        event.dataTransfer.setData('application/x-materialx-entry', material.path);
        event.dataTransfer.effectAllowed = 'copy';
      });
      const preview = document.createElement('div');
      preview.className = 'material-library-preview';
      if (material.preview) {
        const image = document.createElement('img');
        image.src = material.preview;
        image.alt = `Source preview: ${material.label}`;
        image.loading = 'lazy';
        preview.append(image);
      } else {
        const canvas = document.createElement('canvas');
        canvas.width = FAST_MATERIAL_PREVIEW_SIZE;
        canvas.height = FAST_MATERIAL_PREVIEW_SIZE;
        canvas.setAttribute('aria-label', `Path-traced thumbnail of ${material.label}`);
        const previewStatus = document.createElement('small');
        preview.append(canvas, previewStatus);
        previewTargets.set(preview, { entry: material, canvas, status: previewStatus, queued: false, complete: false });
      }
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.textContent = material.label;
      choice.dataset.materialPath = material.path;
      choice.disabled = material.path === selected || applying.has(material.path);
      choice.onclick = () => { void choose(material); };
      const group = document.createElement('span');
      group.textContent = `${material.group}${material.source ? ` · ${material.source}` : ''}`;
      if (choice.disabled && material.path === selected) group.append(' · applied');
      const favorite = document.createElement('button');
      favorite.type = 'button';
      favorite.setAttribute('aria-label', `Favorite: ${material.label} (${material.group})`);
      function updateFavorite(): void {
        const enabled = favorites.has(material.path);
        favorite.setAttribute('aria-pressed', String(enabled));
        favorite.textContent = enabled ? '★' : '☆';
      }
      updateFavorite();
      favorite.onclick = () => {
        if (favorites.has(material.path)) favorites.delete(material.path);
        else favorites.add(material.path);
        try {
          localStorage.setItem(favoritesKey, JSON.stringify([...favorites]));
          storageStatus.textContent = '';
        } catch {
          storageStatus.textContent = storageError;
        }
        if (!onlyFavorites.checked) updateFavorite();
        else { render(); onlyFavorites.focus(); }
      };
      row.append(preview, choice, group, favorite);
      return row;
    });
    results.replaceChildren(...rows);
    if (previewState !== 'stopped') observePreviews();
  }

  if (typeof window !== 'undefined' && 'IntersectionObserver' in window) {
    previewObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        previewObserver?.unobserve(entry.target);
        const request = previewTargets.get(entry.target);
        if (request && previewState !== 'stopped') {
          queuePreview(request);
          void drainPreviews();
        }
      }
    }, { root: results, rootMargin: '120px' });
  }

  search.oninput = () => { visibleLimit = 100; render(); };
  onlyFavorites.onchange = render;
  moreButton.onclick = () => { visibleLimit += 100; render(); };
  sourceChooser.onchange = () => {
    source = sourceChooser.value as LibrarySource;
    visibleLimit = 100;
    sourceStatus.textContent = '';
    if (source === 'local') {
      activeCatalog = catalog;
      render();
      return;
    }
    if (source === 'imported') {
      activeCatalog = imported;
      render();
      return;
    }
    const provider = source;
    const cached = external.get(provider);
    if (cached) {
      activeCatalog = cached;
      sourceStatus.textContent = provider === 'ambientcg'
        ? 'AmbientCG catalog loaded: 1K JPG archives will be converted to MaterialX on import.'
        : 'CC0 materials published by Physically Based.';
      render();
      return;
    }
    sourceStatus.textContent = 'Loading remote catalog…';
    void loadExternalMaterialCatalog(provider).then((entries) => {
      external.set(provider, entries);
      if (source !== provider) return;
      activeCatalog = entries;
      sourceStatus.textContent = provider === 'ambientcg'
        ? 'AmbientCG catalog loaded: 1K JPG archives will be converted to MaterialX on import.'
        : 'CC0 materials published by Physically Based.';
      render();
    }).catch((error: unknown) => {
      if (source !== provider) return;
      activeCatalog = [];
      const reason = error instanceof Error ? error.message : String(error);
      sourceStatus.textContent = provider === 'ambientcg'
        ? `Catalog unavailable: ${reason}. AmbientCG may block API access via CORS: visit its site, download a 1K JPG ZIP archive, and import it here.`
        : `Catalog unavailable: ${reason}`;
      render();
    });
  };
  importButton.onclick = () => importInput.click();
  importInput.onchange = () => {
    const files = [...(importInput.files ?? [])];
    if (!files.length) return;
    sourceStatus.textContent = 'Reading MaterialX document…';
    void importMaterialFiles(files).then((entry) => {
      imported.unshift(entry);
      source = 'imported';
      sourceChooser.value = source;
      activeCatalog = imported;
      sourceStatus.textContent = `${entry.label} imported.`;
      render();
    }).catch((error: unknown) => {
      sourceStatus.textContent = `Import failed: ${error instanceof Error ? error.message : String(error)}`;
    }).finally(() => { importInput.value = ''; });
  };
  const externalLink = dialog.querySelector<HTMLAnchorElement>('#material-library-external')!;
  sourceChooser.addEventListener('change', () => {
    externalLink.href = source === 'ambientcg' ? 'https://ambientcg.com/list?type=material&sort=popular'
      : source === 'physicallybased' ? 'https://physicallybased.info/'
        : 'https://matlib.gpuopen.com/main/materials/all';
    externalLink.textContent = source === 'ambientcg' ? 'Browse AmbientCG'
      : source === 'physicallybased' ? 'Browse Physically Based'
        : 'GPUOpen: download a MaterialX archive';
  });
  target.addEventListener('dragover', (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('application/x-materialx-entry')) {
      event.preventDefault();
      target.classList.add('material-library-drop-target');
    }
  });
  target.addEventListener('dragleave', () => target.classList.remove('material-library-drop-target'));
  target.addEventListener('drop', (event) => {
    event.preventDefault();
    target.classList.remove('material-library-drop-target');
    const path = event.dataTransfer?.getData('application/x-materialx-entry');
    const material = [...catalog, ...imported, ...external.values()].flat().find(item => item.path === path);
    if (material) void choose(material);
  });

  return (selectedObject, selectedPath) => {
    object = selectedObject;
    selected = selectedPath;
    target.textContent = `Selected object: ${object} — drop a material here to apply it`;
    if (!dialog.open) dialog.showModal();
    render();
    search.focus();
  };
}
