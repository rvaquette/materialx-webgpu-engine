import { describe, expect, it } from 'vitest';
import { physicallyBasedXml, type PhysicallyBasedMaterial } from '../../src/materialx/material-library-sources.ts';

/** Inputs of the generated standard_surface, by name. */
function inputs(material: PhysicallyBasedMaterial): Record<string, string> {
  const xml = physicallyBasedXml(material);
  return Object.fromEntries([...xml.matchAll(/<input name="([^"]+)" type="[^"]+" value="([^"]*)"\/>/g)].map(match => [match[1]!, match[2]!]));
}

const rgb = (color: number[]) => [{ colorSpace: 'srgb-linear', color }];

describe('PhysicallyBased materials', () => {
  it('matches the site’s own MaterialX download for a transmissive gem', () => {
    // physicallybased.info → Sapphire → MaterialX (standard_surface).
    const sapphire: PhysicallyBasedMaterial = {
      name: 'Sapphire', color: rgb([0.086, 0.323, 0.855]), metalness: 0, roughness: 0, ior: 1.7682,
      transmission: 1, transmissionDepth: null, transmissionDispersion: 72.2, subsurfaceRadius: null, volumeCoefficients: null,
    };
    expect(inputs(sapphire)).toEqual({
      base_color: '0.086, 0.323, 0.855', specular_roughness: '0', specular_IOR: '1.7682', metalness: '0',
      transmission: '1', transmission_color: '0.086, 0.323, 0.855', transmission_dispersion: '72.2',
    });
    expect(physicallyBasedXml(sapphire)).toMatch(/<surfacematerial name="Sapphire" type="material">\s*<input name="surfaceshader" type="surfaceshader" nodename="SR_Sapphire"\/>/);
  });

  it('turns measured absorption into a transmission color over the transmission depth, in meters', () => {
    const water = inputs({
      name: 'Water', color: rgb([0.969, 0.996, 0.997]), metalness: 0, roughness: 0, ior: 1.3325, transmission: 1,
      transmissionDepth: 100, transmissionDispersion: 55.78,
      volumeCoefficients: { absorption: rgb([0.00297, 0.00045, 0.00017]), scattering: rgb([0, 0, 0]) },
    });
    // exp(-σ × 100 cm): red is absorbed first.
    expect(water.transmission_color!.split(', ').map(Number)).toEqual([Math.exp(-0.297), Math.exp(-0.045), Math.exp(-0.017)].map(value => Number(value.toPrecision(6))));
    expect(water.transmission_depth).toBe('1');
    expect(water.specular_IOR).toBe('1.3325');
  });

  it('maps subsurface radius, thin films, diffuse roughness and metals', () => {
    const skin = inputs({ name: 'Skin I', color: rgb([0.847, 0.638, 0.552]), metalness: 0, roughness: 0.5, ior: 1.4, subsurfaceRadius: [0.482, 0.169, 0.109] });
    expect(skin).toMatchObject({ subsurface: '1', subsurface_color: '0.847, 0.638, 0.552', subsurface_radius: '0.482, 0.169, 0.109', subsurface_scale: '0.01' });
    expect(skin).not.toHaveProperty('transmission');
    const bubble = inputs({ name: 'Soap Bubble', color: rgb([1, 1, 1]), metalness: 0, roughness: 0, ior: 1, transmission: 1, thinFilmIor: 1.4, thinFilmThickness: [10, 1000, 500] });
    expect(bubble).toMatchObject({ thin_film_thickness: '500', thin_film_IOR: '1.4', transmission: '1' });
    expect(inputs({ name: 'Brick', color: rgb([0.4, 0.2, 0.1]), metalness: 0, roughness: 0.8, diffuseRoughness: 1 }).diffuse_roughness).toBe('1');
    const gold = inputs({
      name: 'Gold', color: rgb([1, 0.78, 0.34]), metalness: 1, roughness: 0, complexIor: [{ colorSpace: 'srgb-linear', n: [0.18, 0.42, 1.37] }],
      specularColor: [{ format: ['F82'], color: rgb([0.99, 0.86, 0.59]) }],
    });
    expect(gold).toMatchObject({ metalness: '1', specular_color: '0.99, 0.86, 0.59' });
    expect(Number(gold.specular_IOR)).toBeCloseTo((0.18 + 0.42 + 1.37) / 3, 6);
  });
});
