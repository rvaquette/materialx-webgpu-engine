import { chromium, expect, test } from '@playwright/test';
import { tapMobileNavigation, tapRenderAction, tapScriptView } from './mobile-navigation.ts';

for (const mobile of [false, true]) {
  test(`script : barre simplifiée (${mobile ? 'mobile' : 'desktop'})`, async ({ baseURL }) => {
    test.setTimeout(120_000);
    const browser = await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    });
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1400, height: 900 },
      isMobile: mobile, hasTouch: true,
    });
    try {
      await page.goto(`${baseURL}/?backend=raster&res=128`);
      test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/);
      await tapMobileNavigation(page, '[data-panel="script"]');
      const editor = page.locator('#script-editor-panel');
      await expect(editor.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
      await expect(editor.getByRole('navigation', { name: 'Script views' })).toHaveCount(0);
      for (const name of ['Graph', 'Selected material graph', 'Result']) {
        await expect(editor.getByRole('button', { name, exact: true })).toHaveCount(0);
      }
      for (const command of ['apply', 'debug', 'pause', 'step', 'stop']) {
        await expect(editor.getByTestId(`script-${command}`)).toBeHidden();
      }
      await expect(editor.getByTestId('script-debug-info')).toBeHidden();
      await page.getByRole('button', { name: 'Script results', exact: true }).click();
      const results = page.locator('#script-results-panel');
      expect(await results.evaluate(element => element.matches(':modal'))).toBe(true);
      await expect(results.getByRole('tab')).toHaveText(['Console', 'Variables', 'Parameters', 'XML']);
      await expect(editor).toBeVisible();
      await expect(page.getByTestId('script-console')).toBeVisible();
      await results.getByTestId('script-tab-parameters').click();
      await expect(page.getByTestId('script-parameters')).toBeVisible();
      await results.getByRole('button', { name: 'Close Script results', exact: true }).click();
      await expect(results).toBeHidden();
      await page.locator('#quick-tools').click();
      await page.locator('#mobile-material-library').click();
      const materials = page.getByRole('dialog', { name: 'Material library', exact: true });
      await expect(materials).toBeVisible();
      await expect(materials.locator('#material-library-target')).toContainText('No object selected.');
      await expect(materials.locator('#material-library-restore')).toBeDisabled();
      await expect(materials.locator('button[data-material-path]').first()).toBeDisabled();
      await expect(materials.getByRole('button', { name: /^Render raster preview:/ }).first()).toBeEnabled();
      await materials.locator('header button').click();
      await expect(editor).toBeVisible();
      const currentScript = await editor.evaluate(element => (element as HTMLElement & { script: string }).script);
      await page.locator('#quick-tools').click();
      await page.locator('#mobile-script-functions').click();
      const functions = page.getByRole('dialog', { name: 'Script Functions', exact: true });
      await expect(functions).toBeVisible();
      const scope = functions.getByRole('group', { name: 'Type de script' });
      await expect(scope.getByRole('button', { name: 'Scène', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await scope.getByRole('button', { name: 'Matériau', exact: true }).click();
      const list = functions.getByRole('list', { name: 'Liste des fonctions' });
      await expect(list.getByRole('button', { name: /^expose\(\)/ })).toBeVisible();
      await expect(list.getByRole('button', { name: /^setCamera\(\)/ })).toHaveCount(0);
      await expect(scope.getByRole('button', { name: 'Matériau', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await scope.getByRole('button', { name: 'Scène', exact: true }).click();
      const names = await list.locator('button span').allTextContents();
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
      await functions.getByRole('searchbox', { name: 'Rechercher une fonction de script' }).fill('setCamera');
      await expect(list.getByRole('button')).toHaveCount(2);
      const camera = list.getByRole('button', { name: /^setCamera\(\)/ });
      await camera.click();
      await expect(camera).toHaveAttribute('aria-pressed', 'true');
      await expect(camera).toBeFocused();
      await expect(functions.locator('article')).toContainText('eye: [3, 2, 5]');
      await functions.getByRole('searchbox').fill('aucune-fonction');
      await expect(functions).toContainText('Aucune fonction correspondante.');
      await page.keyboard.press('Escape');
      await expect(functions).toBeHidden();
      await expect(editor).toBeVisible();
      expect(await editor.evaluate(element => (element as HTMLElement & { script: string }).script)).toBe(currentScript);
      await page.locator('#quick-tools').click();
      await page.locator('#mobile-node-reference').click();
      const nodes = page.getByRole('dialog', { name: 'Nodes Library', exact: true });
      await expect(nodes).toBeVisible();
      expect(await nodes.evaluate(element => element.matches(':modal'))).toBe(true);
      await nodes.getByRole('button', { name: 'Ouvrir dans l’éditeur', exact: true }).click();
      await expect(nodes).toBeHidden();
      await expect(editor).toBeVisible();
      await expect(editor.getByTestId('script-status')).toContainText('Script valide');
    } finally {
      await browser.close();
    }
  });
}

test('mobile : panneaux de script partagés et rendu distant accessibles', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toHaveAttribute('hidden', '', { timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="script"]');
    const editor = page.locator('#script-editor-panel');
    await expect(editor.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
    await expect(editor.getByTestId('script-close')).toHaveCount(0);
    await expect(editor.getByTestId('script-share')).toHaveCount(0);
    await expect(editor.getByRole('navigation', { name: 'Script views' })).toHaveCount(0);
    await expect(editor.getByRole('button', { name: 'Selected material graph', exact: true })).toHaveCount(0);
    await editor.getByRole('button', { name: '+ Tools' }).tap();
    await expect(editor.getByRole('button', { name: '- Tools' })).toHaveAttribute('aria-expanded', 'true');
    await editor.getByRole('button', { name: '- Tools' }).tap();
    await editor.evaluate(element => {
      (element as HTMLElement & { script: string }).script = 'surface = new StandardSurface();\nsurface.specular_roughness = 0.5;\nlog("workspace");';
    });
    await expect(editor.getByTestId('script-status')).toContainText('Script valide');
    await tapScriptView(page, 'graph');
    const graphs = page.locator('#script-graph-panel');
    await expect(graphs).toBeVisible();
    await expect(page.getByRole('button', { name: 'Script graphs', exact: true })).toBeHidden();
    const graph = graphs.getByTestId('script-graph').locator('.mx-node-graph');
    await graph.getByLabel('Choisir un nœud du graphe').selectOption('surface');
    await graph.getByLabel('specular_roughness', { exact: true }).fill('0.2');
    await graph.getByLabel('specular_roughness', { exact: true }).press('Tab');
    await tapMobileNavigation(page, '[data-panel="script"]');
    await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('surface.specular_roughness = 0.2;');
    await tapScriptView(page, 'console');
    const results = page.locator('#script-results-panel');
    await results.getByRole('button', { name: 'Apply / run (Ctrl+Enter)' }).tap();
    await expect(results.locator('[data-shared-status]')).toContainText('Matériau appliqué.', { timeout: 120_000 });
    await expect(results.getByTestId('script-console')).toContainText('workspace');
    await results.getByRole('button', { name: 'Close Script results', exact: true }).click();
    await tapRenderAction(page, 'remote');
    const remote = page.locator('#script-remote-panel');
    await remote.getByTestId('script-remote-settings').tap();
    const settings = page.locator('#view-render-settings');
    await expect(settings.getByTestId('script-remote-url')).toBeVisible();
    await settings.getByTestId('script-grid-mode').check();
    await expect(settings.getByTestId('script-grid-workers')).toBeVisible();
    await settings.getByTestId('script-grid-workers').fill('invalid JSON');
    await page.keyboard.press('Escape');
    await remote.getByTestId('script-remote-run').tap();
    await expect(results.locator('[data-shared-status]')).toHaveClass(/error/);
    await tapMobileNavigation(page, '[data-panel="script"]');
    await expect(editor.getByTestId('script-status')).toHaveClass(/error/);
  } finally {
    await browser.close();
  }
});

test('bureau : menu unique et script conservé entre les écrans', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    const choose = async (selector: string): Promise<void> => {
      await tapMobileNavigation(page, selector);
    };
    await expect(page.locator('#activity-bar')).toBeHidden();
    await expect(page.locator('#workbench .dv-tabs-and-actions-container').first()).toBeHidden();
    await expect(page.locator('#mobile-nav')).toHaveCount(0);
    await choose('[data-panel="script"]');
    const editor = page.locator('#script-editor-panel');
    await expect(editor.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
    await editor.evaluate(element => {
      (element as HTMLElement & { script: string }).script = 'surface = new StandardSurface();';
    });
    await page.locator('#quick-tools').click();
    await expect(page.locator('#mobile-tools-dialog')).toBeVisible();
    await page.mouse.click(1, 1);
    await expect(page.locator('#mobile-tools-dialog')).toBeHidden();
    await expect(page.locator('#quick-tools')).toBeFocused();
    await expect(editor.getByRole('navigation', { name: 'Script views' })).toHaveCount(0);
    await expect(editor.getByRole('button', { name: 'Selected material graph', exact: true })).toHaveCount(0);
    await tapScriptView(page, 'graph');
    await expect(page.locator('#script-graph-panel')).toBeVisible();
    await page.locator('#quick-tools').click();
    await expect(page.locator('#mobile-tools-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#mobile-tools-dialog')).toBeHidden();
    await expect(editor).toBeHidden();
    await choose('[data-panel="script"]');
    await editor.getByTestId('script-debug-info').click();
    await expect(page.locator('#script-results-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Close Script results', exact: true }).click();
    await choose('[data-panel="render"]');
    await page.locator('#render-remote').click();
    await expect(page.locator('#script-remote-panel')).toBeVisible();
    await page.locator('#quick-tools').click();
    await expect(page.locator('#mobile-tools-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await choose('[data-panel="render"]');
    await page.locator('#render-export').click();
    await expect(page.locator('#export-dialog')).toBeVisible();
    await page.locator('#export-close').click();
    await expect(page.locator('#render-export')).toBeFocused();
    await page.locator('#render-tasks').click();
    await expect(page.locator('#tasks-dialog')).toBeVisible();
    await page.locator('[data-tasks-close]').click();
    await choose('[data-panel="mobile-scene"]');
    await page.locator('#mobile-project').click();
    await expect(page.locator('#open-project')).toBeVisible();
    await expect(page.locator('#save-project')).toBeVisible();
    await page.locator('#close-project').click();
    await expect(page.locator('#mobile-project')).toBeFocused();
    await choose('[data-panel="script"]');
    await expect(editor).toBeVisible();
    await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script))
      .toContain('surface = new StandardSurface();');
    await page.locator('#quick-view').click();
    await expect(page.locator('#quick-preview-canvas')).toBeVisible();
    await page.locator('#quick-preview-open').click();
    await expect(page.locator('#view')).toBeVisible();
  } finally {
    await browser.close();
  }
});
