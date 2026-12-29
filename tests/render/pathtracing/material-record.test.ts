// T057b: round-trip tests for the GPU material-record codec and structural
// markers for the WGSL reader. Numeric CPU<->WGSL parity is deferred to the
// device suite (T059); here Node checks the pack/unpack pair is a faithful
// inverse and the emitted WGSL exposes the reader against the shared struct.

import { describe, expect, it } from 'vitest';
import { canonicalSurfaceToLayered, type LayeredClosure } from '../../../src/compiler/ir.ts';
import {
  PT_MATERIAL_RECORD_FLOATS,
  PT_MAX_LOBES,
  materialClosureReaderWgsl,
  maxRecordLobes,
  packLayeredMaterial,
  unpackLayeredMaterial,
  unpackMaterialMedium,
  isVolumeBoundary,
} from '../../../src/render/pathtracing/material-record.ts';

function expectLobesClose(a: LayeredClosure, b: LayeredClosure): void {
  expect(b.lobes.length).toBe(a.lobes.length);
  for (let i = 0; i < a.lobes.length; i++) {
    const la = a.lobes[i]!;
    const lb = b.lobes[i]!;
    expect(lb.kind).toBe(la.kind);
    expect(lb.weight).toBeCloseTo(la.weight, 5);
    for (let k = 0; k < 3; k++) expect(lb.color[k]!).toBeCloseTo(la.color[k]!, 5);
    if (la.roughness === undefined) expect(lb.roughness).toBeUndefined();
    else expect(lb.roughness!).toBeCloseTo(la.roughness, 5);
    if (la.ior === undefined) expect(lb.ior).toBeUndefined();
    else expect(lb.ior!).toBeCloseTo(la.ior, 5);
  }
}

