// MaterialX standard-library loading. The Core build exposes no
// `loadStandardLibraries`, so the application resolves and reads the required
// local `.mtlx` files and imports them into content documents (plan section 7.1,
// REQ-004). Per-backend shader implementation files (`*_gen*_impl.mtlx`) are
// intentionally excluded: NodeDef/nodegraph definitions and target declarations
// are enough for Core resolution/traversal, and WGSL lowering is TypeScript-owned.

import { throwIfAborted, defaultDiagnosticSink, type DiagnosticSink } from '../core/diagnostics.ts';
import type { MaterialXCore, MxDocument, MxElement } from './wasm.ts';
import defaultLibraryFiles from './default-library-files.json';
import { ENGINE_SHADER_LIBRARY_XML } from './engine-shaders.ts';

export interface LibrarySource {
  /** Logical name for diagnostics/provenance. */
  name: string;
  /** Fetchable URL of the library `.mtlx` document. */
  url: string;
}

export type TextFetcher = (url: string, signal?: AbortSignal) => Promise<string>;

export interface LoadLibrariesOptions {
  sources: readonly LibrarySource[];
  fetchText: TextFetcher;
  /** Search path passed to the XML reader for include resolution. */
  searchPath?: string;
  signal?: AbortSignal;
  onDiagnostic?: DiagnosticSink;
}

/**
 * Default MaterialX library documents loaded for Core resolution, relative to
 * the libraries root. Definitions (`*_defs`), nodegraph implementations
 * (`*_ng`), target declarations, and the bxdf surface shaders. Order matters:
 * targets and stdlib precede the libraries that build on them.
 */
export const MATERIALX_DEFAULT_LIBRARY_FILES: readonly string[] = defaultLibraryFiles;

// Exporter image extensions are declared separately, without altering stdlib.
const IMAGE_EXTENSION_DEFS = `<materialx version="1.39">
${['float', 'color3', 'color4', 'vector2', 'vector3', 'vector4'].map(type => `
  <nodedef name="ND_engine_image_${type}" node="image" inherit="ND_image_${type}">
    <input name="uvtiling" type="vector2" value="1, 1" />
    <input name="uvoffset" type="vector2" value="0, 0" />
    <input name="uv_scale" type="vector2" value="1, 1" />
    <input name="uv_offset" type="vector2" value="0, 0" />
  </nodedef>`).join('')}
</materialx>`;

const CONDUCTOR_EXTENSION_DEFS = `<materialx version="1.39">
  <nodedef name="ND_engine_lama_conductor" node="LamaConductor" inherit="ND_lama_conductor">
    <input name="tailMix" type="float" value="0" />
    <input name="tailLength" type="float" value="0.5" />
    <input name="exteriorIOR" type="float" value="1" />
    <input name="energyCompensation" type="float" value="0" />
    <input name="surfaceMollification" type="float" value="0" />
    <input name="motionMollification" type="float" value="0" />
    <input name="lobeName" type="string" value="" />
    <input name="matte" type="string" value="" />
  </nodedef>
</materialx>`;

const DIELECTRIC_EXTENSION_DEFS = `<materialx version="1.39">
  <nodedef name="ND_engine_lama_dielectric" node="LamaDielectric" inherit="ND_lama_dielectric">
    <input name="tailMix" type="float" value="0" />
    <input name="tailLength" type="float" value="0.5" />
    <input name="exteriorIOR" type="float" value="1" />
    <input name="dispersionMode" type="integer" value="0" />
    <input name="dispersionSpread" type="float" value="0" />
    <input name="dispersionAbbe" type="float" value="50" />
    <input name="dispersionSaturation" type="float" value="1" />
    <input name="energyCompensation" type="float" value="0" />
    <input name="shadowDensity" type="float" value="1" />
    <input name="shadowColoring" type="float" value="1" />
    <input name="shadowFresnelFront" type="float" value="1" />
    <input name="shadowFresnelBack" type="float" value="1" />
    <input name="surfaceMollification" type="float" value="0" />
    <input name="motionMollification" type="float" value="0" />
    <input name="lobeName" type="string" value="" />
    <input name="interiorId" type="integer" value="0" />
    <input name="matte" type="string" value="" />
  </nodedef>
</materialx>`;

