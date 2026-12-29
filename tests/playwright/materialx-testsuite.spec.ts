import { chromium, expect, test } from '@playwright/test';
import { openRenderView, tapMobileNavigation } from './mobile-navigation.ts';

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
      const materialUrl = new URL('./scenes/mtlx-library/TestSuite/nprlib/gooch_shade.mtlx', document.baseURI).href;
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('WebGPU indisponible.');
      const device = await adapter.requestDevice();
      try {
        const results = [];
        for (const materialName of ['default_gooch_material', 'redblue_gooch_material']) {
          const diagnostics: string[] = [];
          const scene = await loadUsdScene(sceneUrl, diagnostic => {
            if (diagnostic.level === 'error') diagnostics.push(diagnostic.message);
          }, undefined, new Map([['/World/Geometry/Preview_Mesh', { assetPath: materialUrl, materialName }]]));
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