describe('T057b material-record codec', () => {
  it('rejects mixed closures instead of silently packing an empty material', () => {
    const branch = { opacity: 1, lobes: [] };
    expect(() => packLayeredMaterial({ ...branch, mix: { foreground: branch, background: branch, weight: 0.5 } }))
      .toThrow('Surface mixtures cannot be stored in a flat material record');
  });

  it('round-trips unlit transmission without interpreting its tint as a coat', () => {
    const closure: LayeredClosure = { opacity: 0.5, lobes: [], unlitTransmission: [0.2, 0.5, 0.8] };
    const decoded = unpackLayeredMaterial(packLayeredMaterial(closure));
    expect(decoded.coat).toBeUndefined();
    decoded.unlitTransmission!.forEach((value, i) => expect(value).toBeCloseTo(closure.unlitTransmission![i]!));
    expect(unpackLayeredMaterial(packLayeredMaterial({ opacity: 1, lobes: [] })).unlitTransmission).toBeUndefined();
  });
  it('preserves the directional translucent mode, color and roughness', () => {
    const closure: LayeredClosure = { opacity: 1, lobes: [
      { kind: 'translucent', weight: 1, color: [0.2, 0.6, 0.9], roughness: 0.35, thinWalled: true },
    ] };
    const decoded = unpackLayeredMaterial(packLayeredMaterial(closure));
    expectLobesClose(closure, decoded);
    expect(decoded.lobes[0]?.thinWalled).toBe(true);
  });
  it('preserves HDR volume emission and rejects coefficients outside float32', () => {
    const closure: LayeredClosure = { lobes:[],opacity:1 };
    const medium = { absorption:[0,0,0] as const,scattering:[0,0,0] as const,
      anisotropy:0,emission:[2,8,32] as const };
    expect(unpackMaterialMedium(packLayeredMaterial(closure,medium,true))?.emission).toEqual([2,8,32]);
    expect(() => packLayeredMaterial(closure,{ ...medium,emission:[1e100,0,0] })).toThrow('float32');
    expect(() => packLayeredMaterial(closure,{ ...medium,anisotropy:0.999999999 })).toThrow('float32');
  });
  it('packs explicit media independently of surface lobes and identifies pure boundaries', () => {
    const medium = { absorption: [0.1, 0.2, 0.3] as const, scattering: [0.4, 0.5, 0.6] as const, anisotropy: 0.7 };
    const closure: LayeredClosure = { lobes: [], opacity: 1 };
    const record = packLayeredMaterial(closure, medium, true);
    const back = unpackMaterialMedium(record)!;
    for (let i = 0; i < 3; i++) {
      expect(back.absorption[i]).toBeCloseTo(medium.absorption[i]!);
      expect(back.scattering[i]).toBeCloseTo(medium.scattering[i]!);
    }
    expect(back.anisotropy).toBeCloseTo(0.7);
    expect(isVolumeBoundary(record)).toBe(true);
    expect(unpackLayeredMaterial(record).lobes).toEqual([]);
    expect(unpackMaterialMedium(packLayeredMaterial(closure))).toBeNull();
    expect(isVolumeBoundary(packLayeredMaterial(closure, medium))).toBe(false);
    expect(materialClosureReaderWgsl()).toContain('return mx_material_apply_volume(matIndex, c)');
  });
  it('round-trips a paired generalized-Schlick interior tint', () => {
    const closure: LayeredClosure = { opacity: 1, lobes: [
      { kind: 'generalized_schlick', weight: 1, color: [0.04, 0.04, 0.04], color90: [1, 1, 1], fresnelExponent: 4,
        roughness: 0.2, ior: 1.5, pairedDielectric: true, interiorTint: [0.2, 0.5, 0.8] },
    ] };
    const lobe = unpackLayeredMaterial(packLayeredMaterial(closure)).lobes[0]!;
    expect(lobe.pairedDielectric).toBe(true);
    expect(lobe.fresnelExponent).toBeCloseTo(4, 5);
    lobe.interiorTint!.forEach((value, i) => expect(value).toBeCloseTo([0.2, 0.5, 0.8][i]!, 5));
  });
  it('reports the largest packed lobe count, skipping graph-backed materials', () => {
    const lobe = { kind: 'burley_diffuse' as const, weight: 1, color: [1, 1, 1] as [number, number, number] };
    const one = packLayeredMaterial({ opacity: 1, lobes: [lobe] });
    const three = packLayeredMaterial({ opacity: 1, lobes: [lobe, lobe, lobe] });
    const buf = new Float32Array(PT_MATERIAL_RECORD_FLOATS * 2);
    buf.set(one, 0);
    buf.set(three, PT_MATERIAL_RECORD_FLOATS);
    expect(maxRecordLobes(buf)).toBe(3);
    expect(maxRecordLobes(buf, new Set([1]))).toBe(1);
  });
  it('preserves optional dispersion through CPU packing and the GPU reader', () => {
    const closure: LayeredClosure = { opacity: 1, lobes: [
      { kind: 'dielectric_transmission', weight: 1, color: [1, 1, 1], ior: 1.52, dispersion: 0.35 },
    ] };
    const back = unpackLayeredMaterial(packLayeredMaterial(closure));
    expect(back.lobes[0]?.dispersion).toBeCloseTo(0.35);
    expect(materialClosureReaderWgsl()).toContain('lobe.dispersion = materials[base + 23u]');
  });
  it('round-trips LamaLayer mode, top thickness and absorption in reserved GPU record slots', () => {
    const closure: LayeredClosure = {
      opacity: 1, lobes: [],
      coat: { weight: 0.8, color: [1, 1, 1], roughness: 0.2, ior: 1.4,
        mode: 'rough_coating', topThickness: 2, absorption: [0.1, 0.2, 0.3] },
    };
    const back = unpackLayeredMaterial(packLayeredMaterial(closure));
    expect(back.coat?.mode).toBe('rough_coating');
    expect(back.coat?.topThickness).toBe(2);
    expect(back.coat?.weight).toBeCloseTo(0.8, 6);
    expect(back.coat?.ior).toBeCloseTo(1.4, 6);
    expect(back.coat?.roughness).toBeCloseTo(0.2, 6);
    for (let channel = 0; channel < 3; channel++) {
      expect(back.coat?.absorption?.[channel]).toBeCloseTo(closure.coat!.absorption![channel]!, 6);
    }
    expect(materialClosureReaderWgsl()).toContain('materials[base + 41u]');
    expect(materialClosureReaderWgsl()).toContain('materials[base + 45u]');
  });
  it('round-trips LamaIridescence Target Hue in reserved GPU record slots', () => {
    const closure: LayeredClosure = {
      opacity: 1, lobes: [],
      thinFilm: { weight: 1, thickness: 500, ior: 1.3, targetHue: [0.1, 0.8, 0.4],
        incidentAngleScale: 0, incidentAngleOffset: -15 },
    };
    const packed = packLayeredMaterial(closure);
    const back = unpackLayeredMaterial(packed);
    back.thinFilm?.targetHue?.forEach((value, index) => expect(value).toBeCloseTo([0.1, 0.8, 0.4][index]!, 6));
    Array.from(packed.slice(51, 54))
      .forEach((value, index) => expect(value).toBeCloseTo([0.1, 0.8, 0.4][index]!, 6));
    expect(packed[54]).toBe(1);
    expect(back.thinFilm).toMatchObject({ incidentAngleScale: 0, incidentAngleOffset: -15 });
    expect(materialClosureReaderWgsl()).toContain('materials[base + 55u], materials[base + 56u]');
  });
  it('packs a record of the documented fixed stride', () => {
    const closure = canonicalSurfaceToLayered({
      baseColor: [0.8, 0.2, 0.1],
      metalness: 0,
      roughness: 0.4,
      transmission: 0,
      subsurface: 0,
      ior: 1.5,
      specular: 1,
    });
    const buf = packLayeredMaterial(closure);
    expect(buf.length).toBe(PT_MATERIAL_RECORD_FLOATS);
    expect(buf[0]).toBe(closure.lobes.length); // lobeCount header slot
  });

  it('round-trips a canonical dielectric closure (non-regression anchor)', () => {
    const closure = canonicalSurfaceToLayered({
      baseColor: [0.6, 0.7, 0.9],
      metalness: 0,
      roughness: 0.3,
      transmission: 0,
      subsurface: 0,
      ior: 1.5,
      specular: 1,
    });
    const back = unpackLayeredMaterial(packLayeredMaterial(closure));
    expectLobesClose(closure, back);
    expect(back.opacity).toBeCloseTo(closure.opacity, 5);
    expect(back.coat).toBeUndefined();
    expect(back.sheen).toBeUndefined();
    expect(back.thinFilm).toBeUndefined();
    expect(back.emission).toBeUndefined();
  });

  it('round-trips a metal closure', () => {
    const closure = canonicalSurfaceToLayered({
      baseColor: [0.95, 0.64, 0.54],
      metalness: 1,
      roughness: 0.2,
      transmission: 0,
      subsurface: 0,
      ior: 1.5,
      specular: 1,
    });
    const back = unpackLayeredMaterial(packLayeredMaterial(closure));
    expectLobesClose(closure, back);
  });

  it('round-trips a rich stack with layers and optional lobe fields', () => {
    const closure: LayeredClosure = {
      lobes: [
        {
          kind: 'conductor',
          weight: 1,
          color: [0.9, 0.7, 0.4],
          roughness: 0.25,
          anisotropy: 0.6,
          rotation: 0.3,
          extinction: [2.1, 1.9, 1.7],
          conductorEta: [0.2, 0.4, 1.2],
        },
        {
          kind: 'generalized_schlick',
          weight: 0.5,
          color: [0.04, 0.04, 0.04],
          color90: [1, 1, 1],
          fresnelExponent: 3,
          roughness: 0.1,
          ior: 1.4,
        },
        { kind: 'dielectric_transmission', weight: 0.3, color: [1, 1, 1], roughness: 0.05, ior: 1.33, thinWalled: true },
        { kind: 'oren_nayar_diffuse', weight: 0.7, color: [0.8, 0.7, 0.6], roughness: 0.2, energyCompensation: 0.75 },
      ],
      coat: { weight: 0.8, color: [1, 0.98, 0.95], roughness: 0.08, ior: 1.5 },
      sheen: { weight: 0.4, color: [0.5, 0.5, 0.6], roughness: 0.3 },
      fuzz: { weight: 0.2, color: [0.9, 0.9, 0.9], roughness: 0.5 },
      thinFilm: { weight: 1, thickness: 420, ior: 1.35 },
      emission: [0.1, 0.2, 0.3],
      opacity: 0.9,
    };
    const back = unpackLayeredMaterial(packLayeredMaterial(closure));
    expectLobesClose(closure, back);
    // optional lobe fields survive via the presence bitmask
    expect(back.lobes[0]!.anisotropy).toBeCloseTo(0.6, 5);
    expect(back.lobes[0]!.rotation).toBeCloseTo(0.3, 5);
    expect(back.lobes[0]!.extinction![1]!).toBeCloseTo(1.9, 5);
    expect(back.lobes[0]!.conductorEta![2]!).toBeCloseTo(1.2, 5);
    expect(back.lobes[1]!.color90![0]!).toBeCloseTo(1, 5);
    expect(back.lobes[1]!.fresnelExponent).toBeCloseTo(3, 5);
    expect(back.lobes[2]!.thinWalled).toBe(true);
    expect(back.lobes[3]!.energyCompensation).toBeCloseTo(0.75, 5);
    // layers + emission + opacity
    expect(back.coat!.ior).toBeCloseTo(1.5, 5);
    expect(back.sheen!.roughness).toBeCloseTo(0.3, 5);
    expect(back.fuzz!.color[0]!).toBeCloseTo(0.9, 5);
    expect(back.thinFilm!.thickness).toBeCloseTo(420, 3);
    expect(back.emission![2]!).toBeCloseTo(0.3, 5);
    expect(back.opacity).toBeCloseTo(0.9, 5);
  });

  it('round-trips a transmissive interior medium and a subsurface radius', () => {
    const closure: LayeredClosure = {
      lobes: [
        {
          kind: 'dielectric_transmission',
          weight: 1,
          color: [0.8, 0.9, 1],
          roughness: 0.05,
          ior: 1.5,
          attenuationColor: [0.5, 0.25, 0.1],
          attenuationDistance: 2,
          interiorScattering: [0.1, 0.2, 0.3],
          interiorAnisotropy: 0.45,
        },
        { kind: 'subsurface', weight: 0.7, color: [0.9, 0.5, 0.4], subsurfaceRadius: [1.2, 0.4, 0.2] },
      ],
      opacity: 1,
    };
    const back = unpackLayeredMaterial(packLayeredMaterial(closure));
    expectLobesClose(closure, back);
    const glass = back.lobes[0]!;
    expect(glass.attenuationColor![1]!).toBeCloseTo(0.25, 5);
    expect(glass.attenuationDistance!).toBeCloseTo(2, 5);
    expect(glass.interiorScattering?.[0]).toBeCloseTo(0.1, 6);
    expect(glass.interiorScattering?.[1]).toBeCloseTo(0.2, 6);
    expect(glass.interiorScattering?.[2]).toBeCloseTo(0.3, 6);
    expect(glass.interiorAnisotropy).toBeCloseTo(0.45, 5);
    const sss = back.lobes[1]!;
    expect(sss.subsurfaceRadius![0]!).toBeCloseTo(1.2, 5);
    expect(sss.subsurfaceRadius![2]!).toBeCloseTo(0.2, 5);
    // A lobe without medium fields keeps them undefined after the round-trip.
    expect(back.lobes[1]!.attenuationColor).toBeUndefined();
  });

  it('is idempotent: pack(unpack(pack(c))) is byte-identical', () => {
    const closure = canonicalSurfaceToLayered({
      baseColor: [0.3, 0.6, 0.2],
      metalness: 0.5,
      roughness: 0.35,
      transmission: 0.2,
      subsurface: 0,
      ior: 1.45,
      specular: 0.9,
    });
    const once = packLayeredMaterial(closure);
    const twice = packLayeredMaterial(unpackLayeredMaterial(once));
    expect(Array.from(twice)).toEqual(Array.from(once));
  });

  it('reads an arbitrary material index from a concatenated buffer', () => {
    const a = canonicalSurfaceToLayered({
      baseColor: [1, 0, 0],
      metalness: 1,
      roughness: 0.1,
      transmission: 0,
      subsurface: 0,
      ior: 1.5,
      specular: 1,
    });
    const b = canonicalSurfaceToLayered({
      baseColor: [0, 1, 0],
      metalness: 0,
      roughness: 0.5,
      transmission: 0,
      subsurface: 0,
      ior: 1.5,
      specular: 1,
    });
    const buf = new Float32Array(PT_MATERIAL_RECORD_FLOATS * 2);
    buf.set(packLayeredMaterial(a), 0);
    buf.set(packLayeredMaterial(b), PT_MATERIAL_RECORD_FLOATS);
    const backB = unpackLayeredMaterial(buf, 1);
    expectLobesClose(b, backB);
    expect(backB.lobes[0]!.color[1]!).toBeCloseTo(1, 5);
  });

  it('caps the packed lobe count at PT_MAX_LOBES', () => {
    const many: LayeredClosure = {
      lobes: Array.from({ length: PT_MAX_LOBES + 3 }, () => ({
        kind: 'burley_diffuse' as const,
        weight: 0.1,
        color: [0.5, 0.5, 0.5] as const,
        roughness: 0.4,
      })),
      opacity: 1,
    };
    const back = unpackLayeredMaterial(packLayeredMaterial(many));
    expect(back.lobes.length).toBe(PT_MAX_LOBES);
  });
});

