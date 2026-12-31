import type { ViewerResolution } from '../render/resolutions.ts';
import { sceneAssetUrl } from './scene-asset-url.ts';

// Selectable scenes are relative to the app so builds also work under /dist/.
export interface SceneCatalogEntry {
  label: string;
  entry: string;
  textureRoot?: string;
  /** Render size applied when the scene is selected (framing of its authored camera). */
  resolution?: ViewerResolution;
  materialOverride?: { objectPath: string; assetPath: string; materialName: string };
}

const shaderBall = './scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda';
const testSuiteRoot = '/scenes/mtlx-library/TestSuite/';

/** One shader-ball scene per material, including documents containing several materials. */
export function testSuiteScenes(documents: Readonly<Record<string, string>>): SceneCatalogEntry[] {
  return Object.entries(documents).sort(([a], [b]) => a.localeCompare(b)).flatMap(([path, xml]) => {
    const relative = path.slice(testSuiteRoot.length);
    const stack: { tag: string; name: string | undefined }[] = [];
    const scenes: SceneCatalogEntry[] = [];
    for (const [token] of xml.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/?[\w:.-]+(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*\/?>/g)) {
      if (token.startsWith('<!') || token.startsWith('<?')) continue;
      if (token.startsWith('</')) {
        stack.pop();
        continue;
      }
      const tag = /^<([\w:.-]+)/.exec(token)?.[1];
      if (!tag) continue;
      const name = /\bname\s*=\s*(["'])(.*?)\1/.exec(token)?.[2];
      if (tag === 'surfacematerial' && name &&
          stack[0]?.tag === 'materialx' && stack.slice(1).every(parent => parent.tag === 'nodegraph' && parent.name)) {
        const materialName = [...stack.slice(1).map(parent => parent.name!), name].join('/');
        scenes.push({
          label: `MaterialX TestSuite - ${relative} - ${materialName}`,
          entry: `${shaderBall}#testsuite=${encodeURIComponent(relative)}&material=${encodeURIComponent(materialName)}`,
          materialOverride: { objectPath: '/World/Geometry/Preview_Mesh', assetPath: `.${path}`, materialName },
        });
      }
      if (!token.endsWith('/>')) stack.push({ tag, name });
    }
    return scenes;
  });
}

const materialTestScenes = testSuiteScenes(import.meta.glob<string>(
  '/scenes/mtlx-library/TestSuite/**/*.mtlx', { query: '?raw', import: 'default', eager: true },
));

const pathTracerScenes = Object.keys(import.meta.glob('/scenes/pathtracer/*.usda', { query: '?raw', import: 'default' }))
  .sort()
  .map((path): SceneCatalogEntry => ({
    label: `Pathtracer - ${path.slice('/scenes/pathtracer/'.length).replace(/\.usda$/, '').replace(/_/g, ' ')}`,
    entry: `.${path}`,
  }));

const lamaLayerLabels: Readonly<Record<string, string>> = {
  'lama_add_yellow.usda': 'Lama - LamaAdd Yellow Gloss',
  'lama_emission_neon.usda': 'Lama - LamaEmission Neon (cyan / magenta)',
  'lama_layer_verdigris.usda': 'Lama - LamaLayer Verdigris (aged brass)',
  'lama_layer_gold_fresnel_blend.usda': 'LamaLayer Gold - Fresnel Blend',
  'lama_layer_gold_smooth_coating.usda': 'LamaLayer Gold - Smooth Coating',
  'lama_layer_gold_rough_coating.usda': 'LamaLayer Gold - Rough Coating',
  'lama_layer_gold_auto.usda': 'LamaLayer Gold - Auto',
  'lama_iridescence_target_hue.usda': 'Lama - Iridescence Target Hue',
  'lama_sheen_color_roughness.usda': 'Lama - LamaSheen Color / Roughness',
  'lama_translucent_color_roughness.usda': 'Lama - LamaTranslucent Color / Roughness',
  'lama_sss_color_radius.usda': 'Lama - LamaSSS Color / Radius (presets RenderMan)',
};

const lamaScenes = Object.keys(import.meta.glob('/scenes/lama/{add,emission,iridescence,layer,mix,sheen,sss,translucent}/**/*.usda', { query: '?raw', import: 'default' }))
  .sort()
  .map((path): SceneCatalogEntry => {
    const filename = path.split('/').at(-1) ?? path;
    return {
      label: lamaLayerLabels[filename] ?? `Lama - ${filename.replace(/\.usda$/, '').replace(/_/g, ' ')}`,
      entry: `.${path}`,
    };
  });

const gltfScenes = Object.keys(import.meta.glob('/scenes/pathtracer/*.{gltf,glb}', { query: '?url', import: 'default' }))
  .sort()
  .map((path): SceneCatalogEntry => ({
    label: `Pathtracer - ${path.slice('/scenes/pathtracer/'.length).replace(/_/g, ' ')}`,
    entry: `.${path}`,
  }));

const disneyStudioAvailable = Object.keys(import.meta.glob('/scenes/disney-studio/studio.glb', { query: '?url', import: 'default' })).length > 0;

const conductorScenes = Object.entries(import.meta.glob<{ label: string; scene: string }[]>('/scenes/lama/conductor/coverage.json', { eager: true, import: 'default' }))
  .flatMap(([, coverage]) => coverage.map(example => ({
    label: `LamaConductor - ${example.label}`,
    entry: `./scenes/lama/conductor/${example.scene}`,
  })));

const dielectricScenes = Object.entries(import.meta.glob<{ label: string; scene: string }[]>('/scenes/lama/dielectric/coverage.json', { eager: true, import: 'default' }))
  .flatMap(([, coverage]) => coverage.map(example => ({
    label: `LamaDielectric - ${example.label}`,
    entry: `./scenes/lama/dielectric/${example.scene}`,
  })));

const generalizedSchlickScenes = Object.entries(import.meta.glob<{ label: string; scene: string }[]>('/scenes/lama/generalized_schlick/coverage.json', { eager: true, import: 'default' }))
  .flatMap(([, coverage]) => coverage.map(example => ({
    label: `LamaGeneralizedSchlick - ${example.label}`,
    entry: `./scenes/lama/generalized_schlick/${example.scene}`,
  })));

const lamaSurfaceScenes = Object.entries(import.meta.glob<{ label: string; scene: string }[]>('/scenes/lama/surface/coverage.json', { eager: true, import: 'default' }))
  .flatMap(([, coverage]) => coverage.map(example => ({
    label: `LamaSurface - ${example.label}`,
    entry: `./scenes/lama/surface/${example.scene}`,
  })));

const openPbrScenes = Object.keys(import.meta.glob('/scenes/OpenPBRShaderPlayground/*_grp/*_grp.usda', { query: '?raw', import: 'default' }))
  .sort()
  .map((path): SceneCatalogEntry => {
    const name = path.match(/\/([^/]+)_grp\/\1_grp\.usda$/)?.[1] ?? 'Unknown';
    return {
      label: `OpenPBR Shader Playground - ${name.replace(/([A-Z])/g, ' $1').trim()}`,
      entry: `.${path}`,
    };
  });

/** Every selectable source scene. */
export const SOURCE_SCENE_CATALOG: readonly SceneCatalogEntry[] = [
  { label: 'Simple shader ball', entry: shaderBall },
  { label: 'Standard shader ball', entry: './scenes/standard-shader-ball/standard-shader-ball.usda' },
  ...materialTestScenes,
  ...pathTracerScenes,
  ...lamaScenes,
  ...conductorScenes,
  ...dielectricScenes,
  ...generalizedSchlickScenes,
  ...lamaSurfaceScenes,
  { label: 'LamaSurface - Camouflage ajouré', entry: './scenes/lama/surface/lama_surface_camouflage.usda' },
  { label: 'LamaSurface - Chrome ajouré', entry: './scenes/lama/surface/lama_surface_chrome_cutout.usda' },
  ...gltfScenes,
  ...(disneyStudioAvailable ? [{ label: 'Studio - Disney Shader Ball', entry: './scenes/disney-studio/studio.usda', resolution: 512 }] : []),
  { label: 'Ornithoptère Atréides (animation glTF)', entry: './scenes/ornithopter/ornithopter.glb' },
  { label: 'DPEL - Lion', entry: './scenes/dpel/reduced-1024/Lion/lion.usda' },
  { label: 'DPEL - Teapot', entry: './scenes/dpel/reduced-1024/Teapot/teapot.usda' },
  { label: 'Fantôme - transparence selon l’angle de vue', entry: './scenes/ghost/ghost.usda' },
  { label: 'Drap - Fabric068 (ambientCG)', entry: './scenes/sheet-rug/sheet-rug.usda' },
  { label: 'ScanStore - Tête réaliste (Blender)', entry: './scenes/scanstore-free-head/Blender Scene.usda' },
  { label: 'Suzanne - Peau (Eevee)', entry: './scenes/suzanne-skin-eevee/SuzanneSkinEevee.usda', resolution: '1920x1080' },
  { label: 'OpenPBR Shader Playground - Selection (9 groups)', entry: './scenes/OpenPBRShaderPlayground/playground_selection.usda' },
  { label: 'OpenPBR Shader Playground - Selection 2 (8 groups)', entry: './scenes/OpenPBRShaderPlayground/playground_selection_2.usda' },
  { label: 'OpenPBR Shader Playground - Site view (25 groups)', entry: './scenes/OpenPBRShaderPlayground/playground_site_view.usda' },
  ...openPbrScenes,
];

/** Source scenes, served from the external scene pack when one is configured. */
export function sceneCatalog(sources: readonly SceneCatalogEntry[], assetBaseUrl?: string): SceneCatalogEntry[] {
  return sources.map(source => ({
    ...source,
    entry: sceneAssetUrl(source.entry, assetBaseUrl),
    ...(source.materialOverride ? {
      materialOverride: {
        ...source.materialOverride,
        assetPath: sceneAssetUrl(source.materialOverride.assetPath, assetBaseUrl),
      },
    } : {}),
  }));
}

export const SCENE_CATALOG: readonly SceneCatalogEntry[] = sceneCatalog(SOURCE_SCENE_CATALOG);