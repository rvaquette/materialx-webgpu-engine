import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importUsdStage } from '../../src/usd/importer.ts';
import { lowerPreviewSurfaceMaterials } from '../../src/usd/preview-surface.ts';

describe('USD PreviewSurface texture coordinates', () => {
  it('preserves bottom-left UVs so MaterialX image lowering flips V exactly once', async () => {
    const root = resolve('scenes', 'standard-shader-ball');
    const scene = await importUsdStage('standard-shader-ball.usda', {
      reader: { read: uri => readFile(resolve(root, uri), 'utf8') },
    });
    const ground = lowerPreviewSurfaceMaterials(scene).find(material =>
      material.textureFiles.includes('textures/ground.png'))!;
    expect(ground).toBeDefined();
    expect(ground.xml).toContain('<texcoord name="st_raw" type="vector2" />');
    expect(ground.xml).toContain('<input name="texcoord" type="vector2" nodename="st_raw" />');
    expect(ground.xml).not.toContain('st_flip');
    expect(ground.xml).not.toContain('st_mul');
    expect(ground.xml).not.toContain('value="1, -1"');
  });

  it('decodes colour textures as sRGB and keeps data textures linear', async () => {
    const usda = `#usda 1.0
def Scope "_materials" {
  def Material "M" {
    token outputs:surface.connect = </_materials/M/Surface.outputs:surface>
    def Shader "Surface" {
      uniform token info:id = "UsdPreviewSurface"
      color3f inputs:diffuseColor.connect = </_materials/M/Color.outputs:rgb>
      float inputs:roughness.connect = </_materials/M/Rough.outputs:r>
      color3f inputs:emissiveColor.connect = </_materials/M/Raw.outputs:rgb>
      token outputs:surface
    }
    def Shader "Color" {
      uniform token info:id = "UsdUVTexture"
      asset inputs:file = @color.png@
    }
    def Shader "Rough" {
      uniform token info:id = "UsdUVTexture"
      asset inputs:file = @rough.png@
    }
    def Shader "Raw" {
      uniform token info:id = "UsdUVTexture"
      asset inputs:file = @raw.png@
      token inputs:sourceColorSpace = "raw"
    }
  }
}`;
    const scene = await importUsdStage('textures.usda', { reader: { read: async () => usda } });
    const { xml } = lowerPreviewSurfaceMaterials(scene)[0]!;

    expect(xml).toContain('<image name="img_0_Color" type="color3" colorspace="srgb_texture">');
    expect(xml).toMatch(/<image name="img_\d_Rough" type="float">/);
    expect(xml).toMatch(/<image name="img_\d_Raw" type="color3">/);
  });

  it('lowers Blender subsurface parameters into a standard_surface material', async () => {
    const usda = `#usda 1.0
def Xform "root" {
  def Scope "_materials" {
    def Material "Skin" {
      token outputs:surface.connect = </root/_materials/Skin/Principled_BSDF.outputs:surface>
      def Shader "Principled_BSDF" {
        uniform token info:id = "UsdPreviewSurface"
        color3f inputs:diffuseColor = (0.8, 0.5, 0.3)
        float inputs:ior = 1.45
        float inputs:specular = 0.35
        custom float inputs:subsurface = 1
        custom color3f inputs:subsurface_radius = (1, 0.2, 0.1)
        custom float inputs:subsurface_scale = 0.012
        custom float inputs:subsurface_anisotropy = 0.8
        custom float inputs:subsurface_ior = 1.4
        token outputs:surface
      }
    }
  }
}`;
    const scene = await importUsdStage('skin.usda', { reader: { read: async () => usda } });
    const diagnostics: string[] = [];
    const skin = lowerPreviewSurfaceMaterials(scene, diagnostic => diagnostics.push(diagnostic.message))[0]!;

    expect(skin.xml).toContain('<standard_surface name="Surface" type="surfaceshader">');
    expect(skin.xml).toContain('<input name="base_color" type="color3" value="0.8, 0.5, 0.3" />');
    expect(skin.xml).toContain('<input name="subsurface" type="float" value="1" />');
    expect(skin.xml).toContain('<input name="subsurface_color" type="color3" value="0.8, 0.5, 0.3" />');
    expect(skin.xml).toContain('<input name="subsurface_radius" type="color3" value="1, 0.2, 0.1" />');
    expect(skin.xml).toContain('<input name="subsurface_scale" type="float" value="0.012" />');
    expect(skin.xml).toContain('<input name="subsurface_anisotropy" type="float" value="0.8" />');
    expect(skin.xml).toContain('<input name="specular" type="float" value="0.35" />');
    expect(diagnostics).toEqual([
      'UsdPreviewSurface /root/_materials/Skin/Principled_BSDF has subsurface_ior, which is preserved in USD but not used by standard_surface.',
    ]);
  });

  it('decodes a subsurface material normal texture through a normalmap node', async () => {
    const usda = `#usda 1.0
def Scope "_materials" {
  def Material "Skin" {
    token outputs:surface.connect = </_materials/Skin/Surface.outputs:surface>
    def Shader "Surface" {
      uniform token info:id = "UsdPreviewSurface"
      custom float inputs:subsurface = 1
      normal3f inputs:normal.connect = </_materials/Skin/Normal.outputs:rgb>
      token outputs:surface
    }
    def Shader "Normal" {
      uniform token info:id = "UsdUVTexture"
      asset inputs:file = @normal.png@
      float3 outputs:rgb
    }
  }
}`;
    const scene = await importUsdStage('skin.usda', { reader: { read: async () => usda } });
    const skin = lowerPreviewSurfaceMaterials(scene, () => {})[0]!;

    expect(skin.xml).toContain('<normalmap name="img_0_Normal_normalmap" type="vector3">');
    expect(skin.xml).toContain('<input name="normal" type="vector3" nodename="img_0_Normal_normalmap" />');
  });
});