describe('T057b material-record WGSL reader', () => {
  const wgsl = materialClosureReaderWgsl();

  it('emits the closure reader entry points', () => {
    expect(wgsl).toContain('fn mx_material_closure(matIndex : u32) -> LayeredClosure');
    expect(wgsl).toContain('fn mx_material_lobe(base : u32) -> MxBsdfLobe');
  });

  it('reads from the materials storage array with the documented stride', () => {
    expect(wgsl).toContain(`const MX_MATERIAL_RECORD_FLOATS: u32 = ${PT_MATERIAL_RECORD_FLOATS}u;`);
    expect(wgsl).toContain('materials[base]');
    expect(wgsl).toContain('matIndex * MX_MATERIAL_RECORD_FLOATS');
  });

  it('rebuilds the layered stack fields and lobe loop', () => {
    expect(wgsl).toContain('c.lobeCount = lobeCount;');
    expect(wgsl).toContain('i < MX_MAX_LOBES');
    expect(wgsl).toContain('c.lobes[i] = mx_material_lobe(');
    expect(wgsl).toContain('MxCoatLayer(');
    expect(wgsl).toContain('MxThinFilmLayer(');
  });

  it('reads the packed opacity without lobes, treating pure-volume boundaries as null surfaces', () => {
    const record = packLayeredMaterial({ opacity: 0.25, lobes: [{ kind: 'burley_diffuse', weight: 1, color: [1, 1, 1] }] });
    expect(record[1]).toBeCloseTo(0.25);
    expect(unpackLayeredMaterial(record).opacity).toBeCloseTo(0.25);
    const fn = wgsl.slice(wgsl.indexOf('fn mx_material_opacity('), wgsl.indexOf('fn mx_material_volume_boundary('));
    expect(fn).toContain('if (mx_material_volume_boundary(matIndex)) { return 0.0; }');
    expect(fn).toContain('return materials[matIndex * MX_MATERIAL_RECORD_FLOATS + 1u];');
    expect(fn).not.toContain('mx_material_closure');
    expect(wgsl).toContain('c.opacity = materials[base + 1u];');
  });

  it('decodes the per-lobe presence bitmask', () => {
    expect(wgsl).toContain('MX_LOBE_HAS_COLOR90');
    expect(wgsl).toContain('MX_LOBE_HAS_EXTINCTION');
    expect(wgsl).toContain('flags & MX_LOBE_HAS_ROUGHNESS');
  });
});
