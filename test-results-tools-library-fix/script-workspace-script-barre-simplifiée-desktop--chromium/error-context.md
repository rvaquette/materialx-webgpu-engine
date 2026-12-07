# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: script-workspace.spec.ts >> script : barre simplifiée (desktop)
- Location: tests\playwright\script-workspace.spec.ts:5:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: locator('#script-editor-panel').getByTestId('script-debug')
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('#script-editor-panel').getByTestId('script-debug') with timeout 5000ms
  - waiting for locator('#script-editor-panel').getByTestId('script-debug')
    - waiting for "http://localhost:5173/?backend=raster&res=128" navigation to finish...
    - navigated to "http://localhost:5173/?backend=raster&res=128"

```

```yaml
- button "Navigation menu": Menu
- button "Back to previous panel" [disabled]: Back
- button "Tools"
- button "Render preview": View
```

# Test source

```ts
  1   | import { chromium, expect, test } from '@playwright/test';
  2   | import { tapMobileNavigation, tapRenderAction, tapScriptView } from './mobile-navigation.ts';
  3   | 
  4   | for (const mobile of [false, true]) {
  5   |   test(`script : barre simplifiée (${mobile ? 'mobile' : 'desktop'})`, async ({ baseURL }) => {
  6   |     test.setTimeout(120_000);
  7   |     const browser = await chromium.launch({
  8   |       channel: 'chrome',
  9   |       args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  10  |     });
  11  |     const page = await browser.newPage({
  12  |       viewport: mobile ? { width: 390, height: 844 } : { width: 1400, height: 900 },
  13  |       isMobile: mobile, hasTouch: true,
  14  |     });
  15  |     try {
  16  |       await page.goto(`${baseURL}/?backend=raster&res=128`);
  17  |       test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
  18  |       await expect(page.locator('#app')).toHaveClass(/ui-ready/);
  19  |       await tapMobileNavigation(page, '[data-panel="script"]');
  20  |       const editor = page.locator('#script-editor-panel');
  21  |       await expect(editor.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
  22  |       await expect(editor.getByRole('navigation', { name: 'Script views' }).getByRole('button'))
  23  |         .toHaveText(['Code', 'Parameters', 'Console']);
  24  |       for (const name of ['Graph', 'Selected material graph', 'Result']) {
  25  |         await expect(editor.getByRole('button', { name, exact: true })).toHaveCount(0);
  26  |       }
  27  |       for (const command of ['apply', 'debug', 'pause', 'step', 'stop']) {
> 28  |         await expect(editor.getByTestId(`script-${command}`)).toBeVisible();
      |                                                               ^ Error: expect(locator).toBeVisible() failed
  29  |       }
  30  |       await editor.getByRole('button', { name: 'Console', exact: true }).click();
  31  |       await expect(page.getByTestId('script-console')).toBeVisible();
  32  |       await tapScriptView(page, 'parameters');
  33  |       await expect(page.getByTestId('script-parameters')).toBeVisible();
  34  |       await page.locator('#quick-tools').click();
  35  |       await page.locator('#mobile-material-library').click();
  36  |       const materials = page.getByRole('dialog', { name: 'Material library', exact: true });
  37  |       await expect(materials).toBeVisible();
  38  |       await expect(materials.locator('#material-library-target')).toContainText('No object selected.');
  39  |       await expect(materials.locator('#material-library-restore')).toBeDisabled();
  40  |       await expect(materials.locator('button[data-material-path]').first()).toBeDisabled();
  41  |       await expect(materials.getByRole('button', { name: /^Render raster preview:/ }).first()).toBeEnabled();
  42  |       await materials.locator('header button').click();
  43  |       await expect(page.getByTestId('script-parameters')).toBeVisible();
  44  |       await page.locator('#quick-tools').click();
  45  |       await page.locator('#mobile-node-reference').click();
  46  |       const nodes = page.getByRole('dialog', { name: 'Nodes Library', exact: true });
  47  |       await expect(nodes).toBeVisible();
  48  |       expect(await nodes.evaluate(element => element.matches(':modal'))).toBe(true);
  49  |       await nodes.getByRole('button', { name: 'Ouvrir dans l’éditeur', exact: true }).click();
  50  |       await expect(nodes).toBeHidden();
  51  |       await expect(editor).toBeVisible();
  52  |       await expect(editor.getByTestId('script-status')).toContainText('Script valide');
  53  |     } finally {
  54  |       await browser.close();
  55  |     }
  56  |   });
  57  | }
  58  | 
  59  | test('mobile : panneaux de script partagés et rendu distant accessibles', async ({ baseURL }) => {
  60  |   test.setTimeout(180_000);
  61  |   const browser = await chromium.launch({
  62  |     channel: 'chrome',
  63  |     args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  64  |   });
  65  |   const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  66  |   try {
  67  |     await page.goto(`${baseURL}/?backend=raster&res=128`);
  68  |     test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
  69  |     await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
  70  |     await expect(page.locator('#busy-indicator')).toHaveAttribute('hidden', '', { timeout: 120_000 });
  71  |     await tapMobileNavigation(page, '[data-panel="script"]');
  72  |     const editor = page.locator('#script-editor-panel');
  73  |     await expect(editor.getByTestId('script-status')).toContainText('Script valide', { timeout: 60_000 });
  74  |     await expect(editor.getByTestId('script-close')).toHaveCount(0);
  75  |     await expect(editor.getByTestId('script-share')).toHaveCount(0);
  76  |     await expect(editor.getByRole('navigation', { name: 'Script views' }).getByRole('button')).toHaveText(['Code', 'Parameters', 'Console']);
  77  |     await expect(editor.getByRole('button', { name: 'Selected material graph', exact: true })).toHaveCount(0);
  78  |     await editor.getByRole('button', { name: '+ Tools' }).tap();
  79  |     await expect(editor.getByRole('button', { name: '- Tools' })).toHaveAttribute('aria-expanded', 'true');
  80  |     await editor.getByRole('button', { name: '- Tools' }).tap();
  81  |     await editor.evaluate(element => {
  82  |       (element as HTMLElement & { script: string }).script = 'surface = new StandardSurface();\nsurface.specular_roughness = 0.5;\nlog("workspace");';
  83  |     });
  84  |     await expect(editor.getByTestId('script-status')).toContainText('Script valide');
  85  |     await tapScriptView(page, 'graph');
  86  |     await expect(page.locator('#mobile-nav [data-panel="script"]')).toHaveAttribute('aria-pressed', 'true');
  87  |     const graphs = page.locator('#script-graph-panel');
  88  |     await expect(graphs).toBeVisible();
  89  |     await expect(page.getByRole('button', { name: 'Script graphs', exact: true })).toBeHidden();
  90  |     const graph = graphs.getByTestId('script-graph').locator('.mx-node-graph');
  91  |     await graph.getByLabel('Choisir un nœud du graphe').selectOption('surface');
  92  |     await graph.getByLabel('specular_roughness', { exact: true }).fill('0.2');
  93  |     await graph.getByLabel('specular_roughness', { exact: true }).press('Tab');
  94  |     await tapMobileNavigation(page, '[data-panel="script"]');
  95  |     await expect.poll(() => editor.evaluate(element => (element as HTMLElement & { script: string }).script))
  96  |       .toContain('surface.specular_roughness = 0.2;');
  97  |     await tapScriptView(page, 'console');
  98  |     const results = page.locator('#script-results-panel');
  99  |     await results.getByRole('button', { name: 'Apply / run (Ctrl+Enter)' }).tap();
  100 |     await expect(results.locator('[data-shared-status]')).toContainText('Matériau appliqué.', { timeout: 120_000 });
  101 |     await expect(results.getByTestId('script-console')).toContainText('workspace');
  102 |     await tapRenderAction(page, 'remote');
  103 |     await expect(page.locator('#mobile-nav [data-panel="render"]')).toHaveAttribute('aria-pressed', 'true');
  104 |     const remote = page.locator('#script-remote-panel');
  105 |     await expect(remote.getByTestId('script-remote-url')).toBeVisible();
  106 |     await remote.getByTestId('script-grid-mode').check();
  107 |     await expect(remote.getByTestId('script-grid-workers')).toBeVisible();
  108 |     await remote.getByTestId('script-grid-workers').fill('invalid JSON');
  109 |     await remote.getByTestId('script-remote-run').tap();
  110 |     await expect(results.locator('[data-shared-status]')).toHaveClass(/error/);
  111 |     await tapMobileNavigation(page, '[data-panel="script"]');
  112 |     await expect(editor.getByTestId('script-status')).toHaveClass(/error/);
  113 |   } finally {
  114 |     await browser.close();
  115 |   }
  116 | });
  117 | 
  118 | test('bureau : menu unique et script conservé entre les écrans', async ({ baseURL }) => {
  119 |   test.setTimeout(180_000);
  120 |   const browser = await chromium.launch({
  121 |     channel: 'chrome',
  122 |     args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  123 |   });
  124 |   const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, hasTouch: true });
  125 |   try {
  126 |     await page.goto(`${baseURL}/?backend=raster&res=128`);
  127 |     test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
  128 |     await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
```