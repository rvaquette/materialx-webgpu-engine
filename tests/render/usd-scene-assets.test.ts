import { afterEach, expect, it, vi } from 'vitest';
import { loadMaterialXCore } from '../../src/materialx/wasm.ts';
import { loadSharedMaterialXLibraries, MaterialXLibraries } from '../../src/materialx/libraries.ts';
import { loadMaterialXDocuments } from '../../src/materialx/document-source.ts';
import { loadEnvironment, loadMtlxSceneContext } from '../../src/render/usd-scene-assets.ts';
import { lowerPreviewSurfaceMaterials } from '../../src/usd/preview-surface.ts';

vi.mock('../../src/materialx/wasm.ts', () => ({ loadMaterialXCore: vi.fn() }));
vi.mock('../../src/materialx/libraries.ts', { spy: true });
vi.mock('../../src/materialx/document-source.ts', { spy: true });
vi.mock('../../src/usd/preview-surface.ts', { spy: true });

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('loads a uniform physical dome without fetching a texture', async () => {
  const fetchResource = vi.fn();
  const environment = await loadEnvironment([{
    path: '/Sky', type: 'dome', usdType: 'DomeLight', color: [0.2, 0.3, 0.4], intensity: 2, exposure: 1,
    normalize: false, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  }], 'scene.usda', vi.fn(), fetchResource);
  expect(fetchResource).not.toHaveBeenCalled();
  expect(environment).toMatchObject({ tint: [0.2, 0.3, 0.4], intensity: 4, averageRadiance: [1, 1, 1] });
});

it('orients a dome texture without mutating its cached HDR pixels', async () => {
  vi.stubGlobal('document', { baseURI: 'https://example.org/' });
  const header = new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n');
  const bytes = new Uint8Array(header.length + 8);
  bytes.set(header);
  bytes.set([128, 0, 0, 129, 0, 0, 128, 129], header.length);
  const fetchResource = vi.fn(async () => new Response(bytes));
  const light = {
    path: '/Sky', type: 'dome' as const, usdType: 'DomeLight', color: [1, 1, 1] as const,
    intensity: 1, exposure: 0, normalize: false, textureFile: 'test-orient.hdr',
    transform: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1],
  };
  const rotated = await loadEnvironment([light], 'https://example.org/scene.usda', vi.fn(), fetchResource, true);
  const original = await loadEnvironment([{ ...light, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
    'https://example.org/scene.usda', vi.fn(), fetchResource, true);
  Array.from(rotated!.image.data).forEach((value, index) => expect(value).toBeCloseTo([0, 0, 1, 1, 0, 0][index]!));
  expect(Array.from(original!.image.data)).toEqual([1, 0, 0, 0, 0, 1]);
  expect(fetchResource).toHaveBeenCalledOnce();
});

it('loads the MaterialX module and WASM from the core directory and uses the separate library directory', async () => {
  const entry = 'https://app.example.test/scenes/triangle.usda';
  const coreRoot = 'https://cdn.example.test/core/';
  const libraryRoot = 'https://app.example.test/shared/mtlx/';
  vi.stubGlobal('document', { baseURI: 'https://app.example.test/host/' });
  vi.mocked(loadSharedMaterialXLibraries).mockImplementationOnce(async core => new MaterialXLibraries(core));
  await loadMtlxSceneContext(
    { entry, stage: { subLayers: [] }, roots: [], prims: new Map(), materials: [] },
    entry, vi.fn(), undefined, undefined, undefined,
    { materialxCore: coreRoot, materialxLibraries: libraryRoot },
  );
  const options = vi.mocked(loadMaterialXCore).mock.calls[0]?.[0];
  expect(options?.moduleUrl).toBe(`${coreRoot}JsMaterialXCore.js`);
  expect(options?.locateFile?.('JsMaterialXCore.wasm', '')).toBe(`${coreRoot}JsMaterialXCore.wasm`);
  expect(loadSharedMaterialXLibraries).toHaveBeenCalledOnce();
  const sources = vi.mocked(loadSharedMaterialXLibraries).mock.calls[0]?.[1].sources ?? [];
  expect(sources.length).toBeGreaterThan(0);
  expect(sources.every(source => source.url === `${libraryRoot}${source.name}`)).toBe(true);
});

it('resolves export texture candidates when a relative scene also contains USD preview materials', async () => {
  const entry = 'scenes/model/scene.usda';
  const material = { primPath: '/Mat', assetPath: 'looks/mat.mtlx',
    referencedPrimPath: '/MaterialX/Materials/mat', materialName: 'mat' };
  vi.stubGlobal('document', { baseURI: 'https://app.example.test/viewer/' });
  vi.stubGlobal('DOMParser', class {
    parseFromString() { return { querySelector: () => null, querySelectorAll: () => [] }; }
  });
  vi.stubGlobal('XMLSerializer', class { serializeToString() { return '<materialx />'; } });
  vi.mocked(lowerPreviewSurfaceMaterials).mockReturnValueOnce([{
    reference: { ...material, primPath: '/Preview', assetPath: 'usdpreview:/Preview' },
    xml: '<materialx />', textureFiles: [],
  }]);
  vi.mocked(loadSharedMaterialXLibraries).mockImplementationOnce(async core => new MaterialXLibraries(core));
  vi.mocked(loadMaterialXDocuments).mockResolvedValueOnce({ documentFor: () => undefined, delete() {} });
  const context = await loadMtlxSceneContext(
    { entry, stage: { subLayers: [] }, roots: [], prims: new Map(), materials: [material] },
    entry, vi.fn(), undefined, undefined, new Map([['looks/mat.mtlx', '<materialx />']]),
  );
  expect(context.imageProvider.exportSource?.('base.png')?.urls).toEqual([
    'https://app.example.test/viewer/scenes/model/looks/base.png',
    'https://app.example.test/viewer/scenes/model/base.png',
  ]);
  expect(context.imageProvider.exportSource?.('https://cdn.example.test/base.png')?.urls)
    .toEqual(['https://cdn.example.test/base.png']);
});
