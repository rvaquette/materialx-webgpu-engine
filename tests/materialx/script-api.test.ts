import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  fromResolvedGraph, fromXml, inlineIncludes, MATERIALX_COLORSPACES, runScript, ScriptError, ScriptLibrary, SCRIPT_LIBRARY_FILES, toScript,
  toXml, transformScript, type ScriptButton, type ScriptHost,
} from '../../src/materialx/script-api.ts';
import { ENGINE_SHADER_LIBRARY_XML } from '../../src/materialx/engine-shaders.ts';
import type { ResolvedGraph, ResolvedNode } from '../../src/materialx/graph.ts';
import { importUsdStage } from '../../src/usd/importer.ts';
import { importLights } from '../../src/usd/lights.ts';
import { buildSceneInstances } from '../../src/scene/instances.ts';
import { resolveSceneMaterials } from '../../src/usd/materials.ts';
import { animateScene } from '../../src/render/scene-animation.ts';
import { particleSystems } from '../../src/render/particle-animation.ts';
import { evaluateSceneAt, sceneTimeline } from '../../src/scene/time.ts';
import type { SceneResources } from '../../src/render/scene-resources.ts';
import { resolveSceneAssetEntry, scriptSceneAssetPath } from '../../src/scene/scene-asset-url.ts';
import { sceneImplicits } from '../../src/scene/implicit.ts';
import { AUDIO_FRAME_VALUES } from '../../src/music/sound-analysis.ts';

/** A host whose operations do nothing; tests override what they observe. */
function idleHost(): ScriptHost {
  const idle = async (): Promise<void> => {};
  return {
    loadScene: idle, loadStage: idle, updateStage: idle, sceneRevision: () => 0,
    objects: () => [], renderSettings: () => ({}), setRenderSetting: idle,
    setEnvironmentShader: idle, setImageShader: idle, setPathTracingView: idle, assignMaterial: idle,
    render: async () => 0, saveImage: idle, saveText: idle, objectMaterial: () => undefined, stats: () => undefined,
    waitForStop: idle, capture: idle, video: idle, saveAov: idle, saveDiagnostics: idle, diagnostics: () => [], capabilities: () => undefined,
    timeline: () => undefined, time: () => 0, setTime: idle, setTransform: idle, setVisibility: idle, lights: () => [],
    setLight: idle, moveLightFilter: idle, setCamera: idle, variants: () => [], setVariant: idle,
    materialParameters: () => [], setMaterialParameters: idle,
  };
}

const LIBRARY = ScriptLibrary.fromXml([`<?xml version="1.0"?>
<materialx version="1.39">
  <nodedef name="ND_image_color3" node="image">
    <input name="file" type="filename" value="" />
    <input name="default" type="color3" value="0, 0, 0" />
    <input name="filtertype" type="string" value="linear" enum="closest,linear,cubic" />
    <output name="out" type="color3" />
  </nodedef>
  <nodedef name="ND_mix_float" node="mix">
    <input name="fg" type="float" value="0" />
    <input name="bg" type="float" value="0" />
    <input name="mix" type="float" value="0" uisoftmin="0" uisoftmax="1" />
    <output name="out" type="float" />
  </nodedef>
  <nodedef name="ND_mix_color3_color3" node="mix">
    <input name="fg" type="color3" value="0, 0, 0" />
    <input name="bg" type="color3" value="0, 0, 0" />
    <input name="mix" type="color3" value="0, 0, 0" />
    <output name="out" type="color3" />
  </nodedef>
  <nodedef name="ND_mix_color3" node="mix">
    <input name="fg" type="color3" value="0, 0, 0" />
    <input name="bg" type="color3" value="0, 0, 0" />
    <input name="mix" type="float" value="0" />
    <output name="out" type="color3" />
  </nodedef>
  <nodedef name="ND_noise3d_float" node="noise3d">
    <input name="amplitude" type="float" value="1" />
    <input name="octaves" type="integer" value="3" />
    <output name="out" type="float" />
  </nodedef>
  <nodedef name="ND_separate3_color3" node="separate3">
    <input name="in" type="color3" value="0, 0, 0" />
    <output name="outr" type="float" />
    <output name="outg" type="float" />
    <output name="outb" type="float" />
  </nodedef>
  <nodedef name="ND_position_vector3" node="position">
    <input name="space" type="string" value="object" />
    <output name="out" type="vector3" />
  </nodedef>
  <nodedef name="ND_separate3_vector3" node="separate3">
    <input name="in" type="vector3" value="0, 0, 0" />
    <output name="outx" type="float" />
    <output name="outy" type="float" />
    <output name="outz" type="float" />
  </nodedef>
  <nodedef name="ND_multiply_float" node="multiply">
    <input name="in1" type="float" value="1" />
    <input name="in2" type="float" value="1" />
    <output name="out" type="float" />
  </nodedef>
  <nodedef name="ND_clamp_float" node="clamp">
    <input name="in" type="float" value="0" />
    <input name="low" type="float" value="0" />
    <input name="high" type="float" value="1" />
    <output name="out" type="float" />
  </nodedef>
  <nodedef name="ND_standard_surface_surfaceshader_100" node="standard_surface" version="1.0.0" doc="Inherited surface documentation.">
    <input name="base" type="float" value="1" />
    <input name="base_color" type="color3" value="0.8, 0.8, 0.8" />
    <output name="out" type="surfaceshader" />
  </nodedef>
  <nodedef name="ND_standard_surface_surfaceshader" node="standard_surface" version="1.0.1" isdefaultversion="true"
           inherit="ND_standard_surface_surfaceshader_100">
    <input name="thin_walled" type="boolean" value="false" />
    <output name="out" type="surfaceshader" />
  </nodedef>
  <nodedef name="ND_surfacematerial" node="surfacematerial">
    <input name="surfaceshader" type="surfaceshader" value="" />
    <input name="displacementshader" type="displacementshader" value="" />
    <input name="volumeshader" type="volumeshader" value="" />
    <output name="out" type="material" />
  </nodedef>
</materialx>`, ENGINE_SHADER_LIBRARY_XML]);

const P17_LIBRARY = ScriptLibrary.fromXml([`<materialx version="1.39">
  <nodedef name="ND_position_vector3" node="position"><input name="space" type="string" value="object" /><output name="out" type="vector3" /></nodedef>
  <nodedef name="ND_separate3_vector3" node="separate3"><input name="in" type="vector3" value="0, 0, 0" /><output name="outx" type="float" /><output name="outy" type="float" /><output name="outz" type="float" /></nodedef>
  <nodedef name="ND_separate2_vector2" node="separate2"><input name="in" type="vector2" value="0, 0" /><output name="outx" type="float" /><output name="outy" type="float" /></nodedef>
  <nodedef name="ND_time_float" node="time"><input name="fps" type="float" value="24" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_multiply_float" node="multiply"><input name="in1" type="float" value="1" /><input name="in2" type="float" value="1" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_multiply_vector3" node="multiply"><input name="in1" type="vector3" value="0, 0, 0" /><input name="in2" type="vector3" value="1, 1, 1" /><output name="out" type="vector3" /></nodedef>
  <nodedef name="ND_multiply_vector3FA" node="multiply"><input name="in1" type="vector3" value="0, 0, 0" /><input name="in2" type="float" value="1" /><output name="out" type="vector3" /></nodedef>
  <nodedef name="ND_multiply_color3FA" node="multiply"><input name="in1" type="color3" value="0, 0, 0" /><input name="in2" type="float" value="1" /><output name="out" type="color3" /></nodedef>
  <nodedef name="ND_add_float" node="add"><input name="in1" type="float" value="0" /><input name="in2" type="float" value="0" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_add_vector3" node="add"><input name="in1" type="vector3" value="0, 0, 0" /><input name="in2" type="vector3" value="0, 0, 0" /><output name="out" type="vector3" /></nodedef>
  <nodedef name="ND_sin_float" node="sin"><input name="in" type="float" value="0" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_displacement_float" node="displacement"><input name="displacement" type="float" value="0" /><input name="scale" type="float" value="1" /><output name="out" type="displacementshader" /></nodedef>
  <nodedef name="ND_smoothstep_float" node="smoothstep"><input name="in" type="float" value="0" /><input name="low" type="float" value="0" /><input name="high" type="float" value="1" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_mix_color3" node="mix"><input name="fg" type="color3" value="0, 0, 0" /><input name="bg" type="color3" value="0, 0, 0" /><input name="mix" type="float" value="0" /><output name="out" type="color3" /></nodedef>
  <nodedef name="ND_mix_float" node="mix"><input name="fg" type="float" value="0" /><input name="bg" type="float" value="0" /><input name="mix" type="float" value="0" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_noise3d_float" node="noise3d"><input name="amplitude" type="float" value="1" /><input name="pivot" type="float" value="0" /><input name="position" type="vector3" value="0, 0, 0" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_noise3d_vector3" node="noise3d"><input name="amplitude" type="vector3" value="1, 1, 1" /><input name="pivot" type="float" value="0" /><input name="position" type="vector3" value="0, 0, 0" /><output name="out" type="vector3" /></nodedef>
  <nodedef name="ND_bump_vector3" node="bump"><input name="height" type="float" value="0" /><input name="scale" type="float" value="1" /><output name="out" type="vector3" /></nodedef>
  <nodedef name="ND_standard_surface_surfaceshader" node="standard_surface">
    <input name="base" type="float" value="1" /><input name="base_color" type="color3" value="0.8, 0.8, 0.8" />
    <input name="specular_roughness" type="float" value="0.2" /><input name="specular_IOR" type="float" value="1.5" />
    <input name="transmission" type="float" value="0" /><input name="transmission_color" type="color3" value="1, 1, 1" />
    <input name="transmission_depth" type="float" value="0" /><input name="subsurface" type="float" value="0" />
    <input name="subsurface_color" type="color3" value="1, 1, 1" /><input name="normal" type="vector3" value="0, 0, 1" />
    <input name="coat" type="float" value="0" /><input name="coat_roughness" type="float" value="0.1" />
    <input name="emission" type="float" value="0" /><input name="emission_color" type="color3" value="0, 0, 0" />
    <input name="thin_walled" type="boolean" value="false" /><output name="out" type="surfaceshader" />
  </nodedef>
  <nodedef name="ND_range_float" node="range">
    <input name="in" type="float" value="0" /><input name="inlow" type="float" value="0" /><input name="inhigh" type="float" value="1" />
    <input name="outlow" type="float" value="0" /><input name="outhigh" type="float" value="1" /><input name="doclamp" type="boolean" value="false" />
    <output name="out" type="float" />
  </nodedef>
  <nodedef name="ND_combine3_vector3" node="combine3">
    <input name="in1" type="float" value="0" /><input name="in2" type="float" value="0" /><input name="in3" type="float" value="0" /><output name="out" type="vector3" />
  </nodedef>
  <nodedef name="ND_worleynoise3d_float" node="worleynoise3d">
    <input name="position" type="vector3" value="0, 0, 0" /><input name="style" type="integer" value="0" /><input name="jitter" type="float" value="1" /><output name="out" type="float" />
  </nodedef>
  <nodedef name="ND_worleynoise3d_vector2" node="worleynoise3d">
    <input name="position" type="vector3" value="0, 0, 0" /><input name="style" type="integer" value="0" /><input name="jitter" type="float" value="1" /><output name="out" type="vector2" />
  </nodedef>
  <nodedef name="ND_subtract_float" node="subtract"><input name="in1" type="float" value="0" /><input name="in2" type="float" value="0" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_subtract_vector3" node="subtract"><input name="in1" type="vector3" value="0, 0, 0" /><input name="in2" type="vector3" value="0, 0, 0" /><output name="out" type="vector3" /></nodedef>
  <nodedef name="ND_divide_float" node="divide"><input name="in1" type="float" value="0" /><input name="in2" type="float" value="1" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_sqrt_float" node="sqrt"><input name="in" type="float" value="0" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_max_float" node="max"><input name="in1" type="float" value="0" /><input name="in2" type="float" value="0" /><output name="out" type="float" /></nodedef>
  <nodedef name="ND_ifequal_float" node="ifequal">
    <input name="value1" type="integer" value="0" /><input name="value2" type="integer" value="0" />
    <input name="in1" type="float" value="0" /><input name="in2" type="float" value="0" /><output name="out" type="float" />
  </nodedef>
  <nodedef name="ND_ifequal_vector3" node="ifequal">
    <input name="value1" type="integer" value="0" /><input name="value2" type="integer" value="0" />
    <input name="in1" type="vector3" value="0, 0, 0" /><input name="in2" type="vector3" value="0, 0, 0" /><output name="out" type="vector3" />
  </nodedef>
  <nodedef name="ND_blackbody" node="blackbody"><input name="temperature" type="float" value="6500" /><output name="out" type="color3" /></nodedef>
  <nodedef name="ND_convert_color3_vector3" node="convert"><input name="in" type="color3" value="0, 0, 0" /><output name="out" type="vector3" /></nodedef>
  <nodedef name="ND_uniform_edf" node="uniform_edf"><input name="color" type="color3" value="0, 0, 0" /><output name="out" type="EDF" /></nodedef>
  <nodedef name="ND_anisotropic_vdf" node="anisotropic_vdf">
    <input name="absorption" type="vector3" value="0, 0, 0" /><input name="scattering" type="vector3" value="0, 0, 0" />
    <input name="anisotropy" type="float" value="0" /><output name="out" type="VDF" />
  </nodedef>
  <nodedef name="ND_volume_volumeshader" node="volume">
    <input name="vdf" type="VDF" value="" /><input name="edf" type="EDF" value="" /><output name="out" type="volumeshader" />
  </nodedef>
  <nodedef name="ND_surfacematerial" node="surfacematerial">
    <input name="surfaceshader" type="surfaceshader" value="" /><input name="displacementshader" type="displacementshader" value="" />
    <output name="out" type="material" />
  </nodedef>
</materialx>`, ENGINE_SHADER_LIBRARY_XML]);

describe('material script library', () => {
  it('resolves nodes and their ports from NodeDefs', async () => {
    expect(LIBRARY.classNames).toEqual([
      'AovShader', 'Clamp', 'Clouds', 'CustomAovShader', 'EnvironmentShader', 'Fire', 'Ice', 'Image', 'ImageShader', 'Lava',
      'LensShader', 'LightFilterShader', 'Mix', 'Mud', 'Multiply', 'Noise3d', 'Position', 'ScatterShader', 'Separate3', 'Smoke',
      'StandardSurface', 'Surfacematerial', 'Water', 'WaterCaustics', 'WetSand',
    ]);
    const surface = LIBRARY.resolve('standard_surface');
    expect(surface.name).toBe('ND_standard_surface_surfaceshader');
    expect(surface.doc).toBe('Inherited surface documentation.');
    expect(surface.inputs.map(input => input.name)).toEqual(['base', 'base_color', 'thin_walled']);
    expect(LIBRARY.variants('standard_surface')).toHaveLength(1);
    expect(LIBRARY.resolve('image').inputs.find(input => input.name === 'filtertype')?.enum).toEqual(['closest', 'linear', 'cubic']);
    expect(LIBRARY.resolve('mix', 'float').inputs.find(input => input.name === 'mix')).toMatchObject({ min: 0, max: 1 });
  });

  it('prefers the color3 variant with the plainest NodeDef name', async () => {
    expect(LIBRARY.resolve('mix').name).toBe('ND_mix_color3');
    expect(LIBRARY.resolve('mix', 'float').name).toBe('ND_mix_float');
    expect(LIBRARY.resolve('mix', 'ND_mix_color3_color3').name).toBe('ND_mix_color3_color3');
    expect(() => LIBRARY.resolve('mix', 'vector4')).toThrow(/Types: color3, float/);
  });

  it('enumerates NodeDefs addressable by name, including older versions', () => {
    const names = LIBRARY.namedDefinitions.map(def => def.name);
    expect(names).toContain('ND_standard_surface_surfaceshader');
    expect(names).toContain('ND_standard_surface_surfaceshader_100');
    expect(LIBRARY.variants('standard_surface').map(def => def.name)).not.toContain('ND_standard_surface_surfaceshader_100');
    expect(LIBRARY.resolve('standard_surface', 'ND_standard_surface_surfaceshader_100').name).toBe('ND_standard_surface_surfaceshader_100');
  });

  it('retains inherited geometric and unit metadata from NodeDefs', () => {
    const library = ScriptLibrary.fromXml([`<materialx>
      <nodedef name="ND_parent" node="example" version="1.0">
        <input name="position" type="vector3" defaultgeomprop="Pobject" />
        <input name="distance" type="float" value="1" unit="meter" unittype="distance" />
        <input name="color" type="color3" value="1, 1, 1" colorspace="lin_rec709" />
        <output name="out" type="float" />
      </nodedef>
      <nodedef name="ND_child" node="example" version="2.0" isdefaultversion="true" inherit="ND_parent" />
    </materialx>`]);
    expect(library.resolve('example').inputs).toEqual([
      expect.objectContaining({ name: 'position', defaultGeomProp: 'Pobject' }),
      expect.objectContaining({ name: 'distance', unit: 'meter', unitType: 'distance' }),
      expect.objectContaining({ name: 'color', colorSpace: 'lin_rec709' }),
    ]);
  });

  it('builds the MaterialX node a scene class hides when given its type, in scripts and generated code', async () => {
    const library = ScriptLibrary.fromXml([`<materialx>
      <nodedef name="ND_difference_color3" node="difference">
        <input name="fg" type="color3" value="0, 0, 0" /><input name="bg" type="color3" value="0, 0, 0" />
        <output name="out" type="color3" />
      </nodedef>
    </materialx>`]);
    const graph = await runScript('blend = new Difference("color3");\ncut = new Difference();', library);
    expect(graph.nodes.map(node => node.def.name)).toEqual(['ND_difference_color3']);
    expect(library.constructorArgument(library.resolve('difference'))).toBe('color3');
    expect(library.variantArgument(library.resolve('difference'))).toBeUndefined();
    expect(toScript(graph, library)).toContain('new Difference("color3")');
  });
});

