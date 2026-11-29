import { describe, expect, it } from 'vitest';
import { importUsdStage } from '../../src/usd/importer.ts';
import { ScriptLibrary, runScript, type ScriptHost } from '../../src/materialx/script-api.ts';
import { scriptCompletions, scriptHover, scriptVariables } from '../../src/materialx/script-editor.ts';

const LIBRARY = ScriptLibrary.fromXml([`<materialx version="1.39">
  <nodedef name="ND_standard_surface_surfaceshader" node="standard_surface">
    <input name="base_color" type="color3" value="0.8, 0.8, 0.8" />
    <output name="out" type="surfaceshader" />
  </nodedef>
  <nodedef name="ND_surfacematerial" node="surfacematerial">
    <input name="surfaceshader" type="surfaceshader" value="" />
    <output name="out" type="material" />
  </nodedef>
</materialx>`]);

function scriptHost(loadStage: (stage: { usda: string }) => Promise<void>): ScriptHost {
  const idle = async (): Promise<void> => {};
  return {
    loadScene: idle, loadStage, updateStage: idle, sceneRevision: () => 0,
    objects: () => [], renderSettings: () => ({}), setRenderSetting: idle,
    setEnvironmentShader: idle, setImageShader: idle, setPathTracingView: idle, assignMaterial: idle,
    render: async () => 1, saveImage: idle, saveText: idle, objectMaterial: () => undefined, stats: () => undefined,
    waitForStop: idle, capture: idle, video: idle, saveAov: idle, saveDiagnostics: idle, diagnostics: () => [], capabilities: () => undefined,
    timeline: () => undefined, time: () => 0, setTime: idle, setTransform: idle, setVisibility: idle, lights: () => [],
    setLight: idle, moveLightFilter: idle, setCamera: idle, variants: () => [], setVariant: idle,
    materialParameters: () => [], setMaterialParameters: idle,
  };
}

describe('scripted hair and fur', () => {
  it('creates one deterministic mesh object from a scripted emitter and binds a MaterialX surface', async () => {
    const stages: string[] = [];
    const host = scriptHost(async stage => { stages.push(stage.usda); });
    await runScript(`
      emitter = new Sphere({ radius: 0.5, resolution: 8 });
      shader = new StandardSurface();
      shader.base_color = [0.18, 0.04, 0.015];
      fur = new HairSystem({ emitter, density: 400, length: 0.08, thickness: 0.004, seed: 17 });
      fur.material = shader;
      fur.comb = [0.15, 0, 0];
      fur.waviness = 0.1;
      fur.clumping = 0.4;
      await render(1);
    `, LIBRARY, { host });

    const scene = await importUsdStage('hair.usda', { reader: { read: async () => stages[0]! } });
    const hair = scene.prims.get('/World/fur')!;
    expect(hair.typeName).toBe('Mesh');
    expect((hair.attributes.get('points')?.value as readonly number[]).length).toBeGreaterThan(5_000);
    expect(hair.materialBinding?.target).toContain('/World/Looks/');
    expect([...scene.prims.values()].filter(prim => prim.typeName === 'Mesh')).toHaveLength(1);
    expect(stages[0]).toContain('engine:primitive = "hair"');
  });

  it('validates emitters and explicit geometry limits before writing a stage', async () => {
    const host = scriptHost(async () => {});
    await expect(runScript('fur = new HairSystem(); await render(1);', LIBRARY, { host }))
      .rejects.toThrow(/emitter must reference a live/);
    await expect(runScript('emitter = new Sphere(); fur = new HairSystem({ emitter }); await render(1);', LIBRARY, { host }))
      .rejects.toThrow(/material must bind a MaterialX surface/);
    await expect(runScript(`
      emitter = new Plane({ width: 100, length: 100 });
      shader = new StandardSurface();
      fur = new HairSystem({ emitter, density: 1 });
      fur.material = shader;
      await render(1);
    `, LIBRARY, { host })).rejects.toThrow(/limit is 5000/);
    await expect(runScript('fur = new HairSystem(); fur.segments = 9;', LIBRARY))
      .rejects.toThrow(/segments must be an integer from 2 to 8/);
  });

  it('exposes HairSystem properties to script graph completion, hover and variable typing', () => {
    const code = 'emitter = new Sphere();\nfur = new HairSystem({ emitter });\nfur.density = 100;';
    expect(scriptVariables(code, LIBRARY).get('fur')?.className).toBe('HairSystem');
    expect(scriptCompletions('fur.den', code, LIBRARY)?.items[0]?.label).toBe('density');
    expect(scriptHover(code, code.indexOf('density') + 2, LIBRARY)?.title).toBe('fur.density : propriété float');
    expect(scriptCompletions('new Hair', '', LIBRARY)?.items[0]?.label).toBe('HairSystem');
  });
});
