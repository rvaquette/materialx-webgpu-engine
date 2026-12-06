import { describe, expect, it } from 'vitest';
import { importUsdStage } from '../../src/usd/importer.ts';
import { importLights } from '../../src/usd/lights.ts';
import { changeSceneLight, mergeSceneAddition, removeScenePrim, sceneAdditionUsda } from '../../src/scene/structural-edit.ts';

const parse = (text: string) => importUsdStage('scene.usda', { reader: { read: async () => text } });

describe('scene structure edits', () => {
  it('adds actual primitive/light prims without changing the imported root transform and deletes their prims', async () => {
    const source = await parse(`#usda 1.0
def Xform "World" {
 double3 xformOp:translate = (2, 3, 4)
 uniform token[] xformOpOrder = ["xformOp:translate"]
 def Sphere "Original" { double radius = 2 }
}`);
    const addition = await parse(sceneAdditionUsda({ kind: 'add', type: 'RectLight', name: 'Panel' }));
    const combined = mergeSceneAddition(source, addition);
    expect(combined.prims.get('/World')?.xformOps).toEqual(source.prims.get('/World')?.xformOps);
    expect(combined.prims.get('/World/Original')).toBe(source.prims.get('/World/Original'));
    expect(importLights(combined)[0]).toMatchObject({ path: '/World/Panel', type: 'rect', width: 1, height: 1 });
    const edited = changeSceneLight(combined, { kind: 'light', path: '/World/Panel', input: 'width', value: 3 });
    expect(importLights(edited)[0]?.width).toBe(3);
    const removed = removeScenePrim(edited, '/World/Panel');
    expect(removed.prims.has('/World/Panel')).toBe(false);
    expect(removed.prims.get('/World')?.children).not.toContain('/World/Panel');
    expect(importLights(removed)).toEqual([]);
    expect(() => mergeSceneAddition(combined, addition)).toThrow('existe déjà');
    expect(() => removeScenePrim(source, '/World')).toThrow('non supprimable');
  });

  it('refuses deletion of a referenced prototype instead of breaking surviving objects', async () => {
    const source = await parse(`#usda 1.0
def Xform "World" {
 def Mesh "Prototype" {}
 def PointInstancer "Instances" { rel prototypes = [</World/Prototype>] }
}`);
    expect(() => removeScenePrim(source, '/World/Prototype')).toThrow('dépend');
    expect(source.prims.has('/World/Prototype')).toBe(true);
  });
});
