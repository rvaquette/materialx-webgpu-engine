import { LoadingManager, Mesh, MeshBasicMaterial, MeshStandardMaterial, MeshPhysicalMaterial, SkinnedMesh, InstancedMesh, PerspectiveCamera, OrthographicCamera, Light, Texture, type BufferAttribute, type InterleavedBufferAttribute, type Material, type Object3D } from 'three';
import { GLTFLoader, type GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { extractMesh } from '../geometry/external-mesh.ts';
import type { RawMesh } from '../geometry/prepare.ts';
import type { SceneLoadOptions } from '../render/usd-scene-assets.ts';
import type { ScenePrim, SceneAsset, TimeSample, XformOp } from './types.ts';
import { gltfMaterialToMaterialX } from './gltf-materialx.ts';

export interface LocalGltfScene {
  entry: string;
  name: string;
  options: SceneLoadOptions;
  warnings: readonly string[];
  materialTexts: ReadonlyMap<string, string>;
  localFiles?: { entry: File; files: readonly File[] };
  dispose(): void;
}

/** Match local resources by relative path; never fetch missing dependencies remotely. */
export function resolveLocalGltfFile(files: readonly File[], uri: string, entry: File): File {
  const pathOf = (file: File): string => (file.webkitRelativePath || file.name).replaceAll('\\', '/');
  const entryPath = pathOf(entry);
  const normalized = decodeURIComponent(new URL(uri, `https://local.invalid/${entryPath}`).pathname).slice(1);
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri) && !uri.startsWith('https://local.invalid/')) {
    throw new Error(`External glTF resource is not allowed in a local import: ${uri}`);
  }
  const exact = files.filter(file => pathOf(file) === normalized);
  if (exact.length === 1) return exact[0]!;
  const basename = normalized.split('/').at(-1);
  const matches = files.filter(file => pathOf(file).split('/').at(-1) === basename);
  if (matches.length !== 1) throw new Error(`Missing or ambiguous glTF resource: ${uri}. Select its .bin and texture files, or select the containing folder.`);
  return matches[0]!;
}

const prim = (path: string, typeName: string): ScenePrim => ({
  path, name: path.split('/').at(-1)!, typeName, specifier: 'def',
  apiSchemas: [], inherits: [], references: [], payloads: [],
  attributes: new Map(), relationships: new Map(), xformOps: [], children: [],
});

/** Time codes per second of imported glTF animations (glTF times are in seconds). */
const GLTF_TIME_CODES_PER_SECOND = 30;

type NodeChannel = 'translation' | 'rotation' | 'scale';
type NodeTracks = Partial<Record<NodeChannel, TimeSample[]>>;

interface GltfAnimationJson {
  channels: Array<{ sampler: number; target: { node?: number; path: string } }>;
  samplers: Array<{ input: number; output: number; interpolation?: string }>;
}

/**
 * Reads the translation/rotation/scale channels of the first glTF animation as USD time samples per node.
 * Rotations become `orient` quaternions (w, x, y, z) so that scene/time.ts interpolates them spherically.
 */
async function readNodeAnimation(
  parser: GLTFParser, warn: (message: string) => void,
): Promise<{ tracks: Map<Object3D, NodeTracks>; endTime: number } | undefined> {
  const json: unknown = parser.json;
  const animations = (typeof json === 'object' && json !== null && 'animations' in json && Array.isArray(json.animations)
    ? json.animations : []) as GltfAnimationJson[];
  if (!animations.length) return undefined;
  if (animations.length > 1) warn(`Only the first of ${animations.length} glTF animations is played.`);
  const tracks = new Map<Object3D, NodeTracks>();
  const read = (attribute: BufferAttribute | InterleavedBufferAttribute, components: number, index: number): number[] =>
    Array.from({ length: components }, (_, i) => [attribute.getX, attribute.getY, attribute.getZ, attribute.getW][i]!.call(attribute, index));
  let endTime = 0;
  for (const channel of animations[0]!.channels) {
    const path = channel.target.path;
    if (channel.target.node === undefined) continue;
    if (path !== 'translation' && path !== 'rotation' && path !== 'scale') {
      warn(`glTF animation of "${path}" is not supported and is ignored.`);
      continue;
    }
    const sampler = animations[0]!.samplers[channel.sampler];
    if (!sampler) continue;
    const [input, output, node] = await Promise.all([
      parser.getDependency('accessor', sampler.input), parser.getDependency('accessor', sampler.output),
      parser.getDependency('node', channel.target.node),
    ]) as [BufferAttribute, BufferAttribute, Object3D];
    const components = path === 'rotation' ? 4 : 3;
    const cubic = sampler.interpolation === 'CUBICSPLINE';
    if (cubic) warn('glTF cubic-spline animation is approximated by linear interpolation between its keyframe values.');
    const samples: TimeSample[] = [];
    for (let i = 0; i < input.count; i++) {
      const time = input.getX(i) * GLTF_TIME_CODES_PER_SECOND;
      const value = read(output, components, cubic ? i * 3 + 1 : i);
      const converted = path === 'rotation' ? [value[3]!, value[0]!, value[1]!, value[2]!] : value;
      // STEP holds the previous value until just before the next key.
      const previous = samples.at(-1);
      if (sampler.interpolation === 'STEP' && previous && Array.isArray(previous.value)) {
        samples.push({ time: time - 1e-4, value: previous.value });
      }
      samples.push({ time, value: converted });
      endTime = Math.max(endTime, time);
    }
    const entry = tracks.get(node) ?? {};
    entry[path] = samples;
    tracks.set(node, entry);
  }
  return tracks.size ? { tracks, endTime } : undefined;
}

