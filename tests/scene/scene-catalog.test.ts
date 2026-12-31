import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sceneCatalog, SCENE_CATALOG, SOURCE_SCENE_CATALOG, testSuiteScenes } from '../../src/scene/scene-catalog.ts';
import { materialCatalog } from '../../src/scene/material-catalog.ts';
import { resolveSceneAssetEntry, scriptSceneAssetPath } from '../../src/scene/scene-asset-url.ts';
import { filterMaterials } from '../../src/material-library.ts';
import {
  compiledMaterialDirectory, compiledSceneDirectory, compiledSharedBuffersDirectory, compiledWrapperLayer, compiledWrapperPath,
} from '../../src/scene/compiled-paths.ts';
import { parseCompiledLayerReferences } from '../../src/scene/compiled-scene.ts';

describe('scene selector catalog', () => {
  it('creates a separate shader-ball scene for each TestSuite surface material', () => {
    const path = '/scenes/mtlx-library/TestSuite/pbrlib/example.mtlx';
    const scenes = testSuiteScenes({
      [path]: `<materialx>
        <!-- <surfacematerial name="ignored"/> -->
        <surfacematerial name="first" type="material"/>
        <surfacematerial type="material" name='second'/>
        <nodegraph name="graph"><surfacematerial name="first"/></nodegraph>
      </materialx>`,
      '/scenes/mtlx-library/TestSuite/empty.mtlx': '<materialx/>',
    });
    expect(scenes).toHaveLength(3);
    expect(new Set(scenes.map(scene => scene.entry)).size).toBe(3);
    expect(scenes.map(scene => scene.materialOverride)).toEqual(['first', 'second', 'graph/first'].map(materialName => ({
      objectPath: '/World/Geometry/Preview_Mesh', assetPath: `.${path}`, materialName,
    })));
    const [external] = sceneCatalog([scenes[1]!], 'https://storage.example/pack');
    expect(external!.entry).toContain('https://storage.example/pack/scenes/standard-shader-ball/');
    expect(external!.materialOverride?.assetPath).toBe(`https://storage.example/pack${path}`);
  });

  it('lists all the materials in a multi-material TestSuite document independently', () => {
    const scenes = SOURCE_SCENE_CATALOG.filter(scene =>
      scene.materialOverride?.assetPath.endsWith('/pbrlib/surfaceshader/mapped_surfaceshader.mtlx'));
    expect(scenes.map(scene => scene.materialOverride?.materialName)).toEqual([
      'MappedShaderMaterial', 'UnitMappedShaderMaterial', 'ColorSpaceShaderMaterial', 'NormalMapMaterial',
    ]);
    expect(scenes.every(scene => scene.materialOverride?.objectPath === '/World/Geometry/Preview_Mesh')).toBe(true);
  });

  it('resolves script scene paths against the external pack while preserving remote entries', () => {
    const pack = 'https://storage.example/container/versions/abc';
    const app = 'https://app.example/materialx/';
    expect(resolveSceneAssetEntry('./scenes/pathtracer/ajax.usda', pack, app))
      .toBe(`${pack}/scenes/pathtracer/ajax.usda`);
    expect(resolveSceneAssetEntry('./examples/scenes/p16-extension-light.usda', pack, app))
      .toBe(`${pack}/examples/scenes/p16-extension-light.usda`);
    expect(resolveSceneAssetEntry(`${pack}/scenes/pathtracer/ajax.usda`, pack, app))
      .toBe(`${pack}/scenes/pathtracer/ajax.usda`);
    expect(resolveSceneAssetEntry('http://127.0.0.1:5173/scenes/a.png?x=1#tile', pack, app))
      .toBe(`${pack}/scenes/a.png?x=1#tile`);
    expect(resolveSceneAssetEntry('https://other.example/scenes/a.png', pack, app))
      .toBe('https://other.example/scenes/a.png');
    expect(resolveSceneAssetEntry('https://app.example/other/scenes/a.png', pack, app))
      .toBe('https://app.example/other/scenes/a.png');
    expect(resolveSceneAssetEntry('./custom/a.png', pack, app)).toBe('./custom/a.png');
    expect(resolveSceneAssetEntry('./scenes/a.png', '', app)).toBe('./scenes/a.png');
    expect(scriptSceneAssetPath(`${pack}/scenes/a.png?x=1`, pack, app)).toBe('./scenes/a.png?x=1');
    expect(scriptSceneAssetPath('http://127.0.0.1:5173/scenes/a.png', pack, app)).toBe('./scenes/a.png');
    expect(scriptSceneAssetPath('https://other.example/scenes/a.png', pack, app)).toBe('https://other.example/scenes/a.png');
  });

  it('includes every Lama USDA across all subdirectories exactly once', () => {
    const paths = readdirSync('scenes\\lama', { recursive: true })
      .map(path => path.replace(/\\/g, '/'))
      .filter(path => path.endsWith('.usda'))
      .map(path => `./scenes/lama/${path}`)
      .sort();
    const entries = SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/lama/'));
    expect(paths.length).toBeGreaterThan(0);
    expect(entries.map(scene => scene.entry).sort()).toEqual(paths);
  });

  it('includes every dielectric parameter scene and identifies unsupported controls', () => {
    const names = readdirSync('scenes/lama/dielectric').filter(name => name.endsWith('.usda')).sort();
    const entries = SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/lama/dielectric/'));
    expect(entries.map(scene => scene.entry).sort()).toEqual(names.map(name => `./scenes/lama/dielectric/${name}`));
    expect(entries).toHaveLength(34);
    expect(entries.filter(scene => scene.label.includes('NOT SUPPORTED'))).toHaveLength(10);
  });

  it('includes every generalized-Schlick parameter scene and identifies unsupported controls', () => {
    const names = readdirSync('scenes/lama/generalized_schlick').filter(name => name.endsWith('.usda')).sort();
    const entries = SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/lama/generalized_schlick/'));
    expect(entries.map(scene => scene.entry).sort()).toEqual(names.map(name => `./scenes/lama/generalized_schlick/${name}`));
    expect(entries).toHaveLength(34);
    expect(entries.every(scene => scene.label.startsWith('LamaGeneralizedSchlick - '))).toBe(true);
    expect(entries.filter(scene => scene.label.includes('NOT SUPPORTED'))).toHaveLength(10);
  });

  it('includes every current pathtracer USDA exactly once, in filename order', () => {
    const names = readdirSync('scenes\\pathtracer')
      .filter(name => name.endsWith('.usda')).sort();
    const entries = SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/pathtracer/')
      && scene.entry.endsWith('.usda') && !scene.entry.slice('./scenes/pathtracer/'.length).includes('/'));
    expect(entries.map(scene => scene.entry)).toEqual(names.map(name => `./scenes/pathtracer/${name}`));
    expect(new Set(SOURCE_SCENE_CATALOG.map(scene => scene.entry)).size).toBe(SOURCE_SCENE_CATALOG.length);
    expect(entries.every(scene => scene.label.startsWith('Pathtracer - '))).toBe(true);
  });
  it('includes every Lama USDA scene once with a dedicated label', () => {
    const names = ['add', 'iridescence', 'layer', 'mix', 'sheen', 'sss', 'translucent'].flatMap(directory =>
      readdirSync(join('scenes', 'lama', directory))
        .filter(name => name.endsWith('.usda'))
        .map(name => `${directory}/${name}`),
    ).sort();
    const entries = SOURCE_SCENE_CATALOG.filter(scene => ['add', 'iridescence', 'layer', 'mix', 'sheen', 'sss', 'translucent']
      .some(directory => scene.entry.startsWith(`./scenes/lama/${directory}/`)));
    expect(entries.map(scene => scene.entry)).toEqual(names.map(name => `./scenes/lama/${name}`));
    expect(entries.every(scene => scene.label.startsWith('Lama - ') || scene.label.startsWith('LamaLayer Gold - '))).toBe(true);
  });
  it('labels the four LamaLayer gold modes explicitly in the scene selector', () => {
    expect(SOURCE_SCENE_CATALOG.filter(scene => scene.label.startsWith('LamaLayer Gold - ')).map(scene => scene.label)).toEqual([
      'LamaLayer Gold - Auto',
      'LamaLayer Gold - Fresnel Blend',
      'LamaLayer Gold - Rough Coating',
      'LamaLayer Gold - Smooth Coating',
    ]);
  });
  it('includes every conductor parameter example and labels unsupported cases explicitly', () => {
    const names = readdirSync('scenes/lama/conductor').filter(name => name.endsWith('.usda')).sort();
    const entries = SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/lama/conductor/'));
    expect(entries.map(scene => scene.entry).sort()).toEqual(names.map(name => `./scenes/lama/conductor/${name}`));
    expect(entries).toHaveLength(21);
    expect(entries.every(scene => scene.label.startsWith('LamaConductor - '))).toBe(true);
    expect(entries.filter(scene => scene.label.includes('NOT SUPPORTED'))).toHaveLength(4);
  });
  it('includes only top-level pathtracer glTF and GLB files with distinct format labels', () => {
    const names = readdirSync('scenes\\pathtracer').filter(name => /\.(gltf|glb)$/i.test(name)).sort();
    const entries = SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/pathtracer/')
      && /\.(gltf|glb)$/i.test(scene.entry));
    expect(entries.map(scene => scene.entry)).toEqual(names.map(name => `./scenes/pathtracer/${name}`));
    expect(entries.every(scene => /\.(gltf|glb)$/i.test(scene.label))).toBe(true);
    expect(entries.every(scene => !scene.entry.slice('./scenes/pathtracer/'.length).includes('/'))).toBe(true);
  });
  it('only offers the local Disney studio when its geometry is installed', () => {
    const entries = SOURCE_SCENE_CATALOG.filter(scene => scene.entry === './scenes/disney-studio/studio.usda');
    expect(entries).toEqual(existsSync('scenes/disney-studio/studio.glb')
      ? [{ label: 'Studio - Disney Shader Ball', entry: './scenes/disney-studio/studio.usda', resolution: 512 }]
      : []);
  });
  it('defaults to Simple shader ball and keeps app-relative paths', () => {
    expect(SOURCE_SCENE_CATALOG[0]!.entry).toBe('./scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda');
    expect(SOURCE_SCENE_CATALOG.every(scene => scene.entry.startsWith('./'))).toBe(true);
    expect(SOURCE_SCENE_CATALOG.find(scene => scene.entry.endsWith('/hyperion_rect_lights.usda'))?.label)
      .toBe('Pathtracer - hyperion rect lights');
  });
  it('includes the ScanStore head scene through its texture-relative wrapper', () => {
    expect(SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/scanstore-free-head/'))).toEqual([
      { label: 'ScanStore - Tête réaliste (Blender)', entry: './scenes/scanstore-free-head/Blender Scene.usda' },
    ]);
  });
  it('includes the Suzanne Eevee scene through its texture-relative wrapper', () => {
    expect(SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/suzanne-skin-eevee/'))).toEqual([
      { label: 'Suzanne - Peau (Eevee)', entry: './scenes/suzanne-skin-eevee/SuzanneSkinEevee.usda', resolution: '1920x1080' },
    ]);
  });
  it('includes the native Blender export separately from the adapted Suzanne scene', () => {
    expect(SOURCE_SCENE_CATALOG.filter(scene => scene.entry.startsWith('./scenes/suzanne-blender-export/'))).toEqual([
      { label: 'Suzanne - Export Blender brut', entry: './scenes/suzanne-blender-export/SuzanneSkinEevee.usda', resolution: '1920x1080' },
    ]);
  });
  it('lists every source scene in the catalog', () => {
    expect(SCENE_CATALOG.map(scene => scene.label)).toEqual(SOURCE_SCENE_CATALOG.map(scene => scene.label));
    expect(SCENE_CATALOG.every(scene => scene.entry.startsWith('./scenes/'))).toBe(true);
  });
  it('points production catalogs at the configured external scene pack', () => {
    expect(sceneCatalog([{ label: 'Ajax', entry: './scenes/pathtracer/ajax.usda' }], 'https://storage.example/container')).toEqual([
      { label: 'Ajax', entry: 'https://storage.example/container/scenes/pathtracer/ajax.usda' },
    ]);
    expect(materialCatalog(['/scenes/mtlx-library/metals/gold/gold_polished.mtlx'], 'https://storage.example/container/')).toEqual([{
      path: 'https://storage.example/container/scenes/mtlx-library/metals/gold/gold_polished.mtlx',
      group: 'metals', label: 'gold polished',
    }]);
  });  it('combines normalized name and folder search with the favorites filter', () => {
    const gold = { label: 'Or poli', group: 'Métaux', path: './scenes/mtlx-library/Métaux/Tests/Or_poli.mtlx', compiled: './or.json' };
    const silver = { label: 'Argent poli', group: 'Métaux', path: './scenes/mtlx-library/Métaux/Presets/Argent_poli.mtlx', compiled: './argent.json' };
    const external = { label: 'Fabric 087', group: 'Fabric', source: 'AmbientCG', path: 'ambientcg:Fabric087' };
    const catalog = [gold, silver, external];
    expect(filterMaterials(catalog, '  POLI metaux  ')).toEqual([gold, silver]);
    expect(filterMaterials(catalog, 'tests poli')).toEqual([gold]);
    expect(filterMaterials(catalog, 'ambient fabric')).toEqual([external]);
    expect(filterMaterials(catalog, 'poli', new Set([silver.path, './obsolete.mtlx']))).toEqual([silver]);
    expect(filterMaterials(catalog, 'tests poli', new Set([silver.path]))).toEqual([]);
  });
  it('maps sources to compiled paths and wrapper layers that resolve back to the binaries and source', () => {
    expect(compiledWrapperPath('./scenes/lama/add/a.usda')).toBe('scenes/compiled/lama/add/a.usda');
    expect(compiledSceneDirectory('scenes/pathtracer/box.gltf')).toBe('scenes/compiled/pathtracer/box_gltf');
    expect(compiledMaterialDirectory('scenes/mtlx-library/wood/oak.mtlx')).toBe('scenes/compiled/mtlx-library/wood/oak');
    expect(() => compiledWrapperPath('scenes/compiled/lama/a.usda')).toThrow();
    const layer = compiledWrapperLayer('./scenes/lama/add/a.usda');
    expect(layer).toContain('subLayers = [@../../../lama/add/a.usda@]');
    expect(parseCompiledLayerReferences(layer, 'https://x.test/app/scenes/compiled/lama/add/a.usda')).toEqual({
      scene: 'https://x.test/app/scenes/compiled/lama/add/a/scene.json',
      shaders: 'https://x.test/app/scenes/compiled/lama/add/a/shaders.wgsl.zst',
      buffers: 'https://x.test/app/scenes/compiled/lama/_shared/buffers.bin.zst',
      source: 'https://x.test/app/scenes/lama/add/a.usda',
    });
    expect(compiledSharedBuffersDirectory('scenes/lama/add/a.usda')).toBe('scenes/compiled/lama/_shared');
    expect(compiledSharedBuffersDirectory('scenes/pathtracer/ajax.usda')).toBeUndefined();
    expect(compiledWrapperLayer('scenes/pathtracer/ajax.usda')).not.toContain('compiledBuffers');
    expect(compiledWrapperLayer('scenes/pathtracer/duck.glb')).not.toContain('subLayers');
    expect(parseCompiledLayerReferences('#usda 1.0\ndef Xform "World" {}\n', 'https://x.test/a.usda')).toBeUndefined();
  });
  it('includes the composed Playground selection exactly once', () => {
    expect(SOURCE_SCENE_CATALOG.filter(scene => scene.entry === './scenes/OpenPBRShaderPlayground/playground_selection.usda'))
      .toEqual([{ label: 'OpenPBR Shader Playground - Selection (9 groups)', entry: './scenes/OpenPBRShaderPlayground/playground_selection.usda' }]);
  });
  it('includes the second composed Playground selection exactly once', () => {
    expect(SOURCE_SCENE_CATALOG.filter(scene => scene.entry === './scenes/OpenPBRShaderPlayground/playground_selection_2.usda'))
      .toEqual([{ label: 'OpenPBR Shader Playground - Selection 2 (8 groups)', entry: './scenes/OpenPBRShaderPlayground/playground_selection_2.usda' }]);
  });
});
