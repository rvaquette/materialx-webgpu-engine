import { expect, test } from '@playwright/test';

for (const mobile of [false, true]) {
  test(`référence des fonctions : liste et détails (${mobile ? 'mobile' : 'desktop'})`, async ({ page, baseURL }) => {
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1200, height: 800 });
    await page.route('**/__function_test__', route => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body></body></html>',
    }));
    await page.goto(`${baseURL}/__function_test__`);
    await page.addScriptTag({
      type: 'module',
      content: `import { createScriptFunctionsPanel } from '/src/materialx/script-functions-panel.ts';
        const panel = createScriptFunctionsPanel();
        panel.style.height = '700px';
        document.body.append(panel);`,
    });
    const panel = page.getByLabel('Référence des fonctions de script');
    const list = panel.getByRole('list', { name: 'Liste des fonctions' });
    await expect(list.locator('button')).not.toHaveCount(0);
    const names = await list.locator('button span').allTextContents();
    expect(names.length).toBeGreaterThan(10);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    const search = panel.getByRole('searchbox');
    await search.fill('setCamera');
    await expect(list.getByRole('button')).toHaveCount(2);
    const camera = list.getByRole('button', { name: /^setCamera\(\)/ });
    await camera.click();
    await expect(camera).toHaveAttribute('aria-pressed', 'true');
    await expect(camera).toBeFocused();
    await expect(panel.locator('article')).toContainText('eye: [3, 2, 5]');
    await search.fill('');
    await panel.getByRole('button', { name: 'Matériau', exact: true }).click();
    await expect(list.getByRole('button', { name: /^expose\(\)/ })).toBeVisible();
    await expect(list.getByRole('button', { name: /^setCamera\(\)/ })).toHaveCount(0);
    await search.fill('inexistant');
    await expect(list).toContainText('Aucune fonction correspondante.');
    await expect(panel.locator('article')).toBeEmpty();
  });
}
