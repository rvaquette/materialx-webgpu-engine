import { describe, expect, it, vi } from 'vitest';
import { loadUsdScene, loadEnvironment, resolveMaterialTextureUrl, meshSourceFromScene, joinUrl } from '../../src/render/usd-scene-assets.ts';
import { composeStage } from '../../src/usd/compose.ts';
import { AssetResolver } from '../../src/assets/resolver.ts';
import { IDENTITY4 } from '../../src/scene/transforms.ts';

vi.mock('three/addons/loaders/EXRLoader.js', () => ({
  EXRLoader: class {
    setDataType() { return this; }
    parse() { return { width: 1, height: 2, data: new Float32Array([4, 2, 1, 1, 8, 4, 2, 1]) }; }
  },
}));

describe('browser USD scene loading', () => {
  it('retains absolute blob texture URLs for generated local MaterialX', () => {
    expect(joinUrl('https://example.test/scenes/', 'blob:https://example.test/local-texture'))
      .toBe('blob:https://example.test/local-texture');
    expect(joinUrl('https://example.test/scenes/', 'data:image/png;base64,AAAA'))
      .toBe('data:image/png;base64,AAAA');
  });
  it('anchors material texture paths at the document by default or at an explicit scene root', () => {
    const directory = 'https://example.test/playground/materials/';
    expect(resolveMaterialTextureUrl('textures/base.png', directory)).toBe(`${directory}textures/base.png`);
    expect(resolveMaterialTextureUrl('textures/base.png', directory, 'https://example.test/playground/'))
      .toBe('https://example.test/playground/textures/base.png');
    expect(resolveMaterialTextureUrl('https://cdn.test/base.png', directory, 'https://example.test/playground/'))
      .toBe('https://cdn.test/base.png');
  });

  it('resolves MaterialX file prefixes before anchoring relative texture paths', () => {
    const directory = 'https://example.test/scenes/mtlx-library/Examples/GltfPbr/';
    expect(resolveMaterialTextureUrl('BoomBox_baseColor.png', directory, undefined, 'boombox/'))
      .toBe(`${directory}boombox/BoomBox_baseColor.png`);
    expect(resolveMaterialTextureUrl('wood.png', directory, undefined, '../../../Images/'))
      .toBe('https://example.test/scenes/Images/wood.png');
    expect(resolveMaterialTextureUrl('base.png', directory, 'https://example.test/assets/', 'textures/'))
      .toBe('https://example.test/assets/textures/base.png');
    expect(resolveMaterialTextureUrl('https://cdn.test/base.png', directory, undefined, 'boombox/'))
      .toBe('https://cdn.test/base.png');
    expect(resolveMaterialTextureUrl('/textures/base.png', directory, undefined, 'boombox/'))
      .toBe('https://example.test/textures/base.png');
  });

  it('preserves HTTP origins, authorship, dictionaries, escaped strings and relationship strength', async () => {
    const root = 'https://example.test/playground/';
    const layers = new Map([
      [`${root}stage.usda`, '#usda 1.0\n(subLayers = [@./materials/look.usda@])\ndef Xform "World" {}'],
      [`${root}materials/look.usda`, `#usda 1.0
over "World" {
  def Material "Mat" (prepend references = @./mat.mtlx@</MaterialX/Materials/Mat>) {}
  over "Declarations" {
    token outputs:mtlx:displacement
    token outputs:mtlx:volume
  }
  def Mesh "Mesh" (
    customData = { dictionary Maya = { string note = "a \\"quoted\\" value" } }
  ) {
    rel material:binding = </World/Mat> (bindMaterialAs = "weakerThanDescendants")
    float inputs:contrast = 2 (customData = { dictionary ui = { float2 range = (0, 2) } })
    point3f[] points = [(0,0,0),(1,0,0),(0,1,0)]
    normal3f[] normals = [(0,0,1)] (interpolation = "faceVarying")
    int[] normals:indices = [0,0,0]
    texCoord2f[] primvars:st = [(0,0),(1,0)] (interpolation = "faceVarying")
    int[] primvars:st:indices = [0,1,0]
    int[] faceVertexCounts = [3]
    int[] faceVertexIndices = [0,1,2]
  }
}`],
    ]);
    const scene = await composeStage(`${root}stage.usda`, {
      resolver: new AssetResolver({ rootUrl: root }),
      source: { fetchBytes: async url => {
        expect(layers.has(url)).toBe(true);
        return new TextEncoder().encode(layers.get(url)!);
      } },
    });
    expect(scene.materials[0]?.authoringLayer).toBe(`${root}materials/look.usda`);
    expect(scene.prims.get('/World/Mesh')?.materialBinding?.strength).toBe('weakerThanDescendants');
    expect(meshSourceFromScene(scene).meshFor('/World/Mesh')?.points).toHaveLength(9);
    expect(meshSourceFromScene(scene).meshFor('/World/Mesh')?.normals?.indices).toEqual([0, 0, 0]);
    expect(meshSourceFromScene(scene).meshFor('/World/Mesh')?.primvars?.[0]?.indices).toEqual([0, 1, 0]);
  });

  it('rejects failed sublayer loading instead of displaying a partial scene as success', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(
      '#usda 1.0\n(subLayers = [@missing.usd@])\ndef Xform "World" {}',
    )).mockResolvedValue(new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const sink = vi.fn();
    try {
      await expect(loadUsdScene('https://example.test/stage.usda', sink)).rejects.toThrow('USD composition failed');
      expect(sink).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([
    ['https://example.test/playground/lights/rig.usd', '../textures/absolute.exr', 'absolute.exr'],
    ['/playground/lights/rig.usd', '../textures/root-relative.exr', 'root-relative.exr'],
    ['lights/rig.usd', '../textures/relative.exr', 'relative.exr'],
    [undefined, './textures/entry.exr', 'entry.exr'],
  ])('loads EXR lighting relative to authoring layer %s and preserves HDR values', async (textureSourceLayer, textureFile, expectedFile) => {
    const fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array(8)));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('document', { baseURI: 'https://example.test/playground/index.html' });
    try {
      const environment = await loadEnvironment([{
        path: '/World/lightRig/dome', type: 'dome', usdType: 'DomeLight',
        color: [1, 1, 1], intensity: 1, exposure: 0, normalize: false, transform: IDENTITY4,
        textureFile,
        ...(textureSourceLayer ? { textureSourceLayer } : {}),
      }], 'https://example.test/playground/stage.usda', vi.fn());
      expect(fetch.mock.calls[0]?.[0]).toBe(`https://example.test/playground/textures/${expectedFile}`);
      expect(environment?.image.data).toEqual(new Float32Array([8, 4, 2, 4, 2, 1]));
      expect(environment?.image.width).toBe(1);
      expect(environment?.image.height).toBe(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it('reports a missing environment as an error when restoring a project', async () => {
    vi.stubGlobal('document', { baseURI: 'https://example.test/' });
    const fetchResource = vi.fn(async () => new Response('', { status: 404 }));
    const lights = [{
      path: '/World/dome', type: 'dome' as const, usdType: 'DomeLight',
      color: [1, 1, 1] as [number, number, number], intensity: 1, exposure: 0,
      normalize: false, transform: IDENTITY4, textureFile: 'missing.hdr',
    }];
    try {
      await expect(loadEnvironment(lights, 'https://example.test/scene.usda', vi.fn(), fetchResource, true))
        .rejects.toThrow('Environnement inaccessible');
      await expect(loadEnvironment(lights, 'https://example.test/scene.usda', vi.fn(), fetchResource))
        .resolves.toBeUndefined();
    } finally { vi.unstubAllGlobals(); }
  });
});
