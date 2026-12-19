import { describe, expect, it } from 'vitest';
import { importUsdStage } from '../../src/usd/importer.ts';
import { mergeSceneOverlay } from '../../src/scene/scene-overlay.ts';
import { computeWorldTransforms } from '../../src/scene/transforms.ts';

const parse = (entry: string, text: string) => importUsdStage(entry, { reader: { read: async () => text } });

describe('script overlay over a loaded scene', () => {
  it('joins /World and /World/Looks, renames colliding materials and keeps world placement', async () => {
    const scene = await parse('scene.usda', `#usda 1.0
def Xform "World" {
 double3 xformOp:scale = (0.01, 0.01, 0.01)
 uniform token[] xformOpOrder = ["xformOp:scale"]
 def Scope "Looks" {
  def Material "gold" ( prepend references = @./scene.mtlx@</MaterialX/Materials/gold> ) {}
 }
 def Mesh "Table" { rel material:binding = </World/Looks/gold> }
}`);
    const overlay = await parse('overlay.usda', `#usda 1.0
def Xform "World" {
 def Scope "Looks" {
  def Material "gold" ( prepend references = @./gold.mtlx@</MaterialX/Materials/gold> ) {}
 }
 def Sphere "ball" {
  double3 xformOp:translate = (1, 2, 3)
  uniform token[] xformOpOrder = ["xformOp:translate"]
  rel material:binding = </World/Looks/gold>
 }
}`);
    const merged = mergeSceneOverlay(scene, overlay);
    expect(merged.prims.get('/World')?.children).toEqual(['/World/Looks', '/World/Table', '/World/ball']);
    expect(merged.prims.get('/World/Looks')?.children).toEqual(['/World/Looks/gold', '/World/Looks/gold_2']);
    expect(merged.prims.get('/World/ball')?.materialBinding?.target).toBe('/World/Looks/gold_2');
    expect(merged.prims.get('/World/Table')?.materialBinding?.target).toBe('/World/Looks/gold');
    expect(merged.materials.map(material => [material.primPath, material.assetPath])).toEqual([
      ['/World/Looks/gold', './scene.mtlx'], ['/World/Looks/gold_2', './gold.mtlx'],
    ]);
    // The scene scales /World by 0.01: the overlay's sphere still sits at (1, 2, 3) in world space.
    expect(computeWorldTransforms(merged).get('/World/ball')!.slice(12, 15).map(value => Number(value.toFixed(9)))).toEqual([1, 2, 3]);
  });

  it('refuses existing object prims and a second dome light', async () => {
    const scene = await parse('scene.usda', `#usda 1.0
def Xform "World" { def Mesh "ball" {} def DomeLight "sky" {} }`);
    await expect(parse('overlay.usda', `#usda 1.0
def Xform "World" { def Sphere "ball" {} }`).then(overlay => mergeSceneOverlay(scene, overlay))).rejects.toThrow('existe déjà');
    await expect(parse('overlay.usda', `#usda 1.0
def Xform "World" { def DomeLight "env" {} }`).then(overlay => mergeSceneOverlay(scene, overlay))).rejects.toThrow('DomeLight');
  });
});
