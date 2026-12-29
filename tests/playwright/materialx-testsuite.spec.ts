import { chromium, expect, test } from '@playwright/test';
import { join } from 'node:path';
import { openRenderView, tapMobileNavigation } from './mobile-navigation.ts';

test('charge les textures tokenisées et les six tuiles UDIM de la TestSuite', async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  await page.route('**/texture-tests-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`${baseURL}/texture-tests-blank`);
  const result = await page.evaluate(async () => {
    const sceneModule = '/src/render/usd-scene-assets.ts';
    const { loadUsdScene } = await import(sceneModule) as typeof import('../../src/render/usd-scene-assets.ts');
    const sceneUrl = new URL('./scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda', document.baseURI).href;
    const cases = [
      ['token_graph_material.mtlx', 'Token_Silbing_Material', 'wood_color.jpg'],
      ['token_graph_material.mtlx', 'Token_Nodedef_Material', 'grid.png'],
      ['token_graph_material.mtlx', 'TopLevel_Token_Material', 'brass_color.png'],
      ['token_graph_material.mtlx', 'Parent_Token_Material', 'cloth.png'],
      ['udim.mtlx', 'cube_material', 'grid.%3CUDIM%3E.png'],
    ];
    const results: { name: string; file: string; width: number; tiles: number[]; errors: string[] }[] = [];
    for (const [fileName, name, expected] of cases) {
      const materialUrl = new URL(`./scenes/mtlx-library/TestSuite/stdlib/texture/${fileName}`, document.baseURI).href;
      const errors: string[] = [];
      const scene = await loadUsdScene(sceneUrl, diagnostic => {
        if (diagnostic.level === 'error') errors.push(diagnostic.message);
      }, undefined, new Map([['/World/Geometry/Preview_Mesh', {
        assetPath: materialUrl, materialName: name!,
      }]]), { strictTextures: true });
      try {
        const material = [...scene.resources.materials.values()].find(item => item.materialName === name);
        const texture = material?.surfaceModule?.textures.find(item => item.fileRef?.endsWith(expected!));
        if (!texture?.fileRef) throw new Error(`Texture ${expected} absente de ${name}.`);
        const image = await scene.mtlx.imageProvider.decode(texture.fileRef);
        if (!image) throw new Error(`Texture non décodée : ${texture.fileRef}`);
        results.push({ name: name!, file: texture.fileRef, width: image.width, tiles: image.udim?.map(tile => tile.tile) ?? [], errors });
      } finally {
        scene.mtlx.documents?.delete();
      }
    }
    return results;
  });
  expect(result).toHaveLength(5);
  for (const item of result) {
    expect(item.width).toBeGreaterThan(0);
    expect(item.errors).toEqual([]);
  }
  expect(result[4]?.tiles).toEqual([1001, 1002, 1003, 1011, 1012, 1013]);
});

