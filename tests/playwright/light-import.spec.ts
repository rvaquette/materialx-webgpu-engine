import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/__light_import_test__', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await page.goto('/__light_import_test__');
});

test('MaterialX light import preserves reference directions and cone cosines', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { importMaterialXLight } = await (new Function('return import("/src/materialx/light-import.ts")')() as Promise<typeof import('../../src/materialx/light-import.ts')>);
    const directional = importMaterialXLight(`<materialx version="1.39"><directional_light name="sun" type="lightshader">
      <input name="direction" value="0, -1, 0"/><input name="intensity" value="5"/></directional_light></materialx>`, 'PointLight', 'https://example.org/materialx/');
    const spot = importMaterialXLight(`<materialx><spot_light name="spot" type="lightshader">
      <input name="inner_angle" value="0.9"/><input name="outer_angle" value="0.7"/>
      <input name="decay_rate" value="2.5"/></spot_light></materialx>`, 'SpotLight', 'https://example.org/');
    return { directional, spot };
  });
  expect(result.directional).toMatchObject({ type: 'DistantLight', name: 'sun', properties: { parameters: { intensity: 5 }, rotate: [-90, -180, 0] } });
  expect(result.spot.properties.parameters?.innerAngle).toBeCloseTo(Math.acos(0.9) * 180 / Math.PI);
  expect(result.spot.properties.parameters?.outerAngle).toBeCloseTo(Math.acos(0.7) * 180 / Math.PI);
  expect(result.spot.properties.parameters?.decayRate).toBe(2.5);
});

test('MaterialX reference environment import refuses unevaluated graphs', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { importMaterialXLight } = await (new Function('return import("/src/materialx/light-import.ts")')() as Promise<typeof import('../../src/materialx/light-import.ts')>);
    const xml = `<materialx><nodegraph name="envMap"><viewdirection name="view"/>
      <latlongimage name="image"><input name="viewdir" nodename="view"/><input name="file" value="resources/Lights/map.hdr"/></latlongimage>
      <multiply name="adjusted"><input name="in1" nodename="image"/><input name="in2" value="2"/></multiply>
      <output name="out" nodename="adjusted"/></nodegraph></materialx>`;
    const errors = [
      xml.replace('value="2"', 'nodename="noise"'),
      '<materialx><point_light type="lightshader"><input name="color" nodename="noise"/></point_light></materialx>',
      '<materialx><spot_light type="lightshader"><input name="outer_angle" value="35"/></spot_light></materialx>',
    ].map(text => {
      try { importMaterialXLight(text, 'DomeLight', 'https://example.org/'); return ''; }
      catch (error) { return error instanceof Error ? error.message : String(error); }
    });
    return { light: importMaterialXLight(xml, 'DomeLight', 'https://example.org/materialx/'), errors };
  });
  expect(result.light).toMatchObject({
    type: 'DomeLight', properties: { parameters: { intensity: 2 }, texture: 'https://example.org/materialx/resources/Lights/map.hdr' },
  });
  expect(result.errors[0]).toContain('constant');
  expect(result.errors[1]).toContain('connectées');
  expect(result.errors[2]).toContain('cosinus');
});