export async function importLocalGltf(files: readonly File[], entryFile?: File, sourceUrl?: string): Promise<LocalGltfScene> {
  const entries = files.filter(file => /\.(glb|gltf)$/i.test(file.name));
  const entry = sourceUrl ? new File([], decodeURIComponent(new URL(sourceUrl).pathname.split('/').at(-1)!))
    : entryFile ?? (entries.length === 1 ? entries[0] : undefined);
  if (!entry || (!sourceUrl && !files.includes(entry))) throw new Error('Select exactly one .glb or .gltf scene and its resources.');
  const urls: string[] = [];
  const warnings = new Set<string>();
  const warn = (message: string): void => { warnings.add(message); };
  const blobUrl = (blob: Blob): string => {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    return url;
  };
  const dispose = (): void => { for (const url of urls) URL.revokeObjectURL(url); urls.length = 0; };
  const resources = new Map<File, string>();
  let resourceError: Error | undefined;
  const manager = new LoadingManager();
  manager.onError = uri => { resourceError = new Error(`Failed to load glTF resource: ${uri}`); };
  manager.setURLModifier(uri => {
    // GLTFLoader creates its own blob URLs for embedded GLB images.
    if (uri.startsWith('data:') || uri.startsWith('blob:')) return uri;
    if (sourceUrl) return uri;
    let file: File;
    try { file = resolveLocalGltfFile(files, uri, entry); }
    catch (error) {
      resourceError = error instanceof Error ? error : new Error(String(error));
      throw error;
    }
    let url = resources.get(file);
    if (!url) { url = blobUrl(file); resources.set(file, url); }
    return url;
  });
  let gltf: Awaited<ReturnType<GLTFLoader['parseAsync']>> | undefined;
  try {
    let bytes: ArrayBuffer;
    if (sourceUrl) {
      const response = await fetch(sourceUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${sourceUrl}`);
      bytes = await response.arrayBuffer();
    } else {
      bytes = await entry.arrayBuffer();
    }
    gltf = await new GLTFLoader(manager).parseAsync(bytes, sourceUrl ? new URL('.', sourceUrl).href : '');
    if (resourceError) throw resourceError;
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const animation = await readNodeAnimation(gltf.parser, warn);
    if (gltf.animations.length && !animation) warn('Animations are not played; the scene uses its initial static pose.');
    warn('Materials use MaterialX gltf_pbr; the engine BRDF and transmission implementation is not an exact glTF reference.');
    const json: unknown = gltf.parser.json;
    if (typeof json === 'object' && json !== null && 'extensionsUsed' in json && Array.isArray(json.extensionsUsed)) {
      const supported = new Set(['KHR_materials_clearcoat', 'KHR_materials_transmission', 'KHR_materials_ior', 'KHR_texture_transform', 'KHR_materials_specular', 'KHR_materials_sheen', 'KHR_materials_emissive_strength', 'KHR_materials_dispersion', 'KHR_materials_iridescence']);
      for (const extension of json.extensionsUsed) {
        if (typeof extension === 'string' && !supported.has(extension)) warn(`${extension}: support may be partial or absent in the gltf_pbr conversion.`);
      }
    }
    const textureCache = new Map<Texture, Map<number, Promise<string>>>();
    const exportTexture = (texture: Texture, channel?: number): Promise<string> => {
      let channels = textureCache.get(texture);
      if (!channels) { channels = new Map(); textureCache.set(texture, channels); }
      const key = channel ?? -1;
      let result = channels.get(key);
      if (!result) {
        result = (async () => {
          const image: unknown = texture.image;
          if (!(typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) && !(image instanceof HTMLImageElement) && !(image instanceof HTMLCanvasElement)) {
            throw new Error(`Unsupported decoded glTF texture: ${texture.name}`);
          }
          const canvas = document.createElement('canvas');
          canvas.width = image.width; canvas.height = image.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Cannot decode glTF textures: no 2D canvas context.');
          ctx.drawImage(image, 0, 0);
          if (channel !== undefined) {
            const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
            for (let i = 0; i < pixels.data.length; i += 4) {
              const value = pixels.data[i + channel]!;
              pixels.data[i] = value; pixels.data[i + 1] = value; pixels.data[i + 2] = value; pixels.data[i + 3] = 255;
            }
            ctx.putImageData(pixels, 0, 0);
          }
          const blob = await new Promise<Blob>((done, reject) => canvas.toBlob(blob => blob ? done(blob) : reject(new Error('Failed to encode glTF texture.')), 'image/png'));
          return blobUrl(blob);
        })();
        channels.set(key, result);
      }
      return result;
    };
    const entryUri = sourceUrl ?? new URL(`./__local_gltf__/${crypto.randomUUID()}/scene.usda`, document.baseURI).href;
    const materialTexts = new Map<string, string>();
    const materialPaths = new Map<Material, string>();
    const scene: SceneAsset = {
      entry: entryUri, stage: {
        defaultPrim: 'World', upAxis: 'Y', metersPerUnit: 1, subLayers: [],
        ...(animation ? { startTimeCode: 0, endTimeCode: animation.endTime, timeCodesPerSecond: GLTF_TIME_CODES_PER_SECOND } : {}),
      },
      prims: new Map(), roots: ['/World'], materials: [],
    };
    const prims = new Map<string, ScenePrim>();
    const meshes = new Map<string, RawMesh>();
    const materials: SceneAsset['materials'][number][] = [];
    const world = prim('/World', 'Xform');
    prims.set('/', { ...prim('/', 'Scope'), children: ['/World'] });
    prims.set('/World', world);
    // Animated scenes keep the node hierarchy as Xform prims; static scenes bake each mesh into world space.
    const childPaths = new Map<string, string[]>();
    const xformPaths = new Map<Object3D, string>();
    const addChild = (parent: string, child: string): void => {
      childPaths.set(parent, [...childPaths.get(parent) ?? [], child]);
    };
    const nodePath = (object: Object3D): string => {
      if (object === root || !object.parent) return '/World';
      let path = xformPaths.get(object);
      if (path) return path;
      const parent = nodePath(object.parent);
      path = `${parent}/Node_${xformPaths.size}_${object.name.replace(/[^A-Za-z0-9_]/g, '_') || 'unnamed'}`;
      xformPaths.set(object, path);
      const tracks = animation!.tracks.get(object);
      const ops: XformOp[] = [];
      const { position, quaternion, scale } = object;
      if (tracks?.translation || position.lengthSq() > 0) {
        ops.push({ op: 'xformOp:translate', typeName: 'double3', value: [position.x, position.y, position.z], invert: false,
          ...(tracks?.translation ? { timeSamples: tracks.translation } : {}) });
      }
      if (tracks?.rotation || quaternion.w !== 1) {
        ops.push({ op: 'xformOp:orient', typeName: 'quatf', value: [quaternion.w, quaternion.x, quaternion.y, quaternion.z], invert: false,
          ...(tracks?.rotation ? { timeSamples: tracks.rotation } : {}) });
      }
      if (tracks?.scale || scale.x !== 1 || scale.y !== 1 || scale.z !== 1) {
        ops.push({ op: 'xformOp:scale', typeName: 'float3', value: [scale.x, scale.y, scale.z], invert: false,
          ...(tracks?.scale ? { timeSamples: tracks.scale } : {}) });
      }
      prims.set(path, { ...prim(path, 'Xform'), xformOps: ops });
      addChild(parent, path);
      return path;
    };
    const meshNodes: Mesh[] = [];
    root.traverse(node => {
      if (node instanceof Mesh) meshNodes.push(node);
      else if (node instanceof PerspectiveCamera || node instanceof OrthographicCamera) warn(`Camera ${node.name || node.type}: the viewer uses automatic framing instead of the glTF camera.`);
      else if (node instanceof Light) warn(`Light ${node.name || node.type}: glTF punctual lights are not imported; the viewer uses its default environment.`);
    });
    for (const node of meshNodes) {
      if (node instanceof SkinnedMesh || node instanceof InstancedMesh || node.geometry.morphAttributes.position?.length) {
        throw new Error(`Skinned, morphed or GPU-instanced meshes are not supported: ${node.name}`);
      }
      if (node.geometry.hasAttribute('color')) warn(`${node.name}: vertex colors are not applied to the MaterialX material.`);
      let visible = true;
      for (let ancestor: typeof node.parent = node; ancestor; ancestor = ancestor.parent) visible = visible && ancestor.visible;
      if (!visible) continue;
      const nodeMaterials = Array.isArray(node.material) ? node.material : [node.material];
      const groups = Array.isArray(node.material) ? node.geometry.groups : [{ start: 0, count: node.geometry.index?.count ?? node.geometry.getAttribute('position').count, materialIndex: 0 }];
      if (!groups.length) throw new Error(`Missing material groups: ${node.name}`);
      for (const group of groups) {
        if (!group.count) continue;
        let material = nodeMaterials[group.materialIndex ?? 0];
        if (!material) throw new Error(`Missing material for mesh ${node.name}`);
        const originalMaterial = material;
        if (material instanceof MeshBasicMaterial) {
          warn(`${node.name}: unlit material is approximated by a lit gltf_pbr material.`);
          const lit = new MeshStandardMaterial({ color: material.color, map: material.map, transparent: material.transparent, opacity: material.opacity, alphaTest: material.alphaTest });
          lit.name = material.name; material = lit;
        }
        let materialPath = materialPaths.get(originalMaterial);
        if (!materialPath) {
          const name = `material_${materialPaths.size}_${material.name.replace(/[^A-Za-z0-9_]/g, '_') || 'default'}`;
          materialPath = `/World/Looks/${name}`;
          const assetPath = new URL(`${name}.mtlx`, entryUri).href;
          materialTexts.set(assetPath, await gltfMaterialToMaterialX(material, name, exportTexture, warn));
          materialPaths.set(originalMaterial, materialPath);
          prims.set(materialPath, prim(materialPath, 'Material'));
          materials.push({ primPath: materialPath, assetPath, referencedPrimPath: `/MaterialX/Materials/${name}`, materialName: name });
        }
        const path = `${animation ? nodePath(node) : '/World'}/Mesh_${meshes.size}_${node.name.replace(/[^A-Za-z0-9_]/g, '_') || 'unnamed'}`;
        const geometry = node.geometry.clone();
        const index = node.geometry.index;
        geometry.setIndex(Array.from({ length: group.count }, (_, i) => index ? index.getX(group.start + i) : group.start + i));
        const mesh = new Mesh(geometry, material);
        if (!animation) {
          mesh.matrix.copy(node.matrixWorld);
          mesh.matrixAutoUpdate = false;
        }
        try {
          meshes.set(path, extractMesh(mesh, undefined, diagnostic => warn(diagnostic.message), true));
        } finally { geometry.dispose(); }
        prims.set(path, { ...prim(path, 'Mesh'), materialBinding: { target: materialPath },
          mesh: { subdivisionScheme: 'none', primvars: [{ name: 'st', typeName: 'texCoord2f[]', interpolation: 'vertex' }] } });
        if (animation) addChild(nodePath(node), path);
        if (!node.geometry.hasAttribute('uv') && material instanceof MeshStandardMaterial &&
          (material.map || material.metalnessMap || material.roughnessMap)) {
          warn(`${node.name}: textured material has no UV0; textures use the engine's default UV.`);
        }
      }
    }
    if (!meshes.size) throw new Error('No supported triangle meshes found in the glTF scene.');
    prims.set('/World/Looks', { ...prim('/World/Looks', 'Scope'), children: [...materialPaths.values()] });
    for (const [path, children] of childPaths) {
      if (path !== '/World') prims.set(path, { ...prims.get(path)!, children });
    }
    prims.set('/World', { ...world, children: ['/World/Looks', ...(animation ? childPaths.get('/World') ?? [] : meshes.keys())] });
    const imported = { scene: { ...scene, prims, materials }, meshSource: { meshFor: (path: string) => meshes.get(path) }, materialTexts };
    return { entry: entryUri, name: entry.name, options: { imported }, warnings: [...warnings], materialTexts,
      ...(!sourceUrl ? { localFiles: { entry, files: [entry, ...[...resources.keys()].filter(file => file !== entry)] } } : {}),
      dispose };
  } catch (error) {
    dispose();
    throw error;
  } finally {
    const images = new Set<ImageBitmap>();
    gltf?.scene.traverse(node => {
      if (!(node instanceof Mesh)) return;
      node.geometry.dispose();
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        if (material instanceof MeshStandardMaterial || material instanceof MeshPhysicalMaterial || material instanceof MeshBasicMaterial) {
          for (const value of Object.values(material)) if (value instanceof Texture) {
            const image: unknown = value.image;
            if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) images.add(image);
            value.dispose();
          }
        }
        material.dispose();
      }
    });
    for (const image of images) image.close();
  }
}
