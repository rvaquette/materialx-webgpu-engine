import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it, expect, vi } from 'vitest';
import { MaterialXCore, type MaterialXModuleFactory } from '../../src/materialx/wasm.ts';
import { MaterialXLibraries, defaultLibrarySources } from '../../src/materialx/libraries.ts';
import { loadMaterialXDocuments } from '../../src/materialx/document-source.ts';
import { exportSurfaceGraph, makeMaterialExport } from '../../src/materialx/graph-export.ts';
import { createGraphMaterialCompiler } from '../../src/render/graph-material-compiler.ts';
import { activeParameterPreset, changeMaterialParameters, compileEditableMaterial, editableSceneMaterials, parameterPresetChanges, parameterPresetNames, visibleMaterialParameters } from '../../src/render/material-parameters.ts';
import { surfaceGraphToLayered } from '../../src/compiler/surface-lower.ts';
import { evaluateSurfaceToLayered } from '../../src/compiler/surface-eval.ts';
import { buildSceneResources } from '../../src/render/scene-resources.ts';
import { importUsdStage } from '../../src/usd/importer.ts';
import type { Diagnostic } from '../../src/core/diagnostics.ts';
import { runScript, ScriptLibrary, SCRIPT_LIBRARY_FILES, toXml } from '../../src/materialx/script-api.ts';
import { ENGINE_SHADER_LIBRARY_XML } from '../../src/materialx/engine-shaders.ts';
import { evaluateVolumeIr } from '../../src/compiler/volume-ir.ts';
import { resolveGraph } from '../../src/materialx/graph.ts';
import { resolveSurface } from '../../src/materialx/surface-graph.ts';
import { materialGraphRoots } from '../../src/usd/materials.ts';

const coreRoot = process.env['MX_CORE_DIR']
  ?? 'D:\\WebGL2\\MaterialX\\MaterialX-rva\\javascript\\build\\installed\\JavaScript\\MaterialX';
const libraryRoot = process.env['MX_LIB_ROOT'] ?? join('vendor', 'materialx', 'libraries');
const playgroundRoot = process.env['MX_PLAYGROUND_ROOT']
  ?? 'D:\\WebGL2\\MaterialX\\OpenPBRShaderPlayground\\ShdrPlygrnd';
const coreFile = join(coreRoot, 'JsMaterialXCore.js');

