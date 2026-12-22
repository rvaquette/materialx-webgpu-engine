import { afterEach, describe, expect, it, vi } from 'vitest';
import { importLocalGltf, resolveLocalGltfFile } from '../../src/scene/local-gltf.ts';

function fixture(binaryUri?: string) {
  const binary = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Parent', translation: [2, 0, 0], children: [1, 2] }, { name: 'First', mesh: 0 }, { name: 'Second', mesh: 0, scale: [-1, 1, 1] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ name: 'Copper', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.4, 0.2, 1], metallicFactor: 0.9, roughnessFactor: 0.25 } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36, ...(binaryUri ? { uri: binaryUri } : {}) }],
  };
  return { json, binary };
}

function animatedFixture() {
  const { json, binary } = fixture();
  const extra = new Float32Array([0, 2, 0, 0, 0, 4, 0, 0]);
  const merged = new Float32Array([...binary, ...extra]);
  json.accessors.push(
    { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [2] } as never,
    { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' } as never);
  json.bufferViews.push({ buffer: 0, byteOffset: 36, byteLength: 8 }, { buffer: 0, byteOffset: 44, byteLength: 24 });
  json.buffers[0]!.byteLength = 68;
  Object.assign(json, { animations: [{ samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }] }] });
  return { json, binary: merged };
}

function glb(animated = false): File {
  const { json, binary } = animated ? animatedFixture() : fixture();
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonSize = Math.ceil(text.length / 4) * 4;
  const bytes = new Uint8Array(12 + 8 + jsonSize + 8 + binary.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, bytes.length, true);
  view.setUint32(12, jsonSize, true); view.setUint32(16, 0x4e4f534a, true);
  bytes.fill(32, 20, 20 + jsonSize); bytes.set(text, 20);
  view.setUint32(20 + jsonSize, binary.byteLength, true); view.setUint32(24 + jsonSize, 0x004e4942, true);
  bytes.set(new Uint8Array(binary.buffer), 28 + jsonSize);
  return new File([bytes], 'fixture.glb');
}

afterEach(() => vi.unstubAllGlobals());

describe('local glTF resources', () => {
  it('resolves selected dependencies, rejects missing, ambiguous and network resources', () => {
    const entry = new File([], 'scene.gltf');
    const image = new File([], 'base color.png');
    expect(resolveLocalGltfFile([entry, image], 'textures/base%20color.png', entry)).toBe(image);
    expect(() => resolveLocalGltfFile([entry], 'geometry.bin', entry)).toThrow('Missing or ambiguous');
    expect(() => resolveLocalGltfFile([entry, image, new File([], image.name)], 'textures/base%20color.png', entry)).toThrow('ambiguous');
    expect(() => resolveLocalGltfFile([entry], 'https://example.com/model.bin', entry)).toThrow('not allowed');
  });

  it('uses exact folder paths when textures share a basename', () => {
    const entry = new File([], 'scene.gltf');
    const first = new File([], 'color.png');
    const second = new File([], 'color.png');
    Object.defineProperty(entry, 'webkitRelativePath', { value: 'model/scene.gltf' });
    Object.defineProperty(first, 'webkitRelativePath', { value: 'model/first/color.png' });
    Object.defineProperty(second, 'webkitRelativePath', { value: 'model/second/color.png' });
    expect(resolveLocalGltfFile([entry, first, second], 'second/color.png', entry)).toBe(second);
  });

  it('resolves a unique basename after restoring bundled folder paths as file names', () => {
    const entry = new File([], 'model/scene.gltf');
    const resource = new File([], 'model/other/geometry.bin');
    expect(resolveLocalGltfFile([entry, resource], 'textures/geometry.bin', entry)).toBe(resource);
  });

  it('imports GLB geometry, transforms, mirrored winding, shared materials and generated XML', async () => {
    vi.stubGlobal('document', { baseURI: 'http://localhost/app/' });
    const scene = await importLocalGltf([glb()]);
    try {
      expect(scene.options.imported?.scene.materials).toHaveLength(1);
      const geometries = [...scene.options.imported!.scene.prims.values()].filter(prim => prim.typeName === 'Mesh');
      expect(geometries).toHaveLength(2);
      const source = scene.options.imported!.meshSource;
      expect(source.meshFor(geometries[0]!.path)?.points).toEqual([2, 0, 0, 3, 0, 0, 2, 1, 0]);
      expect(source.meshFor(geometries[1]!.path)?.faceVertexIndices).toEqual([0, 2, 1]);
      const xml = [...scene.materialTexts.values()][0]!;
      expect(xml).toContain('gltf_pbr');
      expect(xml).toContain('Copper');
      expect(xml).toContain('value="0.9"');
      expect(scene.warnings.length).toBeGreaterThan(0);
    } finally { scene.dispose(); }
  });

  it('plays node animations as xformOp time samples with local geometry', async () => {
    vi.stubGlobal('document', { baseURI: 'http://localhost/app/' });
    const scene = await importLocalGltf([glb(true)]);
    try {
      const asset = scene.options.imported!.scene;
      expect(asset.stage.endTimeCode).toBe(60);
      const animated = [...asset.prims.values()].find(prim => prim.xformOps.some(op => op.timeSamples));
      expect(animated?.xformOps[0]?.timeSamples).toHaveLength(2);
      const mesh = [...asset.prims.values()].find(prim => prim.typeName === 'Mesh')!;
      expect(scene.options.imported!.meshSource.meshFor(mesh.path)?.points).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    } finally { scene.dispose(); }
  });

  it('rejects multiple scene entries or missing glTF binary buffers explicitly', async () => {
    await expect(importLocalGltf([glb(), glb()])).rejects.toThrow('exactly one');
    const { json } = fixture('missing.bin');
    await expect(importLocalGltf([new File([JSON.stringify(json)], 'scene.gltf')])).rejects.toThrow('Missing or ambiguous');
  });

  it('loads a served catalog GLB and keeps its scene URL for device recovery', async () => {
    vi.stubGlobal('document', { baseURI: 'http://localhost/app/' });
    const file = glb();
    const fetch = vi.fn(async () => new Response(await file.arrayBuffer()));
    vi.stubGlobal('fetch', fetch);
    const url = 'http://localhost/app/scenes/pathtracer/fixture.glb';
    const imported = await importLocalGltf([], undefined, url);
    try {
      expect(fetch).toHaveBeenCalledWith(url);
      expect(imported.entry).toBe(url);
      expect(imported.options.imported?.scene.materials).toHaveLength(1);
      expect(imported.materialTexts.size).toBe(1);
    } finally { imported.dispose(); }
  });

  it('reports a missing served catalog asset explicitly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(importLocalGltf([], undefined, 'http://localhost/missing.gltf')).rejects.toThrow('HTTP 404');
  });
});
