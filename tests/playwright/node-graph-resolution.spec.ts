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
        body: '<html><body style="margin:0"><div id="host" style="display:flex;width:100vw;height:100vh"></div></body></html>',
      }));
      await page.goto('/__node_graph_resolution_test__');
      await page.evaluate(async () => {
        const { NodeGraphView } = await (new Function('return import("/src/ui/node-graph-view.ts")')() as Promise<typeof import('../../src/ui/node-graph-view.ts')>);
        const view = new NodeGraphView(document.getElementById('host')!, { initialView: 'graph' });
        view.set([
          { id: 'left', title: 'Left', inputs: [], outputs: [{ name: 'out', type: 'float' }], editable: true },
          { id: 'right', title: 'Right', inputs: [{ name: 'value', type: 'float' }], outputs: [], editable: true },
        ], [{ from: 'left', output: 'out', to: 'right', input: 'value' }],
        new Map([['left', [110, 300]], ['right', [295, 300]]]));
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
  });
}