describe.skipIf(!existsSync(coreFile) || !existsSync(libraryRoot))('installed MaterialX Core resolution', () => {
  it('resolves filename tokens in the official token graph materials', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'stdlib', 'texture', 'token_graph_material.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['tokens', xml]]) });
    try {
      for (const [materialName, file] of [
        ['Token_Silbing_Material', 'wood_color.jpg'],
        ['Token_Nodedef_Material', 'grid.png'],
        ['TopLevel_Token_Material', 'brass_color.png'],
        ['Parent_Token_Material', 'cloth.png'],
      ]) {
        const diagnostics: Diagnostic[] = [];
        const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
          assetPath: 'tokens', materialName: materialName!, referencedPrimPath: '/material', boundPrims: [],
        });
        expect(build?.surface, `${materialName}: ${JSON.stringify(diagnostics)}`).toBeDefined();
        expect(build!.layered?.textures.map(texture => texture.fileRef), materialName).toEqual([`resources/Images/${file}`]);
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('reports the unbound shader interface in the official material graph', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'stdlib', 'materials', 'surfacematerial_interface_input.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['interface', xml]]) });
    try {
      const diagnostics: Diagnostic[] = [];
      const result = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
        assetPath: 'interface', materialName: 'green_material_graph/mat', referencedPrimPath: '/mat', boundPrims: [],
      });
      expect(result).toBeUndefined();
      expect(diagnostics).toContainEqual(expect.objectContaining({
        code: 'materialx.unbound_shader_interface',
        message: expect.stringMatching(/input_shader.*aucun shader/),
        detail: { unitKey: 'interface::/mat' },
      }));
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('compiles the official material with nested custom definitions', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'stdlib', 'definition', 'definition_using_definitions.mtlx'), 'utf8');
    const overridden = xml.replace('<mybitmap_remap name="layered_rotation_texture" type="float">',
      '<mybitmap_remap name="layered_rotation_texture" type="float"><input name="realworld_offset" type="vector2" value="3, 7" />');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([
      ['definitions', xml], ['definitions_override', overridden],
    ]) });
    try {
      for (const assetPath of ['definitions', 'definitions_override']) {
        const diagnostics: Diagnostic[] = [];
        const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
          assetPath, materialName: 'material_layered', referencedPrimPath: '/material', boundPrims: [],
        });
        expect(build?.surface, JSON.stringify(diagnostics)).toBeDefined();
        expect(diagnostics.filter(diagnostic => diagnostic.level === 'error')).toEqual([]);
        expect(build!.layered?.textures).toEqual([]);
        const offset = [...build!.graph!.nodes.values()].find(node =>
          node.id.includes('layered_rotation_texture/') && node.id.endsWith('/total_offset'));
        expect(offset?.inputs.find(input => input.name === 'in1')?.source).toEqual({
          kind: 'value', type: 'vector2', value: assetPath.endsWith('_override') ? '3, 7' : '0, 0',
        });
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('renders the official OCIO color management material consistently across its ten spaces', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'stdlib', 'color_management', 'ocio_color_management.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['ocio', xml]]) });
    try {
      const diagnostics: Diagnostic[] = [];
      const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
        assetPath: 'ocio', materialName: 'Standard_Surface1', referencedPrimPath: '/material', boundPrims: [],
      });
      expect(build?.surface, JSON.stringify(diagnostics)).toBeDefined();
      expect(diagnostics.filter(diagnostic => diagnostic.level === 'error')).toEqual([]);
      const reference = [
        [0.4510, 0.3216, 0.2667], [0.7608, 0.5882, 0.5098], [0.3843, 0.4784, 0.6157],
        [0.3412, 0.4235, 0.2627], [0.5216, 0.5020, 0.6941], [0.4039, 0.7412, 0.6667],
        [0.8392, 0.4941, 0.1725], [0.3137, 0.3569, 0.6510], [0.7569, 0.3529, 0.3882],
        [0.3686, 0.2353, 0.4235],
      ];
      for (let row = 0; row < 10; row++) {
        for (let column = 0; column < 10; column++) {
          const texcoord = [0.4 + (column + 0.5) * 0.02, 0.3 + (row + 0.5) * 0.04];
          const color = evaluateSurfaceToLayered(build!.graph!, build!.surface!, { texcoord })
            .lobes.find(lobe => lobe.kind === 'burley_diffuse')?.color;
          expect(color, `row ${row}, column ${column}`).toBeDefined();
          for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(color![channel]! - reference[column]![channel]!), `row ${row}, column ${column}, channel ${channel}`)
              .toBeLessThan(0.001);
          }
        }
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('renders every color band in the official color interoperability material', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'stdlib', 'color_management', 'all_colorspace_names.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['colors', xml]]) });
    try {
      const diagnostics: Diagnostic[] = [];
      const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
        assetPath: 'colors', materialName: 'color_interop_naming', referencedPrimPath: '/material', boundPrims: [],
      });
      expect(build?.surface, JSON.stringify(diagnostics)).toBeDefined();
      expect(diagnostics.filter(diagnostic => diagnostic.level === 'error')).toEqual([]);
      for (let band = 1; band <= 32; band++) {
        const v = 0.3 + (band - 0.5) * 0.4 / 32;
        const emission = evaluateSurfaceToLayered(build!.graph!, build!.surface!, { texcoord: [0.5, v] }).emission;
        expect(emission, `band ${band}`).toBeDefined();
        for (const [channel, expected] of [0.5776, 0.1274, 0.0319].entries()) {
          expect(emission![channel], `band ${band}, channel ${channel}`).toBeCloseTo(expected, 3);
        }
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('compiles the official TiledBrass UsdUVTexture material', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'pbrlib', 'surfaceshader', 'usd_uv_texture.mtlx'), 'utf8');
    const overridden = xml.replace('<UsdUVTexture name="texture_roughness" type="multioutput">',
      '<UsdUVTexture name="texture_roughness" type="multioutput"><input name="st" type="vector2" value="0.4, 0.6" />');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([
      ['usd_uv_texture', xml], ['usd_uv_texture_override', overridden],
    ]) });
    try {
      for (const assetPath of ['usd_uv_texture', 'usd_uv_texture_override']) {
        const diagnostics: Diagnostic[] = [];
        const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
          assetPath, materialName: 'TiledBrass', referencedPrimPath: '/material', boundPrims: [],
        });
        expect(build?.surface, JSON.stringify(diagnostics)).toBeDefined();
        expect(diagnostics.filter(diagnostic => diagnostic.level === 'error')).toEqual([]);
        expect(build!.layered?.textures).toHaveLength(2);
        const sampled = new Map<string, number[]>();
        const textures = Object.fromEntries(build!.layered!.textures.map(texture => [texture.name, (u: number, v: number) => {
          sampled.set(texture.name, [u, v]);
          return [0.2, 0.3, 0.4, 1];
        }]));
        evaluateSurfaceToLayered(build!.graph!, build!.surface!, { primvars: { st: [0.15, 0.85] }, textures });
        expect(sampled.size).toBe(2);
        for (const [name, uv] of sampled) {
          const expected = assetPath.endsWith('_override') && name.includes('texture_roughness') ? [0.4, 0.4] : [0.15, 0.15];
          expect(uv[0]).toBeCloseTo(expected[0]!);
          expect(uv[1]).toBeCloseTo(expected[1]!);
        }
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('compiles the official gamma22 color space material', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'pbrlib', 'surfaceshader', 'mapped_surfaceshader.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['mapped', xml]]) });
    try {
      const diagnostics: Diagnostic[] = [];
      const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
        assetPath: 'mapped', materialName: 'ColorSpaceShaderMaterial', referencedPrimPath: '/material', boundPrims: [],
      });
      expect(build?.surface, JSON.stringify(diagnostics)).toBeDefined();
      expect(diagnostics.filter(diagnostic => diagnostic.level === 'error')).toEqual([]);
      const closure = evaluateSurfaceToLayered(build!.graph!, build!.surface!);
      const color = closure.lobes.find(lobe => lobe.kind === 'burley_diffuse')?.color;
      expect(color?.[0]).toBeCloseTo(0.5 ** 2.2);
      expect(color?.slice(1)).toEqual([0, 0]);
      expect(build!.layered?.code).toContain('pow(max(');
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('resolves document-level multioutput connections in official materials', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'pbrlib', 'multioutput', 'multioutput.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['multioutput', xml]]) });
    try {
      for (const materialName of ['multioutput_test5', 'multioutput_test6']) {
        const diagnostics: Diagnostic[] = [];
        const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
          assetPath: 'multioutput', materialName, referencedPrimPath: '/material', boundPrims: [],
        });
        expect(build?.surface, JSON.stringify(diagnostics)).toBeDefined();
        expect(diagnostics.filter(diagnostic => diagnostic.level === 'error'
          || /unresolved|unsupported node|contribution would be lost/i.test(diagnostic.message))).toEqual([]);
        const closure = evaluateSurfaceToLayered(build!.graph!, build!.surface!);
        expect(closure.lobes.find(lobe => lobe.kind === 'burley_diffuse')?.color).toEqual([1, 0.25, 0.25]);
        expect(closure.lobes.find(lobe => lobe.kind === 'dielectric_reflection')?.roughness).toBeCloseTo(0.42);
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('resolves both named outputs of the multioutput TestSuite nodegraphs', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const texts = new Map(['mixedoutput', 'mixedoutput2'].map(name => [
      name, readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'pbrlib', 'multioutput', `${name}.mtlx`), 'utf8'),
    ]));
    const documents = await loadMaterialXDocuments({ core, libraries, texts });
    try {
      for (const name of texts.keys()) {
        const doc = documents.documentFor({ assetPath: name, materialName: `${name}_material`, referencedPrimPath: '/material', boundPrims: [] });
        expect(doc).toBeDefined();
        const graph = resolveGraph({
          roots: materialGraphRoots(doc!, `${name}_material`),
          expandValue: node => node.type === 'multioutput',
          onDiagnostic: () => {},
        });
        const inputs = graph.nodes.get('result')!.inputs;
        const foreground = inputs.find(input => input.name === 'fg')!.source;
        const weight = inputs.find(input => input.name === 'mix')!.source;
        expect(foreground.kind).toBe('connection');
        expect(weight.kind).toBe('connection');
        if (foreground.kind !== 'connection' || weight.kind !== 'connection') throw new Error('Missing output connections');
        expect(graph.nodes.get(foreground.nodeId)?.category).toBe('standard_surface');
        expect(graph.nodes.get(weight.nodeId)?.category).toBe('sin');
        const surface = resolveSurface(graph);
        expect(surface?.mix?.foreground.family).toBe('standard_surface');
        expect(surface?.mix?.background.family).toBe('standard_surface');
        expect(surface?.inputs.get('mix')?.source).toEqual({ kind: 'connection', nodeId: weight.nodeId });
        const closure = evaluateSurfaceToLayered(graph, surface!);
        expect(closure.mix?.weight).toBeCloseTo(Math.sin(0.5));
        expect(closure.mix?.foreground.lobes.find(lobe => lobe.kind === 'burley_diffuse')?.color).toEqual([1, 0, 0]);
        expect(closure.mix?.background.lobes.find(lobe => lobe.kind === 'burley_diffuse')?.color).toEqual([0, 0, 1]);
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('keeps library document colorspaces scoped to their own children', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    const texts = new Map([
      ['colored', '<materialx version="1.39" colorspace="lin_ap1_scene"><nodegraph name="colored"/><nodegraph name="explicit" colorspace="srgb_texture"/></materialx>'],
      ['plain', '<materialx version="1.39"><nodegraph name="plain"/></materialx>'],
    ]);
    try {
      const doc = await libraries.load({
        sources: [...texts.keys()].map(name => ({ name, url: name })),
        fetchText: async url => texts.get(url)!,
      });
      expect(doc.getColorSpace?.()).toBe('');
      expect(doc.getChild?.('colored')?.getColorSpace?.()).toBe('lin_ap1_scene');
      expect(doc.getChild?.('explicit')?.getColorSpace?.()).toBe('srgb_texture');
      expect(doc.getChild?.('plain')?.getColorSpace?.()).toBe('');
    } finally {
      libraries.delete();
    }
  }, 30000);

  it('compiles both official Gooch TestSuite materials using the bundled libraries', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'nprlib', 'gooch_shade.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['gooch', xml]]) });
    try {
      for (const materialName of ['default_gooch_material', 'redblue_gooch_material']) {
        const diagnostics: Diagnostic[] = [];
        const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
          assetPath: 'gooch', materialName, referencedPrimPath: '/material', boundPrims: [],
        });
        expect(build?.surface, JSON.stringify(diagnostics)).toBeDefined();
        expect(diagnostics.filter(diagnostic => diagnostic.level === 'error')).toEqual([]);
        expect(diagnostics.filter(diagnostic => /unsupported node|contribution would be lost/i.test(diagnostic.message))).toEqual([]);
        expect([...build!.graph!.nodes.values()].some(node => node.category === 'gooch_shade')).toBe(false);
        expect([...build!.graph!.nodes.values()].some(node => node.category === 'viewdirection')).toBe(true);
        expect(build!.layered?.code).toContain('c.emission =');
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('resolves and expands the namespaced Toon TestSuite nodegraph', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const xml = readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'nprlib', 'toon_shade.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['toon', xml]]) });
    try {
      const diagnostics: Diagnostic[] = [];
      const build = await createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) }).compile({
        assetPath: 'toon', materialName: 'surfacematerial', referencedPrimPath: '/material', boundPrims: [],
      });
      expect(build?.surface, JSON.stringify(diagnostics)).toBeDefined();
      expect(diagnostics.filter(diagnostic => diagnostic.level === 'error'
        || /unresolved|unsupported node|contribution would be lost/i.test(diagnostic.message))).toEqual([]);
      expect([...build!.graph!.nodes.values()].some(node => node.category === 'npr_test:toon_shade')).toBe(false);
      expect([...build!.graph!.nodes.values()].some(node => node.category === 'viewdirection')).toBe(true);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('validates the P28 standard and expanded preset documents with the official libraries', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    try {
      for (const name of ['p28-standard.mtlx', 'p28-water.mtlx']) {
        const doc = core.createDocument();
        try {
          await core.readXmlString(doc, readFileSync(join('docs', 'images', 'p28', name), 'utf8'));
          libraries.importInto(doc);
          expect(core.validate(doc), name).toBe(true);
        } finally {
          doc.delete();
        }
      }
    } finally {
      libraries.delete();
    }
  }, 30000);

  it('resolves inherited and locally overridden MaterialX color spaces', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    try {
      const documents = await loadMaterialXDocuments({
        core, libraries, texts: new Map([['source', `<materialx version="1.39.6" colorspace="g22_rec709">
          <standard_surface name="surface" type="surfaceshader">
            <input name="base_color" type="color3" value="0.5, 0.25, 1" />
            <input name="specular_color" type="color3" value="1, 0.5, 0.25" colorspace="lin_rec2020_scene" />
          </standard_surface>
          <surfacematerial name="mat" type="material"><input name="surfaceshader" type="surfaceshader" nodename="surface" /></surfacematerial>
        </materialx>`]]),
      });
      try {
        const build = await createGraphMaterialCompiler({ documents }).compile({
          assetPath: 'source', materialName: 'mat', referencedPrimPath: '/mat', boundPrims: [],
        });
        const surface = build?.graph?.nodes.get('surface');
        expect(surface?.inputs.find(input => input.name === 'base_color')?.colorSpace).toBe('g22_rec709');
        expect(surface?.inputs.find(input => input.name === 'specular_color')?.colorSpace).toBe('lin_rec2020_scene');
      } finally {
        documents.delete();
      }
    } finally {
      libraries.delete();
    }
  }, 30000);

  it('compiles P17 surface detail and preserves spatial and temporal volume variation with the installed library', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const scriptLibrary = ScriptLibrary.fromXml([
      ...SCRIPT_LIBRARY_FILES.map(file => readFileSync(join(libraryRoot, file), 'utf8')),
      ENGINE_SHADER_LIBRARY_XML,
    ]);
    try {
      for (const preset of ['Fire', 'Smoke', 'Clouds', 'Water', 'Lava', 'Ice', 'Mud', 'WetSand']) {
        const script = await runScript(`medium = new ${preset}();`, scriptLibrary);
        const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['preset', toXml(script, scriptLibrary)]]) });
        try {
          const build = await createGraphMaterialCompiler({ documents }).compile({
            assetPath: 'preset', materialName: 'material', referencedPrimPath: '/material', boundPrims: [],
          });
          if (!['Fire', 'Smoke', 'Clouds'].includes(preset)) {
            expect(build?.surface, preset).toBeDefined();
            continue;
          }
          expect(build?.volume, preset).toBeDefined();
          const positions = Array.from({ length: 512 }, (_, index): [number, number, number] => {
            const extent = preset === 'Clouds' ? 3 : 0.7;
            return [
              ((index % 8) / 7 * 2 - 1) * extent,
              (preset === 'Clouds' ? 3 : 0.1) + Math.floor(index / 64) / 7 * 3,
              ((Math.floor(index / 8) % 8) / 7 * 2 - 1) * extent,
            ];
          });
          const values = positions.map(position => evaluateVolumeIr(build!.ir, { position }).scattering[0]);
          expect(Math.max(...values) - Math.min(...values), preset).toBeGreaterThan(0.01);
          const scene = await importUsdStage('test.usda', { reader: { read: async () => `#usda 1.0
def Material "Mat" (prepend references = @preset.mtlx@</material>) {}
def Mesh "medium" { rel material:binding = </Mat> }` } });
          const resources = editableSceneMaterials(await buildSceneResources(scene, {
            meshSource: { meshFor: () => ({
              points: [0, 0, 0, 1, 0, 0, 0, 1, 0], faceVertexCounts: [3], faceVertexIndices: [0, 1, 2],
            }) },
            materialCompiler: { compile: () => build },
          }));
          const material = [...resources.materials.values()][0]!;
          const clocks = material.parameters!.filter(parameter => parameter.clock);
          expect(clocks.length, preset).toBeGreaterThan(0);
          const animated = changeMaterialParameters(material, new Map(clocks.map(clock => [clock.id, [24]])));
          const changedValues = positions.map(position => evaluateVolumeIr(animated.volumeIr!, { position }).scattering[0]);
          const difference = changedValues.reduce((sum, value, index) => sum + Math.abs(value - values[index]!), 0) / values.length;
          expect(difference, `${preset} must change its field, not just its bounds`).toBeGreaterThan(0.005);
        } finally {
          documents.delete();
        }
      }
    } finally {
      libraries.delete();
    }
  }, 30000);

  it('packages texture bytes once and round-trips relative image paths and shared UV transforms', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const textureUrl = 'https://example.test/assets/checker.png';
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['source', `<materialx version="1.39">
      <texcoord name="uv" type="vector2"><input name="index" type="integer" value="0" /></texcoord>
      <place2d name="placement" type="vector2">
        <input name="texcoord" type="vector2" nodename="uv" />
        <input name="pivot" type="vector2" value="0.5, 0.5" />
        <input name="scale" type="vector2" value="2, 3" />
        <input name="offset" type="vector2" value="0.1, 0.2" />
        <input name="operationorder" type="integer" value="1" />
      </place2d>
      <rotate2d name="rotation" type="vector2">
        <input name="in" type="vector2" nodename="placement" />
        <input name="amount" type="float" value="45" unit="degree" unittype="angle" />
      </rotate2d>
      <image name="albedo" type="color3">
        <input name="file" type="filename" value="${textureUrl}" colorspace="srgb_texture" />
        <input name="texcoord" type="vector2" nodename="rotation" />
      </image>
      <image name="roughness" type="float">
        <input name="file" type="filename" value="${textureUrl}" />
        <input name="texcoord" type="vector2" nodename="rotation" />
      </image>
      <standard_surface name="surface" type="surfaceshader">
        <input name="base_color" type="color3" nodename="albedo" />
        <input name="specular_roughness" type="float" nodename="roughness" />
      </standard_surface>
      <surfacematerial name="mat" type="material"><input name="surfaceshader" type="surfaceshader" nodename="surface" /></surfacematerial>
    </materialx>`]]) });
    try {
      const separate3 = documents.nodeDefinitions?.().find(definition => definition.name === 'ND_separate3_vector3');
      expect(separate3?.outputs).toEqual(expect.arrayContaining([
        { name: 'outx', type: 'float' }, { name: 'outy', type: 'float' }, { name: 'outz', type: 'float' },
      ]));
      const unit = { assetPath: 'source', materialName: 'mat', referencedPrimPath: '/MaterialX/Materials/mat', boundPrims: [] };
      const graph = (await createGraphMaterialCompiler({ documents }).compile(unit))!.graph!;
      const bytes = new Uint8Array(readFileSync(join('scenes', 'pathtracer', 'renderman', 'textures', 'checker.png')));
      const requests: string[] = [];
      const { filename, blob } = await makeMaterialExport(graph, 'mat', async url => {
        requests.push(String(url));
        return new Response(bytes, { headers: { 'Content-Type': 'image/png' } });
      });
      expect(filename).toBe('mat.zip');
      expect(requests).toEqual([textureUrl]);
      const { unzipSync, strFromU8 } = await import('three/addons/libs/fflate.module.js');
      const archive = unzipSync(new Uint8Array(await blob.arrayBuffer()));
      expect(Object.keys(archive).sort()).toEqual(['mat.mtlx', 'textures/checker.png']);
      expect(archive['textures/checker.png']).toEqual(bytes);
      const xml = strFromU8(archive['mat.mtlx']!);
      expect(xml).not.toContain(textureUrl);
      const imported = await loadMaterialXDocuments({
        core, texts: new Map([['source', xml]]),
        libraries: { importInto(doc) { libraries.importInto(doc); expect(core.validate(doc)).toBe(true); } },
      });
      try {
        const restored = (await createGraphMaterialCompiler({ documents: imported }).compile(unit))!.graph!;
        expect(restored.nodes.get('albedo')?.inputs[0]).toMatchObject({
          colorSpace: 'srgb_texture', source: { kind: 'value', value: 'textures/checker.png' },
        });
        expect(restored.nodes.get('roughness')?.inputs[0]?.source)
          .toMatchObject({ kind: 'value', value: 'textures/checker.png' });
        for (const id of ['albedo', 'roughness']) {
          expect(restored.nodes.get(id)?.inputs.find(input => input.name === 'texcoord')?.source)
            .toEqual({ kind: 'connection', nodeId: 'rotation' });
        }
        expect(restored.nodes.get('rotation')?.inputs).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'in', source: { kind: 'connection', nodeId: 'placement' } }),
          expect.objectContaining({ name: 'amount', unit: 'degree', unitType: 'angle',
            source: { kind: 'value', type: 'float', value: '45' } }),
        ]));
        expect(restored.nodes.get('placement')?.inputs).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'texcoord', source: { kind: 'connection', nodeId: 'uv' } }),
          ...[['pivot', 'vector2', '0.5, 0.5'], ['scale', 'vector2', '2, 3'], ['offset', 'vector2', '0.1, 0.2'],
            ['operationorder', 'integer', '1']].map(([name, type, value]) =>
            expect.objectContaining({ name, source: { kind: 'value', type, value } })),
        ]));
      } finally {
        imported.delete();
      }
      await expect(makeMaterialExport(graph, 'mat', async () => new Response(null, { status: 404 })))
        .rejects.toThrow('Impossible d’inclure textures/checker.png : HTTP 404');
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('round-trips UDIM filename tokens and nodegraph texture interfaces through MaterialX Core', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['source', `<materialx version="1.39">
      <nodegraph name="NG">
        <token name="variant" type="string" value="wood" />
        <input name="texture_file" type="filename" value="https://assets.test/albedo.[variant].%3CUDIM%3E.png" />
        <input name="tiling" type="vector2" value="2, 3" />
        <tiledimage name="image" type="color3">
          <input name="file" type="filename" interfacename="texture_file" />
          <input name="uvtiling" type="vector2" interfacename="tiling" />
          <input name="uvoffset" type="vector2" value="0.1, 0.2" />
        </tiledimage>
        <image name="detail" type="color3"><input name="file" type="filename" interfacename="texture_file" /></image>
        <output name="color" type="color3" nodename="image" />
        <output name="detail_color" type="color3" nodename="detail" />
      </nodegraph>
      <standard_surface name="surface" type="surfaceshader">
        <input name="base_color" type="color3" nodegraph="NG" output="color" />
        <input name="emission_color" type="color3" nodegraph="NG" output="detail_color" />
      </standard_surface>
      <surfacematerial name="mat" type="material"><input name="surfaceshader" type="surfaceshader" nodename="surface" /></surfacematerial>
    </materialx>`]]) });
    try {
      const unit = { assetPath: 'source', materialName: 'mat', referencedPrimPath: '/MaterialX/Materials/mat', boundPrims: [] };
      const graph = (await createGraphMaterialCompiler({ documents }).compile(unit))!.graph!;
      const image = graph.nodes.get('NG/image')!;
      expect(image.inputs.find(input => input.name === 'file')).toMatchObject({
        interfaceName: 'texture_file', filenameTokens: { variant: 'wood' },
      });
      expect(image.inputs.find(input => input.name === 'file')?.filenameTokenScopes)
        .toEqual(graph.nodes.get('NG/detail')?.inputs[0]?.filenameTokenScopes);
      const fetches: string[] = [];
      const result = await makeMaterialExport(graph, 'mat', async url => {
        fetches.push(String(url));
        return new Response(`bytes:${String(url)}`);
      }, file => ({ urls: [file], tiles: [1001, 1011] }));
      const { unzipSync, strFromU8 } = await import('three/addons/libs/fflate.module.js');
      const files = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
      expect(fetches).toEqual(['https://assets.test/albedo.wood.1001.png', 'https://assets.test/albedo.wood.1011.png']);
      expect(Object.keys(files).sort()).toEqual([
        'mat.mtlx', 'textures/texture_1/albedo.wood.1001.png', 'textures/texture_1/albedo.wood.1011.png',
      ]);
      const imported = await loadMaterialXDocuments({
        core, texts: new Map([['source', strFromU8(files['mat.mtlx']!)]]),
        libraries: { importInto(doc) { libraries.importInto(doc); expect(core.validate(doc)).toBe(true); } },
      });
      try {
        const restored = (await createGraphMaterialCompiler({ documents: imported }).compile(unit))!.graph!;
        const roundTrip = [...restored.nodes.values()].find(node => node.category === 'tiledimage')!;
        expect(roundTrip.inputs.find(input => input.name === 'file')).toMatchObject({
          interfaceName: 'texture_file', filenameTokens: { variant: 'wood' },
          source: { kind: 'value', value: 'textures/texture_1/albedo.[variant].<UDIM>.png' },
        });
        expect(roundTrip.inputs.find(input => input.name === 'uvtiling')).toMatchObject({
          interfaceName: 'tiling', source: { kind: 'value', value: '2, 3' },
        });
        expect(roundTrip.inputs.find(input => input.name === 'uvoffset')?.source)
          .toEqual({ kind: 'value', type: 'vector2', value: '0.1, 0.2' });
        const detail = [...restored.nodes.values()].find(node => node.category === 'image')!;
        expect(detail.inputs.find(input => input.name === 'file')).toMatchObject({
          interfaceName: 'texture_file', source: { kind: 'value', value: 'textures/texture_1/albedo.[variant].<UDIM>.png' },
        });
      } finally {
        imported.delete();
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('preserves a nodegraph texture interface connected to an upstream value', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['source', `<materialx version="1.39">
      <constant name="uv_scale" type="vector2"><input name="value" type="vector2" value="2, 4" /></constant>
      <nodegraph name="NG">
        <input name="tiling" type="vector2" nodename="uv_scale" />
        <tiledimage name="image" type="color3">
          <input name="file" type="filename" value="https://assets.test/wood.png" />
          <input name="uvtiling" type="vector2" interfacename="tiling" />
        </tiledimage>
        <output name="color" type="color3" nodename="image" />
      </nodegraph>
      <standard_surface name="surface" type="surfaceshader">
        <input name="base_color" type="color3" nodegraph="NG" output="color" />
      </standard_surface>
      <surfacematerial name="mat" type="material"><input name="surfaceshader" type="surfaceshader" nodename="surface" /></surfacematerial>
    </materialx>`]]) });
    try {
      const unit = { assetPath: 'source', materialName: 'mat', referencedPrimPath: '/MaterialX/Materials/mat', boundPrims: [] };
      const graph = (await createGraphMaterialCompiler({ documents }).compile(unit))!.graph!;
      expect(graph.nodes.get('NG/image')?.inputs.find(input => input.name === 'uvtiling')).toMatchObject({
        interfaceName: 'tiling', source: { kind: 'connection', nodeId: 'uv_scale' },
      });
      const { xml } = exportSurfaceGraph(graph, 'mat');
      const imported = await loadMaterialXDocuments({
        core, texts: new Map([['source', xml]]),
        libraries: { importInto(doc) { libraries.importInto(doc); expect(core.validate(doc)).toBe(true); } },
      });
      try {
        const restored = (await createGraphMaterialCompiler({ documents: imported }).compile(unit))!.graph!;
        const image = [...restored.nodes.values()].find(node => node.category === 'tiledimage')!;
        const tiling = image.inputs.find(input => input.name === 'uvtiling')!;
        expect(tiling).toMatchObject({ interfaceName: 'tiling', source: { kind: 'connection', nodeId: 'MaterialGraph/uv_scale' } });
        expect(restored.nodes.get('MaterialGraph/uv_scale')?.inputs[0]?.source)
          .toEqual({ kind: 'value', type: 'vector2', value: '2, 4' });
      } finally {
        imported.delete();
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('keeps equally valued tokens from separate texture scopes independent', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['source', `<materialx version="1.39">
      <nodegraph name="NG">
        <image name="a" type="color3">
          <token name="variant" type="string" value="wood" />
          <input name="file" type="filename" value="https://assets.test/[variant].png" />
        </image>
        <image name="b" type="color3">
          <token name="variant" type="string" value="wood" />
          <input name="file" type="filename" value="https://assets.test/[variant].png" />
        </image>
        <output name="a_out" type="color3" nodename="a" />
        <output name="b_out" type="color3" nodename="b" />
      </nodegraph>
      <standard_surface name="surface" type="surfaceshader">
        <input name="base_color" type="color3" nodegraph="NG" output="a_out" />
        <input name="emission_color" type="color3" nodegraph="NG" output="b_out" />
      </standard_surface>
      <surfacematerial name="mat" type="material"><input name="surfaceshader" type="surfaceshader" nodename="surface" /></surfacematerial>
    </materialx>`]]) });
    try {
      const unit = { assetPath: 'source', materialName: 'mat', referencedPrimPath: '/MaterialX/Materials/mat', boundPrims: [] };
      const graph = (await createGraphMaterialCompiler({ documents }).compile(unit))!.graph!;
      const a = graph.nodes.get('NG/a')!.inputs[0]!;
      const b = graph.nodes.get('NG/b')!.inputs[0]!;
      expect(a.filenameTokenScopes?.['variant']).toContain('NG/a/variant');
      expect(b.filenameTokenScopes?.['variant']).toContain('NG/b/variant');
      const fetchTexture = vi.fn(async () => new Response('wood'));
      const { blob } = await makeMaterialExport(graph, 'mat', fetchTexture);
      const { unzipSync, strFromU8 } = await import('three/addons/libs/fflate.module.js');
      const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
      expect(Object.keys(files).sort()).toEqual(['mat.mtlx', 'textures/texture_1/wood.png', 'textures/texture_2/wood.png']);
      expect(fetchTexture).toHaveBeenCalledOnce();
      const xml = strFromU8(files['mat.mtlx']!);
      expect(xml).toContain('<token name="variant" type="string" value="wood" />');
      expect(xml).toContain('<token name="variant_2" type="string" value="wood" />');
      expect(xml).toContain('textures/texture_1/[variant].png');
      expect(xml).toContain('textures/texture_2/[variant_2].png');
      const imported = await loadMaterialXDocuments({
        core, texts: new Map([['source', xml]]),
        libraries: { importInto(doc) { libraries.importInto(doc); expect(core.validate(doc)).toBe(true); } },
      });
      imported.delete();
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('round-trips an animated filename connected to a constant through MaterialX Core', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['source', `<materialx version="1.39">
      <constant name="filename" type="filename"><input name="value" type="filename" value="https://assets.test/anim.%7B04frame%7D.png" /></constant>
      <constant name="offset" type="integer"><input name="value" type="integer" value="2" /></constant>
      <image name="image" type="color3">
        <input name="file" type="filename" nodename="filename" />
        <input name="framerange" type="string" value="1-2" />
        <input name="frameoffset" type="integer" nodename="offset" />
        <input name="frameendaction" type="string" value="periodic" />
      </image>
      <standard_surface name="surface" type="surfaceshader"><input name="base_color" type="color3" nodename="image" /></standard_surface>
      <surfacematerial name="mat" type="material"><input name="surfaceshader" type="surfaceshader" nodename="surface" /></surfacematerial>
    </materialx>`]]) });
    try {
      const unit = { assetPath: 'source', materialName: 'mat', referencedPrimPath: '/MaterialX/Materials/mat', boundPrims: [] };
      const graph = (await createGraphMaterialCompiler({ documents }).compile(unit))!.graph!;
      expect(graph.nodes.get('image')?.inputs.find(input => input.name === 'file')?.source)
        .toEqual({ kind: 'connection', nodeId: 'filename' });
      const result = await makeMaterialExport(graph, 'mat', async url => new Response(String(url)));
      const { unzipSync, strFromU8 } = await import('three/addons/libs/fflate.module.js');
      const files = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
      expect(Object.keys(files).sort()).toEqual(['mat.mtlx', 'textures/texture_1/anim.0001.png', 'textures/texture_1/anim.0002.png']);
      const imported = await loadMaterialXDocuments({
        core, texts: new Map([['source', strFromU8(files['mat.mtlx']!)]]),
        libraries: { importInto(doc) { libraries.importInto(doc); expect(core.validate(doc)).toBe(true); } },
      });
      try {
        const restored = (await createGraphMaterialCompiler({ documents: imported }).compile(unit))!.graph!;
        expect(restored.nodes.get('image')?.inputs.find(input => input.name === 'file')?.source)
          .toEqual({ kind: 'connection', nodeId: 'filename' });
        expect(restored.nodes.get('filename')?.inputs[0]?.source)
          .toEqual({ kind: 'value', type: 'filename', value: 'textures/texture_1/anim.{04frame}.png' });
        expect(restored.nodes.get('image')?.inputs.find(input => input.name === 'frameoffset')?.source)
          .toEqual({ kind: 'connection', nodeId: 'offset' });
        expect(restored.nodes.get('image')?.inputs.find(input => input.name === 'frameendaction')?.source)
          .toEqual({ kind: 'value', type: 'string', value: 'periodic' });
      } finally {
        imported.delete();
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('round-trips an edited surface with a shared Constant, procedural color and arithmetic in MaterialX Core', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['source', `<materialx version="1.39">
      <nodegraph name="NG"><constant name="rough" type="float">
        <input name="value" type="float" value="0.7" />
      </constant><multiply name="scale" type="float">
        <input name="in1" type="float" nodename="rough" />
        <input name="in2" type="float" nodename="rough" />
      </multiply><output name="roughness" type="float" nodename="scale" /></nodegraph>
      <subtract name="offset" type="float">
        <input name="in1" type="float" nodegraph="NG" output="roughness" />
        <input name="in2" type="float" value="0.5" />
      </subtract>
      <absval name="absolute" type="float"><input name="in" type="float" nodename="offset" /></absval>
      <min name="bounded" type="float">
        <input name="in1" type="float" nodename="absolute" />
        <input name="in2" type="float" value="0.2" />
      </min>
      <divide name="half" type="color3" nodedef="ND_divide_color3FA">
        <input name="in1" type="color3" value="0.25, 0.5, 0.75" />
        <input name="in2" type="float" value="2" />
      </divide>
      <max name="glow" type="color3">
        <input name="in1" type="color3" nodename="half" />
        <input name="in2" type="color3" value="0.25, 0.25, 0.25" />
      </max>
      <texcoord name="uv" type="vector2"><input name="index" type="integer" value="0" /></texcoord>
      <checkerboard name="checks" type="color3">
        <input name="texcoord" type="vector2" nodename="uv" />
        <input name="uvtiling" type="vector2" value="4, 8" />
      </checkerboard>
      <standard_surface name="surface" type="surfaceshader">
        <input name="base_color" type="color3" nodename="checks" />
        <input name="specular_color" type="color3" value="0.2, 0.3, 0.4" />
        <input name="specular_roughness" type="float" nodename="bounded" />
        <input name="emission" type="float" value="1" />
        <input name="emission_color" type="color3" nodename="glow" />
      </standard_surface>
      <surfacematerial name="mat" type="material"><input name="surfaceshader" type="surfaceshader" nodename="surface" /></surfacematerial>
    </materialx>`]]) });
    try {
      const unit = { assetPath: 'source', materialName: 'mat', referencedPrimPath: '/MaterialX/Materials/mat', boundPrims: [] };
      const build = await createGraphMaterialCompiler({ documents }).compile(unit);
      const graph = build!.graph!;
      expect(graph.nodes.get('surface')?.nodeDef?.inputs?.find(input => input.name === 'specular_roughness'))
        .toMatchObject({ uiMin: 0, uiMax: 1 });
      expect(graph.nodes.get('surface')?.nodeDef?.inputs?.find(input => input.name === 'base_color'))
        .toMatchObject({ uiMinComponents: [0, 0, 0], uiMaxComponents: [1, 1, 1] });
      const rough = graph.nodes.get('NG/rough')!;
      rough.inputs[0]!.source = { kind: 'value', type: 'float', value: '0.42' };
      const { filename, xml } = exportSurfaceGraph(graph, 'NG rough');
      expect(filename).toBe('NG_rough.mtlx');
      let valid = false;
      const imported = await loadMaterialXDocuments({
        core, texts: new Map([['source', xml]]),
        libraries: { importInto(doc) { libraries.importInto(doc); valid = core.validate(doc); } },
      });
      try {
        expect(valid).toBe(true);
        const roundTrip = await createGraphMaterialCompiler({ documents: imported }).compile({
          ...unit, materialName: 'NG_rough', referencedPrimPath: '/MaterialX/Materials/NG_rough',
        });
        expect(roundTrip?.surface?.inputs.get('specular_roughness')?.source)
          .toEqual({ kind: 'connection', nodeId: 'bounded' });
        for (const [node, input, upstream] of [
          ['bounded', 'in1', 'absolute'], ['absolute', 'in', 'offset'], ['offset', 'in1', 'NG_scale'], ['glow', 'in1', 'half'],
        ]) {
          expect(roundTrip?.graph?.nodes.get(node!)?.inputs.find(binding => binding.name === input)?.source)
            .toEqual({ kind: 'connection', nodeId: upstream });
        }
        expect(roundTrip?.graph?.nodes.get('half')?.nodeDef?.name).toBe('ND_divide_color3FA');
        expect(evaluateSurfaceToLayered(roundTrip!.graph!, roundTrip!.surface!, {}).emission)
          .toEqual([0.25, 0.25, 0.375]);
        expect(roundTrip?.graph?.nodes.get('NG_scale')?.inputs.map(input => input.source))
          .toEqual(Array(2).fill({ kind: 'connection', nodeId: 'NG_rough_2' }));
        expect(roundTrip?.graph?.nodes.get('NG_rough_2')?.inputs[0]?.source)
          .toEqual({ kind: 'value', type: 'float', value: '0.42' });
        expect(roundTrip?.surface?.inputs.get('base_color')?.source).toEqual({ kind: 'connection', nodeId: 'checks' });
        expect(roundTrip?.graph?.nodes.get('checks')?.inputs.find(input => input.name === 'texcoord')?.source)
          .toEqual({ kind: 'connection', nodeId: 'uv' });
        expect(roundTrip?.surface?.inputs.get('specular_color')?.source).toEqual({ kind: 'value', value: [0.2, 0.3, 0.4] });
      } finally {
        imported.delete();
      }
      expect(() => exportSurfaceGraph({ ...graph, nodes: new Map(graph.nodes).set(rough.id, { ...rough, category: 'image' }) }, 'mat'))
        .toThrow('Nœud non pris en charge');
      const scale = graph.nodes.get('NG/scale')!;
      const customDefinitionGraph = { ...graph, nodes: new Map(graph.nodes).set(scale.id, {
        ...scale, nodeDef: { ...scale.nodeDef!, name: 'ND_custom_multiply_float' },
      }) };
      expect(exportSurfaceGraph(customDefinitionGraph, 'mat').xml)
        .toContain('nodedef="ND_custom_multiply_float"');
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('evaluates the chrome cutout on the front without cutting the back', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const diagnostics: Diagnostic[] = [];
    const text = readFileSync(join('scenes', 'lama', 'surface', 'lama_surface_chrome_cutout.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['chrome', text]]),
      sink: d => diagnostics.push(d) });
    try {
      const build = await createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) }).compile({
        assetPath: 'chrome', materialName: 'chrome_cutout',
        referencedPrimPath: '/MaterialX/Materials/chrome_cutout', boundPrims: [],
      });
      expect(build?.graph).toBeDefined();
      expect(build?.surface).toBeDefined();
      expect(build?.surface?.backNodeId).toBe('interior');
      expect(build?.surface?.inputs.get('opacity')?.source).toEqual({ kind: 'connection', nodeId: 'front_cutout' });
      const opacity = (position: number[]) => evaluateSurfaceToLayered(build!.graph!, build!.surface!, { position }).opacity;
      expect(opacity([0.05, 0.0883, 0])).toBe(0);
      expect(opacity([0.05, 0.0883, 0.05])).toBe(1);
      expect(opacity([0.05, 0.0616, 0.047])).toBe(0);
      expect(opacity([0.05, 0.0616, -0.047])).toBe(0);
      expect(opacity([-0.05, 0.0506, 0])).toBe(1);
      expect(diagnostics.filter(d => d.level === 'error')).toEqual([]);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('compiles a LamaSurface with front, back and a connected presence pattern', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const diagnostics: Diagnostic[] = [];
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['lama', `<materialx version="1.39">
      <LamaDiffuse name="front" type="BSDF"><input name="color" type="color3" value="0.8, 0.1, 0.1" /></LamaDiffuse>
      <LamaSheen name="back" type="BSDF"><input name="color" type="color3" value="0.1, 0.2, 0.8" /></LamaSheen>
      <image name="mask" type="float"><input name="file" type="filename" value="mask.png" /></image>
      <LamaSurface name="mat" type="material">
        <input name="materialFront" type="BSDF" nodename="front" />
        <input name="materialBack" type="BSDF" nodename="back" />
        <input name="presence" type="float" nodename="mask" />
      </LamaSurface>
    </materialx>`]]), sink: d => diagnostics.push(d) });
    try {
      const build = await createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) }).compile({
        assetPath: 'lama', materialName: 'mat', referencedPrimPath: '/MaterialX/Materials/mat', boundPrims: [],
      });
      expect(build?.graph?.nodes.has('mask')).toBe(true);
      expect(build?.surface?.backNodeId).toBe('back');
      expect(build?.layered?.textures).toHaveLength(1);
      expect(build?.layered?.features?.opaque).toBe(false);
      expect(build?.layered?.code).toContain('vary.frontFacing');
      expect(diagnostics.filter(d => d.level === 'error')).toEqual([]);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('compiles every generated LamaSurface example with the installed libraries', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const diagnostics: Diagnostic[] = [];
    const directory = join('scenes', 'lama', 'surface');
    const coverage = JSON.parse(readFileSync(join(directory, 'coverage.json'), 'utf8')) as { parameter: string; status: string }[];
    const documents = await loadMaterialXDocuments({ core, libraries,
      texts: new Map([['surface', readFileSync(join(directory, 'materials.mtlx'), 'utf8')]]),
      sink: d => diagnostics.push(d) });
    try {
      const compiler = createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) });
      for (const example of coverage) {
        diagnostics.length = 0;
        const materialName = `surface_${example.parameter}`;
        const build = await compiler.compile({ assetPath: 'surface', materialName,
          referencedPrimPath: `/MaterialX/Materials/${materialName}`, boundPrims: [] });
        expect(build?.layered, materialName).toBeDefined();
        expect(diagnostics.filter(d => d.level === 'error'), materialName).toEqual([]);
        if (example.parameter === 'presence') {
          expect(build?.graph?.nodes.has('checker')).toBe(true);
          expect(build?.layered?.code).toContain('floor(');
          expect(build?.layered?.features?.opaque).toBe(false);
        }
        if (example.parameter === 'material_back') expect(build?.surface?.backNodeId).toBe('back');
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('compiles the two-sided procedural camouflage and its cutout network', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const diagnostics: Diagnostic[] = [];
    const text = readFileSync(join('scenes', 'lama', 'surface', 'lama_surface_camouflage.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({ core, libraries, texts: new Map([['camouflage', text]]),
      sink: d => diagnostics.push(d) });
    try {
      const build = await createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) }).compile({
        assetPath: 'camouflage', materialName: 'camouflage',
        referencedPrimPath: '/MaterialX/Materials/camouflage', boundPrims: [],
      });
      expect(build?.surface?.backNodeId).toBe('camouflage_diffuse');
      expect(build?.surface?.inputs.get('opacity')?.source).toEqual({ kind: 'connection', nodeId: 'holes' });
      expect(build?.graph?.nodes.has('hole_noise')).toBe(true);
      expect(build?.graph?.nodes.has('hole_projection')).toBe(true);
      expect(build?.graph?.nodes.has('cells')).toBe(true);
      expect(build?.layered?.features?.opaque).toBe(false);
      expect(build?.layered?.code).toContain('mx_worley(');
      expect(diagnostics.filter(d => d.level === 'error')).toEqual([]);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it.each(['conductor', 'dielectric', 'generalized_schlick'])('resolves all %s parameter scenes and explicitly diagnoses unsupported controls', async (family) => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const diagnostics: Diagnostic[] = [];
    const documents = await loadMaterialXDocuments({ core, libraries,
      texts: new Map([[family, readFileSync(`scenes/lama/${family}/materials.mtlx`, 'utf8')]]),
      sink: diagnostic => diagnostics.push(diagnostic),
    });
    try {
      const coverage = JSON.parse(readFileSync(`scenes/lama/${family}/coverage.json`, 'utf8')) as { parameter: string; status: string }[];
      const compiler = createGraphMaterialCompiler({ documents, sink: diagnostic => diagnostics.push(diagnostic) });
      for (const example of coverage) {
        diagnostics.length = 0;
        const name = `${family}_${example.parameter}`;
        const build = await compiler.compile({ assetPath: family, materialName: name,
          referencedPrimPath: `/MaterialX/Materials/${name}`, boundPrims: [] });
        expect(build?.layered, example.parameter).toBeDefined();
        expect(diagnostics.filter(diagnostic => diagnostic.level === 'error'), example.parameter).toEqual([]);
        if (family === 'dielectric' && example.parameter === 'transmission_tint') {
          const scene = await importUsdStage('test.usda', { reader: { read: async () => `#usda 1.0
def Material "Mat" (prepend references = @materials.mtlx@</MaterialX/Materials/dielectric_transmission_tint>) {}
def Mesh "Teapot" { rel material:binding = </Mat> }` } });
          const resources = editableSceneMaterials(await buildSceneResources(scene, {
            meshSource: { meshFor: () => ({ points: [0, 0, 0, 1, 0, 0, 0, 1, 0], faceVertexCounts: [3], faceVertexIndices: [0, 1, 2] }) },
            materialCompiler: { compile: () => build },
          }));
          const material = [...resources.materials.values()][0]!;
          const editable = visibleMaterialParameters(material);
          expect(editable.map(parameter => parameter.input).sort()).toEqual(['reflectionTint', 'transmissionTint']);
          expect(editable.every(parameter => parameter.type === 'color3' && parameter.update === 'uniform')).toBe(true);
          expect(material.surfaceModule!.uniforms.map(field => field.name).sort()).toEqual(editable.map(parameter => parameter.uniform).sort());
        }
        if (example.status === 'unsupported') {
          expect(diagnostics.some(diagnostic => diagnostic.message.includes('is not implemented')), example.parameter).toBe(true);
        } else {
          expect(diagnostics, example.parameter).toEqual([]);
        }
      }
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('resolves the corpus-local SimpleHair NodeDef to a native Chiang surface', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({
      sources: defaultLibrarySources(libraryRoot),
      fetchText: async path => readFileSync(path, 'utf8'),
    });
    const diagnostics: Diagnostic[] = [];
    const text = readFileSync(join('scenes', 'mtlx-library', 'Examples', 'SimpleHair', 'simple_hair_default.mtlx'), 'utf8');
    const documents = await loadMaterialXDocuments({
      core, libraries, texts: new Map([['hair', text]]), sink: d => diagnostics.push(d),
    });
    try {
      const build = await createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) }).compile({
        assetPath: 'hair', materialName: 'simple_hair_default',
        referencedPrimPath: '/MaterialX/Materials/simple_hair_default', boundPrims: [],
      });
      expect(build?.surface?.family).toBe('simple_hair');
      expect(build?.layered?.features?.lobeKinds).toEqual([9]);
      expect(diagnostics).toEqual([]);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('resolves colliding content names and exporter image signatures without hiding invalid inputs', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    const diagnostics: Diagnostic[] = [];
    await libraries.load({
      sources: defaultLibrarySources(libraryRoot),
      fetchText: async path => readFileSync(path, 'utf8'),
    });
    const xml = `<materialx version="1.39">
      <geompropvalue name="st" type="vector2"><input name="geomprop" type="string" value="st" /></geompropvalue>
      <image name="tex" type="color3">
        <input name="file" type="filename" value="color.png" />
        <input name="texcoord" type="vector2" nodename="st" />
        <input name="uvtiling" type="vector2" value="0.25, 1" />
      </image>
      <colorcorrect name="ND_colorcorrect_color3" type="color3">
        <input name="in" type="color3" nodename="tex" />
        <input name="gamma" type="float" value="1.5" />
      </colorcorrect>
      <standard_surface name="surface" type="surfaceshader">
        <input name="base_color" type="color3" nodename="ND_colorcorrect_color3" />
      </standard_surface>
      <surfacematerial name="material" type="material">
        <input name="surfaceshader" type="surfaceshader" nodename="surface" />
      </surfacematerial>
    </materialx>`;
    const documents = await loadMaterialXDocuments({
      core, libraries, texts: new Map([
        ['valid', xml],
        ['invalid', xml.replace('name="uvtiling"', 'name="unsupported_input"')],
      ]),
    });
    try {
      const compiler = createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) });
      const build = await compiler.compile({
        assetPath: 'valid', materialName: 'material', referencedPrimPath: '/MaterialX/Materials/material', boundPrims: [],
      });
      expect(diagnostics).toEqual([]);
      expect(build).toBeDefined();
      const nodes = [...build!.graph!.nodes.values()];
      expect(nodes.map(node => [node.category, node.nodeDef?.name])).toContainEqual(['image', 'ND_engine_image_color3']);
      expect(nodes.find(node => node.category === 'colorcorrect')?.nodeDef?.inputs)
        .toContainEqual(expect.objectContaining({ name: 'saturation', type: 'float', value: '1' }));
      await compiler.compile({
        assetPath: 'invalid', materialName: 'material', referencedPrimPath: '/MaterialX/Materials/material', boundPrims: [],
      });
      expect(diagnostics.some(d => d.message.includes("Unresolved NodeDef for node 'image'"))).toBe(true);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('reads namespaced engine extension attributes from MaterialX inputs', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({
      sources: defaultLibrarySources(libraryRoot),
      fetchText: async path => readFileSync(path, 'utf8'),
    });
    const diagnostics: Diagnostic[] = [];
    const assetPath = join('scenes', 'lama', 'layer', 'lama_layer_gold_modes.mtlx');
    const text = readFileSync(assetPath, 'utf8');
    const documents = await loadMaterialXDocuments({
      core, libraries, texts: new Map([[assetPath, text]]), sink: d => diagnostics.push(d),
    });
    try {
      const compiler = createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) });
      for (const [materialName, mode] of [
        ['gold_fresnel_blend', 'fresnel_blend'], ['gold_smooth_coating', 'smooth_coating'],
        ['gold_rough_coating', 'rough_coating'], ['gold_auto', 'auto'],
      ] as const) {
        const build = await compiler.compile({
          assetPath, materialName, referencedPrimPath: `/MaterialX/Materials/${materialName}`, boundPrims: [],
        });
        const nodes = [...(build?.graph?.nodes.values() ?? [])];
        const dielectric = nodes.find(node => node.category === 'LamaDielectric');
        expect(dielectric?.inputs.find(input => input.name === 'IOR')).toMatchObject({ editable: true, min: [1], max: [3] });
        const layer = nodes.find(node => node.category === 'LamaLayer');
        expect(layer?.lamaLayer).toEqual({ mode, topThickness: 0 });
        expect(layer?.inputs.find(input => input.name === 'topMix')).toMatchObject({ editable: true, min: [0], max: [1] });
      }
      expect(diagnostics).toEqual([]);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('exposes the LamaSSS RenderMan Color/Radius presets as one editor selection', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const diagnostics: Diagnostic[] = [];
    const assetPath = join('scenes', 'lama', 'sss', 'lama_sss_color_radius.mtlx');
    const documents = await loadMaterialXDocuments({
      core, libraries, texts: new Map([[assetPath, readFileSync(assetPath, 'utf8')]]), sink: d => diagnostics.push(d),
    });
    try {
      const build = await createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) }).compile({
        assetPath, materialName: 'sss_material', referencedPrimPath: '/MaterialX/Materials/sss_material', boundPrims: [],
      });
      expect(diagnostics).toEqual([]);
      const scene = await importUsdStage('test.usda', { reader: { read: async () => `#usda 1.0
def Material "Mat" (prepend references = @sss.mtlx@</MaterialX/Materials/sss_material>) {}
def Mesh "Teapot" { rel material:binding = </Mat> }` } });
      const resources = editableSceneMaterials(await buildSceneResources(scene, {
        meshSource: { meshFor: () => ({ points: [0, 0, 0, 1, 0, 0, 0, 1, 0], faceVertexCounts: [3], faceVertexIndices: [0, 1, 2] }) },
        materialCompiler: { compile: () => build },
      }));
      const material = [...resources.materials.values()][0]!;
      const editable = visibleMaterialParameters(material);
      expect(editable.map(parameter => [parameter.input, parameter.update])).toEqual([['color', 'uniform'], ['sssRadius', 'uniform']]);
      const names = parameterPresetNames(editable);
      expect(names).toEqual(['apple', 'chicken1', 'chicken2', 'cream', 'ketchup', 'marble', 'potato',
        'skim milk', 'skin1', 'skin2', 'whole milk']);
      expect(activeParameterPreset(editable, parameter => parameter.value)).toBe('apple');
      const changes = parameterPresetChanges(editable, 'skim milk');
      expect([...changes.values()]).toEqual([[0.815, 0.813, 0.682], [18.42, 10.44, 3.5]]);
      const updated = changeMaterialParameters(material, changes);
      expect(activeParameterPreset(visibleMaterialParameters(updated), parameter => parameter.value)).toBe('skim milk');
      expect(compileEditableMaterial(updated).sceneShader!.code).toBe(material.sceneShader!.code);
      const lobe = surfaceGraphToLayered(updated.resolvedSurface!, updated.surfaceGraph!).lobes[0]!;
      expect(lobe).toMatchObject({ kind: 'subsurface', subsurfaceTransport: 0, color: [0.815, 0.813, 0.682] });
      [18.42, 10.44, 3.5].forEach((millimeters, i) => expect(lobe.subsurfaceRadius![i]).toBeCloseTo(millimeters * 0.001, 8));
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('drives time and frame nodes from a hidden clock uniform without recompiling', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
    const diagnostics: Diagnostic[] = [];
    const files = [['frame', 'M_frame'], ['time', 'M_time']] as const;
    const documents = await loadMaterialXDocuments({
      core, libraries, sink: d => diagnostics.push(d),
      texts: new Map(files.map(([name]) => [`${name}.mtlx`, readFileSync(join('scenes', 'mtlx-library', 'nodes', name, `${name}.mtlx`), 'utf8')])),
    });
    try {
      const compiler = createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) });
      for (const [name, materialName] of files) {
        const build = await compiler.compile({ assetPath: `${name}.mtlx`, materialName, referencedPrimPath: `/M/${materialName}`, boundPrims: [] });
        const scene = await importUsdStage('test.usda', { reader: { read: async () => `#usda 1.0
def Material "Mat" (prepend references = @${name}.mtlx@</M/${materialName}>) {}
def Mesh "Plane" { rel material:binding = </Mat> }` } });
        const resources = editableSceneMaterials(await buildSceneResources(scene, {
          meshSource: { meshFor: () => ({ points: [0, 0, 0, 1, 0, 0, 0, 1, 0], faceVertexCounts: [3], faceVertexIndices: [0, 1, 2] }) },
          materialCompiler: { compile: () => build },
        }));
        const material = [...resources.materials.values()][0]!;
        const clock = material.parameters!.filter(parameter => parameter.clock);
        expect(clock.map(parameter => [parameter.id, parameter.update]), name).toEqual([[`clock:NG_${name}/node_under_test`, 'uniform']]);
        expect(visibleMaterialParameters(material).some(parameter => parameter.clock), name).toBe(false);
        expect(material.sceneShader!.code, name).toContain(clock[0]!.uniform!);
        const updated = changeMaterialParameters(material, new Map([[clock[0]!.id, [12.25]]]));
        expect(compileEditableMaterial(updated).sceneShader!.code, name).toBe(material.sceneShader!.code);
        if (name === 'frame') {
          // base_color = mix(cool, hot, fract(|frame|)) at uv (0, 0): fract(12.25) = 0.25.
          const lobes = evaluateSurfaceToLayered(updated.surfaceGraph!, updated.resolvedSurface!, { texcoord: [0, 0] } as never).lobes;
          const color = lobes.find(lobe => lobe.kind === 'burley_diffuse')?.color;
          expect(color?.map(value => Number(value.toFixed(4)))).toEqual([0.3125, 0, 0.65]);
        }
      }
      expect(diagnostics.filter(d => d.level !== 'info')).toEqual([]);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it.skipIf(!existsSync(join(playgroundRoot, 'materials')))('compiles all playground documents without material warnings', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({
      sources: defaultLibrarySources(libraryRoot),
      fetchText: async path => readFileSync(path, 'utf8'),
    });
    const materialRoot = join(playgroundRoot, 'materials');
    const files = readdirSync(materialRoot).filter(file => file.endsWith('.mtlx'));
    const diagnostics: Diagnostic[] = [];
    const documents = await loadMaterialXDocuments({
      core, libraries, texts: new Map(files.map(file => [file, readFileSync(join(materialRoot, file), 'utf8')])),
      sink: d => diagnostics.push(d),
    });
    try {
      const compiler = createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) });
      for (const file of files) {
        const name = /<surfacematerial\s+name="([^"]+)"/.exec(readFileSync(join(materialRoot, file), 'utf8'))?.[1];
        expect(name, file).toBeDefined();
        const build = await compiler.compile({
          assetPath: file, materialName: name!, referencedPrimPath: `/MaterialX/Materials/${name}`, boundPrims: [],
        });
        expect(build, file).toBeDefined();
      }
      expect(files.length).toBeGreaterThan(0);
      expect(diagnostics).toEqual([]);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 30000);

  it('compiles every MaterialX binding in the converted Pathtracer USDA corpus', async () => {
    const module = await import(/* @vite-ignore */ pathToFileURL(coreFile).href) as { default: MaterialXModuleFactory };
    const core = new MaterialXCore(await module.default());
    const libraries = new MaterialXLibraries(core);
    await libraries.load({
      sources: defaultLibrarySources(libraryRoot),
      fetchText: async path => readFileSync(path, 'utf8'),
    });
    const root = join('scenes', 'pathtracer');
    const texts = new Map<string, string>();
    const bindings: { assetPath: string; materialName: string }[] = [];
    const files = readdirSync(root).filter(file => file.endsWith('.usda'));
    for (const file of files) {
      const stage = readFileSync(join(root, file), 'utf8');
      for (const match of stage.matchAll(/@([^@]+\.mtlx)@<\/MaterialX\/Materials\/([^>]+)>/g)) {
        const assetPath = join(root, match[1]!);
        texts.set(assetPath, readFileSync(assetPath, 'utf8'));
        bindings.push({ assetPath, materialName: match[2]! });
      }
    }
    const diagnostics: Diagnostic[] = [];
    const documents = await loadMaterialXDocuments({ core, libraries, texts, sink: d => diagnostics.push(d) });
    try {
      const compiler = createGraphMaterialCompiler({ documents, sink: d => diagnostics.push(d) });
      for (const binding of bindings) {
        const build = await compiler.compile({
          ...binding, referencedPrimPath: `/MaterialX/Materials/${binding.materialName}`, boundPrims: [],
        });
        // Native volume materials compile to a volume closure instead of a layered surface.
        expect(build?.surface ?? build?.volume, `${binding.assetPath}/${binding.materialName}`).toBeDefined();
        expect(build?.layered ?? build?.volume, `${binding.assetPath}/${binding.materialName}`).toBeDefined();
      }
      expect(files).toHaveLength(50);
      expect(bindings.length).toBeGreaterThanOrEqual(294);
      expect(diagnostics).toEqual([]);
    } finally {
      documents.delete();
      libraries.delete();
    }
  }, 120000);
});