describe('runScript', () => {
  it('loads isolated script modules with MaterialX expressions and relative nested imports', async () => {
    const sources: Record<string, string> = {
      'https://host/app/modules/main.js': `
        value = 7;
        helper = await loadScriptModule("./nested.js");
        return { twice: x => helper.scale(x), value: () => value };`,
      'https://cdn.test/nested.js': 'return { scale: x => x * 2 };',
    };
    const fetched: string[] = [];
    const result = await runScript(`
      value = 42;
      tools = await loadScriptModule("./modules/main.js");
      noise = new Noise3d("float");
      doubled = tools.twice(noise.out);
      log(value, tools.value());`, LIBRARY, {
      baseUrl: 'https://host/app/',
      resolveAssetUrl: path => path === 'https://host/app/modules/nested.js' ? 'https://cdn.test/nested.js' : path,
      fetchText: async url => {
        fetched.push(url);
        const source = sources[url];
        if (source === undefined) throw new Error(`Missing ${url}`);
        return source;
      },
    });
    expect(fetched).toEqual(['https://host/app/modules/main.js', 'https://cdn.test/nested.js']);
    expect(result.logs.join(' ')).toContain('42 7');
    expect(result.nodes.some(node => node.def.category === 'multiply')).toBe(true);
  });

  it('reports module errors and circular imports and stops a pending module load', async () => {
    const options = { baseUrl: 'https://host/app/', fetchText: async () => 'await loadScriptModule("./a.js"); return {};' };
    await expect(runScript('await loadScriptModule("./a.js");', LIBRARY, options))
      .rejects.toThrow(/Circular script module import/);
    await expect(runScript('await loadScriptModule("./bad.js");', LIBRARY, {
      ...options, fetchText: async () => 'return 1;',
    })).rejects.toThrow(/bad\.js.*must return an object/);
    await expect(runScript('await loadScriptModule("./missing.js");', LIBRARY, {
      ...options, fetchText: async () => { throw new Error('not found'); },
    })).rejects.toThrow(/missing\.js.*not found/);
    await expect(runScript('await loadScriptModule("./syntax.js");', LIBRARY, {
      ...options, fetchText: async () => '\nconst = ;',
    })).rejects.toThrow(/syntax\.js:2: Syntax error/);
    const controller = new AbortController();
    const running = runScript('await loadScriptModule("./slow.js");', LIBRARY, {
      ...options, signal: controller.signal, fetchText: () => new Promise<string>(() => {}),
    });
    controller.abort();
    await expect(running).rejects.toThrow('Script stopped.');
  });

  it('creates a separate scope for each module load', async () => {
    const result = await runScript(`
      a = await loadScriptModule("./counter.js");
      b = await loadScriptModule("./counter.js");
      log(a.next(), a.next(), b.next());`, LIBRARY, {
      fetchText: async () => 'count = 0; return { next: () => ++count };',
    });
    expect(result.logs.join(' ')).toContain('1 2 1');
  });

  it('loads all ONELVXE maps from a parameterized directory and rejects missing maps', async () => {
    const library = ScriptLibrary.fromXml([`<materialx version="1.39">
      ${['color3', 'float', 'vector3'].map(type => `<nodedef name="ND_image_${type}" node="image">
        <input name="file" type="filename" value="" /><output name="out" type="${type}" />
      </nodedef>`).join('')}
    </materialx>`]);
    const source = readFileSync(join('public', 'script-modules', 'onelvxe-textures.js'), 'utf8');
    const fetchMock = vi.fn(async () => new Response('', { headers: { 'content-type': 'image/png' } }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', { baseURI: 'http://viewer/' });
    try {
      const code = `textures = await loadScriptModule("./onelvxe.js");
        maps = await textures.loadOnelvxeTextures("./assets/Metal/Aluminum", "Aluminum", "2k");`;
      const options = { fetchText: async () => source };
      const result = await runScript(code, library, options);
      expect(fetchMock.mock.calls.length).toBe(6);
      expect(result.nodes).toHaveLength(6);
      expect(result.nodes.map(node => {
        const input = node.inputs.get('file');
        return [input && 'value' in input ? input.value : undefined, node.def.outputs[0]?.type, node.colorspace];
      })).toEqual(['DIF color3 srgb_texture', 'AO float data', 'MTL float data', 'RGH float data', 'NRM vector3 data', 'DSP float data']
        .map(map => {
          const [suffix, type, colorspace] = map.split(' ');
          return [`http://viewer/assets/Metal/Aluminum/2k/Aluminum_${suffix}.png`, type, colorspace];
        }));
      fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }));
      await expect(runScript(code, library, options)).rejects.toThrow(/Aluminum_DIF\.png/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('builds the smoke solver grid and updates its live inputs', async () => {
    const source = readFileSync(join('public', 'script-modules', 'smoke-sim.js'), 'utf8');
    const options = { fetchText: async () => source, host: idleHost() };
    const load = 'lib = await loadScriptModule("./smoke.js");\n';
    const result = await runScript(`${load}
      smoke = lib.smokeSim({ obstacles: [{ center: [0, 2, 0], radius: 0.5 }] });
      smoke.set({ wind: [1, 0, 0] });
      log(smoke.dims.join("x"), smoke.simulation.inputs[4]);`, LIBRARY, options);
    expect(JSON.stringify(result)).toContain('64x96x64 1');
    await expect(runScript(`${load}
      lib.smokeSim({ obstacles: [1, 2, 3, 4, 5].map(i => ({ center: [0, i, 0], radius: 0.2 })) });`, LIBRARY, options))
      .rejects.toThrow(/4 obstacles/);
  });

  it('copies a picked ONELVXE set to browser storage and reloads it', async () => {
    const library = ScriptLibrary.fromXml([`<materialx version="1.39">
      ${['color3', 'float', 'vector3'].map(type => `<nodedef name="ND_image_${type}" node="image">
        <input name="file" type="filename" value="" /><output name="out" type="${type}" />
      </nodedef>`).join('')}
    </materialx>`]);
    const source = readFileSync(join('public', 'script-modules', 'onelvxe-textures.js'), 'utf8');
    const stored = new Map<string, Blob | string>();
    const folder = {
      getFileHandle: async (name: string, options?: { create: boolean }) => {
        if (!options?.create && !stored.has(name)) throw new DOMException(name, 'NotFoundError');
        return {
          createWritable: async () => ({ write: async (content: Blob | string) => { stored.set(name, content); }, close: async () => {} }),
          getFile: async () => new Blob([stored.get(name)!]),
        };
      },
    };
    let created = false;
    const root = {
      getDirectoryHandle: async (name: string, options?: { create: boolean }) => {
        if (!options?.create && !created) throw new DOMException(name, 'NotFoundError');
        created = true;
        return folder;
      },
      removeEntry: async () => { stored.clear(); created = false; },
    };
    let picked: { name: string; webkitRelativePath: string }[] = [];
    const pick = (...paths: string[]) => {
      picked = paths.map(path => Object.assign(new Blob([path]), { name: path.split('/').pop()!, webkitRelativePath: path }));
    };
    const set = (quality: string) => ['DIF', 'AO', 'MTL', 'RGH', 'NRM', 'DSP'].map(suffix => `Oak/${quality}/Oak_${suffix}.png`);
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } });
    vi.stubGlobal('document', {
      baseURI: 'http://localhost/',
      createElement: () => {
        const input = { files: [] as typeof picked, onchange: () => {}, click: () => { input.files = picked; input.onchange(); } };
        return input;
      },
    });
    try {
      const options = { fetchText: async () => source };
      const load = (expression: string) => runScript(`textures = await loadScriptModule("./onelvxe.js");
        maps = await textures.${expression};
        log(maps ? maps.setName + " " + maps.quality : "aucun");`, library, options);
      expect((await load('storedOnelvxeTextures()')).logs).toEqual(['aucun']);
      pick(...set('1k'), ...set('2k'));
      const imported = await load('importOnelvxeTextures("2k")');
      expect(imported.logs).toEqual(['Oak 2k']);
      expect(imported.nodes).toHaveLength(6);
      expect(await (stored.get('DIF.png') as Blob).text()).toBe('Oak/2k/Oak_DIF.png');
      expect((await load('storedOnelvxeTextures()')).logs).toEqual(['Oak 2k']);
      pick(...set('1k').slice(1));
      await expect(load('importOnelvxeTextures("1k")')).rejects.toThrow(/Aucun jeu complet/);
      pick(...set('1k'), ...set('4k'));
      await expect(load('importOnelvxeTextures("2k")')).rejects.toThrow(/Plusieurs/);
      expect((await load('storedOnelvxeTextures()')).logs).toEqual(['Oak 2k']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolves packaged scenes, material files and texture inputs through the configured asset base', async () => {
    const app = 'https://app.example/viewer/';
    const pack = 'https://storage.example/versions/v1';
    const resolveAssetUrl = (url: string): string => resolveSceneAssetEntry(url, pack, app);
    const calls: unknown[][] = [];
    const host = {
      ...idleHost(),
      loadScene: async (url: string) => { calls.push(['scene', url]); },
      assignMaterial: async (object: string, material: { url: string } | { xml: string }) => {
        calls.push(['assign', object, material]);
      },
    };
    const fetchText = async (url: string): Promise<string> => {
      calls.push(['fetch', url]);
      return `<materialx><standard_surface name="s" type="surfaceshader" />
        <surfacematerial name="m" type="material"><input name="surfaceshader" type="surfaceshader" nodename="s" /></surfacematerial></materialx>`;
    };
    await runScript(`
      await scene("./scenes/a.usda");
      await assign("/World/A", "./scenes/material.mtlx");
      await assign("/World/B", "https://other.example/scenes/material.mtlx");
      tex = new Image(); tex.file = "http://127.0.0.1:5173/scenes/tex.png";
      surface = new StandardSurface(); surface.base_color = tex.out;
      await assign("/World/C", surface);
      loaded = await load("./scenes/wood.mtlx");
    `, LIBRARY, { host, baseUrl: app, resolveAssetUrl, fetchText, filePrefix: `${pack}/` });
    expect(calls[0]).toEqual(['scene', `${pack}/scenes/a.usda`]);
    expect(calls[1]).toEqual(['assign', '/World/A', { url: `${pack}/scenes/material.mtlx` }]);
    expect(calls[2]).toEqual(['assign', '/World/B', { url: 'https://other.example/scenes/material.mtlx' }]);
    expect((calls[3]![2] as { xml: string }).xml).toContain(`value="${pack}/scenes/tex.png"`);
    expect(calls[4]).toEqual(['fetch', `${pack}/scenes/wood.mtlx`]);
  });
  it('updates explicitly exposed surface and image inputs without running the script again', async () => {
    const materials: string[] = [];
    const exposures: number[] = [];
    const logs: string[] = [];
    const host: ScriptHost = {
      ...idleHost(),
      objects: () => ['/World/ball'],
      assignMaterial: async (_path, document) => { if ('xml' in document) materials.push(document.xml); },
      setImageShader: async settings => { exposures.push(settings.exposure); },
      log: message => logs.push(message),
    };
    const run = await runScript(`
      surface = new StandardSurface();
      surface.base_color = [0.2, 0.3, 0.4];
      surface.base = 0.7;
      expose(surface, "base_color", "Couleur");
      ball = new Sphere({ material: surface });
      image = new ImageShader();
      image.exposure = 1;
      expose(image, "exposure");
      await postprocess(image.out);
      log("once");
    `, LIBRARY, { host });
    expect(run.parameters().map(parameter => [parameter.label, parameter.type, parameter.value])).toEqual([
      ['Couleur', 'color3', [0.2, 0.3, 0.4]], ['image.exposure', 'float', 1],
    ]);
    await run.setParameter('0', [0.8, 0.1, 0.2]);
    await run.setParameter('1', 2);
    expect(materials).toHaveLength(1);
    expect(materials[0]).toContain('value="0.8, 0.1, 0.2"');
    expect(exposures).toEqual([1, 2]);
    expect(logs).toEqual(['once']);
    expect(run.parameters()[0]!.value).toEqual([0.8, 0.1, 0.2]);
    await expect(run.setParameter('0', [1, 2])).rejects.toThrow(/expects color3/);
    expect(run.parameters()[0]!.value).toEqual([0.8, 0.1, 0.2]);
    await expect(run.setParameter('9', 1)).rejects.toThrow(/Unknown exposed parameter/);
  });

  it('updates existing material parameters without replacing other material edits', async () => {
    const calls: unknown[][] = [];
    const host: ScriptHost = {
      ...idleHost(),
      objects: () => ['/World/ball'],
      materialParameters: () => [{ id: 'surface:base', label: 'base', type: 'float', value: [0.7] }],
      setMaterialParameters: async (path, values) => { calls.push([path, [...values]]); },
      assignMaterial: async () => { throw new Error('material should not be replaced'); },
    };
    const run = await runScript(`
      surface = new StandardSurface(); surface.base = 0.7; expose(surface, "base");
      ball = new Sphere({ material: surface }); await render(1);
    `, LIBRARY, { host });
    await run.setParameter('0', 0.4);
    expect(calls).toEqual([['/World/ball', [['surface:base', [0.4]]]]]);
  });

  it('updates a preset input without discarding independent edits to its expanded graph', async () => {
    const preset = await runScript('fire = new Fire(); fire.emission = 1;', P17_LIBRARY);
    const expanded = fromXml(toXml(preset, P17_LIBRARY), P17_LIBRARY);
    const provenance = { namePath: '/' };
    const nodes = new Map<string, ResolvedNode>();
    for (const node of expanded.nodes.filter(candidate => candidate.def.category !== 'surfacematerial')) {
      nodes.set(node.name, {
        id: node.name, category: node.def.category,
        type: node.def.outputs.length > 1 ? 'multioutput' : node.def.outputs[0]!.type,
        provenance,
        inputs: [...node.inputs].map(([name, input]) => {
          const type = node.def.inputs.find(port => port.name === name)!.type;
          return {
            name, type, provenance,
            source: 'node' in input
              ? { kind: 'connection' as const, nodeId: input.node.name, output: input.output }
              : { kind: 'value' as const, type, value: Array.isArray(input.value) ? input.value.join(', ') : String(input.value) },
          };
        }),
      });
    }
    const noise = nodes.get('noise01')!;
    nodes.set('noise01', { ...noise, inputs: noise.inputs.map(input => input.name === 'outlow'
      ? { ...input, source: { kind: 'value', type: 'float', value: '0.25' } } : input) });
    const graph: ResolvedGraph = {
      nodes, terminals: [{ name: 'volumeshader', type: 'volumeshader', nodeId: 'fireVolume', provenance }],
    };
    let updated = '';
    const host: ScriptHost = {
      ...idleHost(), objects: () => ['/World/flame'],
      objectMaterial: () => ({ graph, name: 'fireMaterial' }),
      assignMaterial: async (_path, document) => { if ('xml' in document) updated = document.xml; },
    };
    const run = await runScript(`
      fire = new Fire(); fire.emission = 1; expose(fire, "emission");
      flame = new Volume({ material: fire }); await render(1);
    `, P17_LIBRARY, { host });
    await run.setParameter('0', 10);
    const result = fromXml(updated, P17_LIBRARY);
    expect(result.nodes.find(node => node.name === 'noise01')?.inputs.get('outlow')).toEqual({ value: 0.25 });
    expect(result.nodes.find(node => node.name === 'emissionValue')?.inputs.get('in2')).toEqual({ value: 10 });
  });

  it('rejects duplicate, connected and subsequently connected exposed inputs', async () => {
    await expect(runScript('s = new StandardSurface(); expose(s, "base"); expose(s, "base");', LIBRARY))
      .rejects.toThrow(/already exposed/);
    await expect(runScript('n = new Mix(); s = new StandardSurface(); s.base_color = n.out; expose(s, "base_color");', LIBRARY))
      .rejects.toThrow(/connected/);
    await expect(runScript('n = new Mix(); s = new StandardSurface(); expose(s, "base_color"); s.base_color = n.out;', LIBRARY))
      .rejects.toThrow(/connected/);
  });

  it('updates only the currently bound shader and rejects invalid or unbound values', async () => {
    const calls: string[] = [];
    const host: ScriptHost = {
      ...idleHost(),
      setEnvironmentShader: async settings => { calls.push(`${settings.model}:${settings.sunIntensity}`); },
    };
    const run = await runScript(`
      oldSky = new EnvironmentShader(); expose(oldSky, "sunIntensity");
      await environment(oldSky.out);
      sky = new EnvironmentShader(); expose(sky, "model"); expose(sky, "sunIntensity");
      await environment(sky.out);
    `, LIBRARY, { host });
    await expect(run.setParameter('0', 2)).rejects.toThrow(/not bound/);
    await expect(run.setParameter('1', 'invalid')).rejects.toThrow(/expects one of/);
    await run.setParameter('1', 'studio');
    await run.setParameter('2', 4);
    expect(calls).toEqual(['sky:8', 'sky:8', 'studio:8', 'studio:4']);
    expect(run.parameters()[0]!.value).toBe(8);
  });

  it('rebuilds exposed scatter parameters without duplicating instances or rerunning the script', async () => {
    const stages: string[] = [];
    const host: ScriptHost = {
      ...idleHost(),
      loadStage: async stage => { stages.push(stage.usda); },
      updateStage: async stage => { stages.push(stage.usda); },
    };
    const run = await runScript(`
      ground = new Plane({ width: 2, length: 2 });
      prototype = new Sphere();
      other = new Sphere();
      scatterSettings = new ScatterShader();
      scatterSettings.surfacePath = ground.path;
      scatterSettings.prototypePath = prototype.path;
      scatterSettings.density = 0.5;
      expose(scatterSettings, "density");
      expose(scatterSettings, "hidePrototype");
      expose(scatterSettings, "prototypePath");
      scatter(scatterSettings.out);
      log("once");
    `, LIBRARY, { host });
    await run.setParameter('0', 1);
    await run.setParameter('1', false);
    await run.setParameter('2', '/World/other');
    expect(run.logs).toEqual(['once']);
    const scene = await importUsdStage('scatter.usda', { reader: { read: async () => stages.at(-1)! } });
    const instances = buildSceneInstances(scene).instances.filter(instance => instance.primPath === '/World/scatter');
    expect(instances).toHaveLength(4);
    expect(stages.at(-1)!.match(/def PointInstancer/g)).toHaveLength(1);
    expect(scene.prims.get('/World/prototype')?.attributes.get('visibility')?.value).not.toBe('invisible');
    expect(scene.prims.get('/World/other')?.attributes.get('visibility')?.value).not.toBe('invisible');
    await expect(run.setParameter('2', '/World/missing')).rejects.toThrow(/prototypePath/);
    expect(run.parameters()[2]!.value).toBe('/World/other');
    await run.setParameter('1', true);
    const hidden = await importUsdStage('scatter.usda', { reader: { read: async () => stages.at(-1)! } });
    expect(hidden.prims.get('/World/other')?.attributes.get('visibility')?.value).toBe('invisible');
  });

  it('moves an exposed light filter and applies subsequent edits to its new target', async () => {
    const calls: unknown[][] = [];
    const host: ScriptHost = {
      ...idleHost(),
      setLight: async (path, changes) => { calls.push(['set', path, changes?.filter?.scale]); },
      moveLightFilter: async (from, to, settings) => { calls.push(['move', from, to, settings.scale]); },
    };
    const run = await runScript(`
      filter = new LightFilterShader();
      filter.lightPath = "/World/SpotA";
      expose(filter, "lightPath");
      expose(filter, "scale");
      await lightFilter(filter.out);
    `, LIBRARY, { host });
    await run.setParameter('0', '/World/SpotB');
    await run.setParameter('1', 7);
    expect(calls).toEqual([
      ['set', '/World/SpotA', 4],
      ['move', '/World/SpotA', '/World/SpotB', 4],
      ['set', '/World/SpotB', 7],
    ]);
  });

  it('refuses to edit a parameter after the viewer replaces the scene', async () => {
    let revision = 1;
    const calls: number[] = [];
    const host: ScriptHost = {
      ...idleHost(), sceneRevision: () => revision,
      setImageShader: async settings => { calls.push(settings.exposure); },
    };
    const run = await runScript('image = new ImageShader(); expose(image, "exposure"); await postprocess(image.out);', LIBRARY, { host });
    revision++;
    await expect(run.setParameter('0', 2)).rejects.toThrow(/scene changed/);
    expect(calls).toEqual([0]);
    expect(run.parameters()[0]!.value).toBe(0);
  });

  it('names nodes after variables and records values and connections', async () => {
    const graph = await runScript(`
      img = new Image();
      img.file = "wood.jpg";
      const s = new StandardSurface();
      s.base_color = img.out;
      s.base = 0.5;
      s.thin_walled = true;
    `, LIBRARY);
    expect(graph.nodes.map(node => [node.name, node.def.name])).toEqual([
      ['img', 'ND_image_color3'], ['s', 'ND_standard_surface_surfaceshader'],
    ]);
    const [img, s] = graph.nodes;
    expect(img!.inputs.get('file')).toEqual({ value: 'wood.jpg' });
    expect(s!.inputs.get('base_color')).toEqual({ node: img, output: 'out' });
    expect(s!.inputs.get('thin_walled')).toEqual({ value: true });
  });

  it('broadcasts numbers to colors and accepts a node as its single output', async () => {
    const graph = await runScript('m = new Mix(); m.fg = 0.25; n = new Mix(); n.bg = m;', LIBRARY);
    expect(graph.nodes[0]!.inputs.get('fg')).toEqual({ value: [0.25, 0.25, 0.25] });
    expect(graph.nodes[1]!.inputs.get('bg')).toEqual({ node: graph.nodes[0], output: 'out' });
  });

  it('selects variants and named outputs of multi-output nodes', async () => {
    const graph = await runScript('c = new Separate3(); m = new Mix("float"); m.fg = c.outg;', LIBRARY);
    expect(graph.nodes[1]!.inputs.get('fg')).toEqual({ node: graph.nodes[0], output: 'outg' });
  });

  it('gives unique names to unnamed and reassigned nodes', async () => {
    const graph = await runScript('n = new Image(); n = new Image(); new Noise3d();', LIBRARY);
    expect(graph.nodes.map(node => node.name)).toEqual(['n', 'n_2', 'noise3d']);
  });

  it('reports unknown nodes, inputs and type mismatches', async () => {
    await expect(runScript('x = new Bogus();', LIBRARY)).rejects.toThrow(/Bogus is not defined/);
    await expect(runScript('i = new Image(); i.fil = "a";', LIBRARY)).rejects.toThrow(/no input "fil".*Inputs: file, default/);
    await expect(runScript('n = new Noise3d(); n.octaves = 1.5;', LIBRARY)).rejects.toThrow(/n\.octaves expects a integer/);
    await expect(runScript('n = new Noise3d(); s = new StandardSurface(); s.base_color = n.out;', LIBRARY))
      .rejects.toThrow(/s\.base_color expects color3 but n\.out is float/);
    await expect(runScript('s = new StandardSurface(); s.out = 1;', LIBRARY)).rejects.toThrow(/output and cannot be assigned/);
    await expect(runScript('s = new StandardSurface(', LIBRARY)).rejects.toThrow(/Syntax error/);
  });

  it('sends procedural environment and screen-space image shader settings to the viewer', async () => {
    const calls: unknown[][] = [];
    const host: ScriptHost = {
      ...idleHost(),
      setEnvironmentShader: async settings => { calls.push(['environment', settings]); },
      setImageShader: async settings => { calls.push(['postprocess', settings]); },
    };
    const graph = await runScript(`
      env = new EnvironmentShader();
      env.model = "gradient";
      env.sunIntensity = 3;
      await environment(env.out);
      grade = new ImageShader();
      grade.contrast = 1.2;
      grade.vignette = 0.4;
      grade.distortion = 0.15;
      grade.toon = true;
      grade.toonLevels = 5;
      grade.outlineStrength = 0.75;
      await postprocess(grade.out);
    `, LIBRARY, { host });
    expect(calls).toEqual([
      ['environment', expect.objectContaining({ model: 'gradient', sunIntensity: 3 })],
      ['postprocess', expect.objectContaining({
        contrast: 1.2, vignette: 0.4, distortion: 0.15, chromaticAberration: 0,
        toon: true, toonLevels: 5, outlineStrength: 0.75, outlineThreshold: 0.12,
      })],
    ]);
    const xml = toXml(graph, LIBRARY);
    expect(xml).toContain('<environment_shader name="env" type="engine_environment_shader">');
    expect(xml).toContain('<image_shader name="grade" type="engine_image_shader">');
    expect(xml).not.toContain('<surfacematerial');
    expect(toScript(graph, LIBRARY)).toContain('await environment(env.out);\nawait postprocess(grade.out);');
  });

  it('passes validated camera lens settings through the graph terminal', async () => {
    const calls: unknown[] = [];
    const host: ScriptHost = { ...idleHost(), setImageShader: async settings => { calls.push(settings); } };
    const graph = await runScript(`
      lens = new LensShader();
      lens.projection = "equirectangular";
      lens.apertureRadius = 0.1;
      lens.focusDistance = 3;
      lens.bokehBlades = 6;
      lens.bokehRotation = 30;
      await postprocess(lens.out);
    `, LIBRARY, { host });
    expect(calls).toEqual([expect.objectContaining({ projection: 'equirectangular', apertureRadius: 0.1,
      focusDistance: 3, bokehBlades: 6, bokehRotation: 30 })]);
    expect(toXml(graph, LIBRARY)).toContain('<lens_shader');
    expect(toScript(graph, LIBRARY)).toContain('await postprocess(lens.out);');
    for (const assignment of ['projection = "bad"', 'apertureRadius = -1', 'focusDistance = 0',
      'bokehBlades = 2', 'bokehBlades = 17']) {
      await expect(runScript(`lens = new LensShader(); lens.${assignment}; await postprocess(lens.out);`, LIBRARY, { host }))
        .rejects.toThrow();
    }
    expect(calls).toHaveLength(1);
  });

  it('rejects out-of-range cel-shading and outline settings', async () => {
    const host: ScriptHost = { ...idleHost(), setImageShader: async () => {} };
    for (const assignment of ['toonLevels = 1', 'outlineStrength = 1.1', 'outlineThreshold = 0']) {
      await expect(runScript(`image = new ImageShader(); image.${assignment}; await postprocess(image.out);`, LIBRARY, { host }))
        .rejects.toThrow(/Invalid image-shader toon settings/);
    }
  });

  it('passes image bloom settings and rejects out-of-range values', async () => {
    const calls: unknown[] = [];
    const host: ScriptHost = { ...idleHost(), setImageShader: async settings => { calls.push(settings); } };
    await runScript('image = new ImageShader(); await postprocess(image.out);', LIBRARY, { host });
    await runScript('image = new ImageShader(); image.bloomStrength = 1.5; image.bloomThreshold = 3; await postprocess(image.out);', LIBRARY, { host });
    expect(calls).toEqual([
      expect.objectContaining({ bloomStrength: 0, bloomThreshold: 1 }),
      expect.objectContaining({ bloomStrength: 1.5, bloomThreshold: 3 }),
    ]);
    for (const assignment of ['bloomStrength = -0.1', 'bloomStrength = 2.1', 'bloomThreshold = -1', 'bloomThreshold = 4.1']) {
      await expect(runScript(`image = new ImageShader(); image.${assignment}; await postprocess(image.out);`, LIBRARY, { host }))
        .rejects.toThrow(/bloom/);
    }
    expect(calls).toHaveLength(2);
  });

  it('selects and serializes path-tracing AOV shaders', async () => {
    const calls: string[] = [];
    const host: ScriptHost = { ...idleHost(), setPathTracingView: async view => { calls.push(view); } };
    const graph = await runScript(`
      output = new AovShader();
      output.view = "normal";
      await aov(output.out);
    `, LIBRARY, { host });
    expect(calls).toEqual(['normal']);
    expect(toScript(graph, LIBRARY)).toContain('await aov(output.out);');
    await expect(runScript('output = new AovShader(); output.view = "beauty"; await aov(output.out);', LIBRARY, { host }))
      .rejects.toThrow(/expects albedo, normal, depth/);
  });

  it('selects named custom AOV graph values and round-trips the graph', async () => {
    const calls: string[] = [];
    const host: ScriptHost = { ...idleHost(), setPathTracingView: async view => { calls.push(view); } };
    const graph = await runScript(`
      p = new Position(); p.space = "world";
      split = new Separate3("ND_separate3_vector3"); split.in = p.out;
      output = new CustomAovShader(); output.name = "height"; output.source = "scalar";
      output.scalar = split.outy; await aov(output.out);
    `, LIBRARY, { host });
    expect(calls).toEqual(['custom:height:y:0']);
    const xml = toXml(graph, LIBRARY);
    const rebuilt = toScript(fromXml(xml, LIBRARY), LIBRARY);
    await runScript(rebuilt, LIBRARY, { host });
    expect(calls).toEqual(['custom:height:y:0', 'custom:height:y:0']);
    await runScript(`p = new Position(); p.space = "world"; o = new CustomAovShader();
      o.name = "world"; o.position = p.out; await aov(o.out);`, LIBRARY, { host });
    await runScript(`o = new CustomAovShader(); o.name = "mask"; o.source = "material_mask";
      o.materialId = 7; await aov(o.out);`, LIBRARY, { host });
    await runScript(`o = new CustomAovShader(); o.source = "scalar"; o.scalar = -2; await aov(o.out);`, LIBRARY, { host });
    expect(calls.slice(2)).toEqual(['custom:world:position:0', 'custom:mask:material_mask:7', 'custom:custom:constant:-2']);
  });

  it('rejects unsupported custom AOV graphs and inputs before dispatch', async () => {
    const host = idleHost();
    for (const script of [
      'p = new Position(); o = new CustomAovShader(); o.position = p.out; await aov(o.out);',
      'o = new CustomAovShader(); await aov(o.out);',
      'n = new Noise3d("float"); o = new CustomAovShader(); o.source = "scalar"; o.scalar = n.out; await aov(o.out);',
      'o = new CustomAovShader(); o.source = "material_mask"; o.materialId = -1; await aov(o.out);',
      'o = new CustomAovShader(); o.name = "../bad"; o.source = "scalar"; await aov(o.out);',
      'o = new CustomAovShader(); o.source = "material_id"; o.scalar = 1; await aov(o.out);',
      's = new StandardSurface(); await aov(s.out);',
    ]) await expect(runScript(script, LIBRARY, { host })).rejects.toThrow();
  });

  it('applies and serializes procedural light filters', async () => {
    const calls: unknown[][] = [];
    const host: ScriptHost = { ...idleHost(), setLight: async (path, changes) => { calls.push([path, changes]); } };
    const graph = await runScript(`
      filter = new LightFilterShader();
      filter.lightPath = "/World/Spot";
      filter.pattern = "grid";
      filter.scale = 5;
      await lightFilter(filter.out);
    `, LIBRARY, { host });
    expect(calls).toEqual([['/World/Spot', {
      filter: { pattern: 'grid', scale: 5, rotation: 0, softness: 0.04 },
    }]]);
    expect(toScript(graph, LIBRARY)).toContain('await lightFilter(filter.out);');
    await expect(runScript(`
      filter = new LightFilterShader();
      filter.lightPath = "/World/Spot";
      filter.pattern = "unknown";
      await lightFilter(filter.out);
    `, LIBRARY, { host })).rejects.toThrow(/expects "circle", "stripes" or "grid"/);
  });

  it('writes a particle system and its animated shared prototype into the stage', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      drop = new Sphere({ radius: 1, resolution: 8 });
      stream = new ParticleSystem();
      stream.prototype = drop;
      stream.count = 4;
      stream.rate = 2;
      stream.duration = 24;
      stream.ground = 0;
      await render(1);
    `, LIBRARY, { host });
    const scene = await importUsdStage('particles.usda', { reader: { read: async () => stages[0]! } });
    expect(sceneTimeline(scene)).toMatchObject({ animated: true, start: 0, end: 24 });
    expect(particleSystems(scene)).toMatchObject([{ path: '/World/particles', settings: { count: 4, ground: 0 }, size: 0.05 }]);
    expect(buildSceneInstances(scene).instances.filter(instance => instance.primPath === '/World/particles')).toHaveLength(4);
    expect(scene.prims.get('/World/drop')?.attributes.get('visibility')?.value).toBe('invisible');
    const prim = scene.prims.get('/World/particles')!;
    const attributes = new Map(prim.attributes);
    attributes.set('engine:particles', { ...attributes.get('engine:particles')!, value: '{' });
    const prims = new Map(scene.prims).set(prim.path, { ...prim, attributes });
    expect(() => particleSystems({ ...scene, prims })).toThrow(/invalid particle JSON/);
    await expect(runScript('drop = new Sphere(); p = new ParticleSystem({ prototype: drop, count: 1 }); await render(1);', LIBRARY, { host }))
      .rejects.toThrow(/enough slots/);
  });

  it('builds Extrusion and Tube meshes from script data and keys light translations', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      ring = new Extrusion({ shapes: [[[0, 0, 1, 0, 1, 1, 0, 1], [0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]]],
        width: 2, length: 2, depth: 0.1 });
      path = new Tube({ points: [[0, 0, 0], [1, 0.5, 0], [2, 0, 0]], radius: 0.05, resolution: 6 });
      path.visibilityKeyframes = [{ time: 0, visible: false }, { time: 12, visible: true }];
      glow = new SphereLight({ radius: 0.1 });
      glow.translateKeyframes = [{ time: 0, translate: [0, 1, 0] }, { time: 24, translate: [2, 1, 0] }];
      await render(1);
    `, LIBRARY, { host });
    const scene = await importUsdStage('shapes.usda', { reader: { read: async () => stages.at(-1)! } });
    const ring = scene.prims.get('/World/ring')!;
    expect(ring.attributes.get('engine:primitive')?.value).toBe('extrusion');
    const points = ring.attributes.get('points')?.value as readonly number[];
    expect(Math.max(...points.filter((_, i) => i % 3 === 1))).toBeCloseTo(0.1);
    expect(Math.min(...points.filter((_, i) => i % 3 === 0))).toBeCloseTo(-1);
    expect(scene.prims.get('/World/path')?.attributes.get('engine:primitive')?.value).toBe('tube');
    expect(scene.prims.get('/World/path')?.attributes.get('visibility')?.timeSamples?.length).toBe(2);
    expect(scene.prims.get('/World/glow')?.xformOps[0]?.timeSamples).toHaveLength(2);
    await expect(runScript('bad = new Extrusion({ shapes: [[[0, 0, 1, 0]]] }); await render(1);', LIBRARY, { host }))
      .rejects.toThrow(/no triangles/);
    await expect(runScript('bad = new Tube({ resolution: 2 });', LIBRARY, { host })).rejects.toThrow(/resolution/);
    await expect(runScript('bad = new DistantLight(); bad.translateKeyframes = [];', LIBRARY, { host }))
      .rejects.toThrow(/no property "translateKeyframes"/);
  });

  it('creates a script-defined SDF surface and writes its extracted mesh and bounds to USD', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      const sphere = (center, radius) => point =>
        Math.hypot(point[0] - center[0], point[1] - center[1], point[2] - center[2]) - radius;
      const smoothUnion = (a, b, k) => point => {
        const da = a(point), db = b(point);
        const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (db - da) / k));
        return db * (1 - h) + da * h - k * h * (1 - h);
      };
      blobs = new Sdf({
        field: smoothUnion(sphere([-0.35, 0, 0], 0.55), sphere([0.35, 0, 0], 0.55), 0.3),
        bounds: { min: [-1, -0.8, -0.8], max: [1, 0.8, 0.8] },
        resolution: 20
      });
      await render(1);
    `, LIBRARY, { host });
    const scene = await importUsdStage('sdf.usda', { reader: { read: async () => stages[0]! } });
    const prim = scene.prims.get('/World/blobs')!;
    expect(prim.typeName).toBe('Mesh');
    expect(prim.attributes.get('engine:primitive')?.value).toBe('sdf');
    expect(prim.attributes.get('engine:sdfBounds')?.value).toContain('"min"');
    expect(prim.attributes.has('engine:sdfExpression')).toBe(false);
    expect((prim.attributes.get('faceVertexIndices')?.value as readonly number[]).length).toBeGreaterThan(0);
    await expect(runScript('bad = new Sdf({ field: { type: "sphere", radius: 1 } });', LIBRARY, { host }))
      .rejects.toThrow(/function/);
    await expect(runScript('bad = new Sdf({ field: point => point[0] });', LIBRARY, { host }))
      .rejects.toThrow(/bounds/);
    await expect(runScript(`
      bad = new Sdf({ field: point => NaN, bounds: { min: [-1, -1, -1], max: [1, 1, 1] } });
    `, LIBRARY, { host })).rejects.toThrow(/finite signed distance/);
    await expect(runScript(`bad = new Sdf({
      field: point => Math.hypot(point[0], point[1], point[2]) - 1,
      bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
      resolution: 100
    });`, LIBRARY, { host }))
      .rejects.toThrow(/resolution/);
  });

  it('writes a GPU ImplicitSurface as a bounding-box proxy whose settings round-trip through USD', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      blob = new ImplicitSurface({
        sdf: "fn r(t: f32) -> f32 { return 0.5 + 0.1 * sin(t); }\\nfn sdf(p: vec3f, time: f32) -> f32 { return length(p) - r(time); }",
        bounds: { min: [-1, -1, -1], max: [1, 2, 1] },
        maxSteps: 128
      });
      blob.precision = 0.001;
      await render(1);
    `, LIBRARY, { host });
    const scene = await importUsdStage('implicit.usda', { reader: { read: async () => stages[0]! } });
    const prim = scene.prims.get('/World/blob')!;
    expect(prim.attributes.get('engine:primitive')?.value).toBe('implicit');
    expect(Math.max(...(prim.attributes.get('points')?.value as readonly number[]).filter((_, i) => i % 3 === 1))).toBe(2);
    expect(sceneImplicits(scene).get('/World/blob')).toMatchObject({
      bounds: { min: [-1, -1, -1], max: [1, 2, 1] }, maxSteps: 128, precision: 0.001, stepScale: 1,
      code: expect.stringContaining('\nfn sdf('),
    });
    await expect(runScript('bad = new ImplicitSurface({ sdf: "fn f() {}", bounds: { min: [-1, -1, -1], max: [1, 1, 1] } });', LIBRARY, { host }))
      .rejects.toThrow(/fn sdf/);
    await expect(runScript('bad = new ImplicitSurface({ sdf: "@group(0) @binding(0) var<storage> b: array<f32>; fn sdf(p: vec3f, t: f32) -> f32 { return 1.0; }" });', LIBRARY, { host }))
      .rejects.toThrow(/attributes/);
    await expect(runScript('bad = new ImplicitSurface({ sdf: "fn sdf(p: vec3f, t: f32) -> f32 { return 1.0; }" }); await render(1);', LIBRARY, { host }))
      .rejects.toThrow(/bounds/);
  });

  it('links a Simulation to an ImplicitSurface and carries it through USD', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      sim = new Simulation({ code: "fn grow(pos: vec2f, frame: u32, time: f32) -> vec4f { return gridLoad(0u, vec2i(pos)) + 1.0; }" });
      sim.passes = ["grow"];
      sim.width = 32; sim.height = 16;
      field = new ImplicitSurface({
        simulation: sim, bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
        sdf: "fn sdf(p: vec3f, time: f32) -> f32 { return length(p) - gridSample(0u, vec2f(0.5)).x; }",
      });
      await render(1);
    `, LIBRARY, { host });
    const scene = await importUsdStage('simulation.usda', { reader: { read: async () => stages[0]! } });
    expect(sceneImplicits(scene).get('/World/field')?.simulation).toMatchObject({
      passes: [{ name: 'grow', width: 32, height: 16, depth: 1, once: false }], width: 32, height: 16, rate: 60,
    });
    await expect(runScript('s = new Simulation(); s.width = 0;', LIBRARY, { host })).rejects.toThrow(/Simulation.width/);
    await expect(runScript('f = new ImplicitSurface(); f.simulation = { width: 4 };', LIBRARY, { host })).rejects.toThrow(/expects a Simulation/);
    await expect(runScript(`
      s = new Simulation({ code: "fn a(pos: vec2f, frame: u32, time: f32) -> vec4f { return vec4f(0.0); }", passes: ["b"], width: 4, height: 4 });
      f = new ImplicitSurface({ simulation: s, bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, sdf: "fn sdf(p: vec3f, time: f32) -> f32 { return 1.0; }" });
      await render(1);
    `, LIBRARY, { host })).rejects.toThrow(/fn b\(pos: vec2f/);
  });

  it('sends live Simulation inputs to the running scene without rebuilding it', async () => {
    const stages: string[] = [];
    const inputs: Array<[string, readonly number[]]> = [];
    const host: ScriptHost = {
      ...idleHost(),
      loadStage: async stage => { stages.push(stage.usda); },
      setSimulationInputs: async (key, values) => { inputs.push([key, values]); },
    };
    await runScript(`
      sim = new Simulation({ code: "fn grow(pos: vec2f, frame: u32, time: f32) -> vec4f { return gridInput(0u); }", passes: ["grow"], width: 4, height: 4, inputs: [1] });
      field = new ImplicitSurface({ simulation: sim, bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
        sdf: "fn sdf(p: vec3f, time: f32) -> f32 { return length(p) - gridInput(0u).x; }" });
      await render(1);
      sim.inputs = [0.5, 2];
      await render(1);
    `, LIBRARY, { host });
    expect(stages).toHaveLength(1);
    expect(sceneImplicits(await importUsdStage('inputs.usda', { reader: { read: async () => stages[0]! } })).get('/World/field')?.simulation?.inputs)
      .toEqual([1]);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]![1]).toEqual([0.5, 2]);
    expect(JSON.parse(inputs[0]![0])[1]).toEqual([{ name: 'grow', width: 4, height: 4, depth: 1, once: false }]);
  });

  it('uses presets and a scripted sphere as a particle collider', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      spark = new Cylinder({ height: 1, resolution: 6 });
      obstacle = new Sphere({ radius: 2 }); obstacle.translate = [1, 2, 3]; obstacle.scale = 2;
      p = new ParticleSystem({ prototype: spark, preset: "sparks", collider: obstacle });
      await render(1);
    `, LIBRARY, { host });
    const scene = await importUsdStage('particles.usda', { reader: { read: async () => stages[0]! } });
    expect(particleSystems(scene)).toMatchObject([{ trail: 0.12, settings: {
      velocity: [0, 5, 0], sphere: { center: [1, 2, 3], radius: 4 },
    } }]);
    await expect(runScript('drop = new Sphere(); bad = new Cube(); p = new ParticleSystem({ prototype: drop, collider: bad }); await render(1);', LIBRARY, { host }))
      .rejects.toThrow(/uniformly scaled Sphere/);
    await expect(runScript('drop = new Sphere(); p = new ParticleSystem({ prototype: drop, preset: "unknown" });', LIBRARY, { host }))
      .rejects.toThrow(/waterfall, mist, sparks, rain or snow/);
  });

  it('creates rain and snow systems with distinct falling presets', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      drop = new Sphere();
      rain = new ParticleSystem({ prototype: drop, preset: "rain" });
      snow = new ParticleSystem({ prototype: drop, preset: "snow" });
      await render(1);
    `, LIBRARY, { host });
    const scene = await importUsdStage('particles.usda', { reader: { read: async () => stages[0]! } });
    const [rain, snow] = particleSystems(scene);
    expect(rain?.settings.velocity[1]).toBeLessThan(snow!.settings.velocity[1]);
    expect(rain?.trail).toBeGreaterThan(0);
    expect(snow?.trail).toBe(0);
  });

  it('scatters a seeded, uniform count of scripted primitives over a surface', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    const source = `
      ground = new Plane();
      ground.width = 2;
      ground.length = 2;
      rock = new Sphere();
      mat = new StandardSurface(); rock.material = mat.out;
      settings = new ScatterShader();
      settings.surfacePath = ground.path;
      settings.prototypePath = rock.path;
      settings.density = 0.5;
      settings.seed = 7;
      await scatter(settings.out);
    `;
    const graph = await runScript(source, LIBRARY, { host });
    expect(stages).toHaveLength(1);
    expect(stages[0]!.match(/def Sphere/g)).toHaveLength(2);
    const scene = await importUsdStage('scatter.usda', { reader: { read: async () => stages[0]! } });
    const instances = buildSceneInstances(scene, { materials: resolveSceneMaterials(scene) }).instances.filter(instance => instance.primPath === '/World/scatter');
    expect(instances).toHaveLength(2);
    expect(new Set(instances.map(instance => instance.prototypeId)).size).toBe(1);
    expect(instances.every(instance => instance.materialPath === '/World/Looks/mat_material')).toBe(true);
    expect(scene.prims.get('/World/rock')?.attributes.get('visibility')?.value).toBe('invisible');
    const animation = animateScene(scene, 0, { instances, geometries: new Map() } as unknown as SceneResources);
    expect(animation.hidden.size).toBe(0);
    expect([...animation.transforms.get(instances[0]!.id)!]).toEqual([...instances[0]!.transform]);
    expect(toScript(graph, LIBRARY)).toContain('await scatter(settings.out);');
    const repeated: string[] = [];
    await runScript(source, LIBRARY, { host: { ...host, loadStage: async stage => { repeated.push(stage.usda); } } });
    expect(repeated).toEqual(stages);
  });

  it('samples a spatial density graph in world space with reproducible shared placements', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    const source = `
      ground = new Plane(); ground.width = 2; ground.length = 2; ground.translate = [1, 0, 0];
      rock = new Sphere(); rock.scale = [2, 1, 0.5]; rock.rotate = [20, 10, 30];
      p = new Position(); p.space = "world";
      split = new Separate3("ND_separate3_vector3"); split.in = p.out;
      mask = new Clamp("float"); mask.in = split.outx; mask.low = 0; mask.high = 1;
      density = new Multiply("float"); density.in1 = mask.out; density.in2 = 80;
      settings = new ScatterShader(); settings.surfacePath = ground.path; settings.prototypePath = rock.path;
      settings.density = density.out; settings.seed = 17; settings.hidePrototype = false;
      await scatter(settings.out);
    `;
    const graph = await runScript(source, LIBRARY, { host });
    await runScript(source, LIBRARY, { host });
    expect(stages[0]).toBe(stages[1]);
    await runScript(source.replace('settings.seed = 17', 'settings.seed = 18'), LIBRARY, { host });
    expect(stages[2]).not.toBe(stages[0]);
    expect(toScript(graph, LIBRARY)).toContain('settings.density = density.out');
    const scene = await importUsdStage('scatter.usda', { reader: { read: async () => stages[0]! } });
    const placed = buildSceneInstances(scene).instances.filter(instance => instance.primPath === '/World/scatter');
    expect(placed.length).toBeGreaterThan(100);
    expect(new Set(placed.map(instance => instance.prototypeId)).size).toBe(1);
    expect(placed.filter(instance => instance.transform[12]! > 1).length).toBeGreaterThan(placed.length * 0.55);
    expect(placed.some(instance => instance.transform[12]! < 1)).toBe(true);
    expect(placed.every(instance => instance.transform[12]! >= 0 && instance.transform[12]! <= 2)).toBe(true);
    expect(scene.prims.get('/World/rock')?.attributes.get('visibility')?.value).not.toBe('invisible');
    const matrix = placed[0]!.transform;
    expect(Math.hypot(matrix[0]!, matrix[1]!, matrix[2]!)).toBeCloseTo(2, 5);
    expect(Math.hypot(matrix[4]!, matrix[5]!, matrix[6]!)).toBeCloseTo(1, 5);
    expect(Math.hypot(matrix[8]!, matrix[9]!, matrix[10]!)).toBeCloseTo(0.5, 5);
  });

  it('rejects unsupported and invalid scatter density graphs', async () => {
    const prefix = 'ground = new Plane(); rock = new Sphere(); s = new ScatterShader(); s.surfacePath = ground.path; s.prototypePath = rock.path;';
    await expect(runScript(`${prefix} n = new Noise3d("float"); s.density = n.out; await scatter(s.out);`, LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/Scatter density graph does not support/);
    await expect(runScript(`${prefix} p = new Position(); p.space = "camera"; split = new Separate3("ND_separate3_vector3"); split.in = p.out; s.density = split.outx; await scatter(s.out);`, LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/only object and world/);
    await expect(runScript(`${prefix} p = new Position(); split = new Separate3("ND_separate3_vector3"); split.in = p.out; s.density = split.outx; await scatter(s.out);`, LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/finite float in \[0, 100\]/);
    await expect(runScript(`${prefix} ground.width = 200; ground.length = 200; p = new Position(); split = new Separate3("ND_separate3_vector3"); split.in = p.out; s.density = split.outx; await scatter(s.out);`, LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/candidate limit/);
    await expect(runScript(`${prefix} ground.width = 100; ground.length = 100; s.density = 1; await scatter(s.out);`, LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/limit is 5000/);
  });

  it('handles empty scatters and rebuilds shared prototypes after scene edits', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      ground = new Plane(); rock = new Sphere();
      s = new ScatterShader(); s.surfacePath = ground.path; s.prototypePath = rock.path;
      s.density = 0; await scatter(s.out);
      rock.radius = 2; s.density = 1; await scatter(s.out);
    `, LIBRARY, { host });
    expect(stages).toHaveLength(2);
    const scene = await importUsdStage('scatter.usda', { reader: { read: async () => stages[1]! } });
    const instances = buildSceneInstances(scene).instances;
    expect(instances.filter(instance => instance.primPath === '/World/scatter')).toHaveLength(0);
    expect(instances.filter(instance => instance.primPath === '/World/scatter_2')).toHaveLength(1);
    expect(scene.prims.get('/World/scatter_2/Prototype')?.attributes.get('radius')?.value).toBe(2);
  });

  it('rejects graph-connected environment inputs until shader graph evaluation is supported', async () => {
    await expect(runScript(`
      noise = new Noise3d();
      env = new EnvironmentShader();
      env.sunIntensity = noise.out;
      await environment(env.out);
    `, LIBRARY, { host: idleHost() })).rejects.toThrow(/connected inputs are not supported/);
  });

  it('validates the P12 environment and post-processing example', async () => {
    const source = readFileSync(join('examples', 'scripts', 'p12-environment-postprocess.js'), 'utf8');
    const graph = await runScript(source, LIBRARY, { host: idleHost() });
    expect(graph.nodes.some(node => node.def.name === 'ND_engine_environment_shader')).toBe(true);
    expect(graph.nodes.some(node => node.def.name === 'ND_engine_image_shader')).toBe(true);
  });

  it.each(['water', 'lava', 'fire', 'smoke', 'clouds'])('runs the P17 %s frame-sequence example', async name => {
    const source = readFileSync(join('examples', 'scripts', `p17-${name}.js`), 'utf8');
    const graph = await runScript(source, P17_LIBRARY, { host: idleHost() });
    expect(source).toContain('await setTime(frame)');
    expect(source).toContain('01-raster/frame-');
    expect(source).toContain('02-pathtracing/frame-');
    expect(graph.nodes.some(node => node.def.category === name)).toBe(true);
  });

  it.each(['surface-presets', 'cloud-profiles'])('runs the P17 %s frame-sequence example', async name => {
    const source = readFileSync(join('examples', 'scripts', `p17-${name}.js`), 'utf8');
    const graph = await runScript(source, P17_LIBRARY, { host: idleHost() });
    expect(source).toContain('await setTime(frame)');
    expect(source).toContain('01-raster/frame-');
    expect(source).toContain('02-pathtracing/frame-');
    if (name === 'surface-presets') {
      expect(graph.nodes.some(node => node.def.category === 'ice')).toBe(true);
      expect(graph.nodes.some(node => node.def.category === 'mud')).toBe(true);
      expect(graph.nodes.some(node => node.def.category === 'wet_sand')).toBe(true);
    } else {
      expect(graph.nodes.some(node => node.def.category === 'clouds')).toBe(true);
      expect(source).toContain('profile = 2');
    }
  });

  it('keeps JavaScript available for computed values', async () => {
    const graph = await runScript('m = new Mix("float"); for (let i = 0; i < 3; i++) m.mix = Math.min(1, i * 0.4);', LIBRARY);
    expect(graph.nodes[0]!.inputs.get('mix')).toEqual({ value: 0.8 });
  });

  it('throws ScriptError instances', async () => {
    await expect(runScript('undefinedVariable.x = 1;', LIBRARY)).rejects.toThrow(ScriptError);
  });
});

