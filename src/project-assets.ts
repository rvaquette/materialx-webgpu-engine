import type { TextureExportSource } from './assets/images.ts';
import type { StoredMaterialVariant } from './render/material-variant-snapshot.ts';
import { resolveMaterialImageUrls } from './render/usd-scene-assets.ts';
import { parseMaterialXXml } from './materialx/xml.ts';

const maxBytes = 256 * 1024 * 1024;
const substitutions = /<|>|%3c|%3e|\{|\}|\[|\]|%7b|%7d|%5b|%5d/i;

export async function blobDataUrl(blob: Blob): Promise<string> {
  if (blob.size > maxBytes) throw new Error('Ressource trop volumineuse (limite : 256 Mio).');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const type = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(blob.type) ? blob.type : 'application/octet-stream';
  return `data:${type};base64,${btoa(binary)}`;
}

export function projectFile(path: string, data: string): File {
  const comma = data.indexOf(',');
  const mime = data.slice(5, data.indexOf(';'));
  const binary = atob(data.slice(comma + 1));
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new File([bytes], path, { type: mime });
}

export class ProjectAssetCollector {
  readonly #cache = new Map<string, Promise<string>>();
  #bytes = 0;
  readonly dependencies = new Set<string>();

  async file(blob: Blob): Promise<string> {
    this.#bytes += blob.size;
    if (this.#bytes > maxBytes) throw new Error('Ressources trop volumineuses (limite : 256 Mio).');
    return blobDataUrl(blob);
  }

  async texture(file: string, candidates: readonly string[], location: string): Promise<string> {
    if (substitutions.test(file)) throw new Error(`Texture avec substitution non prise en charge : ${location} (${file}).`);
    if (file.startsWith('data:')) return file;
    if (!candidates.length) throw new Error(`Texture sans source : ${location} (${file}).`);
    const key = candidates.join('\n');
    let task = this.#cache.get(key);
    if (!task) {
      task = (async () => {
        const failures: string[] = [];
        for (const url of candidates) {
          try {
            const response = await fetch(url);
            if (!response.ok) { failures.push(`${url} (HTTP ${response.status})`); continue; }
            const blob = await response.blob();
            this.dependencies.add(url);
            return await this.file(blob);
          } catch (error) {
            if (error instanceof Error && error.message.includes('volumineuse')) throw error;
            failures.push(`${url} (${String(error)})`);
          }
        }
        throw new Error(`Texture inaccessible : ${location} (${failures.join('; ')}).`);
      })();
      this.#cache.set(key, task);
    }
    return task;
  }

  async xml(xml: string, url: string, textureRoot?: string): Promise<string> {
    if (/<!DOCTYPE|<!ENTITY|<\s*(?:\w+:)?include\b|\b(?:href|file)\s*=/i.test(xml)) {
      throw new Error(`Inclusion ou dépendance MaterialX non prise en charge : ${url}.`);
    }
    const parsed = parseMaterialXXml(xml);
    if (parsed.querySelector('parsererror')) throw new Error(`Document MaterialX invalide : ${url}.`);
    if (url.startsWith('blob:')) {
      for (const input of parsed.querySelectorAll('[type="filename"][value]')) {
        const file = input.getAttribute('value');
        if (file && !URL.canParse(file)) throw new Error(`Texture relative à un matériau temporaire : ${file}.`);
      }
    }
    const directory = url.startsWith('blob:') ? document.baseURI : new URL('.', url).href;
    const resolved = resolveMaterialImageUrls(xml, directory, textureRoot);
    const doc = new DOMParser().parseFromString(resolved, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error(`Document MaterialX invalide : ${url}.`);
    for (const input of doc.querySelectorAll('[type="filename"][value]')) {
      const file = input.getAttribute('value');
      if (file) input.setAttribute('value', await this.texture(file, [file], `${url} : ${input.getAttribute('name') ?? 'filename'}`));
    }
    return new XMLSerializer().serializeToString(doc);
  }

  async materials(
    materials: Array<[string, StoredMaterialVariant]>,
    source: (path: string, file: string) => TextureExportSource | undefined,
  ): Promise<Array<[string, StoredMaterialVariant]>> {
    const result: Array<[string, StoredMaterialVariant]> = [];
    for (const [path, material] of materials) {
      const nodes = [];
      for (const node of material.graph.nodes) {
        const inputs = [];
        for (const input of node.inputs) {
          if (input.type === 'filename') {
            const embed = async (value: string): Promise<string> => this.texture(value, source(path, value)?.urls ?? [],
              `${path} : ${node.id}.${input.name}`);
            const current = input.source.kind === 'value' && input.source.value
              ? { ...input.source, value: await embed(input.source.value) } : input.source;
            const original = input.editorOriginalSource?.kind === 'value' && input.editorOriginalSource.value
              ? { ...input.editorOriginalSource, value: await embed(input.editorOriginalSource.value) } : input.editorOriginalSource;
            if (input.source.kind === 'default' && node.nodeDef?.inputs?.some(def => def.name === input.name && def.value)) {
              throw new Error(`Texture par défaut non prise en charge : ${path} : ${node.id}.${input.name}.`);
            }
            inputs.push({ ...input, source: current, ...(original ? { editorOriginalSource: original } : {}) });
          } else {
            inputs.push(input);
          }
        }
        nodes.push({ ...node, inputs });
      }
      result.push([path, { ...material, graph: { ...material.graph, nodes } }]);
    }
    return result;
  }
}
