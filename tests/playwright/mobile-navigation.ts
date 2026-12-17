import type { Page } from '@playwright/test';
import type { NodeGraphView } from '../../src/ui/node-graph-view.ts';

export async function tapMobileNavigation(page: Page, selector: string): Promise<void> {
  if (await page.locator('#view-render-settings').isVisible()) await page.keyboard.press('Escape');
  if (selector === '[data-panel="mobile-scene"]') {
    await page.locator('#scene-project-button').tap();
  } else if (selector === '[data-panel="script"]') {
    const panel = page.locator('#script-editor-panel');
    // F2 toggles: a second press shows the editor when the layout still counted it as shown.
    for (let attempt = 0; attempt < 2 && !await panel.isVisible(); attempt++) {
      await page.locator('#scene-project-button').focus();
      await page.keyboard.press('F2');
      await panel.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    }
    await panel.waitFor({ state: 'visible' });
  } else if (selector === '[data-panel="render"]') {
    if (!await page.locator('#render-settings-panel').isVisible()) {
      await page.locator('#scene-project-button').focus();
      await page.keyboard.press('F3');
    }
    await page.locator('#render-settings-panel').waitFor({ state: 'visible' });
  } else if (selector === '[data-panel="camera"]') {
    await openRenderView(page);
    await page.locator('#view-settings-button').tap();
    await page.locator('#view-render-settings').getByRole('tab', { name: 'Camera', exact: true }).tap();
    await page.locator('#camera-panel').scrollIntoViewIfNeeded();
  } else {
    throw new Error(`Unknown workspace destination: ${selector}`);
  }
}

export async function openRenderView(page: Page): Promise<void> {
  if (await page.locator('#view-render-settings').isVisible()) await page.keyboard.press('Escape');
  if (!await page.locator('#quick-preview').isVisible()) await page.locator('#quick-view').tap();
  await page.locator('#quick-preview-open').tap();
}

export async function clickScriptExecution(page: Page, command: 'apply' | 'debug' | 'pause' | 'step' | 'stop'): Promise<void> {
  const previous = await page.evaluate(() => {
    const panels = ['script-editor-panel', 'script-results-panel', 'script-graph-panel', 'scene-graph-panel'];
    const id = panels.find(id => document.getElementById(id)?.getBoundingClientRect().height);
    const tab = document.querySelector('#script-results-panel [role="tab"][aria-selected="true"]')?.getAttribute('data-tab');
    return { id, tab };
  });
  if (!await page.locator('#script-editor-panel').isVisible()) await tapMobileNavigation(page, '[data-panel="script"]');
  // The results dialog is modal: close it so the editor toolbar receives the click (reopened below).
  if (await page.locator('#script-results-panel[open]').count()) await page.getByRole('button', { name: 'Close Script results' }).click();
  await page.getByTestId(`script-${command}`).click();
  if (!await page.locator('#script-editor-panel').isVisible()) return;
  if (previous.id === 'script-results-panel') {
    await tapScriptView(page, 'console');
    if (previous.tab) await page.locator(`#script-results-panel [data-tab="${previous.tab}"]`).click();
  } else if (previous.id === 'script-graph-panel' || previous.id === 'scene-graph-panel') {
    await tapScriptView(page, 'graph');
    if (previous.id === 'scene-graph-panel') await page.getByTestId('script-tab-scene-graph').click();
  }
}

export async function tapScriptView(page: Page, view: 'graph' | 'console' | 'parameters'): Promise<void> {
  if (view === 'graph') {
    await openScriptSceneGraph(page);
    const chooser = page.getByTestId('scene-graph').getByLabel('Choisir un nœud du graphe');
    const materials = await chooser.locator('option').evaluateAll(options =>
      options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
    const openMaterial = page.getByTestId('script-tab-graph');
    for (const id of materials) {
      if (await chooser.isVisible()) await chooser.selectOption(id);
      else await page.getByTestId('scene-graph').locator('.mx-node-graph').evaluate((element, id) => {
        (element as HTMLElement & { mxGraph: NodeGraphView }).mxGraph.select(id);
      }, id);
      if (await openMaterial.isEnabled()) {
        await openMaterial.tap();
        const graph = page.getByTestId('script-graph').locator('.mx-node-graph');
        await graph.waitFor({ state: 'visible' });
        return;
      }
    }
    throw new Error('Aucun matériau du script ne dispose de graphe.');
  }
  await tapMobileNavigation(page, '[data-panel="script"]');
  await page.getByTestId('script-debug-info').tap();
  await page.getByTestId(`script-tab-${view}`).tap();
}

export async function openScriptSceneGraph(page: Page): Promise<void> {
  await openRenderView(page);
  await page.locator('#view-scene-graph').tap();
  await page.getByTestId('script-to-scene-graph').tap();
  const graph = page.getByTestId('scene-graph').locator('.mx-node-graph');
  await graph.waitFor({ state: 'visible' });
  const formToggle = graph.getByRole('button', { name: 'Afficher le formulaire', exact: true });
  if (!await graph.getByLabel('Choisir un nœud du graphe').isVisible() && await formToggle.isVisible()) {
    await formToggle.click();
  }
}

export async function tapRenderAction(page: Page, action: 'remote' | 'tasks' | 'export'): Promise<void> {
  await tapMobileNavigation(page, '[data-panel="render"]');
  await page.locator(`#render-${action}`).tap();
}

export async function tapSceneProject(page: Page): Promise<void> {
  await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
  await page.locator('#mobile-project').tap();
}