describe('XML conversion', () => {
  const SCRIPT = `img = new Image();
img.file = "wood.jpg";

c = new Separate3();
c.in = img.out;

m = new Mix("float");
m.fg = c.outr;
m.mix = 0.5;

s = new StandardSurface();
s.base_color = img.out;
s.base = m.out;
s.thin_walled = true;
`;

  it('writes MaterialX with an automatic surfacematerial', async () => {
    const xml = toXml(await runScript(SCRIPT, LIBRARY), LIBRARY, { filePrefix: 'http://host/textures/' });
    expect(xml).toContain('<materialx version="1.39" fileprefix="http://host/textures/">');
    expect(xml).toContain('<image name="img" type="color3">');
    expect(xml).toContain('<input name="file" type="filename" value="wood.jpg" />');
    expect(xml).toContain('<separate3 name="c" type="multioutput" nodedef="ND_separate3_color3">');
    expect(xml).toContain('<mix name="m" type="float" nodedef="ND_mix_float">');
    expect(xml).toContain('<input name="fg" type="float" nodename="c" output="outr" />');
    expect(xml).toContain('<input name="thin_walled" type="boolean" value="true" />');
    expect(xml).toContain('<surfacematerial name="material" type="material">');
    expect(xml).toContain('<input name="surfaceshader" type="surfaceshader" nodename="s" />');
  });

  it('exports reusable P17 surface and volume presets with their shader terminals', async () => {
    const water = await runScript('water = new Water();', P17_LIBRARY);
    const waterXml = toXml(water, P17_LIBRARY);
    expect(waterXml).not.toContain('<water ');
    expect(waterXml).toContain('<standard_surface');
    expect(waterXml).toContain('<displacement');
    expect(waterXml).toContain('<surfacematerial name="material" type="material">');
    expect(waterXml).toContain('<input name="surfaceshader" type="surfaceshader" nodename="waterSurface" />');
    expect(waterXml).toContain('<input name="displacementshader" type="displacementshader" nodename="waveDisplacement" />');

    const fire = await runScript('fire = new Fire();', P17_LIBRARY);
    const fireXml = toXml(fire, P17_LIBRARY);
    expect(fireXml).not.toContain('<fire ');
    expect(fireXml).toContain('<volume');
    expect(fireXml).toContain('<surfacematerial name="material" type="material" nodedef="ND_engine_volume_material">');
    expect(fireXml).toContain('<input name="volumeshader" type="volumeshader" nodename="fireVolume" />');

    for (const [source, category] of [['new Ice();', 'ice'], ['new Mud();', 'mud'], ['new WetSand();', 'wet_sand']]) {
      const graph = await runScript(`surface = ${source}`, P17_LIBRARY);
      expect(graph.nodes.some(node => node.def.category === category)).toBe(true);
    }
  });
  it('expands presets without trying to expand native engine shaders', async () => {
    const graph = await runScript('sky = new EnvironmentShader(); fire = new Fire();', P17_LIBRARY);
    const xml = toXml(graph, P17_LIBRARY);
    expect(xml).toContain('<environment_shader');
    expect(xml).toContain('<volume');
    expect(xml).not.toContain('<fire ');
    expect(fromXml(xml, P17_LIBRARY).nodes.some(node => node.def.category === 'environment_shader')).toBe(true);
  });

  it('writes script-created volume bounds and binds a volumetric shader', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      water = new Water();
      pond = new Plane({ width: 4, length: 4, material: water });
      fire = new Fire();
      bounds = new Volume({ width: 2, height: 4, length: 3 });
      bounds.material = fire;
      await render();
    `, P17_LIBRARY, { host });
    expect(stages).toHaveLength(1);
    expect(stages[0]).toContain('def Material "water_material"');
    expect(stages[0]).toContain('def Mesh "bounds"');
    expect(stages[0]).toContain('custom token engine:primitive = "volume"');
    const scene = await importUsdStage('p17-fire.usda', { reader: { read: async () => stages[0]! } });
    const volumePrim = scene.prims.get('/World/bounds')!;
    expect(volumePrim.typeName).toBe('Mesh');
    expect(volumePrim.attributes.get('points')?.value).toHaveLength(24);
    const instances = buildSceneInstances(scene, { materials: resolveSceneMaterials(scene) });
    expect(instances.instances.find(instance => instance.primPath === '/World/bounds')?.materialPath)
      .toBe('/World/Looks/fire_material');
  });

  it('exports script-created point lights for both renderer backends', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    await runScript(`
      fireLight = new PointLight();
      fireLight.color = [1, 0.24, 0.04];
      fireLight.intensity = 36;
      fireLight.exposure = 1;
      fireLight.radius = 0.18;
      fireLight.translate = [0, 1, 0];
      await render();
    `, P17_LIBRARY, { host });

    expect(stages).toHaveLength(1);
    expect(stages[0]).toContain('def PointLight "fireLight"');
    const scene = await importUsdStage('p17-light.usda', { reader: { read: async () => stages[0]! } });
    expect(importLights(scene)).toMatchObject([{
      path: '/World/fireLight', usdType: 'PointLight', type: 'point',
      color: [1, 0.24, 0.04], intensity: 36, exposure: 1, radius: 0.18,
    }]);
  });

  it('rejects invalid point-light color and size', async () => {
    await expect(runScript('lamp = new PointLight(); lamp.radius = 0;', P17_LIBRARY)).rejects.toThrow(/lamp.radius/);
    await expect(runScript('lamp = new PointLight(); lamp.color = [1, -1, 0];', P17_LIBRARY)).rejects.toThrow(/lamp.color/);
  });

  it.each(['SpotLight', 'RectLight', 'DiskLight', 'DomeLight'])('exports and removes scripted %s nodes', async type => {
    const stages: string[] = [];
    await runScript(`anchor = new Sphere({ material: new StandardSurface() });
      lamp = new ${type}(); lamp.intensity = 3; await render(); lamp.remove(); await render();`, P17_LIBRARY, {
      host: { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } },
    });
    const scene = await importUsdStage('light.usda', { reader: { read: async () => stages[0]! } });
    expect(importLights(scene)[0]).toMatchObject({ usdType: type, intensity: 3, color: [1, 1, 1] });
    expect(stages.at(-1)).not.toContain(`def ${type} "lamp"`);
  });

  it('resolves a relative DomeLight texture against the page, not the generated layer', async () => {
    const stages: string[] = [];
    await runScript(`sky = new DomeLight({ texture: "./examples/environments/sky.hdr" });
      data = new DomeLight({ texture: "data:image/vnd.radiance;base64,AAAA" }); await render();`, P17_LIBRARY, {
      host: { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } }, baseUrl: 'https://example.test/app/',
    });
    expect(stages[0]).toContain('asset inputs:texture:file = @https://example.test/app/examples/environments/sky.hdr@');
    expect(stages[0]).toContain('asset inputs:texture:file = @data:image/vnd.radiance;base64,AAAA@');
  });

  it('embeds an independent OBJ in the scripted USD stage without importing its materials', async () => {
    const stages: string[] = [];
    const data = btoa('o Triangle\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    await runScript(`mesh = await importMesh("data:model/obj;base64,${data}", "/World/Mesh");
      mesh.material = new StandardSurface(); await render();`, LIBRARY, {
      host: { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } },
    });
    expect(stages).toHaveLength(1);
    expect(stages[0]).toContain('def Mesh "mesh"');
    expect(stages[0]).toContain('int[] faceVertexIndices = [0, 1, 2]');
  });

  it('refines an imported mesh near a box and binds a named material of a .mtlx document', async () => {
    const stages: Array<{ usda: string }> = [];
    const fetched: string[] = [];
    const fetchText = async (url: string): Promise<string> => {
      fetched.push(url);
      return `<materialx>
        <LamaConductor name="first_bsdf" type="BSDF" /><LamaSurface name="first" type="material" />
        <LamaConductor name="second_bsdf" type="BSDF" /><LamaSurface name="second" type="material" />
      </materialx>`;
    };
    // A 1 × 1 square: refined to edges of at most 0.3 in its lower half only.
    const data = btoa('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3\nf 1 3 4\n');
    await runScript(`tile = await importMesh("data:model/obj;base64,${data}", "/World/Mesh", { maxEdgeLength: 0.3, within: { min: [-1, -1, -1], max: [2, 0.4, 1] } });
      tile.material = "lib/metals.mtlx#second"; await render();`, LIBRARY, {
      host: { ...idleHost(), loadStage: async stage => { stages.push({ usda: stage.usda }); } },
      baseUrl: 'https://host/app/', fetchText,
    });
    const triangles = /int\[\] faceVertexCounts = \[([^\]]*)\]/.exec(stages[0]!.usda)![1]!.split(',').length;
    expect(triangles).toBeGreaterThan(8);
    expect(fetched).toEqual(['https://host/app/lib/metals.mtlx']);
    expect(stages[0]!.usda).toContain('prepend references = @https://host/app/lib/metals.mtlx@</MaterialX/Materials/second>');
    const rejects = (script: string, message: RegExp) => expect(runScript(script, LIBRARY, { host: idleHost(), fetchText })).rejects.toThrow(message);
    await rejects(`m = await importMesh("data:model/obj;base64,${data}", "/World/Mesh", { maxEdgeLength: 0 });`, /maxEdgeLength must be a positive number/);
    await rejects(`m = await importMesh("data:model/obj;base64,${data}", "/World/Mesh", { maxEdgeLength: 1, within: { min: [1, 1, 1], max: [0, 0, 0] } });`, /within expects/);
    await rejects(`m = await importMesh("data:model/obj;base64,${data}", "/World/Mesh", { step: 1 });`, /no setting "step"/);
    await rejects(`m = await importMesh("data:model/obj;base64,${data}", "/World/Mesh"); m.material = "lib/metals.mtlx#third"; await render();`, /has no material "third"/);
  });

  it('exports an oriented distant light without point-light attenuation or geometry', async () => {
    const stages: string[] = [];
    await runScript(`
      sun = new DistantLight({ intensity: 4, rotate: [-60, -60, 0] });
      await render();
    `, P17_LIBRARY, { host: { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } } });
    const scene = await importUsdStage('sun.usda', { reader: { read: async () => stages[0]! } });
    const [sun] = importLights(scene);
    expect(sun).toMatchObject({ type: 'distant', intensity: 4, color: [1, 1, 1], angle: 0 });
    expect(sun!.transform[10]).toBeCloseTo(0.25);
    expect(stages[0]).not.toContain('inputs:radius');
    await expect(runScript('sun = new DistantLight(); sun.intensity = -1;', P17_LIBRARY)).rejects.toThrow(/sun.intensity/);
    await expect(runScript('sun = new DistantLight(); sun.radius = 1;', P17_LIBRARY)).rejects.toThrow(/no property "radius"/);
    await expect(runScript('x = new Union({ base: new DistantLight(), tool: new Sphere() });', P17_LIBRARY))
      .rejects.toThrow(/cannot reference/);
  });

  it('round-trips script → XML → script', async () => {
    const xml = toXml(await runScript(SCRIPT, LIBRARY), LIBRARY);
    const script = toScript(fromXml(xml, LIBRARY), LIBRARY);
    expect(script).toBe(`${SCRIPT}
material = new Surfacematerial();
material.surfaceshader = s.out;
`);
    expect(toXml(await runScript(script, LIBRARY), LIBRARY)).toBe(xml);
  });

  it('infers NodeDefs from node and input types and orders sources first', async () => {
    const graph = fromXml(`<materialx version="1.39">
      <mix name="blend" type="color3">
        <input name="fg" type="color3" nodename="tex" />
        <input name="mix" type="color3" value="0.5, 0.5, 0.5" />
      </mix>
      <image name="tex" type="color3"><input name="file" type="filename" value="a &amp; b.png" /></image>
    </materialx>`, LIBRARY);
    expect(graph.nodes[0]!.def.name).toBe('ND_mix_color3_color3');
    expect(toScript(graph, LIBRARY)).toBe(`tex = new Image();
tex.file = "a & b.png";

blend = new Mix("ND_mix_color3_color3");
blend.fg = tex.out;
blend.mix = [0.5, 0.5, 0.5];
`);
  });

  it('renames nodes that collide with JavaScript keywords or node classes', async () => {
    const graph = fromXml('<materialx><image name="new" type="color3" /><image name="Mix" type="color3" /></materialx>', LIBRARY);
    expect(toScript(graph, LIBRARY)).toBe('new_ = new Image();\n\nMix_ = new Image();\n');
  });

  it('flattens node graphs, resolving outputs, interface inputs, file prefixes and color spaces', async () => {
    const graph = fromXml(`<materialx version="1.39" fileprefix="textures/">
      <noise3d name="weight" type="float"><input name="amplitude" type="float" value="0.5" /></noise3d>
      <image name="img" type="color3"><input name="file" type="filename" value="/abs/base.png" /></image>
      <nodegraph name="NG" fileprefix="wood/">
        <input name="tint" type="color3" value="0.5" />
        <input name="amount" type="float" nodename="weight" />
        <image name="img" type="color3">
          <input name="file" type="filename" value="albedo.png" colorspace="srgb_texture" />
        </image>
        <mix name="blend" type="color3">
          <input name="fg" type="color3" nodename="img" />
          <input name="bg" type="color3" interfacename="tint" />
          <input name="mix" type="float" interfacename="amount" />
        </mix>
        <output name="color" type="color3" nodename="blend" />
      </nodegraph>
      <standard_surface name="surface" type="surfaceshader" nodedef="ND_standard_surface_surfaceshader_100">
        <input name="base_color" type="color3" nodegraph="NG" output="color" />
      </standard_surface>
      <surfacematerial name="mat" type="material">
        <input name="surfaceshader" type="surfaceshader" nodename="surface" />
        <input name="displacementshader" type="displacementshader" value="" />
      </surfacematerial>
      <look name="default"><materialassign name="assign" material="mat" geom="/World" /></look>
    </materialx>`, LIBRARY);
    expect(toScript(graph, LIBRARY)).toBe(`weight = new Noise3d();
weight.amplitude = 0.5;

img = new Image();
img.file = "/abs/base.png";

NG_img = new Image();
NG_img.colorspace = "srgb_texture";
NG_img.file = "wood/albedo.png";

blend = new Mix();
blend.fg = NG_img.out;
blend.bg = [0.5, 0.5, 0.5];
blend.mix = weight.out;

surface = new StandardSurface("ND_standard_surface_surfaceshader_100");
surface.base_color = blend.out;

mat = new Surfacematerial();
mat.surfaceshader = surface.out;
`);
    const xml = toXml(graph, LIBRARY);
    expect(xml).toContain('<input name="file" type="filename" value="wood/albedo.png" colorspace="srgb_texture" />');
    expect(xml).toContain('<standard_surface name="surface" type="surfaceshader" nodedef="ND_standard_surface_surfaceshader_100">');
  });

  it('expands nodes of document NodeDefs into the nodes of their nodegraph implementation', async () => {
    const graph = fromXml(`<materialx version="1.39">
      <nodedef name="ND_tinted" node="tinted">
        <input name="tint" type="color3" value="0.2, 0.4, 0.6" />
        <input name="amount" type="float" value="1 2" />
        <input name="source" type="color3" />
        <output name="out" type="color3" />
        <output name="red" type="float" />
      </nodedef>
      <nodegraph name="NG_tinted" nodedef="ND_tinted">
        <mix name="blend" type="color3">
          <input name="fg" type="color3" interfacename="tint" />
          <input name="bg" type="color3" interfacename="source" />
          <input name="mix" type="float" interfacename="amount" />
        </mix>
        <separate3 name="split" type="multioutput">
          <input name="in" type="color3" nodename="blend" />
          <output name="outr" type="float" />
        </separate3>
        <output name="out" type="color3" nodename="blend" />
        <output name="red" type="float" nodename="split" output="outr" />
      </nodegraph>
      <image name="tex" type="color3"><input name="file" type="filename" value="a.png" /></image>
      <tinted name="first" type="multioutput">
        <input name="source" type="color3" nodename="tex" />
      </tinted>
      <tinted name="second" type="multioutput">
        <input name="tint" type="color3" value="1, 0, 0" />
      </tinted>
      <standard_surface name="surface" type="surfaceshader">
        <input name="base_color" type="color3" nodename="first" output="out" />
        <input name="base" type="float" nodename="second" output="red" />
      </standard_surface>
    </materialx>`, LIBRARY);
    expect(toScript(graph, LIBRARY)).toBe(`tex = new Image();
tex.file = "a.png";

blend = new Mix();
blend.fg = [0.2, 0.4, 0.6];
blend.bg = tex.out;

split = new Separate3();
split.in = blend.out;

second_blend = new Mix();
second_blend.fg = [1, 0, 0];

second_split = new Separate3();
second_split.in = second_blend.out;

surface = new StandardSurface();
surface.base_color = blend.out;
surface.base = second_split.outr;
`);
    expect(graph.nodes.map(node => node.name)).toEqual(['tex', 'blend', 'split', 'second_blend', 'second_split', 'surface']);
    expect(() => fromXml(`<materialx><nodedef name="ND_loop" node="loop"><output name="out" type="float" /></nodedef>
      <nodegraph name="NG_loop" nodedef="ND_loop"><loop name="again" type="float" /><output name="out" type="float" nodename="again" /></nodegraph>
      <loop name="l" type="float" /></materialx>`, LIBRARY)).toThrow(/implemented recursively/);
    expect(() => fromXml('<materialx><nodedef name="ND_ext" node="ext"><output name="out" type="float" /></nodedef><ext name="e" type="float" /></materialx>', LIBRARY))
      .toThrow(/has no nodegraph implementation/);
  });

  it('inlines xi:include documents once, keeping their textures relative to their own folder', async () => {
    const files: Record<string, string> = {
      'https://host/page/lib/a.mtlx': `<materialx fileprefix="tex/" xmlns:xi="http://www.w3.org/2001/XInclude">
        <xi:include href="../shared/b.mtlx" />
        <image name="ia" type="color3"><input name="file" type="filename" value="a.png" /></image>
      </materialx>`,
      'https://host/page/shared/b.mtlx': `<materialx>
        <nodegraph name="NG" fileprefix="maps/">
          <image name="ib" type="color3"><input name="file" type="filename" value="b.png" /></image>
          <output name="out" type="color3" nodename="ib" />
        </nodegraph>
        <image name="ic" type="color3"><input name="file" type="filename" value="c.png" /></image>
      </materialx>`,
    };
    const fetched: string[] = [];
    const fetchText = async (url: string): Promise<string> => { fetched.push(url); return files[url]!; };
    const xml = await inlineIncludes(`<materialx xmlns:xi="http://www.w3.org/2001/XInclude">
      <xi:include href="lib/a.mtlx" />
      <xi:include href="shared/b.mtlx" />
      <image name="root" type="color3"><input name="file" type="filename" value="r.png" /></image>
    </materialx>`, 'https://host/page/index.html', fetchText);
    expect(fetched).toEqual(['https://host/page/lib/a.mtlx', 'https://host/page/shared/b.mtlx']);
    expect(xml).not.toContain('xi:include');
    const graph = fromXml(xml, LIBRARY);
    expect(graph.nodes.map(node => [node.name, node.inputs.get('file')])).toEqual([
      ['ib', { value: 'https://host/page/shared/maps/b.png' }],
      ['ic', { value: 'https://host/page/shared/c.png' }],
      ['ia', { value: 'https://host/page/lib/tex/a.png' }],
      ['root', { value: 'r.png' }],
    ]);
    await expect(inlineIncludes('<materialx><image name="i" type="color3" /></materialx>', 'https://host/', fetchText))
      .resolves.toBe('<materialx><image name="i" type="color3" /></materialx>');
    expect(() => fromXml('<materialx><xi:include href="x.mtlx" /></materialx>', LIBRARY)).toThrow(/must be inlined/);
  });

  it('sets the color space attribute from scripts and keeps it on nodes without file inputs', async () => {
    const graph = await runScript('i = new Image(); i.colorspace = "srgb_texture"; m = new Mix(); m.colorspace = "acescg"; sceneImage = new Image(); sceneImage.colorspace = "lin_rec2020_scene"; raw = new Image(); raw.colorspace = "data";', LIBRARY);
    expect(graph.nodes.map(node => node.colorspace)).toEqual(['srgb_texture', 'acescg', 'lin_rec2020_scene', 'data']);
    expect(MATERIALX_COLORSPACES).toContain('lin_rec2020_scene');
    expect(MATERIALX_COLORSPACES).toContain('data');
    const xml = toXml(graph, LIBRARY);
    expect(xml).toContain('<image name="i" type="color3" colorspace="srgb_texture" />');
    await expect(runScript('i = new Image(); i.colorspace = 1;', LIBRARY)).rejects.toThrow(/colorspace expects a color space name/);
  });

  it('rejects unsupported documents', async () => {
    expect(() => fromXml('<foo />', LIBRARY)).toThrow(/<materialx> root is missing/);
    expect(() => fromXml('<materialx><nodegraph name="g" /><image name="i" type="color3"><input name="default" type="color3" nodegraph="g" /></image></materialx>', LIBRARY))
      .toThrow(/unknown output "g\."/);
    expect(() => fromXml('<materialx><image name="i" type="color3"><input name="x" type="float" value="1" /></image></materialx>', LIBRARY))
      .toThrow(/No image NodeDef matches/);
    expect(() => fromXml('<materialx><mix name="m" type="float"><input name="fg" type="float" nodename="nope" /></mix></materialx>', LIBRARY))
      .toThrow(/unknown node "nope"/);
  });
});

describe('expressions', () => {
  const nodedef = (name: string, node: string, inputs: string, output: string): string =>
    `<nodedef name="${name}" node="${node}">${inputs}<output name="out" type="${output}" /></nodedef>`;
  const input = (name: string, type: string): string => `<input name="${name}" type="${type}" />`;
  const binary = (node: string, a: string, b: string, out: string, suffix = ''): string =>
    nodedef(`ND_${node}_${out}${suffix}`, node, input('in1', a) + input('in2', b), out);
  const EXPRESSIONS = ScriptLibrary.fromXml([`<materialx>
    ${nodedef('ND_noise3d_float', 'noise3d', input('amplitude', 'float'), 'float')}
    ${nodedef('ND_noise3d_color3', 'noise3d', input('amplitude', 'vector3'), 'color3')}
    ${binary('multiply', 'float', 'float', 'float')}${binary('multiply', 'color3', 'color3', 'color3')}
    ${binary('multiply', 'color3', 'float', 'color3', 'FA')}
    ${binary('add', 'float', 'float', 'float')}${binary('add', 'color3', 'color3', 'color3')}
    ${binary('subtract', 'float', 'float', 'float')}${binary('subtract', 'color3', 'color3', 'color3')}
    ${nodedef('ND_sin_float', 'sin', input('in', 'float'), 'float')}
    ${nodedef('ND_convert_float_color3', 'convert', input('in', 'float'), 'color3')}
    ${nodedef('ND_ifgreater_float', 'ifgreater', input('value1', 'float') + input('value2', 'float') + input('in1', 'float') + input('in2', 'float'), 'float')}
    ${nodedef('ND_ifgreater_color3', 'ifgreater', input('value1', 'float') + input('value2', 'float') + input('in1', 'color3') + input('in2', 'color3'), 'color3')}
    ${nodedef('ND_ifgreater_boolean', 'ifgreater', input('value1', 'float') + input('value2', 'float'), 'boolean')}
    ${nodedef('ND_ifgreatereq_float', 'ifgreatereq', input('value1', 'float') + input('value2', 'float') + input('in1', 'float') + input('in2', 'float'), 'float')}
    ${nodedef('ND_ifequal_color3B', 'ifequal', input('value1', 'boolean') + input('value2', 'boolean') + input('in1', 'color3') + input('in2', 'color3'), 'color3')}
    ${nodedef('ND_logical_and', 'and', input('in1', 'boolean') + input('in2', 'boolean'), 'boolean')}
    ${nodedef('ND_logical_not', 'not', input('in', 'boolean'), 'boolean')}
    ${nodedef('ND_standard_surface_surfaceshader', 'standard_surface', input('base', 'float') + input('base_color', 'color3'), 'surfaceshader')}
    ${nodedef('ND_surfacematerial', 'surfacematerial', input('surfaceshader', 'surfaceshader'), 'material')}
    ${nodedef('ND_image_color3', 'image', input('file', 'filename'), 'color3')}
  </materialx>`]);
  const script = async (code: string): Promise<string> => toScript(await runScript(code, EXPRESSIONS), EXPRESSIONS);

  it('builds math nodes from operators and Math functions on node outputs', async () => {
    expect(await script(`n = new Noise3d("float");
const m = n.out * 2 + 0.5;
tint = [1, 0.5, 0] * n.out;
wave = Math.sin(n.out) - 1;
neg = -n.out;
color = new Noise3d();
sum = color + n.out;
plain = new Noise3d("float");
plain.amplitude = 2 * 3 + Math.max(1, 2) - 10 % 4;`)).toBe(`n = new Noise3d("float");

multiply = new Multiply("float");
multiply.in1 = n.out;
multiply.in2 = 2;

m = new Add("float");
m.in1 = multiply.out;
m.in2 = 0.5;

tint = new Multiply("ND_multiply_color3FA");
tint.in1 = [1, 0.5, 0];
tint.in2 = n.out;

sin = new Sin();
sin.in = n.out;

wave = new Subtract("float");
wave.in1 = sin.out;
wave.in2 = 1;

neg = new Multiply("float");
neg.in1 = n.out;
neg.in2 = -1;

color = new Noise3d();

convert = new Convert();
convert.in = n.out;

sum = new Add();
sum.in1 = color.out;
sum.in2 = convert.out;

plain = new Noise3d("float");
plain.amplitude = 6;
`);
    await expect(runScript('n = new Noise3d("float"); x = n.out * new StandardSurface();', EXPRESSIONS))
      .rejects.toThrow(/No multiply NodeDef combines float and surfaceshader/);
  });

  it('turns conditional expressions on node outputs into ifgreater, ifgreatereq, ifequal and logic nodes', async () => {
    expect(await script(`n = new Noise3d("float");
red = n.out > 0.5 ? [1, 0, 0] : [0, 0, 1];
low = n.out <= 0.2 ? 1 : n.out;
inside = n.out > 0.3 && !(n.out > 0.8);
band = inside ? [1, 1, 1] : [0, 0, 0];
lazy = 2 > 1 ? new Noise3d("float") : new Image();`)).toBe(`n = new Noise3d("float");

red = new Ifgreater();
red.value1 = n.out;
red.value2 = 0.5;
red.in1 = [1, 0, 0];
red.in2 = [0, 0, 1];

low = new Ifgreatereq();
low.value1 = 0.2;
low.value2 = n.out;
low.in1 = 1;
low.in2 = n.out;

ifgreater = new Ifgreater("boolean");
ifgreater.value1 = n.out;
ifgreater.value2 = 0.3;

ifgreater_2 = new Ifgreater("boolean");
ifgreater_2.value1 = n.out;
ifgreater_2.value2 = 0.8;

not = new Not();
not.in = ifgreater_2.out;

inside = new And();
inside.in1 = ifgreater.out;
inside.in2 = not.out;

band = new Ifequal();
band.value1 = inside.out;
band.value2 = true;
band.in1 = [1, 1, 1];
band.in2 = [0, 0, 0];

lazy = new Noise3d("float");
`);
    await expect(runScript('n = new Noise3d("float");\nif (n.out > 0.5) {}', EXPRESSIONS)).rejects.toThrow(/evaluated per pixel/);
    await expect(runScript('n = new Noise3d("float");\nwhile (n.out) {}', EXPRESSIONS)).rejects.toThrow(/evaluated per pixel/);
  });

  it('keeps source lines for runtime errors and leaves awaited branches alone', async () => {
    await expect(runScript('n = new Noise3d("float");\nm = n.out * 2;\nm.bogus = 1;', EXPRESSIONS))
      .rejects.toMatchObject({ line: 3, message: expect.stringMatching(/m\.out is a node output: "bogus" must be set on m itself/) });
    expect(transformScript('x = ok ? await f() : 1;\ny = a ? b : c;')).toBe(
      'x = ok ? await f() : 1;\ny = __mx.cond(a, () => (b), () => (c));');
    expect(transformScript('for (let i = 0; i < 3; i++) { const k = i; }\nlet unset;')).toBe(
      'for (let i = 0; __mx.test(__mx.cmp("<", i, 3)); i++) { k = i; }\nlet unset;');
    expect(transformScript('o = { shutter, samples: 2 * n };')).toBe('o = { shutter, samples: __mx.op("*", 2, n) };');
  });

  it('instruments statements for line tracking and debugger pauses', () => {
    const code = 'x = 1;\nfor (const o of [1]) {\n  y = o;\n}\nfunction f() { z = 2; }\nasync function g() { w = 3; }';
    expect(transformScript(code, 'line')).toBe('__mx.line(1);x = 1;\n__mx.line(2);for (const o of [1]) {\n  __mx.line(3);y = o;\n}\n' +
      '__mx.line(5);function f() { __mx.line(5);z = 2; }\n__mx.line(6);async function g() { __mx.line(6);w = 3; }');
    // Plain functions cannot await: they report their line without pausing.
    expect(transformScript(code, 'step')).toContain('await __mx.step(3);y = o;');
    expect(transformScript(code, 'step')).toContain('function f() { __mx.line(5);z = 2; }');
    expect(transformScript(code, 'step')).toContain('async function g() { await __mx.step(6);w = 3; }');
    expect(transformScript('if (a) b();', 'line')).toBe('__mx.line(1);if (__mx.test(a)) b();');
  });

  it('pauses before statements, shows variables and records node lines', async () => {
    const paused: { line: number; variables: string[] }[] = [];
    const run = await runScript('n = new Noise3d("float");\ncount = 2;\nlabel = "x";\nm = n.out * count;', EXPRESSIONS, {
      hooks: {
        pausable: true,
        beforeLine: async (line, variables) => { paused.push({ line, variables: variables().map(v => `${v.name}=${v.value}`) }); },
      },
    });
    expect(paused.map(pause => pause.line)).toEqual([1, 2, 3, 4]);
    expect(paused[3]!.variables).toEqual(['n=n : noise3d → float', 'count=2', 'label="x"']);
    expect(run.nodes.map(node => [node.name, node.line])).toEqual([['n', 1], ['m', 4]]);
  });

  it('stops between statements and during viewer operations', async () => {
    const controller = new AbortController();
    let lines = 0;
    await expect(runScript('a = 1;\nlog("stop");\nb = 2;', EXPRESSIONS, {
      signal: controller.signal,
      hooks: { beforeLine: (line) => { lines++; if (line === 2) controller.abort(); } },
    })).rejects.toMatchObject({ message: 'Script stopped.', line: 3 });
    expect(lines).toBe(2);

    const rendering = new AbortController();
    let resolveRender!: () => void;
    const host: ScriptHost = { ...idleHost(), render: () => new Promise<number>(resolve => { resolveRender = () => resolve(1); }) };
    const result = runScript('await render(1000);\nlog("after");', EXPRESSIONS, { host, signal: rendering.signal });
    await new Promise(resolve => setTimeout(resolve, 0));
    rendering.abort();
    await expect(result).rejects.toMatchObject({ message: 'Script stopped.', line: 1 });
    resolveRender();
  });

  it('stops validating a script that never ends', async () => {
    await expect(runScript('i = 0;\nwhile (true) { i++; }', EXPRESSIONS, { dryRun: true }))
      .rejects.toMatchObject({ line: 2, message: expect.stringMatching(/infinite loop/) });
  });

  it('validates score image URLs without fetching during a dry run', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      await runScript('score = await scoreImage("score.musicxml");', EXPRESSIONS, { dryRun: true });
      expect(fetch).not.toHaveBeenCalled();
      await runScript('score = await scoreImage("score.mxl", { animation: true, excerptSeconds: 10, paperTexture: "paper.jpg" });',
        EXPRESSIONS, { dryRun: true });
      await runScript('score = await scoreImage("score.musicxml", { animation: true, midi: "score.mid" });',
        EXPRESSIONS, { dryRun: true });
      expect(fetch).not.toHaveBeenCalled();
      await expect(runScript('await scoreImage("score.mid");', EXPRESSIONS, { dryRun: true }))
        .rejects.toThrow(/expects a \.musicxml or \.mxl URL/);
      fetch.mockResolvedValue(new Response('', { status: 404 }));
      await expect(runScript('await scoreImage("missing.musicxml");', EXPRESSIONS))
        .rejects.toThrow(/HTTP 404/);
      await expect(runScript('await scoreImage("score.mxl", { excerptSeconds: 10 });', EXPRESSIONS, { dryRun: true }))
        .rejects.toThrow(/requires animation: true/);
      await expect(runScript('await scoreImage("score.mxl", { paperTexture: "paper.jpg" });', EXPRESSIONS, { dryRun: true }))
        .rejects.toThrow(/requires animation: true/);
      await expect(runScript('await scoreImage("score.mxl", { midi: "score.mid" });', EXPRESSIONS, { dryRun: true }))
        .rejects.toThrow(/midi requires animation: true/);
      await expect(runScript('await scoreImage("score.mxl", { animation: true, midi: "score.wav" });', EXPRESSIONS, { dryRun: true }))
        .rejects.toThrow(/MIDI URL/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('plays a validated SoundShader through the host soundtrack', async () => {
    const sounds: unknown[] = [];
    const host: ScriptHost = { ...idleHost(), setSoundtrack: async sound => { sounds.push(sound); } };
    const code = 'fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(scoreInstrument(PIANO, samp)); }';
    await runScript(`sound = new SoundShader({ code: \`${code}\` });
      sound.notes = [{ time: 1, duration: 0.5, midi: 64, part: 0 }, { time: 0, duration: 0.5, midi: 60, velocity: 0.5 }];
      sound.reverb = 0.3;
      check(sound.sampleRate === 44100, "default rate");
      await soundtrack(sound);
      await soundtrack(null);`, EXPRESSIONS, { host });
    expect(sounds).toEqual([{ code, sampleRate: 44_100, reverb: 0.3, notes: [
      { time: 0, duration: 0.5, midi: 60, velocity: 0.5 }, { time: 1, duration: 0.5, midi: 64, velocity: 1 },
    ] }, undefined]);
    const rejects = (script: string, message: RegExp) => expect(runScript(script, EXPRESSIONS, { host })).rejects.toThrow(message);
    await rejects('sound = new SoundShader({ code: "fn mainSound(t: f32) -> vec2f { return vec2f(0.0); }" });',
      /must declare fn mainSound\(samp: i32, time: f32\) -> vec2f/);
    await rejects(`sound = new SoundShader({ code: \`fn noteAt(i: u32) -> vec4f { return vec4f(0.0); }
      fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.0); }\` });`, /cannot declare 'noteAt'/);
    await rejects(`sound = new SoundShader(); sound.duration = 4000;`, /duration must be a number of seconds/);
    await rejects(`sound = new SoundShader(); sound.notes = [{ time: 0, duration: 1, midi: 128 }];`, /notes\[0\] needs/);
    await rejects('await soundtrack(new SoundShader());', /SoundShader needs code/);
    await rejects('await soundtrack({ code: "" });', /expects a SoundShader/);
  });

  it('resolves SoundShader emitters from scripted objects and positions', async () => {
    const sounds: unknown[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async () => undefined, setSoundtrack: async sound => { sounds.push(sound); } };
    const code = 'fn mainSound(samp: i32, time: f32) -> vec2f { return spatial(emitterPosition(0u, time), time).xy; }';
    await runScript(`bee = new Sphere();
      bee.translateKeyframes = [{ time: 0, translate: [0, 1, -4] }, { time: 48, translate: [4, 1, 0] }];
      post = new Cube(); post.translate = [1, 2, 3];
      sound = new SoundShader({ code: \`${code}\`, speedOfSound: 100 });
      sound.notes = [{ time: 0, duration: 1, midi: 60, position: [2, 0, 0] }];
      sound.emitters = [bee, post, [5, 6, 7]];
      check(sound.emitters.length === 3, "emitters");
      await soundtrack(sound);`, EXPRESSIONS, { host });
    expect(sounds.at(-1)).toMatchObject({
      speedOfSound: 100,
      notes: [{ time: 0, duration: 1, midi: 60, velocity: 1, position: [2, 0, 0] }],
      emitters: [
        [{ time: 0, position: [0, 1, -4] }, { time: 2, position: [4, 1, 0] }],
        [{ time: 0, position: [1, 2, 3] }],
        [{ time: 0, position: [5, 6, 7] }],
      ],
    });
    const rejects = (script: string, message: RegExp) => expect(runScript(script, EXPRESSIONS, { host })).rejects.toThrow(message);
    await rejects('s = new SoundShader(); s.emitters = [[1, 2]];', /emitters expects at most 64 scene objects/);
    await rejects('s = new SoundShader(); s.notes = [{ time: 0, duration: 1, midi: 60, position: "here" }];', /position must be 3 finite numbers/);
  });

  it('keeps a soundtrack given before the scripted scene is loaded', async () => {
    const calls: string[] = [];
    const host: ScriptHost = {
      ...idleHost(),
      loadStage: async () => { calls.push('stage'); },
      setSoundtrack: async sound => { calls.push(sound ? 'sound' : 'none'); },
    };
    await runScript(`sound = new SoundShader({ code: "fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.0); }" });
      await soundtrack(sound);
      ball = new Sphere();
      await render(1);`, EXPRESSIONS, { host });
    // Loading the scene removes the soundtrack: the run gives its sound again.
    expect(calls).toEqual(['sound', 'stage', 'sound']);
  });

  it('analyses a SoundShader for scripts and links it to implicit fields and simulations', async () => {
    const analysed: unknown[] = [];
    const stages: string[] = [];
    const data = new Float32Array(2 * AUDIO_FRAME_VALUES);
    data[AUDIO_FRAME_VALUES] = 0.5;
    data[AUDIO_FRAME_VALUES + 1] = 0.75;
    const host: ScriptHost = {
      ...idleHost(),
      loadStage: async stage => { stages.push(stage.usda); },
      analyzeSound: async sound => { analysed.push(sound); return { frames: 2, data }; },
    };
    const code = 'fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.0); }';
    const run = await runScript(`sound = new SoundShader({ code: \`${code}\`, duration: 3 });
      analysis = await soundAnalysis(sound);
      log(analysis.rate, analysis.bands, analysis.frames, analysis.duration, analysis.level(0.5 / 60), analysis.spectrum(1 / 60, 0), analysis.frequency(0));
      sim = new Simulation({ code: "fn a(pos: vec2f, frame: u32, time: f32) -> vec4f { return vec4f(audioLevel(time)); }", passes: ["a"], width: 4, height: 4 });
      sim.sound = sound;
      check(sim.sound === sound, "simulation sound");
      own = new ImplicitSurface({ sound, bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
        sdf: "fn sdf(p: vec3f, time: f32) -> f32 { return length(p) - audioSpectrum(time, 0.2); }" });
      viaSim = new ImplicitSurface({ simulation: sim, bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
        sdf: "fn sdf(p: vec3f, time: f32) -> f32 { return length(p) - audioLevel(time); }" });
      await render(1);`, EXPRESSIONS, { host });
    expect(analysed).toEqual([{ code, sampleRate: 44_100, duration: 3, notes: [], reverb: 0 }]);
    expect(run.logs).toEqual(['60 64 181 3 0.25 0.75 30', 'OK  simulation sound']);
    const implicits = sceneImplicits(await importUsdStage('sound.usda', { reader: { read: async () => stages[0]! } }));
    expect(implicits.get('/World/own')?.sound).toMatchObject({ code, duration: 3 });
    expect(implicits.get('/World/viaSim')).toMatchObject({ simulation: { sound: { code, duration: 3 } } });
    expect(implicits.get('/World/viaSim')?.sound).toBeUndefined();
    const rejects = (script: string, message: RegExp) => expect(runScript(script, EXPRESSIONS, { host })).rejects.toThrow(message);
    await rejects('await soundAnalysis({ code: "" });', /expects a SoundShader/);
    await rejects('f = new ImplicitSurface(); f.sound = 1;', /f.sound expects a SoundShader/);
    await rejects('s = new Simulation(); s.sound = {};', /Simulation.sound expects a SoundShader/);
    await rejects(`sound = new SoundShader({ code: \`${code}\` }); a = await soundAnalysis(sound); a.level("x");`, /level\(t\) expects a time/);
    await expect(runScript(`sound = new SoundShader({ code: \`${code}\` }); await soundAnalysis(sound);`, EXPRESSIONS, { host: idleHost() }))
      .rejects.toThrow(/needs a viewer/);
  });

  it('traces the scripted room for roomAcoustics() and resolves SoundShader.room sources', async () => {
    const calls: string[] = [];
    const requests: unknown[] = [];
    const sounds: unknown[] = [];
    const host: ScriptHost = {
      ...idleHost(),
      loadStage: async () => { calls.push('stage'); },
      setSoundtrack: async sound => { sounds.push(sound); },
      roomAcoustics: async request => {
        calls.push('room');
        requests.push(request);
        return { histogram: [new Float32Array(1), new Float32Array(1), new Float32Array(1)], direct: 1, delay: 0, lineOfSight: false, rt60: [1.5, 1.2, 0.8], escaped: 3 };
      },
    };
    const code = 'fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.0); }';
    const run = await runScript(`speaker = new Sphere(); speaker.translate = [1, 2, 3];
      room = await roomAcoustics({ source: speaker, listener: [0, 1.6, 0], rays: 500 });
      log(room.bands, room.rt60, room.lineOfSight, room.escaped, room.rays);
      sound = new SoundShader({ code: \`${code}\` });
      sound.room = { source: speaker, listener: [0, 1.6, 0], rays: 800 };
      check(sound.room.source === speaker, "room source");
      await soundtrack(sound);
      sound.room = true;
      await soundtrack(sound);`, EXPRESSIONS, { host });
    // The scene built so far is loaded before the rays are traced.
    expect(calls).toEqual(['stage', 'room']);
    expect(requests).toEqual([{ source: [1, 2, 3], listener: [0, 1.6, 0], rays: 500 }]);
    expect(run.logs).toEqual(['[250,1000,4000] [1.5,1.2,0.8] false 3 500', 'OK  room source']);
    expect(sounds.map(sound => (sound as { room?: unknown }).room)).toEqual([{ source: [1, 2, 3], listener: [0, 1.6, 0], rays: 800 }, {}]);
    const rejects = (script: string, message: RegExp) => expect(runScript(script, EXPRESSIONS, { host })).rejects.toThrow(message);
    await rejects('await roomAcoustics({ source: [1, 2] });', /source expects a scene object or \[x, y, z\]/);
    await rejects('await roomAcoustics({ rays: 5 });', /rays must be an integer/);
    await rejects('await roomAcoustics({ wet: 1 });', /no setting "wet"/);
    await rejects('s = new SoundShader(); s.room = { rays: 5 };', /SoundShader.room: room.rays/);
    await expect(runScript('await roomAcoustics();', EXPRESSIONS, { host: idleHost() })).rejects.toThrow(/needs a viewer/);
  });

  it('drives the viewer through the host, in order, and only validates without one', async () => {
    const calls: unknown[][] = [];
    const host: ScriptHost = {
      ...idleHost(),
      loadScene: async (entry) => { calls.push(['scene', entry]); },
      objects: () => ['/World/Ball', '/World/Ground'],
      renderSettings: () => ({ backend: 'raster' }),
      setRenderSetting: async (name, value) => { calls.push(['set', name, value]); },
      assignMaterial: async (object, material) => { calls.push(['assign', object, material]); },
      render: async (samples) => { calls.push(['render', samples]); return samples ?? 1; },
    };
    const code = `await scene("./scenes/ball.usda");
    before = render.backend;
render.backend = "pathtracing";
render.depth = 8;
s = new StandardSurface();
s.base = render.depth / 16;
for (const object of objects()) if (object.endsWith("Ball")) await assign(object, s);
await assign("/World/Ground", "materials/floor.mtlx");
samples = await render(16);`;
    const run = await runScript(code, EXPRESSIONS, { host, baseUrl: 'https://host/app/', filePrefix: 'https://host/app/' });
    expect(run.viewerCommands).toBe(6);
    expect(calls.map(call => call[0] === 'assign' && typeof call[2] === 'object' && 'xml' in (call[2] as object) ? ['assign', call[1], 'xml'] : call)).toEqual([
      ['scene', './scenes/ball.usda'], ['set', 'backend', 'pathtracing'], ['set', 'depth', 8],
      ['assign', '/World/Ball', 'xml'], ['assign', '/World/Ground', { url: 'https://host/app/materials/floor.mtlx' }], ['render', 16],
    ]);
    const xml = (calls[3]![2] as { xml: string }).xml;
    expect(xml).toContain('<materialx version="1.39" fileprefix="https://host/app/">');
    expect(xml).toContain('<input name="base" type="float" value="0.5" />');
    expect(xml).toContain('<surfacematerial name="material" type="material">');

    calls.length = 0;
    // Without a host, objects() is empty: only the ground assignment is requested.
    expect((await runScript(code, EXPRESSIONS)).viewerCommands).toBe(5);
    expect(calls).toEqual([]);
    await expect(runScript('render.backend = "disney";', EXPRESSIONS)).rejects.toThrow(/render.backend expects "raster", "pathtracing"/);
    await expect(runScript('render.speed = 1;', EXPRESSIONS)).rejects.toThrow(/Unknown render setting "speed"/);
    await expect(runScript('await render(0);', EXPRESSIONS)).rejects.toThrow(/positive integer/);
    await expect(runScript('await assign("/x", 3);', EXPRESSIONS)).rejects.toThrow(/surface shader, a material node or a .mtlx path/);
    await expect(runScript('scene = 1;', EXPRESSIONS)).rejects.toThrow(/reserved/);
  });

  it('queues dynamic-scene, capture and progressive-rendering commands in script order', async () => {
    const calls: unknown[][] = [];
    const record = (name: string) => async (...args: unknown[]): Promise<void> => { calls.push([name, ...args]); };
    const host: ScriptHost = {
      ...idleHost(),
      setRenderSetting: record('set'), setTime: record('time'), setTransform: record('transform'), setVisibility: record('visible'),
      setLight: record('light'), setCamera: record('camera'), setVariant: record('variant'), waitForStop: record('stop'),
      setMaterialParameters: async (object, values) => { calls.push(['parameters', object, Object.fromEntries(values)]); },
      capture: record('capture'), saveAov: record('aov'), saveDiagnostics: record('diagnostics'),
      timeline: () => ({ start: 0, end: 48, fps: 24 }),
      stats: () => ({ backend: 'pathtracing', drawnBy: 'pathtracing', pathTracer: 'ready', samples: 70, adaptive: true, paused: false,
        stopReason: 'convergence', time: 0, warnings: 0, gpuMemory: { total: 1, peak: 1, textures: 0, buffers: 1, textureLimit: 8192 } }),
    };
    const run = await runScript(`render.adaptive = true;
render.noiseTarget = 0.02;
render.stopOnConvergence = true;
stopped = await converge(30);
log(stopped.stopReason, stopped.samples);
render.view = "albedo";
await save("albedo.pfm");
await save("journal.json");
for (let t = timeline().start; t <= timeline().end; t += 24) await setTime(t);
setTransform("/World/Cube", transform({ translate: [1, 2, 3], scale: 2 }));
setVisibility("/World/Cube", false);
setLight("/World/Key", { intensity: 5, color: [1, 0.5, 0] });
setCamera({ eye: [0, 1, 5], target: [0, 1, 0], fov: 40 });
await setVariant("/World/Cube", "finish", "metal");
await setMaterialParameters("/World/Cube", { base: 0.5, thin_walled: true, base_color: [1, 0, 0] });
await capture("blur.png", { samples: 32, shutter: [0, 4], steps: 8 });
await capture("clean.png", { samples: 16, denoise: true });`, EXPRESSIONS, { host });
    expect(run.logs).toEqual(['convergence 70']);
    expect(calls).toEqual([
      ['set', 'adaptive', true], ['set', 'noiseTarget', 0.02], ['set', 'stopOnConvergence', true], ['stop', 30],
      ['set', 'view', 'albedo'], ['aov', 'albedo.pfm'], ['diagnostics', 'journal.json'],
      ['time', 0], ['time', 24], ['time', 48],
      ['transform', '/World/Cube', [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 2, 3, 1]], ['visible', '/World/Cube', false],
      ['light', '/World/Key', { intensity: 5, color: [1, 0.5, 0] }],
      ['camera', { eye: [0, 1, 5], target: [0, 1, 0], fov: 40 }], ['variant', '/World/Cube', 'finish', 'metal'],
      ['parameters', '/World/Cube', { base: [0.5], thin_walled: [1], base_color: [1, 0, 0] }],
      ['capture', 'blur.png', { samples: 32, shutter: { open: 0, close: 4, steps: 8 } }],
      ['capture', 'clean.png', { samples: 16, denoise: true }],
    ]);

    // A 90° rotation about Y maps +X to -Z (column-major).
    const rotated = await runScript('m = transform({ rotate: [0, 90, 0] }); log(m.map(v => Math.round(v)).join(","));', EXPRESSIONS);
    expect(rotated.logs).toEqual(['0,0,-1,0,0,1,0,0,1,0,0,0,0,0,0,1']);
    // After scene() a dry run does not know the new scene: scene queries answer as for an empty scene.
    const dry = await runScript('await scene("./other.usda"); log(objects().length, lights().length, timeline() === undefined);' +
      ' m = material("/A"); log(String(m.surfaceshader));',
      EXPRESSIONS, { host: { ...idleHost(), objects: () => ['/A'], lights: () => [{ path: '/L', type: 'SphereLight' }] }, dryRun: true });
    expect(dry.logs).toEqual(['0 0 true', 'surface.out']);
    await expect(runScript('render.noiseTarget = 0.5;', EXPRESSIONS)).rejects.toThrow(/noiseTarget expects a number from 0.005 to 0.25/);
    await expect(runScript('render.view = "uv";', EXPRESSIONS)).rejects.toThrow(/render.view expects "beauty"/);
    await expect(runScript('await capture("x.png", { samples: 8, steps: 4 });', EXPRESSIONS)).rejects.toThrow(/steps needs a shutter/);
    await expect(runScript('await capture("x.png", { samples: 8, shutter: [4, 0] });', EXPRESSIONS)).rejects.toThrow(/open <= close/);
    await expect(runScript('await capture("x.png", { samples: 8, denoise: 1 });', EXPRESSIONS)).rejects.toThrow(/denoise expects a boolean/);
    await expect(runScript('setLight("/L", { power: 3 });', EXPRESSIONS)).rejects.toThrow(/unknown fields power/);
    await expect(runScript('setTransform("/A", [1, 2]);', EXPRESSIONS)).rejects.toThrow(/16 finite numbers/);
    await expect(runScript('await save("x.exr");', EXPRESSIONS)).rejects.toThrow(/\.png.*\.pfm.*\.json/);
    await expect(runScript('stats = 1;', EXPRESSIONS)).rejects.toThrow(/reserved/);
  });

  it('validates and queues encoded animation video requests', async () => {
    const calls: unknown[][] = [];
    const host = { ...idleHost(), video: async (...args: unknown[]) => { calls.push(args); } };
    const run = await runScript('await video("animation.mp4", { start: 0, end: 24, fps: 12, samples: 8, shutter: [-0.5, 0.5], steps: 4 });', EXPRESSIONS, { host });
    expect(run.viewerCommands).toBe(1);
    expect(calls).toEqual([['animation.mp4', { start: 0, end: 24, fps: 12, samples: 8, shutter: { open: -0.5, close: 0.5, steps: 4 } }, undefined]]);
    for (const script of [
      'await video("x.png", { start: 0, end: 24 });',
      'await video("../x.mp4", { start: 0, end: 24 });',
      'await video("x.mp4", { start: 24, end: 0 });',
      'await video("x.mp4", { start: 0, end: 24, fps: 0 });',
      'await video("x.mp4", { start: 0, end: 24, steps: 4 });',
      'await video("x.mp4", { start: 0, end: 24, shutter: [1, -1] });',
      'await video("x.mp4", { start: 0, end: 24, extra: true });',
    ]) await expect(runScript(script, EXPRESSIONS)).rejects.toThrow();
  });

  it('checks conditions outside validation runs and keeps the queue going after a handled failure', async () => {
    await expect(runScript('check(1 > 2, "math");', EXPRESSIONS)).rejects.toThrow(/Check failed: math/);
    expect((await runScript('check(1 > 2, "math");', EXPRESSIONS, { host: idleHost(), dryRun: true })).logs).toEqual([]);
    expect((await runScript('check(2 > 1, "math");', EXPRESSIONS)).logs).toEqual(['OK  math']);

    const calls: string[] = [];
    const host: ScriptHost = {
      ...idleHost(),
      setVisibility: async (object) => {
        if (object === '/bad') throw new Error('Unknown object: /bad');
        calls.push(object);
      },
    };
    const handled = await runScript(`try { await setVisibility("/bad", false); } catch (error) { log(error.message); }
setVisibility("/good", false);`, EXPRESSIONS, { host });
    expect(handled.logs).toEqual(['Unknown object: /bad']);
    expect(calls).toEqual(['/good']);
    // Not awaited: the failure stops the script at its end.
    await expect(runScript('setVisibility("/bad", false);', EXPRESSIONS, { host })).rejects.toThrow(/Unknown object/);
  });

  it('loads MaterialX documents as editable script nodes with absolute texture paths', async () => {
    const fetchText = async (url: string): Promise<string> => {
      expect(url).toBe('https://host/app/lib/wood.mtlx');
      return `<materialx>
        <image name="tex" type="color3"><input name="file" type="filename" value="wood.png" /></image>
        <standard_surface name="surface" type="surfaceshader"><input name="base_color" type="color3" nodename="tex" /></standard_surface>
        <surfacematerial name="Wood" type="material"><input name="surfaceshader" type="surfaceshader" nodename="surface" /></surfacematerial>
      </materialx>`;
    };
    const run = await runScript(`surface = new StandardSurface();
wood = await load("lib/wood.mtlx");
wood.surfaceshader = surface;`, EXPRESSIONS, { baseUrl: 'https://host/app/', fetchText });
    expect(toScript(run, EXPRESSIONS)).toBe(`surface = new StandardSurface();

tex = new Image();
tex.file = "https://host/app/lib/wood.png";

surface_2 = new StandardSurface();
surface_2.base_color = tex.out;

Wood = new Surfacematerial();
Wood.surfaceshader = surface.out;
`);
  });
});

