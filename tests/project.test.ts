import { describe, expect, it } from 'vitest';
import { decodeProject, encodeProject, projectCamera, restoreCamera, type Project } from '../src/project.ts';
import { OrbitCamera } from '../src/scene/orbit-camera.ts';
import { importUsdaLayer } from '../src/render/usd-scene-assets.ts';
import { exportGeneralSceneIdentityManifest, importGeneralSceneGraph, restoreGeneralSceneIdentityManifest } from '../src/materialx/scene-graph-general.ts';

function project(): Project {
  const orbit = OrbitCamera.fromEyeTarget([3, 4, 5], [0, 0, 0], 1);
  orbit.distance = 2;
  return {
    format: 'materialx-webgpu-project', version: 1, script: 'ball = new Sphere();',
    stage: { usda: '#usda 1.0\ndef Xform "World" { def Sphere "ball" {} }', materials: [] },
    overrides: [], materials: [],
    scene: { time: 4, camera: projectCamera(orbit),
      cameraViews: [{ name: 'Front', pose: projectCamera(orbit) }],
      cameraKeyframes: [{ time: 0, pose: projectCamera(orbit) },
        { time: 24, pose: { ...projectCamera(orbit), eye: [0, 4, 5] } }],
      transforms: [['/World/ball', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]]],
      visibility: [['/World/ball', false]], lights: [] },
    settings: { backend: 'pathtracing', rasterQuality: 'reference', depth: 8, denoise: true, adaptive: true,
      view: 'normal', limits: { stopOnConvergence: true, timeBudgetSeconds: 30, targetRelativeError: 0.1 },
      environmentEnabled: true, paused: true, exposure: 2, tonemap: 'reinhard', temporalHistory: 0 },
    shaders: { image: { exposure: 1, contrast: 1, saturation: 1, vignette: 0 } },
    resolution: 512, memoryBudget: 1048576, objectPath: '/World/ball',
  };
}

