import type { Page } from '@playwright/test';

export async function tapMobileNavigation(page: Page, selector: string): Promise<void> {
  const nav = page.locator('#mobile-nav');
  if (!await nav.isVisible()) await page.locator('#mobile-nav-toggle').tap();
  await nav.locator(selector).tap();
}

export async function openRenderView(page: Page): Promise<void> {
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
  await openRenderView(page);
  await page.getByTestId(`script-${command}`).click();
  if (!await page.locator('#view-script-controls').isVisible()) return;
  if (previous.id === 'script-editor-panel') await tapMobileNavigation(page, '[data-panel="script"]');
  else if (previous.id === 'script-results-panel') {
    await tapScriptView(page, 'console');
    if (previous.tab) await page.locator(`#script-results-panel [data-tab="${previous.tab}"]`).click();
  } else if (previous.id === 'script-graph-panel' || previous.id === 'scene-graph-panel') {
    await tapScriptView(page, 'graph');
    if (previous.id === 'scene-graph-panel') await page.getByTestId('script-tab-scene-graph').click();
  }
}

export async function tapScriptView(page: Page, view: 'graph' | 'console' | 'parameters'): Promise<void> {
  await tapMobileNavigation(page, '[data-panel="script"]');
  await page.locator(`#script-editor-panel [data-mobile-view="${view}"]`).tap();
}

export async function tapRenderAction(page: Page, action: 'remote' | 'tasks' | 'export'): Promise<void> {
  await tapMobileNavigation(page, '[data-panel="render"]');
  await page.locator(`#render-${action}`).tap();
}

export async function tapSceneProject(page: Page): Promise<void> {
  await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
  await page.locator('#mobile-project').tap();
}