describe('fromResolvedGraph', () => {
  const provenance = { namePath: '/' };
  const resolved: ResolvedGraph = {
    terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 's', provenance }],
    nodes: new Map<string, ResolvedNode>([
      ['NG/img', {
        id: 'NG/img', category: 'image', type: 'color3', provenance,
        nodeDef: { name: 'ND_engine_image_color3', nodeString: 'image', type: 'color3', implementation: { kind: 'unresolved' } },
        inputs: [{
          name: 'file', type: 'filename', colorSpace: 'srgb_texture', provenance,
          source: { kind: 'value', type: 'filename', value: 'http://host/wood.png' },
        }],
      }],
      ['s', {
        id: 's', category: 'standard_surface', type: 'surfaceshader', provenance,
        inputs: [
          { name: 'base_color', type: 'color3', source: { kind: 'connection', nodeId: 'NG/img' }, provenance },
          { name: 'base', type: 'float', source: { kind: 'value', type: 'float', value: '0.7' }, provenance },
          { name: 'thin_walled', type: 'boolean', defaulted: true, source: { kind: 'value', type: 'boolean', value: 'false' }, provenance },
          { name: 'normal', type: 'vector3', source: { kind: 'default', type: 'vector3' }, provenance },
        ],
      }],
    ]),
  };

  it('scripts the engine material graph with its current values and a named surfacematerial', async () => {
    expect(toScript(fromResolvedGraph(resolved, LIBRARY, 'Wood'), LIBRARY)).toBe(`img = new Image();
img.colorspace = "srgb_texture";
img.file = "http://host/wood.png";

s = new StandardSurface();
s.base_color = img.out;
s.base = 0.7;

Wood = new Surfacematerial();
Wood.surfaceshader = s.out;
`);
  });

  it('uses the configured scene pack in scripts generated from a material graph', () => {
    const graph = fromResolvedGraph(resolved, LIBRARY, 'Wood');
    const img = graph.nodes.find(node => node.def.category === 'image')!;
    img.inputs.set('file', { value: 'http://127.0.0.1:5173/scenes/wood.png' });
    const portablePath = (url: string): string =>
      scriptSceneAssetPath(url, 'https://storage.example/versions/v1', 'https://app.example/');
    expect(toScript(graph, LIBRARY, portablePath)).toContain('img.file = "./scenes/wood.png";');
  });

  it('rejects LamaSurface wrappers', async () => {
    expect(() => fromResolvedGraph({ ...resolved, lamaSurface: {} }, LIBRARY)).toThrow(/LamaSurface/);
  });

  it('omits the engine-only clock when importing an animated material graph', () => {
    const time: ResolvedNode = {
      id: 'clock', category: 'time', type: 'float', provenance,
      inputs: [{ name: 'mx_frame', type: 'float', source: { kind: 'value', type: 'float', value: '12' }, provenance }],
    };
    const surface = { ...resolved.nodes.get('s')!, inputs: resolved.nodes.get('s')!.inputs.filter(input => input.name === 'base') };
    const graph = fromResolvedGraph({ ...resolved, nodes: new Map([['s', surface], ['clock', time]]) }, P17_LIBRARY);
    expect(graph.nodes.find(node => node.name === 'clock')?.inputs.has('mx_frame')).toBe(false);
  });
});

