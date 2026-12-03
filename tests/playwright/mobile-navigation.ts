import type { Page } from '@playwright/test';

export async function tapMobileNavigation(page: Page, selector: string): Promise<void> {
  const nav = page.locator('#mobile-nav');
  if (!await nav.isVisible()) await page.locator('#mobile-nav-toggle').tap();
  await nav.locator(selector).tap();
}