describe('single-file project', () => {
  it('preserves scene graph identities and layout, and rejects metadata from another script', () => {
    const value = project();
    const graph = importGeneralSceneGraph(value.script);
    value.sceneGraph = { identity: exportGeneralSceneIdentityManifest(graph), positions: [['ball', 120, 45]] };
    const restored = decodeProject(encodeProject(value));
    expect(restored.sceneGraph).toEqual(value.sceneGraph);
    expect(restoreGeneralSceneIdentityManifest(restored.script, restored.sceneGraph!.identity).nodes.map(node => node.id))
      .toEqual(graph.nodes.map(node => node.id));
    expect(() => encodeProject({ ...value, script: 'ball = new Cube();' })).toThrow('ne correspond pas au script');
    expect(() => encodeProject({ ...value, sceneGraph: { ...value.sceneGraph!, positions: [['missing', 0, 0]] } }))
      .toThrow('Disposition du graphe');
  });

  it('round-trips editable stage, script, scene overrides, camera and render settings', async () => {
    const original = project();
    original.settings = { ...original.settings, fireflyClamp: 8.5 };
    const restored = decodeProject(encodeProject(original));
    expect(restored).toEqual(original);
    const imported = await importUsdaLayer('mem:/scene.usda', restored.stage.usda, new Map(restored.stage.materials));
    expect(imported.scene.prims.has('/World/ball')).toBe(true);
    const camera = restoreCamera(restored.scene.camera, 1);
    expect(camera.eye).toEqual(original.scene.camera.eye);
    expect(camera.distance).toBe(2);
    expect(camera.projection).toBe('orthographic');
  });

  it('rejects invalid firefly thresholds in projects', () => {
    const value = project();
    for (const fireflyClamp of [-1, NaN, Infinity, 1e100]) {
      expect(() => encodeProject({ ...value, settings: { ...value.settings, fireflyClamp } })).toThrow();
    }
  });

  it('accepts embedded MaterialX references but rejects missing assets and textures', () => {
    const value = project();
    value.stage.usda += '\ndef Material "M" (\n    prepend references = @./M.mtlx@</MaterialX/Materials/M>\n) {}';
    value.stage.materials.push(['./M.mtlx', '<materialx><surfacematerial name="M" /></materialx>']);
    expect(decodeProject(encodeProject(value)).stage.materials).toEqual(value.stage.materials);
    value.stage.materials = [];
    expect(() => encodeProject(value)).toThrow('dépendance USD');
    value.stage.materials = [['./M.mtlx', '<materialx><input name="file" type="filename" value="texture.png"/></materialx>']];
    expect(() => encodeProject(value)).toThrow('dépendances MaterialX');
    value.stage.materials = [['./M.mtlx', '<materialx><xi:include href="other.mtlx"/></materialx>']];
    expect(() => encodeProject(value)).toThrow('dépendances MaterialX');
    value.stage.materials = [['./M.mtlx', '<materialx/>']];
    expect(() => encodeProject({ ...value, stage: { ...value.stage, usda: 'asset texture = @./M.mtlx@' } })).toThrow('dépendance USD');
    value.overrides = [['/World/ball', { materialName: 'M', xml: '<materialx><image><input type="filename" value="map.png"/></image></materialx>' }]];
    expect(() => encodeProject(value)).toThrow('dépendances MaterialX');
  });

  it('round-trips lens settings and rejects invalid or unsupported project cameras', () => {
    const value = project();
    value.shaders.image = { exposure: 0, contrast: 1, saturation: 1, vignette: 0,
      projection: 'fisheye', apertureRadius: 0.1, focusDistance: 4, bokehBlades: 6, bokehRotation: 20,
      toon: true, toonLevels: 5, outlineStrength: 0.8, outlineThreshold: 0.2 };
    expect(decodeProject(encodeProject(value)).shaders.image).toEqual(value.shaders.image);
    expect(() => encodeProject({ ...value, settings: { ...value.settings, backend: 'raster' } })).toThrow('lentille incompatible');
    expect(() => decodeProject(JSON.stringify({ ...value, settings: { ...value.settings, backend: 'disney' } })))
      .toThrow('moteur Disney a été supprimé');
    value.shaders.image.toonLevels = 1;
    expect(() => encodeProject(value)).toThrow('post-traitement invalide');
    value.shaders.image.toonLevels = 5;
    value.shaders.image.focusDistance = 0;
    expect(() => encodeProject(value)).toThrow('lentille invalide');
  });

  it('validates persisted camera view names and strictly ordered keyframes', () => {
    const value = project();
    value.scene.cameraViews!.push({ name: 'Front', pose: projectCamera(OrbitCamera.fromEyeTarget([1, 0, 5], [0, 0, 0], 1)) });
    expect(() => encodeProject(value)).toThrow('vues de caméra');
    value.scene.cameraViews = [{ name: 'Front', pose: value.scene.camera }];
    value.scene.cameraKeyframes = [
      { time: 4, pose: value.scene.camera },
      { time: 4, pose: value.scene.camera },
    ];
    expect(() => encodeProject(value)).toThrow('animation de caméra');
  });

  it('rejects unknown versions, malformed data and runtime objects', () => {
    expect(() => decodeProject('{')).toThrow('JSON invalide');
    expect(() => decodeProject(JSON.stringify({ ...project(), version: 3 }))).toThrow('version');
    expect(() => decodeProject(JSON.stringify({ ...project(), scene: { ...project().scene, transforms: [['p', [1]]] } }))).toThrow('scène invalides');
    expect(() => decodeProject(JSON.stringify({ ...project(), materials: [['p', { version: 1, graph: { nodes: [{ id: 'a', inputs: [null] }], terminals: [] }, surface: { inputs: [] }, parameters: [] }]] }))).toThrow();
    expect(() => encodeProject({ ...project(), shaders: { image: new Map() as never } })).toThrow('runtime');
    expect(() => encodeProject({ ...project(), scene: { ...project().scene, time: NaN } })).toThrow('non fini');
  });

  it('validates portable source manifests and retains version 1 compatibility', () => {
    const original = project();
    expect(decodeProject(encodeProject(original))).toEqual(original);
    const source = { kind: 'gltf' as const, entry: 'model/scene.gltf',
      files: [{ path: 'model/scene.gltf', data: 'data:application/octet-stream;base64,e30=' }] };
    const portable: Project = { ...original, version: 2, source };
    expect(decodeProject(encodeProject(portable)).source).toEqual(source);
    expect(() => encodeProject({ ...portable, source: { ...source, files: [] } })).toThrow('glTF');
    expect(() => encodeProject({ ...portable, source: { ...source, files: [{ path: '../scene.gltf', data: source.files[0]!.data }] } })).toThrow('glTF');
    expect(() => encodeProject({ ...portable, source: { ...source, files: [{ ...source.files[0]!, data: 'data:application/octet-stream;base64,!' }] } })).toThrow('glTF');
    expect(() => encodeProject({ ...portable, source: { kind: 'external', url: 'blob:invalid' } })).toThrow('externe');
    expect(() => encodeProject({ ...portable, source: { kind: 'external', url: 'https://user:pass@example.com/scene.usda' } })).toThrow('externe');
  });

  it('validates a large embedded file without overflowing the regular expression stack', () => {
    const data = `data:application/octet-stream;base64,${'A'.repeat(10_000_000)}`;
    const value: Project = { ...project(), version: 2,
      source: { kind: 'gltf', entry: 'scene.glb', files: [{ path: 'scene.glb', data }] } };
    expect(decodeProject(encodeProject(value)).source?.kind).toBe('gltf');
  });
});
