import { encodePng } from '../../scripts/png.mjs';

export function reconstructionGlb(ids = ['objet1'], mutate = () => {}) {
  const png = encodePng(2, 2, new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
  ]));
  const geometry = Buffer.from(new Float32Array([
    -0.5, 0, 0, 0.5, 0, 0, 0, 1, 0,
    0, 0, 1, 0, 0.5, 1,
  ]).buffer);
  const binary = Buffer.alloc(Math.ceil((geometry.length + png.length) / 4) * 4);
  geometry.copy(binary);
  png.copy(binary, geometry.length);
  const gltf = {
    asset: { version: '2.0', generator: 'P36 test fixture, not an inference result' },
    scene: 0, scenes: [{ nodes: ids.map((_, index) => index) }],
    nodes: ids.map((name, index) => ({ name, mesh: 0, translation: [index * 1.5, 0, 0] })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    materials: [{ name: 'GeneratedAtlas', doubleSided: true, pbrMetallicRoughness: {
      baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1,
    } }],
    textures: [{ source: 0 }], images: [{ bufferView: 2, mimeType: 'image/png' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-0.5, 0, 0], max: [0.5, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 24 },
      { buffer: 0, byteOffset: geometry.length, byteLength: png.length },
    ],
    buffers: [{ byteLength: binary.length }],
  };
  mutate(gltf);
  const text = Buffer.from(JSON.stringify(gltf));
  const json = Buffer.alloc(Math.ceil(text.length / 4) * 4, 32);
  text.copy(json);
  const bytes = Buffer.alloc(28 + json.length + binary.length);
  bytes.write('glTF', 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(json.length, 12);
  bytes.writeUInt32LE(0x4e4f534a, 16);
  json.copy(bytes, 20);
  bytes.writeUInt32LE(binary.length, 20 + json.length);
  bytes.writeUInt32LE(0x004e4942, 24 + json.length);
  binary.copy(bytes, 28 + json.length);
  return bytes;
}