const LIBRARY_ROOT = process.env['MX_LIB_ROOT'] ?? join('vendor', 'materialx', 'libraries');

describe.skipIf(!existsSync(join(LIBRARY_ROOT, 'stdlib', 'stdlib_defs.mtlx')))('installed MaterialX libraries', () => {
  it('scripts a standard_surface material from the real NodeDefs', async () => {
    const library = ScriptLibrary.fromXml(SCRIPT_LIBRARY_FILES.map(file => readFileSync(join(LIBRARY_ROOT, file), 'utf8')));
    expect(library.resolve('standard_surface').inputs.length).toBeGreaterThan(30);
    expect(library.resolve('open_pbr_surface').inputs.some(input => input.name === 'base_color')).toBe(true);
    // Lower-case variables may share a node category name (pbrlib defines `surface`).
    const graph = await runScript(`
      n = new Fractal3d("float");
      n.octaves = 4;
      m = new Mix();
      m.fg = [0.8, 0.2, 0.1];
      m.bg = [0.1, 0.1, 0.4];
      m.mix = n.out;
      surface = new StandardSurface();
      surface.base_color = m.out;
      surface.specular_roughness = 0.3;
    `, library);
    expect(fromXml(toXml(graph, library), library).nodes.map(node => node.def.name)).toEqual([
      'ND_fractal3d_float', 'ND_mix_color3', 'ND_standard_surface_surfaceshader', 'ND_surfacematerial',
    ]);
  });

  it('builds the parchment curl as vector displacementshader nodes', async () => {
    const library = ScriptLibrary.fromXml(SCRIPT_LIBRARY_FILES.map(file => readFileSync(join(LIBRARY_ROOT, file), 'utf8')));
    const source = readFileSync(join('examples', 'scripts', 'p8-parchemin.js'), 'utf8');
    const script = source.slice(0, source.indexOf('// --- Rendu'));
    const graph = await runScript(script, library, { host: idleHost() });
    const xml = toXml(graph, library);
    expect(xml).toContain('<displacement name="displacement" type="displacementshader" nodedef="ND_displacement_vector3">');
    expect(xml).toContain('<input name="displacement" type="vector3" nodename="offset"');
    expect(xml).toContain('<input name="displacementshader" type="displacementshader" nodename="displacement"');
    expect(source).not.toMatch(/sheet\.deform\s*=/);
  });
});