test('explique au centre de la vue une interface shader non connectée', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 750 }, hasTouch: true });
  try {
    const entry = './scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda#testsuite=stdlib%2Fmaterials%2Fsurfacematerial_interface_input.mtlx&material=green_material_graph%2Fmat';
    await page.goto(`${baseURL}/?backend=raster&res=128&entry=${encodeURIComponent(entry)}`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    const status = page.locator('#status');
    await expect(status).toBeVisible({ timeout: 120_000 });
    await expect(status).toContainText(/input_shader.*aucun shader/);
    for (const viewport of [{ width: 1000, height: 750 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const bounds = await status.boundingBox();
      const view = await page.locator('#canvas-container').boundingBox();
      expect(bounds).not.toBeNull();
      expect(view).not.toBeNull();
      expect(Math.abs(bounds!.x + bounds!.width / 2 - (view!.x + view!.width / 2))).toBeLessThan(2);
      expect(Math.abs(bounds!.y + bounds!.height / 2 - (view!.y + view!.height / 2))).toBeLessThan(2);
    }
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    await page.locator('#mobile-scene-select').selectOption({ label: 'Simple shader ball' });
    await expect(status).toBeHidden({ timeout: 90_000 });
    await expect.poll(() => page.evaluate(() => {
      return (globalThis as typeof globalThis & { __mxProgress: () => { entry?: string } }).__mxProgress().entry;
    }), { timeout: 90_000 }).toBe('./scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda');
  } finally {
    await browser.close();
  }
});

test('preserves MaterialX names and XML namespaces without accepting malformed XML', async ({ page, baseURL }) => {
  await page.route('**/namespace-child.mtlx', route => route.fulfill({
    contentType: 'application/xml',
    body: '<materialx><other:sample name="child"/><input type="filename" value="image.png"/></materialx>',
  }));
  await page.route('**/namespace-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`${baseURL}/namespace-blank`);
  const result = await page.evaluate(async () => {
    const xmlPath = '/src/materialx/xml.ts';
    const scenePath = '/src/render/usd-scene-assets.ts';
    const { parseMaterialXXml } = await import(xmlPath);
    const { resolveMaterialIncludes } = await import(scenePath);
    const input = `<?xml version="1.0"?><materialx xmlns:xi="http://www.w3.org/2001/XInclude"
      xmlns:known="urn:real">
      <!-- <ignored:fake/> --><known:node name="declared" />
      <npr_test:toon name="node" engine:editable="true"><input name="file" type="filename" value="texture.png"/></npr_test:toon>
      <xi:include href="namespace-child.mtlx"/>
    </materialx>`;
    const resolved = await resolveMaterialIncludes(input, `${location.origin}/folder/material.mtlx`);
    const doc = parseMaterialXXml(resolved);
    const node = doc.getElementsByTagName('npr_test:toon')[0]!;
    const child = doc.getElementsByTagName('other:sample')[0];
    const udim = parseMaterialXXml(`<materialx><mx:image><input value="grid.<UDIM>.png" type="filename"/></mx:image></materialx>`);
    return {
      realNamespace: doc.getElementsByTagName('known:node')[0]?.namespaceURI,
      nodeCategory: node.tagName,
      editable: node.getAttribute('engine:editable'),
      childCategory: child?.tagName,
      files: [...doc.querySelectorAll('input[type="filename"]')].map(element => element.getAttribute('value')),
      commentsPreserved: resolved.includes('<ignored:fake/>'),
      syntheticIgnored: doc.documentElement.hasAttribute('xmlns:ignored'),
      broken: Boolean(parseMaterialXXml('<materialx><npr:node></materialx>').querySelector('parsererror')),
      unboundInclude: Boolean(parseMaterialXXml('<materialx><xi:include href="missing.mtlx"/></materialx>').querySelector('parsererror')),
      udim: udim.querySelector('input')?.getAttribute('value'),
      invalidNonFilename: Boolean(parseMaterialXXml('<materialx><input type="string" value="<UDIM>"/></materialx>').querySelector('parsererror')),
      invalidQuotedAttributes: Boolean(parseMaterialXXml(`<materialx><input type="string" note=" type='filename' value='<UDIM>'"/></materialx>`).querySelector('parsererror')),
    };
  });
  expect(result.realNamespace).toBe('urn:real');
  expect(result.nodeCategory).toBe('npr_test:toon');
  expect(result.editable).toBe('true');
  expect(result.childCategory).toBe('other:sample');
  expect(result.files).toEqual([`${baseURL}/folder/texture.png`, `${baseURL}/folder/image.png`]);
  expect(result.commentsPreserved).toBe(true);
  expect(result.syntheticIgnored).toBe(false);
  expect(result.broken).toBe(true);
  expect(result.unboundInclude).toBe(true);
  expect(result.udim).toBe('grid.<UDIM>.png');
  expect(result.invalidNonFilename).toBe(true);
  expect(result.invalidQuotedAttributes).toBe(true);
});

test('résout les textures partagées de la TestSuite sans masquer les textures locales', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const requests: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/resources/Images/grid.png')) requests.push(request.url());
  });
  await page.route('**/pbrlib/surfaceshader/resources/Images/grid.png*', route => {
    if (new URL(route.request().url()).searchParams.has('local')) {
      return route.fulfill({ path: join('scenes', 'mtlx-library', 'resources', 'Images', 'grid.png'), contentType: 'image/png' });
    }
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
  });
  await page.route('**/texture-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`${baseURL}/texture-blank`);
  const result = await page.evaluate(async () => {
    const modulePath = '/src/render/usd-scene-assets.ts';
    const { loadUsdScene } = await import(modulePath) as typeof import('../../src/render/usd-scene-assets.ts');
    const sceneUrl = new URL('./scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda', document.baseURI).href;
    const materialUrl = new URL('./scenes/mtlx-library/TestSuite/pbrlib/surfaceshader/network_surfaceshader.mtlx', document.baseURI).href;
    const diagnostics: string[] = [];
    const scene = await loadUsdScene(sceneUrl, diagnostic => {
      if (diagnostic.level === 'error') diagnostics.push(diagnostic.message);
    }, undefined, new Map([['/World/Geometry/Preview_Mesh', {
      assetPath: materialUrl, materialName: 'N_surfacematerial',
    }]]), { strictTextures: true });
    try {
      const material = [...scene.resources.materials.values()].find(item => item.materialName === 'N_surfacematerial');
      const file = material?.surfaceModule?.textures.find(texture => texture.fileRef?.endsWith('/grid.png'))?.fileRef;
      if (!file) throw new Error('Texture grid.png absente du matériau compilé.');
      const shared = await scene.mtlx.imageProvider.decode(file);
      const local = await scene.mtlx.imageProvider.decode(`${file}?local=1`);
      let missing = '';
      try {
        await scene.mtlx.imageProvider.decode(file.replace('grid.png', 'missing.png'));
      } catch (error) {
        missing = String(error);
      }
      return {
        shared: shared && [shared.width, shared.height],
        local: local && [local.width, local.height],
        sources: scene.mtlx.imageProvider.exportSource?.(file)?.urls,
        diagnostics, missing,
      };
    } finally {
      scene.mtlx.documents?.delete();
    }
  });
  expect(result.shared?.[0]).toBeGreaterThan(0);
  expect(result.local).toEqual(result.shared);
  expect(result.diagnostics).toEqual([]);
  expect(result.missing).toContain('Texture introuvable');
  expect(result.sources).toEqual([
    `${baseURL}/scenes/mtlx-library/TestSuite/pbrlib/surfaceshader/resources/Images/grid.png`,
    `${baseURL}/scenes/mtlx-library/resources/Images/grid.png`,
  ]);
  expect(requests.filter(url => url.includes('/mtlx-library/resources/Images/grid.png'))).toHaveLength(1);
});

