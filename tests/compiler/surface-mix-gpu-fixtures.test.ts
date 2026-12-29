import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MaterialXCore, type MaterialXModuleFactory } from '../../src/materialx/wasm.ts';
import { MaterialXLibraries, defaultLibrarySources } from '../../src/materialx/libraries.ts';
import { loadMaterialXDocuments } from '../../src/materialx/document-source.ts';
import { createGraphMaterialCompiler } from '../../src/render/graph-material-compiler.ts';
import { buildMaterialDispatch } from '../../src/render/pathtracing/material-variant.ts';
import { assembleIrForwardShader } from '../../src/render/raster/ir-forward.ts';
import type { Diagnostic } from '../../src/core/diagnostics.ts';

const coreRoot = process.env['MX_CORE_DIR']
  ?? 'D:\\WebGL2\\MaterialX\\MaterialX-rva\\javascript\\build\\installed\\JavaScript\\MaterialX';
const libraryRoot = process.env['MX_LIB_ROOT'] ?? join('vendor', 'materialx', 'libraries');
const coreFile = join(coreRoot, 'JsMaterialXCore.js');

describe.skipIf(!existsSync(coreFile) || !existsSync(libraryRoot))('GPU multioutput surface fixtures', () => {
  it('compiles both real mixedoutput documents for raster and path tracing', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const names = ['mixedoutput', 'mixedoutput2'];
    const texts = new Map(names.map(name => [name,
      readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'pbrlib', 'multioutput', `${name}.mtlx`), 'utf8')]));
    const documents = await loadMaterialXDocuments({ core, libraries, texts });
    try {
      for (const name of names) {
        const diagnostics: Diagnostic[] = [];
        const build = await createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) }).compile({
          assetPath: name, materialName: `${name}_material`, referencedPrimPath: '/material', boundPrims: [],
        });
        expect(diagnostics.filter(d => d.level === 'error')).toEqual([]);
        expect(build?.surface?.family).toBe('mix');
        expect(build?.layered?.mix).toBeDefined();
        const raster = assembleIrForwardShader(build!.layered!);
        const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph: build!.graph!, surface: build!.surface! }]);
        expect(raster.code).toContain('sin(');
        expect(raster.code).toContain('mx_forward_shade_surface(c, vary, fin, frontFacing)');
        expect(dispatch.variants[0]?.mix).toBeDefined();
        expect(dispatch.dispatcherWgsl).toContain('mx_eval_material_weighted');
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);
});