describe('scripted primitives', () => {
  type Call = [string, ...unknown[]];
  const recorder = (calls: Call[], saved = new Map<string, string>()): ScriptHost => ({
    ...idleHost(),
    loadStage: async stage => { calls.push(['stage', stage.usda, new Map(stage.materials)]); },
    setTransform: async (path, matrix) => { calls.push(['transform', path, matrix]); },
    setVisibility: async (path, visible) => { calls.push(['visible', path, visible]); },
    render: async () => { calls.push(['render']); return 1; },
    saveText: async (name, text) => { saved.set(name, text); },
  });

  it('rebuilds the scripted stage when an assigned material graph changes', async () => {
    const calls: Call[] = [];
    await runScript(`
      surface = new StandardSurface();
      surface.base_color = [0.8, 0.8, 0.8];
      ball = new Sphere();
      ball.material = surface;
      await render();
      surface.base_color = [0.8, 0.2, 0.1];
      await render();
    `, LIBRARY, { host: recorder(calls) });
    const stages = calls.filter(call => call[0] === 'stage');
    expect(stages).toHaveLength(2);
    expect((stages[0]![2] as Map<string, string>).values().next().value)
      .not.toBe((stages[1]![2] as Map<string, string>).values().next().value);
  });

  it('creates ink staff lines and keeps the music example camera follow', async () => {
    const library = ScriptLibrary.fromXml([
      ...SCRIPT_LIBRARY_FILES.map(file => readFileSync(join(LIBRARY_ROOT, file), 'utf8')),
      ENGINE_SHADER_LIBRARY_XML,
    ]);
    const notes = [
      { x: 0.1, y: 0.21, time: 0, duration: 0.5, midi: 60, part: 'P1', voice: 1 },
      { x: 0.1, y: 0.205, time: 0, duration: 0.5, midi: 64, part: 'P1', voice: 1 },
      { x: 0.4, y: 0.215, time: 1, duration: 0.25, midi: 62, part: 'P1', voice: 1 },
      { x: 0.4, y: 0.22, time: 1, duration: 0.25, midi: 65, part: 'P1', voice: 1 },
      { x: 0.7, y: 0.21, time: 2, duration: 1, midi: 64, part: 'P1', voice: 1 },
    ];
    const makeSource = (name: string): string => readFileSync(join('examples', 'scripts', name), 'utf8')
      .replace(/const score = await scoreImage\([\s\S]*?\);/,
        `const score = ${JSON.stringify({ image: 'data:image/png;base64,', width: 100, height: 100,
          animation: { notes, tempo: 120, tempoDefault: true, staffLines: [0.2, 0.205, 0.21, 0.215, 0.22] } })};`);
    const calls: Call[] = [];
    const cameraKeys: { time: number; target: readonly number[]; eye: readonly number[] }[] = [];
    let target: readonly number[] = [], eye: readonly number[] = [];
    const host: ScriptHost = {
      ...recorder(calls),
      setCamera: async camera => { target = camera.target; eye = camera.eye; },
      addCameraKeyframe: async time => { cameraKeys.push({ time, target, eye }); },
    };
    for (const script of ['p41-trainees.js', 'p41-rebonds.js', 'p41-korobeiniki.js']) {
      cameraKeys.length = 0;
      const run = await runScript(makeSource(script), library, { host });
      expect(run.logs).toContain('Mesure : 4/4 (quatre noires par mesure ; la mesure ne fixe pas le tempo).');
      expect(run.logs).toContain('Tempo absent : 120 noires/minute par défaut.');
      if (script === 'p41-korobeiniki.js') {
        const times = cameraKeys.map(key => key.time);
        expect(times[0]).toBe(0);
        expect(times.at(-1)).toBe(Math.round(Math.max(...notes.map(note => (note.time + note.duration) * 24))));
        expect(times.every((time, index) => index === 0 || time > times[index - 1]!)).toBe(true);
        expect(cameraKeys.length).toBeGreaterThan(4);
        expect(cameraKeys[0]!.target[0]).toBeCloseTo(-0.6);
        expect(cameraKeys[0]!.eye[0]).toBeLessThan(cameraKeys[0]!.target[0]!);
        expect(Math.max(...cameraKeys.map(key => key.target[0]!)) - Math.min(...cameraKeys.map(key => key.target[0]!)))
          .toBeGreaterThan(1);
        const largestCameraSpeed = Math.max(...cameraKeys.slice(1).map((key, index) =>
          Math.hypot(...key.eye.map((value, axis) => value - cameraKeys[index]!.eye[axis]!))
          / ((key.time - cameraKeys[index]!.time) / 24)));
        expect(largestCameraSpeed).toBeLessThan(8);
        for (const key of cameraKeys) {
          expect(key.eye[1]! - key.target[1]!).toBeGreaterThan(0.35);
          expect(key.eye[1]! - key.target[1]!).toBeLessThan(0.9);
        }
      } else {
        expect(cameraKeys.map(key => key.time)).toEqual([0, 24, 48, 240]);
        expect(cameraKeys[0]!.target[0]).toBeCloseTo(-2.4);
        expect(cameraKeys[1]!.target[0]).toBeCloseTo(-0.6);
        expect(cameraKeys[2]!.target[0]).toBeCloseTo(1.2);
        expect(cameraKeys[3]!.target).toEqual(cameraKeys[2]!.target);
        for (const key of cameraKeys) expect(key.eye[2]! - key.target[2]!).toBeCloseTo(1.8);
      }
    }
    const { importUsdaLayer } = await import('../../src/render/usd-scene-assets.ts');
    const scene = (await importUsdaLayer('mem:/scene.usda', calls.find(call => call[0] === 'stage')![1] as string, new Map())).scene;
    const spheres = [...scene.prims.values()].filter(prim => prim.typeName === 'Sphere');
    const staffs = [...scene.prims.values()].filter(prim => prim.typeName === 'Cylinder');
    expect(spheres).toHaveLength(8);
    expect(staffs.filter(prim => prim.attributes.get('height')?.value === 6)).toHaveLength(5);
    expect(staffs.filter(prim => prim.attributes.get('height')?.value === 0.16)).toHaveLength(5);

    const korobeinikiStage = calls.filter(call => call[0] === 'stage').at(-1)!;
    const korobeinikiMaterials = korobeinikiStage[2] as Map<string, string>;
    expect([...korobeinikiMaterials.values()].some(xml => xml.includes('0.008, 0.012, 0.02'))).toBe(true);
    expect([...korobeinikiMaterials.values()].some(xml => xml.includes('paper001-color.jpg'))).toBe(true);
    expect([...korobeinikiMaterials.values()].some(xml => xml.includes('0.11, 0.12, 0.15'))).toBe(true);
    expect([...korobeinikiMaterials.values()].some(xml =>
      xml.includes('0.018, 0.016, 0.014')
      && xml.includes('name="metalness" type="float" value="0"')
      && xml.includes('name="specular_roughness" type="float" value="0.78"'))).toBe(true);
    expect([...korobeinikiMaterials.values()].some(xml => xml.includes('data:image/png;base64'))).toBe(false);
    const korobeinikiScene = (await importUsdaLayer(
      'mem:/korobeiniki.usda', korobeinikiStage[1] as string, new Map(),
    )).scene;
    const korobeinikiPrims = [...korobeinikiScene.prims.entries()];
    const paperPlane = korobeinikiPrims.find(([, prim]) => prim.typeName === 'Plane')?.[1];
    expect(Number(paperPlane?.attributes.get('width')?.value)).toBeCloseTo(8.4);
    expect(Number(paperPlane?.attributes.get('length')?.value)).toBeCloseTo(26.4);
    const fineStaffLines = korobeinikiPrims.filter(([, prim]) => prim.typeName === 'Cylinder'
      && prim.attributes.get('height')?.value === 6);
    expect(fineStaffLines).toHaveLength(5);
    expect(fineStaffLines.every(([, prim]) => prim.attributes.get('radius')?.value === 0.0045)).toBe(true);
    const lineZ = fineStaffLines.map(([, prim]) => {
      const value = prim.xformOps[0]?.value;
      return Array.isArray(value) ? Number(value[2]) : Number.NaN;
    });
    for (let index = 1; index < lineZ.length; index++) expect(lineZ[index]! - lineZ[index - 1]!).toBeCloseTo(0.12);
    const noteHeads = korobeinikiPrims.filter(([, prim]) => prim.typeName === 'Sphere'
      && Math.abs(Number(prim.attributes.get('radius')?.value) - 0.06) < 1e-8);
    expect(noteHeads).toHaveLength(8);
    const noteStems = korobeinikiPrims.filter(([, prim]) => prim.typeName === 'Cylinder'
      && Math.abs(Number(prim.attributes.get('height')?.value) - 0.42) < 1e-8);
    expect(noteStems).toHaveLength(10);
    const singleFlagSegments = korobeinikiPrims.filter(([, prim]) => prim.typeName === 'Cylinder'
      && Math.abs(Number(prim.attributes.get('height')?.value) - Math.hypot(0.03 * 0.58, 0.12 * 0.42)) < 1e-8);
    expect(singleFlagSegments).toHaveLength(4);
    const singleFlagTips = korobeinikiPrims.filter(([, prim]) => prim.typeName === 'Cylinder'
      && Math.abs(Number(prim.attributes.get('height')?.value) - Math.hypot(0.03 * 0.32, 0.12 * 0.45)) < 1e-8);
    expect(singleFlagTips).toHaveLength(4);
    const halfNoteOutline = korobeinikiPrims.filter(([, prim]) => {
      if (prim.typeName !== 'Cylinder') return false;
      const position = prim.xformOps[0]?.value;
      return Array.isArray(position) && Math.abs(Number(position[0]) - 1.2) < 0.1
        && Math.abs(Number(position[1]) - 0.028) < 1e-8 && Math.abs(Number(position[2]) + 6.96) < 0.07;
    });
    expect(halfNoteOutline).toHaveLength(24);
    const visibilityAt = (path: string, time: number): string | undefined =>
      evaluateSceneAt(korobeinikiScene, time).prims.get(path)?.attributes.get('visibility')?.value as string | undefined;
    expect(visibilityAt(noteHeads[4]![0], 0)).toBe('inherited');
    expect(visibilityAt(noteHeads[5]![0], 0)).toBe('invisible');
    expect(visibilityAt(noteHeads[4]![0], 24)).toBe('invisible');
    expect(visibilityAt(noteHeads[5]![0], 24)).toBe('inherited');
    expect(visibilityAt(noteHeads[4]![0], 240)).toBe('invisible');
    expect(visibilityAt(noteHeads[5]![0], 240)).toBe('inherited');
    expect([...korobeinikiMaterials.values()].some(xml =>
      xml.includes('name="emission" type="float" value="4.5"')
      && xml.includes('name="emission_color" type="color3" value="1, 0.4, 0.12"'))).toBe(true);
    expect([...korobeinikiMaterials.values()].some(xml =>
      xml.includes('name="emission" type="float" value="2.5"')
      && xml.includes('trail-glow.svg'))).toBe(true);
  }, 30000);

  it('exports sphere translations as USD animation and reloads changed keyframes', async () => {
    const calls: Call[] = [];
    await runScript(`
      ball = new Sphere();
      ball.translateKeyframes = [{ time: 0, translate: [0, 0, 0] }, { time: 24, translate: [2, 1, 0] }];
      ball.visibilityKeyframes = [{ time: 0, visible: false }, { time: 12, visible: true }];
      await render();
      ball.translateKeyframes = [{ time: 0, translate: [0, 0, 0] }, { time: 24, translate: [4, 1, 0] }];
      await render();
      ball.translate = [1, 0, 0];
      await render();
    `, LIBRARY, { host: recorder(calls) });
    expect(calls.map(call => call[0])).toEqual(['stage', 'render', 'stage', 'render', 'stage', 'render']);
    const { importUsdaLayer } = await import('../../src/render/usd-scene-assets.ts');
    const imported = await importUsdaLayer('mem:/scene.usda', calls[2]![1] as string, new Map());
    const prim = imported.scene.prims.get('/World/ball')!;
    expect(prim.xformOps[0]?.timeSamples).toEqual([
      { time: 0, value: [0, 0, 0] }, { time: 24, value: [4, 1, 0] },
    ]);
    expect(sceneTimeline(imported.scene)).toMatchObject({ start: 0, end: 24, timeCodesPerSecond: 24, animated: true });
    expect(evaluateSceneAt(imported.scene, 12).prims.get('/World/ball')?.xformOps[0]?.value).toEqual([2, 0.5, 0]);
    expect(evaluateSceneAt(imported.scene, 11).prims.get('/World/ball')?.attributes.get('visibility')?.value).toBe('invisible');
    expect(evaluateSceneAt(imported.scene, 12).prims.get('/World/ball')?.attributes.get('visibility')?.value).toBe('inherited');
  });

  it('animates visibility of static cylinder geometry for luminous trail segments', async () => {
    const calls: Call[] = [];
    await runScript(`
      segment = new Cylinder({ radius: 0.02, height: 0.5 });
      segment.visibilityKeyframes = [
        { time: 0, visible: false },
        { time: 6, visible: true },
        { time: 18, visible: false },
      ];
      await render();
    `, LIBRARY, { host: recorder(calls) });
    const { importUsdaLayer } = await import('../../src/render/usd-scene-assets.ts');
    const imported = await importUsdaLayer('mem:/scene.usda', calls[0]![1] as string, new Map());
    const prim = imported.scene.prims.get('/World/segment')!;
    expect(prim.typeName).toBe('Cylinder');
    expect(evaluateSceneAt(imported.scene, 0).prims.get('/World/segment')?.attributes.get('visibility')?.value).toBe('invisible');
    expect(evaluateSceneAt(imported.scene, 6).prims.get('/World/segment')?.attributes.get('visibility')?.value).toBe('inherited');
    expect(evaluateSceneAt(imported.scene, 18).prims.get('/World/segment')?.attributes.get('visibility')?.value).toBe('invisible');
  });

  it('animates the scale of a tube ring after its translation', async () => {
    const calls: Call[] = [];
    await runScript(`
      ring = new Tube({ points: [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1], [1, 0, 0]] });
      ring.translate = [2, 0, 0];
      ring.scaleKeyframes = [{ time: 0, scale: 0.1 }, { time: 24, scale: [3, 1, 3] }];
      await render();
    `, LIBRARY, { host: recorder(calls) });
    const { importUsdaLayer } = await import('../../src/render/usd-scene-assets.ts');
    const imported = await importUsdaLayer('mem:/scene.usda', calls[0]![1] as string, new Map());
    const ops = evaluateSceneAt(imported.scene, 12).prims.get('/World/ring')!.xformOps;
    expect(ops.map(op => op.op)).toEqual(['xformOp:translate', 'xformOp:scale']);
    expect(ops[1]!.value).toEqual([1.55, 0.55, 1.55].map(value => expect.closeTo(value, 6)));
    await expect(runScript(`ring = new Tube({ points: [[0,0,0], [1,0,0]] });
      ring.scaleKeyframes = [{ time: 0, scale: [1, 1] }, { time: 1, scale: 2 }];`, LIBRARY)).rejects.toThrow(/scaleKeyframes/);
  });

  it('exports dated particle bursts and animated volume visibility', async () => {
    const calls: Call[] = [];
    await runScript(`
      streak = new Cylinder();
      sparks = new ParticleSystem({ prototype: streak, preset: "sparks", count: 8 });
      sparks.emission = "burst";
      sparks.bursts = [0.5, 1.25];
      sparks.fade = 0.8;
      flame = new Volume({ width: 1, height: 2, length: 1 });
      flame.visibilityKeyframes = [{ time: 0, visible: false }, { time: 12, visible: true }];
      await render();
    `, LIBRARY, { host: recorder(calls) });
    const usda = calls[0]![1] as string;
    expect(usda).toContain('\\"times\\":[0.5,1.25]');
    expect(usda).toContain('\\"fade\\":0.8');
    const { importUsdaLayer } = await import('../../src/render/usd-scene-assets.ts');
    const imported = await importUsdaLayer('mem:/scene.usda', usda, new Map());
    expect(evaluateSceneAt(imported.scene, 6).prims.get('/World/flame')?.attributes.get('visibility')?.value).toBe('invisible');
    expect(evaluateSceneAt(imported.scene, 12).prims.get('/World/flame')?.attributes.get('visibility')?.value).toBe('inherited');
    await expect(runScript('s = new ParticleSystem(); s.bursts = [0, "x"];', LIBRARY)).rejects.toThrow(/bursts/);
    await expect(runScript('c = new Cylinder(); s = new ParticleSystem({ prototype: c }); s.fade = 2; await render();', LIBRARY,
      { host: recorder([]) })).rejects.toThrow(/fade/);
  }, 15000);

  it('rejects invalid sphere keyframes and animated boolean operands', async () => {
    for (const frames of [
      '[{ time: 0, translate: [0,0,0] }]',
      '[{ time: 2, translate: [0,0,0] }, { time: 1, translate: [1,0,0] }]',
      '[{ time: 0, translate: [0,0,0] }, { time: 1, translate: [1,0] }]',
    ]) {
      await expect(runScript(`ball = new Sphere(); ball.translateKeyframes = ${frames};`, LIBRARY))
        .rejects.toThrow(/translateKeyframes/);
    }
    await expect(runScript(`ball = new Sphere(); ball.visibilityKeyframes = [
      { time: 0, visible: true }, { time: 1, visible: "false" }
    ];`, LIBRARY)).rejects.toThrow(/visibilityKeyframes/);
    await expect(runScript(`
      ball = new Sphere();
      ball.translateKeyframes = [{ time: 0, translate: [0,0,0] }, { time: 1, translate: [1,0,0] }];
      cutter = new Cube();
      shape = new Union({ base: ball, tool: cutter });
      await render();
    `, LIBRARY, { host: recorder([]) })).rejects.toThrow(/cannot use animated translation/);
  });

  it('builds a USD stage from primitives, bound to generated MaterialX documents', async () => {
    let calls: Call[] = [];
    const run = await runScript(`
      surface = new StandardSurface();
      surface.base_color = [0.8, 0.2, 0.1];
      ball = new Sphere();
      ball.radius = 0.25;
      ball.translate = [0, 0.25, 0];
      ball.material = surface;
      floor = new Plane({ width: 4, length: 4, resolution: 8, maxEdgeLength: 0.75, vertexBudget: 512 });
      floor.material = surface;
      ring = new Torus({ axis: "Z" });
      log(ball.path, floor, ball.radius, objects().join(","));
      await render();
    `, LIBRARY, { host: recorder(calls), filePrefix: 'https://host/app/' });
    expect(run.logs).toEqual(['/World/ball /World/floor 0.25 /World/ball,/World/floor,/World/ring']);
    expect(calls.map(call => call[0])).toEqual(['stage', 'render']);
    const [, usda, materials] = calls[0] as [string, string, Map<string, string>];
    expect(usda).toContain('def Sphere "ball" (\n        prepend apiSchemas = ["MaterialBindingAPI"]');
    expect(usda).toContain('double radius = 0.25');
    expect(usda).toContain('double3 xformOp:translate = (0, 0.25, 0)');
    expect(usda).toContain('def Plane "floor"');
    expect(usda).toContain('custom int engine:resolution = 8');
    expect(usda).toContain('custom double engine:maxEdgeLength = 0.75');
    expect(usda).toContain('custom int engine:vertexBudget = 512');
    expect(usda).toContain('def Mesh "ring"');
    expect(usda).toContain('custom token engine:primitive:axis = "Z"');
    // One document for the shared shader.
    expect(usda.match(/def Material/g)).toHaveLength(1);
    expect(usda).toContain('prepend references = @./surface_material.mtlx@</MaterialX/Materials/surface_material>');
    expect(usda).toContain('rel material:binding = </World/Looks/surface_material>');
    expect([...materials.keys()]).toEqual(['./surface_material.mtlx']);
    expect(materials.get('./surface_material.mtlx')).toContain('<surfacematerial name="surface_material" type="material">');

    // The stage imports back with the scene's transforms (same matrix as transform()).
    const { importUsdaLayer } = await import('../../src/render/usd-scene-assets.ts');
    const { encodeProject, decodeProject, projectCamera } = await import('../../src/project.ts');
    const { OrbitCamera } = await import('../../src/scene/orbit-camera.ts');
    const project = decodeProject(encodeProject({
      format: 'materialx-webgpu-project', version: 1, script: 'ball = new Sphere();',
      stage: { usda, materials: [...materials] }, overrides: [], materials: [],
      scene: { time: 0, camera: projectCamera(OrbitCamera.fromEyeTarget([0, 0, 2], [0, 0, 0], 1)),
        transforms: [], visibility: [], lights: [] },
      settings: { backend: 'raster', rasterQuality: 'interactive', depth: undefined, denoise: false,
        adaptive: false, view: 'beauty', limits: { stopOnConvergence: false, timeBudgetSeconds: 0, targetRelativeError: 0.1 },
        environmentEnabled: true, paused: false, exposure: undefined, tonemap: 'acesFilmic', temporalHistory: 0 },
      shaders: {}, resolution: 128, memoryBudget: null, objectPath: '/World/ball',
    }));
    const reopened = await importUsdaLayer('mem:/scene.usda', project.stage.usda, new Map(project.stage.materials));
    expect(reopened.scene.materials.every(material => reopened.materialTexts.has(material.assetPath))).toBe(true);
    const { computeWorldTransforms } = await import('../../src/scene/transforms.ts');
    const imported = await importUsdaLayer('mem:/scene.usda', usda, materials);
    expect(imported.scene.materials.map(material => material.materialName)).toEqual(['surface_material']);
    expect(imported.meshSource.meshFor('/World/ring')?.points.length).toBeGreaterThan(0);
    const rotated = await runScript('s = new Cube({ translate: [1, 2, 3], rotate: [10, 20, 30], scale: [1, 2, 3] });', LIBRARY,
      { host: recorder(calls = []) });
    expect(rotated.viewerCommands).toBe(1);
    const cube = await importUsdaLayer('mem:/scene.usda', calls[0]![1] as string, new Map());
    const expected = await runScript('log(transform({ translate: [1, 2, 3], rotate: [10, 20, 30], scale: [1, 2, 3] }).join(","));', LIBRARY);
    const world = computeWorldTransforms(cube.scene).get('/World/s')!;
    expected.logs[0]!.split(',').map(Number).forEach((value, i) => expect(world[i]).toBeCloseTo(value, 5));
  }, 15_000);

  it('evaluates union, difference, and intersection with transformed operands and preserved attributes', async () => {
    for (const className of ['Union', 'Difference', 'Intersection']) {
      const calls: Call[] = [];
      await runScript(`
        base = new Cube({ size: 2, translate: [1, 0, 0] });
        tool = new Sphere({ radius: 0.75, resolution: 12 });
        result = new ${className}({ base, tool, translate: [0, 2, 0] });
        result.material = new StandardSurface();
        await render();
      `, LIBRARY, { host: recorder(calls) });
      const usda = calls.find(call => call[0] === 'stage')![1] as string;
      const result = /def Mesh "result"[\s\S]*?\n    \}/.exec(usda)?.[0];
      if (!result) throw new Error('Boolean result mesh was not written to the USD stage.');
      expect(result).toContain('custom token engine:primitive = "boolean"');
      expect(result).toContain('normal3f[] normals = [');
      expect(result).toContain('primvars:st = [');
      expect(result).toContain('double3 xformOp:translate = (0, 2, 0)');
      expect(result).toContain('rel material:binding = </World/Looks/');
      expect(usda.match(/token visibility = "invisible"/g)).toHaveLength(2);
      if (className === 'Union') {
        const points = /point3f\[\] points = \[([^\]]*)\]/.exec(result)?.[1] ?? '';
        const x = [...points.matchAll(/\((-?\d+(?:\.\d+)?),/g)].map(match => Number(match[1]));
        expect(Math.max(...x)).toBeGreaterThan(1.9);
      }
    }
  });

  it('rejects open boolean operands, missing references, and cyclic operation trees', async () => {
    await expect(runScript(`
      base = new Cube();
      tool = new Plane();
      cut = new Difference({ base, tool });
    `, LIBRARY, { host: recorder([]) })).rejects.toThrow(/tool operand is not a closed, consistently oriented manifold/);
    await expect(runScript('cut = new Difference();', LIBRARY, { host: recorder([]) }))
      .rejects.toThrow(/cut\.base must reference a scripted scene object/);
    await expect(runScript(`
      a = new Difference();
      b = new Union();
      a.base = b; a.tool = new Cube();
      b.base = a; b.tool = new Sphere();
    `, LIBRARY, { host: recorder([]) })).rejects.toThrow(/Boolean operation cycle/);
  });

  it('moves primitives without reloading and reloads when their shape or material changes', async () => {
    const calls: Call[] = [];
    await runScript(`
      ball = new Sphere();
      await render();
      ball.translate = [1, 0, 0];
      ball.visible = false;
      await render();
      ball.radius = 2;
      await render();
      s = new StandardSurface();
      ball.material = s;
      await render();
      s.base = 0.5;
      box = new Cube();
      ball.remove();
    `, LIBRARY, { host: recorder(calls) });
    expect(calls.map(call => call[0])).toEqual([
      'stage', 'render', 'transform', 'visible', 'render', 'stage', 'render', 'stage', 'render', 'stage',
    ]);
    expect(calls[2]).toEqual(['transform', '/World/ball', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1]]);
    expect(calls[3]).toEqual(['visible', '/World/ball', false]);
    const last = calls.at(-1)![1] as string;
    expect(last).toContain('def Cube "box"');
    expect(last).not.toContain('"ball"');
  });

  it('saves the scene and its documents as a USD layer', async () => {
    const saved = new Map<string, string>();
    await runScript('s = new StandardSurface(); c = new Cone({ material: s }); await save("out/scene.usda");', LIBRARY,
      { host: recorder([], saved) });
    expect([...saved.keys()]).toEqual(['out/scene.usda', 'out/s_material.mtlx']);
    expect(saved.get('out/scene.usda')).toContain('def Cone "c"');
  });

  it('validates primitive properties', async () => {
    await expect(runScript('b = new Sphere(); b.radius = -1;', LIBRARY)).rejects.toThrow(/b\.radius: sphere radius must be a positive number/);
    await expect(runScript('b = new Sphere(); b.resolution = 2.5;', LIBRARY)).rejects.toThrow(/resolution must be an integer from 3 to 1024/);
    await expect(runScript('b = new Cylinder(); b.axis = "W";', LIBRARY)).rejects.toThrow(/axis must be "X", "Y" or "Z"/);
    await expect(runScript('p = new Plane(); p.maxEdgeLength = -1;', LIBRARY)).rejects.toThrow(/maxEdgeLength must be zero .* or a positive number/);
    await expect(runScript('p = new Plane(); p.vertexBudget = 3;', LIBRARY)).rejects.toThrow(/vertexBudget must be an integer from 4/);
    await expect(runScript('b = new Sphere(); b.size = 1;', LIBRARY)).rejects.toThrow(/Sphere has no property "size"\. Properties: radius, resolution, translate/);
    await expect(runScript('b = new Sphere(); b.material = 3;', LIBRARY)).rejects.toThrow(/b\.material expects a surface shader/);
    await expect(runScript('b = Sphere();', LIBRARY)).rejects.toThrow(/Use "new Sphere\(\)"/);
    await expect(runScript('Sphere = 1;', LIBRARY)).rejects.toThrow(/Sphere is a primitive type/);
    await expect(runScript('b = new Sphere(); b.remove(); b.radius = 1;', LIBRARY)).rejects.toThrow(/removed/);
    await expect(runScript('b = new Sphere(); await render(); b.remove(); await render();', LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/at least one/);
    await expect(runScript('await save("x.usda");', LIBRARY)).rejects.toThrow(/create one first/);
    // scene() replaces the scripted scene.
    await expect(runScript('b = new Sphere(); await scene("./a.usda"); b.radius = 1;', LIBRARY)).rejects.toThrow(/removed/);
  });

  it('adds objects created after scene() over the loaded scene', async () => {
    const calls: Array<string | undefined> = [];
    const host: ScriptHost = {
      ...idleHost(),
      loadStage: async () => { calls.push('loadStage'); },
      overlayStage: async stage => { calls.push(stage?.usda); },
      objects: () => ['/World/ball/Mesh', '/World/Table'],
    };
    const run = await runScript(`
      await scene("./a.usda");
      ball = new Sphere();
      await render();
      log(ball.path, objects().join(" "));
      ball.remove();
      await render();
    `, LIBRARY, { host });
    // Names of the loaded scene's /World children are reserved: the new sphere does not collide with its "ball".
    expect(run.logs).toEqual(['/World/ball_2 /World/ball/Mesh /World/Table /World/ball_2']);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('"ball_2"');
    // Removing every scripted object restores the loaded scene alone.
    expect(calls[1]).toBeUndefined();
    await expect(runScript('await scene("./a.usda"); b = new Sphere(); await render();', LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/cannot add scripted objects/);
  });

  it('anchors an implicit surface to a scripted mesh', async () => {
    const stages: string[] = [];
    const host: ScriptHost = { ...idleHost(), loadStage: async stage => { stages.push(stage.usda); } };
    const run = await runScript(`
      body = new Sphere();
      field = new ImplicitSurface({ bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, base: body,
        sdf: "fn sdf(p: vec3f, time: f32) -> f32 { return surfaceDistance(p).x - 0.01; }" });
      log(field.base === body);
      await render();
    `, LIBRARY, { host });
    expect(run.logs).toEqual(['true']);
    expect(stages.at(-1)).toContain('\\"base\\":\\"/World/body\\"');
    await expect(runScript('f = new ImplicitSurface(); f.base = "World";', LIBRARY)).rejects.toThrow(/absolute path/);
  });

  it('warns when a primitive hides a NodeDef of the same class name', async () => {
    const library = ScriptLibrary.fromXml(['<materialx><nodedef name="ND_sphere" node="sphere"><output name="out" type="float" /></nodedef></materialx>']);
    expect((await runScript('a = new Sphere(); b = new Sphere();', library)).logs).toEqual([
      'Warning: the Sphere primitive hides the MaterialX node of the same class name.',
    ]);
  });

  it('deforms primitives with a vertex function and writes them as meshes', async () => {
    const calls: Call[] = [];
    await runScript(`
      sheet = new Plane({ resolution: 2 });
      sheet.deform = (p, uv, n) => [p[0], uv[0] * 0.5, p[2]];
    `, LIBRARY, { host: recorder(calls) });
    const usda = calls[0]![1] as string;
    expect(usda).toContain('def Mesh "sheet"');
    expect(usda).toContain('point3f[] points = [(-0.5, 0, 0.5), (0, 0.25, 0.5), (0.5, 0.5, 0.5)');
    await expect(runScript('s = new Plane(); s.deform = 3;', LIBRARY)).rejects.toThrow(/deform expects a function/);
    await expect(runScript('s = new Plane(); s.deform = p => [0, 0]; await render();', LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/s\.deform: deform\(position, uv, normal\) must return \[x, y, z\]/);
  });

  it('replaces physics bodies with animated meshes that keep their material', async () => {
    const calls: Call[] = [];
    await runScript(`
      jelly = new Cube({ translate: [0, 2, 0] });
      jelly.material = new StandardSurface();
      const [soft] = await physics({ duration: 0.25, bodies: [{ type: "soft", object: jelly }] });
      log(soft.path);
    `, LIBRARY, { host: recorder(calls) });
    const usda = calls.find(call => call[0] === 'stage')![1] as string;
    expect(usda).not.toContain('"jelly"');
    expect(usda).toContain('point3f[] points.timeSamples');
    expect(usda).toContain('material:binding');
    await expect(runScript('await physics({ bodies: [{ type: "cloth", segment: 4 }] });', LIBRARY))
      .rejects.toThrow(/has no setting "segment"/);
    await expect(runScript('await physics({ bodies: [{ object: new DistantLight() }] });', LIBRARY))
      .rejects.toThrow(/expects a plain scripted surface/);
  }, 30_000);

  it('rebuilds primitives sharing an ordered deformer stack when a deformer changes', async () => {
    const calls: Call[] = [];
    await runScript(`
      twist = new Twist(); twist.axis = "X"; twist.angle = 45;
      wave = new Wave(); wave.axis = "X"; wave.amplitude = 0.2;
      a = new Plane({ resolution: 2 }); b = new Plane({ resolution: 2 });
      a.deformers = [twist, wave]; b.deformers = [twist];
      await render();
      twist.angle = 90;
      await render();
      twist.angle = 45;
      await render();
    `, LIBRARY, { host: recorder(calls) });
    const stages = calls.filter(call => call[0] === 'stage').map(call => call[1] as string);
    expect(stages).toHaveLength(3);
    expect(stages[0]).toContain('def Mesh "a"');
    expect(stages[0]).toContain('engine:deformers');
    expect(stages[1]).not.toEqual(stages[0]);
    expect(stages[2]).toEqual(stages[0]);
    const first = await importUsdStage('deformers.usda', { reader: { read: async () => stages[0]! } });
    const scene = await importUsdStage('deformers.usda', { reader: { read: async () => stages[1]! } });
    expect(scene.prims.get('/World/a')?.attributes.get('engine:deformers')?.value).toContain('"angle":90');
    expect(scene.prims.get('/World/b')?.typeName).toBe('Mesh');
    expect(scene.prims.get('/World/b')?.attributes.get('points')?.value)
      .not.toEqual(first.prims.get('/World/b')?.attributes.get('points')?.value);
    await expect(runScript('s = new Sphere(); s.deformers = [3];', LIBRARY)).rejects.toThrow(/array of deformers/);
    await expect(runScript('t = new Twist(); t.axis = "Q";', LIBRARY)).rejects.toThrow(/axis must be X, Y or Z/);
    await expect(runScript('t = new Twist(); t.angle = [];', LIBRARY)).rejects.toThrow(/angle must be a finite number/);
  });

  it('exports animated deformation samples that follow the USD timeline', async () => {
    const calls: Call[] = [];
    const saved = new Map<string, string>();
    await runScript(`
      twist = new Twist(); twist.axis = "X";
      twist.keyframes = [{ time: 0, angle: 0 }, { time: 2, angle: 90 }, { time: 4, angle: 180 }];
      ribbon = new Plane({ axis: "Z", resolution: 2 });
      ribbon.deformers = [twist];
      await render();
      await save("animated.usda");
    `, LIBRARY, { host: recorder(calls, saved) });
    const source = saved.get('animated.usda')!;
    expect(source).toContain('points.timeSamples');
    expect(source).toContain('normals.timeSamples');
    const scene = await importUsdStage('animated.usda', { reader: { read: async () => source } });
    expect(sceneTimeline(scene)).toMatchObject({ start: 0, end: 4, animated: true });
    const points = (time: number) => evaluateSceneAt(scene, time).prims.get('/World/ribbon')!.attributes.get('points')!.value;
    expect(points(0)).not.toEqual(points(2));
    expect(points(1)).not.toEqual(points(0));
    expect(points(1)).not.toEqual(points(2));
    await expect(runScript('t = new Twist(); t.keyframes = [{time: 1, angle: 0}, {time: 1, angle: 2}];', LIBRARY))
      .rejects.toThrow(/strictly increasing/);
    await expect(runScript('t = new Twist(); t.keyframes = [{time: 0, angle: 0}, {time: 1, factor: 2}];', LIBRARY))
      .rejects.toThrow(/same properties/);
  });

  it('integrates shared MaterialX fields and exports their animated graphs', async () => {
    const calls: Call[] = [];
    await runScript(`
      position = new Position(); position.space = "object";
      split = new Separate3("ND_separate3_vector3"); split.in = position.out;
      clock = new Time();
      vector = new Combine3("vector3"); vector.in1 = split.outx; vector.in2 = clock.out;
      field = new Field({ steps: 2, samples: 3 }); field.field = vector.out;
      a = new Plane({ resolution: 2 }); b = new Plane({ resolution: 2 });
      a.deformers = [field]; b.deformers = [field];
      await render();
      vector.in1 = 0.25;
      await render();
    `, P17_LIBRARY, { host: recorder(calls) });
    const stages = calls.filter(call => call[0] === 'stage').map(call => call[1] as string);
    expect(stages).toHaveLength(2);
    const first = await importUsdStage('field.usda', { reader: { read: async () => stages[0]! } });
    const second = await importUsdStage('field.usda', { reader: { read: async () => stages[1]! } });
    expect(sceneTimeline(first)).toMatchObject({ start: 0, end: 24, animated: true });
    const points = (scene: typeof first, object: string, time: number) =>
      evaluateSceneAt(scene, time).prims.get(`/World/${object}`)!.attributes.get('points')!.value as number[];
    expect(points(first, 'a', 0)[0]).toBeCloseTo(-1.125);
    expect(points(first, 'a', 24)[1]).toBeCloseTo(1);
    expect(points(first, 'a', 0)).not.toEqual(points(second, 'a', 0));
    expect(points(first, 'b', 0)).not.toEqual(points(second, 'b', 0));
    expect(first.prims.get('/World/a')!.attributes.get('engine:deformers')!.value).toContain('"fieldGraph"');
  });

  it('rejects invalid or unsupported MaterialX field graphs', async () => {
    await expect(runScript('f = new Field(); f.field = new Time();', P17_LIBRARY)).rejects.toThrow(/vector3/);
    await expect(runScript('f = new Field(); f.steps = 0;', P17_LIBRARY)).rejects.toThrow(/integration steps/);
    await expect(runScript('f = new Field(); a = new Plane(); a.deformers = [f];', P17_LIBRARY, { host: idleHost() }))
      .rejects.toThrow(/Field.field/);
    await expect(runScript(`
      position = new Position(); position.space = "world";
      f = new Field(); f.field = position.out;
      a = new Plane(); a.deformers = [f]; await render();
    `, P17_LIBRARY, { host: idleHost() })).rejects.toThrow(/object-space position/);
    await expect(runScript(`
      n = new Add("vector3"); n.in1 = n.out;
      f = new Field(); f.field = n.out;
      a = new Plane(); a.deformers = [f]; await render();
    `, P17_LIBRARY, { host: idleHost() })).rejects.toThrow(/cycle/);
  });

  it('updates exposed field inputs on all bound objects', async () => {
    const calls: Call[] = [];
    let revision = 0;
    const host = recorder(calls);
    const run = await runScript(`
      vector = new Combine3("vector3"); vector.in1 = 0.1; expose(vector, "in1");
      field = new Field(); field.field = vector.out;
      a = new Plane(); b = new Plane(); a.deformers = [field]; b.deformers = [field];
      await render();
    `, P17_LIBRARY, { host: {
      ...host, sceneRevision: () => revision,
      loadStage: async stage => { await host.loadStage(stage); revision++; },
    } });
    await run.setParameter('0', 0.5);
    await run.setParameter('0', 0.8);
    const stages = calls.filter(call => call[0] === 'stage').map(call => call[1] as string);
    expect(stages).toHaveLength(3);
    const before = await importUsdStage('field.usda', { reader: { read: async () => stages[0]! } });
    const after = await importUsdStage('field.usda', { reader: { read: async () => stages[1]! } });
    for (const object of ['a', 'b']) {
      expect(after.prims.get(`/World/${object}`)!.attributes.get('points')!.value)
        .not.toEqual(before.prims.get(`/World/${object}`)!.attributes.get('points')!.value);
    }
  });

  it('respects each component of a vector noise amplitude in a field', async () => {
    const calls: Call[] = [];
    await runScript(`
      position = new Position(); position.space = "object";
      noise = new Noise3d("vector3"); noise.position = position.out; noise.amplitude = [0, 1, 0];
      field = new Field(); field.field = noise.out;
      a = new Plane({ resolution: 2 }); a.deformers = [field];
      b = new Plane({ resolution: 2 }); b.deform = p => p;
      await render();
    `, P17_LIBRARY, { host: recorder(calls) });
    const usda = calls.find(call => call[0] === 'stage')![1] as string;
    const scene = await importUsdStage('field.usda', { reader: { read: async () => usda } });
    const a = scene.prims.get('/World/a')!.attributes.get('points')!.value as number[];
    const b = scene.prims.get('/World/b')!.attributes.get('points')!.value as number[];
    expect(a.some((value, i) => i % 3 === 1 && value !== b[i])).toBe(true);
    for (let i = 0; i < a.length; i++) if (i % 3 !== 1) expect(a[i]).toBe(b[i]);
  });

  it('can retry a field parameter update after the host rejects a reload', async () => {
    const calls: Call[] = [];
    const host = recorder(calls);
    let loads = 0;
    const run = await runScript(`
      vector = new Combine3("vector3"); vector.in1 = 0.1; expose(vector, "in1");
      field = new Field(); field.field = vector.out;
      a = new Plane(); a.deformers = [field]; await render();
    `, P17_LIBRARY, { host: {
      ...host, loadStage: async stage => {
        if (++loads === 2) throw new Error('reload failed');
        await host.loadStage(stage);
      },
    } });
    await expect(run.setParameter('0', 0.5)).rejects.toThrow('reload failed');
    await run.setParameter('0', 0.8);
    expect(calls.filter(call => call[0] === 'stage')).toHaveLength(2);
  });

  it('integrates shared NanoVDB velocity fields and exports animated geometry', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(readFileSync('tests/fixtures/nanovdb/velocity_vec3f.nvdb.gz')));
    try {
      const calls: Call[] = [];
      await runScript(`
        velocity = await loadVelocityField("velocity.nvdb.gz", "velocity");
        flow = new Field({ axis: "X", min: 0, max: 2, strength: 0.1, steps: 4 });
        flow.field = velocity;
        flow.keyframes = [{ time: 0, strength: 0 }, { time: 24, strength: 0.2 }];
        a = new Plane({ axis: "Z", resolution: 2 });
        b = new Plane({ axis: "Z", resolution: 2 });
        a.deform = p => [p[0] + 1, p[1] - 2, p[2] + 0.5];
        b.deform = a.deform;
        a.deformers = [flow]; b.deformers = [flow];
        await render();
      `, P17_LIBRARY, { host: recorder(calls) });
      const usda = calls.find(call => call[0] === 'stage')![1] as string;
      const scene = await importUsdStage('flow.usda', { reader: { read: async () => usda } });
      expect(sceneTimeline(scene)).toMatchObject({ start: 0, end: 24, animated: true });
      const points = (object: string, time: number) =>
        evaluateSceneAt(scene, time).prims.get(`/World/${object}`)!.attributes.get('points')!.value as number[];
      for (const object of ['a', 'b']) expect(points(object, 24)).not.toEqual(points(object, 0));
      expect(scene.prims.get('/World/a')!.attributes.get('engine:deformers')!.value)
        .toContain('"fieldGrid":{"url":"velocity.nvdb.gz","name":"velocity","type":"vec3f"}');
      await expect(runScript('f = await loadVelocityField("velocity.nvdb.gz", "missing");', P17_LIBRARY))
        .rejects.toThrow(/found 0/);
      const decoded = await new Response(new Blob([readFileSync('tests/fixtures/nanovdb/velocity_vec3f.nvdb.gz')])
        .stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      fetchMock.mockImplementation(async () => new Response(decoded, { headers: { 'content-encoding': 'gzip' } }));
      await expect(runScript('f = await loadVelocityField("velocity.nvdb.gz", "velocity");', P17_LIBRARY))
        .resolves.toBeDefined();
      await expect(runScript('f = await loadVelocityField("velocity.vdb");', P17_LIBRARY))
        .rejects.toThrow(/expects a .nvdb/);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('uses the configured pack for imported mesh and NanoVDB sources', async () => {
    const pack = 'https://storage.example/versions/v1';
    const resolveAssetUrl = (url: string): string => resolveSceneAssetEntry(url, pack, 'https://app.example/');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(readFileSync('tests/fixtures/nanovdb/velocity_vec3f.nvdb.gz')));
    const urls: string[] = [];
    try {
      await runScript(`
        field = await loadVelocityField("./scenes/velocity.nvdb.gz", "velocity");
        mesh = await importMesh("./scenes/source.usda", "/Source/Quad");
      `, P17_LIBRARY, {
        baseUrl: 'https://app.example/', resolveAssetUrl,
        fetchText: async url => {
          urls.push(url);
          return `#usda 1.0
def Xform "Source" {
  def Mesh "Quad" {
    uniform token subdivisionScheme = "none"
    point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]
    int[] faceVertexCounts = [3]
    int[] faceVertexIndices = [0, 1, 2]
  }
}`;
        },
      });
      expect(fetchMock.mock.calls[0]![0]).toBe(`${pack}/scenes/velocity.nvdb.gz`);
      expect(urls).toEqual([`${pack}/scenes/source.usda`]);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('imports a polygonal USDA mesh and exports its animated lattice deformation', async () => {
    const source = `#usda 1.0
def Xform "Source" {
  def Mesh "Quad" {
    uniform token subdivisionScheme = "none"
    point3f[] points = [(-1, -1, 0), (1, -1, 0), (1, 1, 0), (-1, 1, 0)]
    int[] faceVertexCounts = [4]
    int[] faceVertexIndices = [0, 1, 2, 3]
    texCoord2f[] primvars:st = [(0, 0), (1, 0), (1, 1), (0, 1)] (interpolation = "faceVarying")
  }
}`;
    const saved = new Map<string, string>();
    await runScript(`
      model = await importMesh("source.usda", "/Source/Quad");
      lattice = new Lattice(); lattice.min = -1; lattice.max = 1;
      lattice.offsets = Array(24).fill(0);
      end = Array(24).fill(0); end[17] = 1;
      lattice.keyframes = [{ time: 0, offsets: lattice.offsets }, { time: 24, offsets: end }];
      model.deformers = [lattice];
      await save("imported.usda");
    `, LIBRARY, { host: recorder([], saved), fetchText: async () => source });
    const result = await importUsdStage('result.usda', { reader: { read: async () => saved.get('imported.usda')! } });
    const prim = result.prims.get('/World/model')!;
    expect(prim.typeName).toBe('Mesh');
    expect(prim.attributes.get('faceVertexCounts')?.value).toEqual([3, 3]);
    expect(prim.attributes.get('primvars:st')?.value).toBeDefined();
    expect(prim.attributes.get('points')?.timeSamples).toHaveLength(2);
    expect(evaluateSceneAt(result, 0).prims.get('/World/model')!.attributes.get('points')?.value)
      .not.toEqual(evaluateSceneAt(result, 24).prims.get('/World/model')!.attributes.get('points')?.value);
    await expect(runScript('m = await importMesh("source.usda", "/Source/Missing");', LIBRARY, {
      fetchText: async () => source,
    })).rejects.toThrow(/not a USD Mesh/);
    await expect(runScript('m = await importMesh("source.usda", "/Source/Quad");', LIBRARY, {
      fetchText: async () => source.replace('"none"', '"catmullClark"'),
    })).rejects.toThrow(/subdivisionScheme/);
    await expect(runScript('m = await importMesh("source.usda", "/Source/Quad");', LIBRARY, {
      fetchText: async () => source.replace('int[] faceVertexCounts', 'int[] holeIndices = [0]\n    int[] faceVertexCounts'),
    })).rejects.toThrow(/holes or GeomSubsets/);
    await expect(runScript('m = await importMesh("source.usda", "/Source/Quad");', LIBRARY, {
      fetchText: async () => source.replace('int[] faceVertexCounts', 'float[] primvars:custom = [1]\n    int[] faceVertexCounts'),
    })).rejects.toThrow(/does not support primvars: custom/);
    await expect(runScript('m = await importMesh("source.usda", "/Source/Quad"); await render();', LIBRARY, {
      dryRun: true, host: idleHost(), fetchText: async () => { throw new Error('validation must not fetch'); },
    })).resolves.toBeDefined();
  });
});

describe('interactive scripts', () => {
  it('runs onKey and onFrame callbacks after the body until the script is stopped', async () => {
    const controller = new AbortController();
    const eyes: number[][] = [];
    let consumed: boolean | undefined;
    const host: ScriptHost = {
      ...idleHost(),
      setCamera: async camera => { eyes.push([...camera.eye]); },
      camera: () => ({ eye: [0, 1, 5], target: [0, 1, 0], fov: 40, near: 0.1, far: 100, distance: 4, projection: 'perspective' }),
      interact: async (session, signal) => {
        consumed = session.key({ type: 'down', key: 'z', code: 'KeyW', repeat: false, shift: false, ctrl: false, alt: false, meta: false });
        await session.frame(0.5, new Set(['KeyW']));
        await session.frame(0.25, new Set());
        controller.abort();
        expect(signal.aborted).toBe(true);
      },
    };
    const run = await runScript(`
let z = cameraPose().eye[2];
const pressed = [];
onKey(e => { pressed.push(e.code); if (e.code === "KeyW") e.preventDefault(); });
onFrame(async ({ dt, elapsed, keys }) => {
  if (keys.has("KeyW")) z -= dt * 2;
  log(pressed.join(), elapsed);
  await setCamera({ eye: [0, 1, z], target: [0, 1, 0] });
});`, LIBRARY, { host, signal: controller.signal });
    expect(consumed).toBe(true);
    expect(eyes).toEqual([[0, 1, 4], [0, 1, 4]]);
    expect(run.logs).toEqual(['KeyW 0.5', 'KeyW 0.75']);
  });

  it('reports failing callbacks and skips the session without an interactive host', async () => {
    const host: ScriptHost = { ...idleHost(), interact: async session => { await session.frame(0.1, new Set()); } };
    await expect(runScript('onFrame(() => { throw new Error("boom"); });', LIBRARY, { host, signal: new AbortController().signal }))
      .rejects.toThrow(/boom/);
    await expect(runScript('onKey(() => {}); log("done");', LIBRARY, { host: idleHost() })).resolves.toMatchObject({ logs: ['done'] });
    await expect(runScript('onFrame(1);', LIBRARY)).rejects.toThrow(/onFrame\(handler\) expects a function/);
  });

  it('shows buttons, choices and texts, and routes presses and clicks to the script', async () => {
    const controller = new AbortController();
    const shown: ScriptButton[][] = [];
    const texts: string[][] = [];
    const host: ScriptHost = {
      ...idleHost(),
      scriptButtons: buttons => { shown.push(buttons.map(button => ({ ...button }))); },
      scriptTexts: list => { texts.push([...list]); },
      interact: async session => {
        session.button(1);
        session.button(2, 'Robot');
        session.button(2, 'Unknown');
        session.click({ x: 0.5, y: 0.25, button: 0, shift: true, ctrl: false, alt: false, meta: false,
          ray: { origin: [0, 2, 0], direction: [0, -1, 0] } });
        controller.abort();
      },
    };
    const run = await runScript(`
follow = addButton("Follow", b => { b.active = !b.active; log("follow", b.active); });
view = addChoice("View", ["Body", "Robot"], (value, choice) => log("view", value, choice.value));
note = addText("Hello");
note.text = "Hello\\nClick the ground";
onClick(e => log("click", e.x, e.shift, e.ray.direction[1]));`, LIBRARY, { host, signal: controller.signal });
    expect(run.logs).toEqual(['follow true', 'view Robot Robot', 'click 0.5 true -1']);
    expect(shown.at(-2)).toEqual([{ id: 1, label: 'Follow', active: true }, { id: 2, label: 'View', active: false, choices: ['Body', 'Robot'], value: 'Body' }]);
    // the buttons end with the run, the texts stay until the next one
    expect(shown.at(-1)).toEqual([]);
    expect(texts[0]).toEqual([]);
    expect(texts.at(-1)).toEqual(['Hello\nClick the ground']);
    await expect(runScript('addChoice("View", ["A", "A"], () => {});', LIBRARY)).rejects.toThrow(/distinct choices/);
    await expect(runScript('addButton("", () => {});', LIBRARY)).rejects.toThrow(/non-empty label/);
  });

  it('reads the viewer time in frames after the timeline moved', async () => {
    let viewerTime = 0;
    const controller = new AbortController();
    const host: ScriptHost = {
      ...idleHost(),
      time: () => viewerTime,
      setTime: async time => { viewerTime = time; },
      interact: async session => {
        viewerTime = 50;
        await session.frame(0.1, new Set());
        controller.abort();
      },
    };
    const run = await runScript('await setTime(10); log(time()); onFrame(() => log(time()));', LIBRARY, { host, signal: controller.signal });
    expect(run.logs).toEqual(['10', '50']);
  });
});