import { compiledWrapperPath } from './compiled-paths.ts';
import { sceneAssetUrl } from './scene-asset-url.ts';

// Selectable scenes are relative to the app so builds also work under /dist/.
export interface SceneCatalogEntry {
  label: string;
  entry: string;
  textureRoot?: string;
}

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

/** Every source scene compiled by `npm run compile:scenes`. */
export const SOURCE_SCENE_CATALOG: readonly SceneCatalogEntry[] = [
  { label: 'Simple shader ball', entry: './scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda' },
  { label: 'Standard shader ball', entry: './scenes/standard-shader-ball/standard-shader-ball.usda' },
  ...pathTracerScenes,
  ...lamaScenes,
  ...conductorScenes,
  ...dielectricScenes,
  ...generalizedSchlickScenes,
  ...lamaSurfaceScenes,
  { label: 'LamaSurface - Camouflage ajouré', entry: './scenes/lama/surface/lama_surface_camouflage.usda' },
  { label: 'LamaSurface - Chrome ajouré', entry: './scenes/lama/surface/lama_surface_chrome_cutout.usda' },
  ...gltfScenes,
  { label: 'OpenPBR Shader Playground - Selection (9 groups)', entry: './scenes/OpenPBRShaderPlayground/playground_selection.usda' },
  { label: 'OpenPBR Shader Playground - Selection 2 (8 groups)', entry: './scenes/OpenPBRShaderPlayground/playground_selection_2.usda' },
  { label: 'OpenPBR Shader Playground - Site view (25 groups)', entry: './scenes/OpenPBRShaderPlayground/playground_site_view.usda' },
  ...openPbrScenes,
];

/** Sources with compiled binaries, opened through their wrapper layer (see compiled-paths.ts). */
export function compiledSceneCatalog(
  sources: readonly SceneCatalogEntry[], wrappers: Iterable<string>, assetBaseUrl?: string,
): SceneCatalogEntry[] {
  const available = new Set([...wrappers].map(path => path.replace(/^\.?\//, '')));
  return sources.flatMap(source => {
    const wrapper = compiledWrapperPath(source.entry);
    return available.has(wrapper) ? [{ label: source.label, entry: sceneAssetUrl(wrapper, assetBaseUrl) }] : [];
  });
}

export const SCENE_CATALOG: readonly SceneCatalogEntry[] = compiledSceneCatalog(
  SOURCE_SCENE_CATALOG,
  Object.keys(import.meta.glob('/scenes/compiled/**/*.usda', { query: '?url', import: 'default' })),
);
