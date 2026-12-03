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