const GENERALIZED_SCHLICK_EXTENSION_DEFS = `<materialx version="1.39">
  <nodedef name="ND_engine_lama_generalized_schlick" node="LamaGeneralizedSchlick" inherit="ND_lama_generalized_schlick">
    <input name="tailMix" type="float" value="0" />
    <input name="tailLength" type="float" value="0.5" />
    <input name="exteriorIOR" type="float" value="1" />
    <input name="energyCompensation" type="float" value="0" />
    <input name="shadowDensity" type="float" value="1" />
    <input name="shadowColoring" type="float" value="1" />
    <input name="shadowFresnelFront" type="float" value="1" />
    <input name="shadowFresnelBack" type="float" value="1" />
    <input name="surfaceMollification" type="float" value="0" />
    <input name="motionMollification" type="float" value="0" />
    <input name="lobeName" type="string" value="" />
    <input name="interiorId" type="integer" value="0" />
    <input name="matte" type="string" value="" />
  </nodedef>
</materialx>`;

const IRIDESCENCE_EXTENSION_DEFS = `<materialx version="1.39">
  <nodedef name="ND_engine_lama_iridescence" node="LamaIridescence" inherit="ND_lama_iridescence">
    <input name="targetHue" type="color3" value="1, 1, 1" uiname="Target Hue" uifolder="Hue Mapping"
           doc="Maps physical thin-film hues to the selected hue, preserving angle-dependent saturation and intensity. Neutral colors retain physical hues." />
    <input name="incidentAngleScale" type="float" value="1" uiname="Incident Angle Scale" uifolder="Angle Mapping" uimin="0" uimax="4"
           doc="Scales the physical incident angle before evaluating thin-film reflectivity. Default 1 leaves the angle unchanged." />
    <input name="incidentAngleOffset" type="float" value="0" uiname="Incident Angle Offset" uifolder="Angle Mapping" uimin="-90" uimax="90"
           doc="Adds an offset in degrees after scaling the incident angle, then clamps to 0-90 degrees. Affects the whole film reflectivity, not just hue." />
  </nodedef>
</materialx>`;

/** Build library sources from a root URL and a list of relative file paths. */
export function defaultLibrarySources(
  rootUrl: string,
  files: readonly string[] = MATERIALX_DEFAULT_LIBRARY_FILES,
): LibrarySource[] {
  const base = rootUrl.replace(/\/+$/, '');
  return files.map((file) => ({ name: file, url: `${base}/${file}` }));
}

function childrenOf(doc: MxDocument): MxElement[] {
  const children = doc.getChildren?.();
  if (!children) return [];
  if (Array.isArray(children)) return children;
  return Array.from({ length: children.size() }, (_, index) => children.get(index));
}

/** Loads MaterialX library documents and imports them into content documents. */
export class MaterialXLibraries {
  private libraryDoc: MxDocument | undefined;

  constructor(private readonly core: MaterialXCore) {}