test('rend les matériaux de normale TestSuite en raster avec leur texture partagée', async ({ baseURL }) => {
  test.setTimeout(360_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    const entry = './scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda#testsuite=pbrlib%2Fsurfaceshader%2Fnormalmapped_surfaceshader.mtlx&material=NormalMappedMaterial';
    await page.goto(`${baseURL}/?backend=raster&res=128&entry=${encodeURIComponent(entry)}`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect.poll(() => page.evaluate(() => {
      return (globalThis as typeof globalThis & { __mxProgress: () => { entry?: string } }).__mxProgress().entry;
    }), { timeout: 90_000 }).toBe(entry);
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await expect(page.locator('#shader-messages')).toBeEmpty();
    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    const select = page.locator('#mobile-scene-select');
    for (const [file, material] of [
      ['normalmapped_surfaceshader.mtlx', 'NormalMappedMaterial2'],
      ['mapped_surfaceshader.mtlx', 'NormalMapMaterial'],
    ]) {
      const label = `MaterialX TestSuite - pbrlib/surfaceshader/${file} - ${material}`;
      const selectedEntry = await select.locator('option', { hasText: label }).getAttribute('value');
      expect(selectedEntry).toBeTruthy();
      await select.selectOption({ label });
      await expect.poll(() => page.evaluate(() => {
        return (globalThis as typeof globalThis & { __mxProgress: () => { entry?: string } }).__mxProgress().entry;
      }), { timeout: 90_000 }).toBe(selectedEntry);
      await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
      await expect(page.locator('#shader-messages')).toBeEmpty();
      await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    }
    expect(errors.filter(message => /Texture decode failed|Material compile failed|Path tracer/.test(message))).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('compile NormalMapMaterial pour le path tracing avec sa carte de normales', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  try {
    await page.route('**/normalmap-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${baseURL}/normalmap-blank`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    const result = await page.evaluate(async () => {
      const sceneModule = '/src/render/usd-scene-assets.ts';
      const variantModule = '/src/render/pathtracing/material-variant.ts';
      const computeModule = '/src/render/pathtracing/compute.ts';
      const { loadUsdScene } = await import(sceneModule) as typeof import('../../src/render/usd-scene-assets.ts');
      const { buildMaterialDispatch } = await import(variantModule) as typeof import('../../src/render/pathtracing/material-variant.ts');
      const { pathTraceComputeWgsl } = await import(computeModule) as typeof import('../../src/render/pathtracing/compute.ts');
      const sceneUrl = new URL('./scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda', document.baseURI).href;
      const materialUrl = new URL('./scenes/mtlx-library/TestSuite/pbrlib/surfaceshader/mapped_surfaceshader.mtlx', document.baseURI).href;
      const diagnostics: string[] = [];
      const scene = await loadUsdScene(sceneUrl, diagnostic => {
        if (diagnostic.level === 'error') diagnostics.push(diagnostic.message);
      }, undefined, new Map([['/World/Geometry/Preview_Mesh', {
        assetPath: materialUrl, materialName: 'NormalMapMaterial',
      }]]), { strictTextures: true });
      try {
        const material = [...scene.resources.materials.values()].find(item => item.materialName === 'NormalMapMaterial');
        if (!material?.surfaceGraph || !material.resolvedSurface) throw new Error('Graphe du matériau introuvable.');
        const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph: material.surfaceGraph, surface: material.resolvedSurface }]);
        const texture = dispatch.textureRegistry.images.find(file => file?.endsWith('/mesh_wire_norm.png'));
        if (!texture) throw new Error('Carte de normales absente du path tracer.');
        const image = await scene.mtlx.imageProvider.decode(texture);
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('WebGPU indisponible.');
        const device = await adapter.requestDevice();
        try {
          const shader = device.createShaderModule({ code: pathTraceComputeWgsl({ dispatch }) });
          const shaderErrors = (await shader.getCompilationInfo()).messages.filter(message => message.type === 'error')
            .map(message => message.message);
          return { diagnostics, shaderErrors, width: image?.width };
        } finally {
          device.destroy();
        }
      } finally {
        scene.mtlx.documents?.delete();
      }
    });
    expect(result.width).toBeGreaterThan(0);
    expect(result.diagnostics).toEqual([]);
    expect(result.shaderErrors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('charge TiledBrass avec ses textures partagées', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => {
    if (/\/mtlx-library\/resources\/Images\/brass_(color|roughness)\.jpg/.test(request.url())) requests.push(request.url());
  });
  try {
    const entry = './scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda#testsuite=pbrlib%2Fsurfaceshader%2Fusd_uv_texture.mtlx&material=TiledBrass';
    await page.goto(`${baseURL}/?backend=raster&res=128&entry=${encodeURIComponent(entry)}`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect.poll(() => page.evaluate(() => {
      return (globalThis as typeof globalThis & { __mxProgress: () => { entry?: string } }).__mxProgress().entry;
    }), { timeout: 90_000 }).toBe(entry);
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await expect(page.locator('#shader-messages')).toBeEmpty();
    expect(errors.filter(message => /Texture decode failed|Material compile failed/.test(message))).toEqual([]);
    expect(requests.some(url => url.endsWith('/brass_color.jpg'))).toBe(true);
    expect(requests.some(url => url.endsWith('/brass_roughness.jpg'))).toBe(true);
  } finally {
    await browser.close();
  }
});

for (const [label, file, material] of [
  ['Color Interop', 'color_management%2Fall_colorspace_names.mtlx', 'color_interop_naming'],
  ['OCIO', 'color_management%2Focio_color_management.mtlx', 'Standard_Surface1'],
  ['définitions imbriquées', 'definition%2Fdefinition_using_definitions.mtlx', 'material_layered'],
  ['tokens de texture', 'texture%2Ftoken_graph_material.mtlx', 'Parent_Token_Material'],
  ['tuiles UDIM', 'texture%2Fudim.mtlx', 'cube_material'],
]) test(`charge le matériau ${label} de la TestSuite`, async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    const entry = `./scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda#testsuite=stdlib%2F${file}&material=${material}`;
    await page.goto(`${baseURL}/?backend=raster&res=128&entry=${encodeURIComponent(entry)}`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect.poll(() => page.evaluate(() => {
      return (globalThis as typeof globalThis & { __mxProgress: () => { entry?: string } }).__mxProgress().entry;
    }), { timeout: 90_000 }).toBe(entry);
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await expect(page.locator('#shader-messages')).toBeEmpty();
    expect(errors.filter(message => /Material compile failed|Unsupported MaterialX value colorspace|Texture decode failed|UDIM texture load failed/.test(message))).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('charge ColorSpaceShaderMaterial avec gamma22', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    const entry = './scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda#testsuite=pbrlib%2Fsurfaceshader%2Fmapped_surfaceshader.mtlx&material=ColorSpaceShaderMaterial';
    await page.goto(`${baseURL}/?backend=raster&res=128&entry=${encodeURIComponent(entry)}`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect.poll(() => page.evaluate(() => {
      return (globalThis as typeof globalThis & { __mxProgress: () => { entry?: string } }).__mxProgress().entry;
    }), { timeout: 90_000 }).toBe(entry);
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
    await expect(page.locator('#shader-messages')).toBeEmpty();
    expect(errors.filter(message => /Material compile failed|Unsupported MaterialX value colorspace/.test(message))).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('rouvre le graphe simple_hair après restauration du panneau', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.route('**/workbench-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${baseURL}/workbench-blank`);
    await page.evaluate(async () => {
      const path = '/src/ui/workbench.ts';
      const { Workbench } = await import(path) as typeof import('../../src/ui/workbench.ts');
      const host = document.createElement('div');
      document.body.append(host);
      const workbench = new Workbench(host, [
        { id: 'view', title: 'View', create: () => document.createElement('div'), placement: { direction: 'within' } },
        { id: 'graph', title: 'Material graph', create: () => document.createElement('div'), placement: { direction: 'right' } },
      ]);
      workbench.show('view');
      workbench.show('graph');
      localStorage.setItem('materialx-webgpu-engine.workbench.v1', JSON.stringify(workbench.api.toJSON()));
    });
    const entry = './scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda#testsuite=pbrlib%2Fsurfaceshader%2Fchiang_hair_surfaceshader.mtlx&material=simple_hair_default';
    await page.goto(`${baseURL}/?backend=raster&res=128&entry=${encodeURIComponent(entry)}`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    await page.locator('#mobile-object-select').selectOption('/World/Geometry/Preview_Mesh');
    await openRenderView(page);
    await page.locator('#view-material-graph').tap();
    await expect(page.locator('#material-graph .mx-node-graph')).toBeVisible({ timeout: 15_000 });
  } finally {
    await browser.close();
  }
});

test('charge les sorties multioutput du document sur la shader ball', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    const select = page.locator('#mobile-scene-select');
    for (const material of ['multioutput_test5', 'multioutput_test6']) {
      const label = `MaterialX TestSuite - pbrlib/multioutput/multioutput.mtlx - ${material}`;
      const entry = await select.locator('option', { hasText: label }).getAttribute('value');
      expect(entry).toBeTruthy();
      await select.selectOption({ label });
      await expect.poll(() => page.evaluate(() => {
        return (globalThis as typeof globalThis & { __mxProgress: () => { entry?: string } }).__mxProgress().entry;
      }), { timeout: 90_000 }).toBe(entry);
      await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
      await expect(page.locator('#shader-messages')).toBeEmpty();
      await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    }
  } finally {
    await browser.close();
  }
});

test('charge un matériau TestSuite sur la shader ball depuis le sélecteur de scènes', async ({ baseURL }) => {
  test.setTimeout(360_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });

  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    const select = page.locator('#mobile-scene-select');
    for (const label of [
      'MaterialX TestSuite - nprlib/gooch_shade.mtlx - default_gooch_material',
      'MaterialX TestSuite - nprlib/gooch_shade.mtlx - redblue_gooch_material',
      'MaterialX TestSuite - nprlib/toon_shade.mtlx - surfacematerial',
      'MaterialX TestSuite - pbrlib/surfaceshader/mapped_surfaceshader.mtlx - MappedShaderMaterial',
      'MaterialX TestSuite - pbrlib/surfaceshader/surfacematerial_with_graph.mtlx - M_Orange',
      'MaterialX TestSuite - stdlib/materials/material_node_discovery.mtlx - top_level_material_in_graph_no_assign/surfacematerial1',
      'MaterialX TestSuite - libraries/metal/brass_wire_mesh.mtlx - Brass_Wire_Mesh',
    ]) {
      await expect(select.locator('option', { hasText: label })).toHaveCount(1);
      const entry = await select.locator('option', { hasText: label }).getAttribute('value');
      await select.selectOption({ label });
      await expect.poll(() => page.evaluate(() => {
        const progress = (globalThis as typeof globalThis & { __mxProgress: () => { entry?: string } }).__mxProgress();
        return progress.entry;
      }), { timeout: 90_000 }).toBe(entry);
      await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 90_000 });
      await expect(page.locator('#shader-messages')).toBeEmpty();
      await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
      await expect(select).toHaveValue(entry!);
      await expect(page.locator('#mobile-object-select option[value="/World/Geometry/Preview_Mesh"]')).toHaveCount(1);
      await expect(page.locator('#mobile-object-select option[value="/World/Geometry/Calibration_Mesh"]')).toHaveCount(1);
    }
    expect(errors.filter(message => /Material compile failed|MaterialX material not found|Unsupported surface family|Failed to read MaterialX/.test(message))).toEqual([]);
    await page.locator('#mobile-object-select').selectOption('/World/Geometry/Preview_Mesh');
    await openRenderView(page);
    await page.locator('#view-material-graph').tap();
    const graph = page.locator('#material-graph .mx-node-graph');
    await expect(graph).toBeVisible();
    await graph.getByRole('button', { name: 'Afficher le formulaire' }).tap();
    await expect(graph.getByRole('group', { name: 'Basic Parameters' }).getByLabel('Color 1')).toBeVisible();
    await expect(graph.getByRole('group', { name: 'Hilight Parameters' }).getByText('Color (color3)', { exact: true })).toBeVisible();
    await expect(graph.getByRole('group', { name: 'Cutout' })).toBeVisible();
    const brass = await page.evaluate(async () => {
      const modulePath = '/src/render/usd-scene-assets.ts';
      const { loadUsdScene } = await import(modulePath) as typeof import('../../src/render/usd-scene-assets.ts');
      const sceneUrl = new URL('./scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda', document.baseURI).href;
      const materialUrl = new URL('./scenes/mtlx-library/TestSuite/libraries/metal/brass_wire_mesh.mtlx', document.baseURI).href;
      const diagnostics: string[] = [];
      const scene = await loadUsdScene(sceneUrl, diagnostic => {
        if (diagnostic.level === 'error') diagnostics.push(diagnostic.message);
      }, undefined, new Map([['/World/Geometry/Preview_Mesh', {
        assetPath: materialUrl, materialName: 'Brass_Wire_Mesh',
      }]]), { editableParameters: true, strictTextures: true });
      try {
        const material = [...scene.resources.materials.values()].find(item => item.materialName === 'Brass_Wire_Mesh');
        if (!material?.resolvedSurface || !material.surfaceModule || !material.surfaceGraph) throw new Error('Matériau compilé introuvable.');
        const variantPath = '/src/render/pathtracing/material-variant.ts';
        const computePath = '/src/render/pathtracing/compute.ts';
        const { buildMaterialDispatch } = await import(variantPath) as typeof import('../../src/render/pathtracing/material-variant.ts');
        const { pathTraceComputeWgsl } = await import(computePath) as typeof import('../../src/render/pathtracing/compute.ts');
        const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph: material.surfaceGraph, surface: material.resolvedSurface }]);
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) throw new Error('WebGPU indisponible.');
        const device = await adapter.requestDevice();
        let shaderErrors: string[];
        try {
          const shader = device.createShaderModule({ code: pathTraceComputeWgsl({ dispatch }) });
          shaderErrors = (await shader.getCompilationInfo()).messages.filter(message => message.type === 'error').map(message => message.message);
        } finally {
          device.destroy();
        }
        return {
          diagnostics,
          family: material.resolvedSurface.family,
          color: material.resolvedSurface.inputs.get('base_color')?.source,
          roughness: material.resolvedSurface.inputs.get('specular_roughness')?.source,
          normal: material.resolvedSurface.inputs.get('normal')?.source.kind,
          opacity: material.resolvedSurface.inputs.get('opacity')?.source.kind,
          textures: material.surfaceModule.textures.map(texture => texture.fileRef?.split('/').at(-1)).sort(),
          pathTracingTextures: dispatch.textures.length,
          labels: material.surfaceGraph.nodes.get(material.surfaceGraph.terminals[0]!.nodeId!)?.inputs
            .filter(input => ['base_color', 'specular_roughness', 'normal', 'opacity'].includes(input.name))
            .map(input => [input.name, input.uiName]),
          folders: material.surfaceGraph.nodes.get(material.surfaceGraph.terminals[0]!.nodeId!)?.inputs
            .filter(input => ['base_color', 'specular_roughness', 'normal', 'opacity'].includes(input.name))
            .map(input => [input.name, input.uiFolder]),
          shaderErrors,
        };
      } finally {
        scene.mtlx.documents?.delete();
      }
    });
    expect(brass.diagnostics).toEqual([]);
    expect(brass.family).toBe('standard_surface');
    expect(brass.color).toEqual({ kind: 'value', value: [0.9, 0.6, 0.2] });
    expect(brass.roughness).toEqual({ kind: 'value', value: [0.122474] });
    expect([brass.normal, brass.opacity]).toEqual(['connection', 'connection']);
    expect(brass.textures).toEqual(['mesh_wire_cutout.png', 'mesh_wire_norm.png', 'mesh_wire_spec.png']);
    expect(brass.pathTracingTextures).toBe(3);
    expect(brass.labels).toEqual(expect.arrayContaining([
      ['base_color', 'Color'], ['specular_roughness', 'Roughness'],
      ['normal', 'Relief Pattern (Bump)'], ['opacity', 'Image'],
    ]));
    expect(brass.folders).toEqual(expect.arrayContaining([
      ['base_color', 'Basic Parameters'], ['specular_roughness', 'Basic Parameters'],
      ['normal', 'Hilight Parameters'], ['opacity', 'Cutout'],
    ]));
    expect(brass.shaderErrors).toEqual([]);
    const gooch = await page.evaluate(async () => {
      const scenePath = '/src/render/usd-scene-assets.ts';
      const variantPath = '/src/render/pathtracing/material-variant.ts';
      const computePath = '/src/render/pathtracing/compute.ts';
      const { loadUsdScene } = await import(scenePath) as typeof import('../../src/render/usd-scene-assets.ts');
      const { buildMaterialDispatch } = await import(variantPath) as typeof import('../../src/render/pathtracing/material-variant.ts');
      const { pathTraceComputeWgsl } = await import(computePath) as typeof import('../../src/render/pathtracing/compute.ts');
      const sceneUrl = new URL('./scenes/standard-shader-ball/openpbr-rva-standard-shader-ball.usda', document.baseURI).href;
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('WebGPU indisponible.');
      const device = await adapter.requestDevice();
      try {
        const results = [];
        for (const [file, materialName] of [
          ['gooch_shade.mtlx', 'default_gooch_material'],
          ['gooch_shade.mtlx', 'redblue_gooch_material'],
          ['toon_shade.mtlx', 'surfacematerial'],
        ] as const) {
          const currentMaterialUrl = new URL(`./scenes/mtlx-library/TestSuite/nprlib/${file}`, document.baseURI).href;
          const diagnostics: string[] = [];
          const scene = await loadUsdScene(sceneUrl, diagnostic => {
            if (diagnostic.level === 'error') diagnostics.push(diagnostic.message);
          }, undefined, new Map([['/World/Geometry/Preview_Mesh', { assetPath: currentMaterialUrl, materialName }]]));
          try {
            const material = [...scene.resources.materials.values()].find(item => item.materialName === materialName);
            if (!material?.resolvedSurface || !material.surfaceGraph) throw new Error(`Matériau ${materialName} introuvable.`);
            const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph: material.surfaceGraph, surface: material.resolvedSurface }]);
            const shader = device.createShaderModule({ code: pathTraceComputeWgsl({ dispatch }) });
            const shaderErrors = (await shader.getCompilationInfo()).messages.filter(message => message.type === 'error').map(message => message.message);
            results.push({ materialName, family: material.resolvedSurface.family, diagnostics, shaderErrors });
          } finally {
            scene.mtlx.documents?.delete();
          }
        }
        return results;
      } finally {
        device.destroy();
      }
    });
    expect(gooch).toEqual([
      { materialName: 'default_gooch_material', family: 'surface_unlit', diagnostics: [], shaderErrors: [] },
      { materialName: 'redblue_gooch_material', family: 'surface_unlit', diagnostics: [], shaderErrors: [] },
      { materialName: 'surfacematerial', family: 'surface_unlit', diagnostics: [], shaderErrors: [] },
    ]);
    const includes = await page.evaluate(async () => {
      const modulePath = '/src/render/usd-scene-assets.ts';
      const { resolveMaterialIncludes } = await import(modulePath);
      const originalFetch = globalThis.fetch;
      const files: Record<string, string> = {
        'https://example.test/materials/lib/part.mtlx':
          '<materialx xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="nested.mtlx"/></materialx>',
        'https://example.test/materials/lib/nested.mtlx':
          '<materialx><image name="nested"><input type="filename" value="texture.png"/></image></materialx>',
        'https://example.test/materials/lib/cycle.mtlx':
          '<materialx xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="cycle.mtlx"/></materialx>',
      };
      globalThis.fetch = async input => {
        const text = files[String(input)];
        return new Response(text ?? '', { status: text ? 200 : 404 });
      };
      try {
        const start = '<materialx xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="lib/part.mtlx"/></materialx>';
        const result = await resolveMaterialIncludes(start, 'https://example.test/materials/main.mtlx');
        let cycle = '';
        try {
          await resolveMaterialIncludes(start.replace('part.mtlx', 'cycle.mtlx'), 'https://example.test/materials/main.mtlx');
        } catch (error) {
          cycle = String(error);
        }
        let missing = '';
        try {
          await resolveMaterialIncludes(start.replace('part.mtlx', 'missing.mtlx'), 'https://example.test/materials/main.mtlx');
        } catch (error) {
          missing = String(error);
        }
        return { result, cycle, missing };
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
    expect(includes.result).toContain('https://example.test/materials/lib/texture.png');
    expect(includes.result).not.toContain('<xi:include');
    expect(includes.cycle).toContain('Cyclic MaterialX XInclude');
    expect(includes.missing).toContain('HTTP 404');
  } finally {
    await browser.close();
  }
});
