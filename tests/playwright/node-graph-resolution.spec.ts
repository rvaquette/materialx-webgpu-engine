import { expect, test, type Page } from '@playwright/test';
import type { NodeGraphView } from '../../src/ui/node-graph-view.ts';

async function expectFullGraph(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const element = document.querySelector('.mx-node-graph') as HTMLElement & { mxGraph: NodeGraphView };
    const canvas = element.querySelector('canvas')!;
    const context = canvas.getContext('2d')!;
    const from = element.mxGraph.point('left', 'output', 'out')!;
    const to = element.mxGraph.point('right', 'input', 'value')!;
    const bounds = canvas.getBoundingClientRect();
    const x = Math.round(((from.x + to.x) / 2 - bounds.left) * devicePixelRatio);
    const y = Math.round(((from.y + to.y) / 2 - bounds.top) * devicePixelRatio);
    const link = context.getImageData(x - 2, y - 2, 5, 5).data;
    return {
      background: context.getImageData(canvas.width - 2, canvas.height - 2, 1, 1).data[3],
      link: [...link].some((value, index) => index % 4 !== 3 && value > 70),
    };
  })).toEqual({ background: 255, link: true });
}

for (const deviceScaleFactor of [1, 2, 2.625, 3]) {
  test.describe(`graph pixel ratio ${deviceScaleFactor}`, () => {
    test.use({ deviceScaleFactor, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test('background and links cover the mobile viewport through resize, zoom and fullscreen', async ({ page }) => {
      await page.route('**/__node_graph_resolution_test__', route => route.fulfill({
        contentType: 'text/html',
        body: '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"><div id="host" style="display:flex;width:100vw;height:100vh"></div></body></html>',
      }));
      await page.goto('/__node_graph_resolution_test__');
      await page.evaluate(async () => {
        const { NodeGraphView } = await (new Function('return import("/src/ui/node-graph-view.ts")')() as Promise<typeof import('../../src/ui/node-graph-view.ts')>);
        const view = new NodeGraphView(document.getElementById('host')!, { initialView: 'graph' });
        view.set([
          { id: 'left', title: 'Left', inputs: [], outputs: [{ name: 'out', type: 'float' }], editable: true },
          { id: 'right', title: 'Right', inputs: [{ name: 'value', type: 'float' }], outputs: [], editable: true },
        ], [{ from: 'left', output: 'out', to: 'right', input: 'value' }],
        new Map([['left', [60, 300]], ['right', [295, 300]]]));
        view.viewport = { scale: 1, offset: [0, 0] };
      });
      await expectFullGraph(page);
      const title = await page.evaluate(() => {
        const element = document.querySelector('.mx-node-graph') as HTMLElement & { mxGraph: NodeGraphView };
        return element.mxGraph.point('right', 'title')!;
      });
      await page.touchscreen.tap(title.x, title.y);
      await expect(page.getByRole('button', { name: 'Centrer le nœud sélectionné' })).toBeEnabled();
      await page.setViewportSize({ width: 844, height: 390 });
      await page.evaluate(() => {
        const element = document.querySelector('.mx-node-graph') as HTMLElement & { mxGraph: NodeGraphView };
        element.mxGraph.viewport = { scale: 0.75, offset: [450, -100] };
      });
      await expectFullGraph(page);
      await page.getByRole('button', { name: 'Agrandir le graphe en plein écran' }).tap();
      await page.evaluate(() => {
        const element = document.querySelector('.mx-node-graph') as HTMLElement & { mxGraph: NodeGraphView };
        element.mxGraph.viewport = { scale: 1, offset: [250, -100] };
      });
      await expectFullGraph(page);
      await page.getByRole('button', { name: 'Quitter le plein écran du graphe' }).tap();
      await expectFullGraph(page);
    });

    test('selection and dragging survive preview updates and hidden graphs stop rendering', async ({ page }) => {
      await page.route('**/__node_graph_interaction_test__', route => route.fulfill({
        contentType: 'text/html',
        body: '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"><div id="host" style="margin:220px 0 0 100px;width:280px;height:500px"></div></body></html>',
      }));
      await page.goto('/__node_graph_interaction_test__');
      await page.evaluate(async () => {
        const { NodeGraphView } = await (new Function('return import("/src/ui/node-graph-view.ts")')() as Promise<typeof import('../../src/ui/node-graph-view.ts')>);
        const host = document.getElementById('host')!;
        let changes = 0;
        const view = new NodeGraphView(host, {
          initialView: 'graph',
          onSelect: id => {
            host.dataset.selected = id ?? '';
            host.dataset.changes = String(++changes);
            view.select(id);
          },
        });
        view.set([
          { id: 'left', title: '/World/Environment', inputs: [], outputs: [], editable: false, previewArea: true },
          { id: 'right', title: 'Right', inputs: [], outputs: [], editable: true },
        ], [], new Map([['left', [20, 350]], ['right', [160, 100]]]));
        view.viewport = { scale: 1, offset: [0, 0] };
      });
      const root = page.locator('.mx-node-graph');
      const point = () => root.evaluate(element =>
        (element as HTMLElement & { mxGraph: NodeGraphView }).mxGraph.point('left', 'title')!);
      const start = await point();
      await page.mouse.click(start.x, start.y);
      await expect(page.locator('#host')).toHaveAttribute('data-selected', 'left');
      await expect(page.locator('#host')).toHaveAttribute('data-changes', '1');
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 30, start.y + 20, { steps: 3 });
      await root.evaluate(element => {
        (element as HTMLElement & { mxGraph: NodeGraphView }).mxGraph.updatePreview('left', {
          width: 1, height: 1, rgba: new Uint8Array([255, 0, 0, 255]),
        });
      });
      await page.mouse.move(start.x + 120, start.y + 90, { steps: 6 });
      await page.mouse.up();
      const end = await point();
      expect(end.x - start.x).toBeCloseTo(120, 0);
      expect(end.y - start.y).toBeCloseTo(90, 0);
      await expect(page.locator('#host')).toHaveAttribute('data-changes', '1');
      const bounds = await root.boundingBox();
      if (!bounds) throw new Error('Graph is missing.');
      await page.mouse.click(bounds.x + 8, bounds.y + 12);
      await expect(page.locator('#host')).toHaveAttribute('data-selected', '');
      await expect(page.getByRole('button', { name: 'Centrer le nœud sélectionné' })).toBeDisabled();
      await root.getByRole('button', { name: 'Afficher le formulaire' }).click();
      await root.getByLabel('Choisir un nœud du graphe').selectOption('right');
      await expect(page.locator('#host')).toHaveAttribute('data-selected', 'right');
      await expect(page.locator('#host')).toHaveAttribute('data-changes', '3');
      await root.getByRole('button', { name: 'Afficher le graphe', exact: true }).click();
      const viewport = () => root.evaluate(element =>
        (element as HTMLElement & { mxGraph: NodeGraphView }).mxGraph.viewport);
      const beforeWheel = await viewport();
      await page.mouse.move(bounds.x + 20, bounds.y + bounds.height - 80);
      await page.mouse.wheel(0, -120);
      await expect.poll(viewport).not.toEqual(beforeWheel);
      const canvas = root.locator('canvas').first();
      const view = await canvas.evaluateHandle(element =>
        (element as HTMLCanvasElement & { data: import('@comfyorg/litegraph').LGraphCanvas }).data);
      await page.locator('#host').evaluate(element => { element.style.display = 'none'; });
      await expect.poll(() => view.evaluate(canvas => canvas.is_rendering)).toBe(false);
      await page.locator('#host').evaluate(element => { element.style.display = 'block'; });
      await expect.poll(() => view.evaluate(canvas => canvas.is_rendering)).toBe(true);
      await root.evaluate(element => (element as HTMLElement & { mxGraph: NodeGraphView }).mxGraph.dispose());
      expect(await view.evaluate(canvas => canvas.is_rendering)).toBe(false);
      expect(await view.evaluate(canvas => canvas.graph)).toBeNull();
      await expect(root).toHaveCount(0);
    });
  });
}