  /** Read all sources into a single library document (memoized). */
  async load(options: LoadLibrariesOptions): Promise<MxDocument> {
    if (this.libraryDoc) return this.libraryDoc;

    const diag = options.onDiagnostic ?? defaultDiagnosticSink;
    const doc = this.core.createDocument();
    try {
      throwIfAborted(options.signal);
      const texts = await Promise.all(options.sources.map((source) => options.fetchText(source.url, options.signal)));
      for (const xml of texts) {
        throwIfAborted(options.signal);
        const previous = childrenOf(doc);
        const names = new Set(previous.map(child => child.getName()));
        for (const child of previous) child.delete();
        await this.core.readXmlString(doc, xml, {
          ...(options.searchPath !== undefined ? { searchPath: options.searchPath } : {}),
          readXIncludes: true,
        });
        const colorSpace = doc.getColorSpace?.();
        if (colorSpace) {
          if (!doc.getChildren || !doc.removeAttribute) throw new Error('MaterialX Core cannot preserve library colorspaces.');
          const children = childrenOf(doc);
          try {
            for (const child of children) {
              if (!names.has(child.getName()) && !child.getColorSpace?.()) {
                if (!child.setColorSpace) throw new Error('MaterialX Core cannot set a library colorspace.');
                child.setColorSpace(colorSpace);
              }
            }
          } finally {
            for (const child of children) child.delete();
          }
          doc.removeAttribute('colorspace');
        }
      }
      if (options.sources.some(source => source.name === 'stdlib/stdlib_defs.mtlx')) {
        await this.core.readXmlString(doc, IMAGE_EXTENSION_DEFS, { readXIncludes: false });
        await this.core.readXmlString(doc, ENGINE_SHADER_LIBRARY_XML, { readXIncludes: false });
      }
      if (options.sources.some(source => source.name === 'bxdf/lama/lama_conductor.mtlx')) {
        await this.core.readXmlString(doc, CONDUCTOR_EXTENSION_DEFS, { readXIncludes: false });
      }
      if (options.sources.some(source => source.name === 'bxdf/lama/lama_dielectric.mtlx')) {
        await this.core.readXmlString(doc, DIELECTRIC_EXTENSION_DEFS, { readXIncludes: false });
      }
      if (options.sources.some(source => source.name === 'bxdf/lama/lama_generalized_schlick.mtlx')) {
        await this.core.readXmlString(doc, GENERALIZED_SCHLICK_EXTENSION_DEFS, { readXIncludes: false });
      }
      if (options.sources.some(source => source.name === 'bxdf/lama/lama_iridescence.mtlx')) {
        await this.core.readXmlString(doc, IRIDESCENCE_EXTENSION_DEFS, { readXIncludes: false });
      }

    } catch (error) {
      doc.delete();
      diag({
        level: 'error',
        message: `Failed to load MaterialX libraries: ${error instanceof Error ? error.message : String(error)}`,
        detail: error,
      });
      throw error;
    }

    if (!this.core.validate(doc)) {
      doc.delete();
      throw new Error('MaterialX library document failed validation.');
    }

    this.libraryDoc = doc;
    return doc;
  }

  /** Import the loaded libraries into a content document. */
  importInto(target: MxDocument): void {
    if (!this.libraryDoc) {
      throw new Error('MaterialXLibraries.importInto called before load().');
    }
    // importLibrary skips duplicate names. Rename authored shader nodes, not
    // definitions, and keep every downstream connection intact.
    for (const node of target.getNodes?.() ?? []) {
      const name = node.getName();
      if (this.libraryDoc.getChild?.(name)?.getCategory?.() !== 'nodedef') continue;
      let newName = `${name}_content`;
      for (let suffix = 1; target.getChild?.(newName) || this.libraryDoc.getChild?.(newName); suffix++) {
        newName = `${name}_content${suffix}`;
      }
      const ports = node.getDownstreamPorts();
      node.setName(newName);
      for (const port of ports) port.setNodeName(newName);
    }
    target.importLibrary(this.libraryDoc);
  }

  /** Release the underlying library document. */
  delete(): void {
    this.libraryDoc?.delete();
    this.libraryDoc = undefined;
  }
}

const sharedLibraries = new WeakMap<MaterialXCore, Map<string, Promise<MaterialXLibraries>>>();

/** Core-lifetime libraries; scene documents import them but do not own them. */
export function loadSharedMaterialXLibraries(core: MaterialXCore, options: LoadLibrariesOptions): Promise<MaterialXLibraries> {
  let entries = sharedLibraries.get(core);
  if (!entries) {
    entries = new Map();
    sharedLibraries.set(core, entries);
  }
  const key = JSON.stringify([options.sources, options.searchPath]);
  const existing = entries.get(key);
  if (existing) return existing;
  const libraries = new MaterialXLibraries(core);
  const loading = libraries.load(options).then(() => libraries, (error: unknown) => {
    entries.delete(key);
    throw error;
  });
  entries.set(key, loading);
  return loading;
}
