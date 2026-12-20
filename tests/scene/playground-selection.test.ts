import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importUsdStage } from '../../src/usd/importer.ts';
import { importLights } from '../../src/usd/lights.ts';
import { importCameras } from '../../src/usd/cameras.ts';

describe('Playground selection composition', () => {
  it('binds the ceramic mug base color to its texture without a conflicting duplicate input', () => {
    const material = readFileSync('scenes\\OpenPBRShaderPlayground\\mug_grp\\materials\\ceramicMug.mtlx', 'utf8');
    const inputs = [...material.matchAll(/<input\s+name="base_color"[^>]*\/>/g)].map(match => match[0]);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toContain('nodename="BaseColor"');
  });

  it('composes the second selection with the airplane tape and masks unselected airplane branches', async () => {
    const root = 'scenes\\OpenPBRShaderPlayground\\';
    const scene = await importUsdStage('playground_selection_2.usda', {
      reader: { read: async uri => readFileSync(root + uri.replaceAll('/', '\\'), 'utf8') },
    });
    expect(scene.stage.subLayers).toHaveLength(6);
    for (const group of ['chairB_grp', 'plane_grp', 'mug_grp', 'paintSpill_scrnRT_grp', 'powerPlug_grp', 'outlet_grp']) {
      expect(scene.prims.get(`/World/${group}`)?.references).toHaveLength(1);
    }
    for (const group of ['mainBody_grp', 'plasticCaps_grp', 'tape_grp']) {
      const prim = scene.prims.get(`/World/plane_grp/${group}`);
      expect(prim, group).toBeDefined();
      expect(prim!.attributes.get('visibility')?.value).not.toBe('invisible');
    }
    for (const group of ['pencils_grp', 'cardboard_grp', 'hotglue_grp', 'lids_grp']) {
      expect(scene.prims.get(`/World/plane_grp/${group}`)?.attributes.get('visibility')?.value).toBe('invisible');
    }
    expect(scene.prims.get('/World/tape_grp')?.references ?? []).toHaveLength(0);
    expect(importLights(scene)).toHaveLength(6);
    expect(scene.prims.has('/World/Looks')).toBe(true);
  });

  it('composes nine original groups and materials with a single shared lighting rig', async () => {
    const root = 'scenes\\OpenPBRShaderPlayground\\';
    const scene = await importUsdStage('playground_selection.usda', {
      reader: { read: async uri => readFileSync(root + uri.replaceAll('/', '\\'), 'utf8') },
    });
    const groups = [
      'chairA_grp', 'tube_grp', 'orangeJuice_grp', 'meetMAT_grp', 'paintSpill_grp',
      'masonJar_grp', 'paintBrushes_grp', 'paper_grp', 'dresser_grp',
    ];
    expect(scene.stage.defaultPrim).toBe('World');
    expect(scene.stage.metersPerUnit).toBe(0.01);
    expect(scene.stage.upAxis).toBe('Y');
    expect(scene.stage.subLayers).toHaveLength(9);
    for (const group of groups) {
      const prim = scene.prims.get(`/World/${group}`);
      expect(prim, group).toBeDefined();
      expect(prim!.references).toHaveLength(1);
      expect(prim!.references[0]!.assetPath).toContain(`${group}_geometry.usda`);
    }
    expect(importLights(scene)).toHaveLength(6);
    expect(scene.prims.has('/World/Looks')).toBe(true);
  });

  it('composes the site view with its calibrated 16:9 camera as the scene camera', async () => {
    const root = 'scenes\\OpenPBRShaderPlayground\\';
    const scene = await importUsdStage('playground_site_view.usda', {
      reader: { read: async uri => readFileSync(root + uri.replaceAll('/', '\\'), 'utf8') },
    });
    expect(scene.stage.subLayers).toHaveLength(25);
    for (const group of ['chairA_grp', 'chairB_grp', 'plane_grp', 'mug_grp', 'orangeJuice_grp', 'wallsFloor_grp']) {
      expect(scene.prims.get(`/World/${group}`)?.references, group).toHaveLength(1);
    }
    for (const group of ['sneakers_grp', 'crmpledPaper_grp']) expect(scene.prims.has(`/World/${group}`)).toBe(false);
    expect(importLights(scene)).toHaveLength(6);
    const cameras = importCameras(scene);
    expect(cameras.map(camera => camera.path)).toEqual(['/World/siteCam']);
    expect(cameras[0]!.aspectRatio).toBeCloseTo(16 / 9, 4);
    expect(cameras[0]!.focalLength).toBeCloseTo(52.061, 3);
    expect(cameras[0]!.exposure).toBe(-1);
    expect(cameras[0]!.transform[12]).toBeCloseTo(30.55, 2);
  });
});
