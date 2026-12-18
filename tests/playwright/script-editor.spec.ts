import { chromium, expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clickScriptExecution, openRenderView, tapMobileNavigation } from './mobile-navigation.ts';

// The workspace navigation helpers tap, as on the unified (mobile-style) layout.
test.use({ hasTouch: true });

// Run `npm run test:playwright:demo` to watch these tests in a slowed-down browser.

const SOURCE_SCENE = '/?entry=./scenes/standard-shader-ball/standard-shader-ball.usda';

test('barres scène et matériau distinctes, avec diagnostic en popup', async ({ page }, testInfo) => {
  await page.route('**/__script_toolbar_test__', route => route.fulfill({
    contentType: 'text/html', body: '<html><body></body></html>',
  }));
  await page.goto('/__script_toolbar_test__');
  await page.evaluate(async () => {
    const path = '/src/materialx/script-editor-view.ts';
    const { MaterialXScriptEditor } = await import(/* @vite-ignore */ path) as typeof import('../../src/materialx/script-editor-view.ts');
    const editor = new MaterialXScriptEditor({ library: new Promise(() => {}) });
    editor.setScriptKind('scene');
    document.body.append(editor.element);
    Object.assign(window, { toolbarTestEditor: editor });
  });
  const panel = page.locator('#script-editor-panel');
  await expect(panel.locator('[data-mobile-view]')).toHaveCount(0);
  for (const action of ['apply', 'debug', 'pause', 'step', 'stop', 'debug-info']) {
    await expect(panel.locator(`[data-action="${action}"]`)).toBeVisible();
  }
  for (const action of ['to-xml', 'from-xml', 'from-material', 'export']) {
    await expect(panel.locator(`[data-action="${action}"]`)).toBeHidden();
  }
  await expect(panel.getByTestId('script-apply-material')).toBeHidden();
  await expect(panel.locator('.mx-toolbar > .mx-separator:visible')).toHaveCount(1);
  await expect(panel.getByTestId('script-templates').locator('option')).toHaveText([
    'Insert a template…', 'Matériau procédural', 'Rendu path tracing d’une scène',
    'Même matériau sur tous les objets', 'Comparer des matériaux de la bibliothèque',
    'Convergence et AOV', 'Séquence animée',
  ]);
  await panel.getByTestId('script-debug-info').click();
  const results = page.getByRole('dialog', { name: 'Script results', exact: true });
  expect(await results.evaluate(element => element.matches(':modal'))).toBe(true);
  await expect(results.getByRole('tab')).toHaveText(['Console', 'Variables', 'Parameters', 'XML']);
  await expect(results.locator('[data-action="to-xml"]')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(results).toBeHidden();
  await page.evaluate(() => {
    (window as typeof window & { toolbarTestEditor: import('../../src/materialx/script-editor-view.ts').MaterialXScriptEditor })
      .toolbarTestEditor.setScriptKind('material');
  });
  for (const action of ['apply', 'debug', 'pause', 'step', 'stop', 'debug-info']) {
    await expect(panel.locator(`[data-action="${action}"]`)).toBeHidden();
  }
  for (const action of ['to-xml', 'from-xml', 'from-material', 'export']) {
    await expect(panel.locator(`[data-action="${action}"]`)).toBeVisible();
  }
  await expect(panel.getByTestId('script-apply-material')).toBeVisible();
  const templates = panel.getByTestId('script-templates');
  await expect(templates.locator('option')).toHaveText(['Insert a template…', 'Matériau procédural']);
  await templates.selectOption({ label: 'Matériau procédural' });
  await expect(panel.locator('.cm-content')).toContainText('new StandardSurface()');
  await panel.getByTestId('script-edit-xml').click();
  await expect(results.getByTestId('script-xml')).toBeVisible();
  const rawXml = '<?xml version="1.0"?>\n<materialx version="1.39"><!-- editable XML --></materialx>';
  const xmlPath = testInfo.outputPath('raw.mtlx');
  await writeFile(xmlPath, rawXml);
  await results.getByTestId('script-import-xml-file').setInputFiles(xmlPath);
  await expect(results.getByTestId('script-xml')).toHaveValue(rawXml);
  const editedXml = rawXml.replace('editable XML', 'edited without script conversion');
  await results.getByTestId('script-xml').fill(editedXml);
  const downloaded = page.waitForEvent('download');
  await results.getByRole('button', { name: 'Export XML text', exact: true }).click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toBe('material.mtlx');
  expect(await readFile((await download.path())!, 'utf8')).toBe(editedXml);
  await expect(panel.locator('.cm-content')).not.toContainText('edited without script conversion');
});

test('applique le script matériau courant et signale une sélection absente', async ({ page }) => {
  await page.route('**/__material_apply_test__', route => route.fulfill({
    contentType: 'text/html', body: '<html><body></body></html>',
  }));
  await page.goto('/__material_apply_test__');
  await page.evaluate(async () => {
    const editorPath = '/src/materialx/script-editor-view.ts';
    const apiPath = '/src/materialx/script-api.ts';
    const { MaterialXScriptEditor } = await import(/* @vite-ignore */ editorPath) as typeof import('../../src/materialx/script-editor-view.ts');
    const { ScriptLibrary } = await import(/* @vite-ignore */ apiPath) as typeof import('../../src/materialx/script-api.ts');
    const library = ScriptLibrary.fromXml([`<materialx version="1.39">
      <nodedef name="ND_standard_surface" node="standard_surface">
        <input name="base_color" type="color3" value="0.8, 0.8, 0.8" />
        <output name="out" type="surfaceshader" />
      </nodedef>
      <nodedef name="ND_surfacematerial" node="surfacematerial">
        <input name="surfaceshader" type="surfaceshader" />
        <output name="out" type="material" />
      </nodedef>
    </materialx>`]);
    const state = { selected: '', xml: '' };
    const editor = new MaterialXScriptEditor({
      library: Promise.resolve(library),
      selectedObject: () => state.selected,
      onApply: async xml => {
        if (!state.selected) throw new Error('Sélectionner d’abord un objet de la scène.');
        state.xml = xml;
      },
    });
    editor.setScriptKind('material');
    editor.script = 'surface = new StandardSurface(); surface.base_color = [0.2, 0.4, 0.6];';
    document.body.append(editor.element);
    Object.assign(window, { materialApplyState: state });
  });
  const panel = page.locator('#script-editor-panel');
  const apply = panel.getByTestId('script-apply-material');
  await apply.click();
  await expect(panel.getByTestId('script-status')).toContainText('Sélectionner d’abord un objet');
  await page.getByRole('button', { name: 'Close Script results' }).click();
  await page.evaluate(() => {
    (window as typeof window & { materialApplyState: { selected: string } }).materialApplyState.selected = '/object';
  });
  await apply.click();
  await expect(panel.getByTestId('script-status')).toHaveText('Matériau appliqué.');
  const xml = await page.evaluate(() =>
    (window as typeof window & { materialApplyState: { xml: string } }).materialApplyState.xml);
  expect(xml).toContain('name="base_color" type="color3" value="0.2, 0.4, 0.6"');
});

test('workbench : une erreur de chargement reste visible', async ({ page }) => {
  await page.route('**/__workbench_test__', route => route.fulfill({
    contentType: 'text/html', body: '<html><body><div id="host" style="width:800px;height:600px"></div></body></html>',
  }));
  await page.goto('/__workbench_test__');
  await page.evaluate(async () => {
    const modulePath = '/src/ui/workbench.ts';
    const { Workbench } = await import(/* @vite-ignore */ modulePath) as typeof import('../../src/ui/workbench.ts');
    localStorage.clear();
    new Workbench(document.getElementById('host')!, [{
      id: 'view', title: 'Vue', placement: { direction: 'within' }, visible: true,
      create: async () => { throw new Error('module indisponible'); },
    }]);
  });
  await expect(page.locator('.mx-workbench-content').getByRole('alert')).toContainText('module indisponible');
});

test('dispositions du workbench : panneaux, placement, contenu et réinitialisation', async ({ page }) => {
  await page.route('**/__workbench_test__', route => route.fulfill({
    contentType: 'text/html', body: '<html><body><div id="host" style="width:1200px;height:800px"></div></body></html>',
  }));
  await page.goto('/__workbench_test__');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/ui/workbench.ts';
    const { Workbench } = await import(/* @vite-ignore */ modulePath) as typeof import('../../src/ui/workbench.ts');
    type Panel = import('../../src/ui/workbench.ts').WorkbenchPanel;
    const created: Record<string, number> = {};
    const specs: Panel[] = [
      { id: 'view', title: 'Vue', placement: { direction: 'within' }, visible: true },
      { id: 'render', title: 'Rendu', placement: { direction: 'left', size: 380 }, visible: true },
      { id: 'graph', title: 'Graphe', placement: { direction: 'below', size: 250 } },
      { id: 'nodes', title: 'Nœuds', placement: { direction: 'right', size: 250 } },
      { id: 'script', title: 'Script', placement: { direction: 'right', size: 300 } },
      { id: 'custom', title: 'Autre', placement: { direction: 'below' }, visible: true },
    ].map(spec => ({ ...spec, create: () => {
      created[spec.id] = (created[spec.id] ?? 0) + 1;
      const element = document.createElement(spec.id === 'graph' ? 'dialog' : 'div');
      element.id = `content-${spec.id}`;
      return element;
    } })) as Panel[];
    localStorage.clear();
    const workbench = new Workbench(document.getElementById('host')!, specs);
    workbench.api.layout(1200, 800);
    const events: string[] = [];
    workbench.onVisibilityChange((id, visible) => events.push(`${id}:${visible}`));
    const ids = () => workbench.api.panels.map(panel => panel.id).sort();
    const rect = (id: string) => {
      const { x, y, width, height } = workbench.api.getPanel(id)!.group.element.getBoundingClientRect();
      return { x, y, width, height };
    };
    workbench.applyPreset('creation');
    await Promise.resolve();
    const viewContent = document.getElementById('content-view');
    const creation = ids();
    const creationEvents = [...events];
    workbench.applyPreset('materials');
    await Promise.resolve();
    const materials = ids();
    const graphOpen = (document.getElementById('content-graph') as HTMLDialogElement).open;
    const materialRects = { view: rect('view'), graph: rect('graph') };
    workbench.applyPreset('animation');
    await Promise.resolve();
    const animation = ids();
    const animationRects = { view: rect('view'), render: rect('render'), script: rect('script') };
    workbench.applyPreset('render');
    await Promise.resolve();
    const render = ids();
    workbench.resetLayout();
    await Promise.resolve();
    const reset = ids();
    const sameContent = viewContent === document.getElementById('content-view');
    await new Promise(resolve => setTimeout(resolve, 350));
    const saved = JSON.parse(localStorage.getItem('materialx-webgpu-engine.workbench.v1')!);
    return { creation, creationEvents, materials, graphOpen, materialRects, animation, animationRects, render, reset, sameContent, created, saved: Object.keys(saved.panels).sort() };
  });
  expect(result.creation).toEqual(['render', 'script', 'view']);
  expect(result.creationEvents).toEqual(expect.arrayContaining(['custom:false', 'script:true']));
  expect(result.creationEvents).not.toContain('view:false');
  expect(result.materials).toEqual(['graph', 'render', 'view']);
  expect(result.graphOpen).toBe(true);
  expect(result.materialRects.graph.y).toBeGreaterThan(result.materialRects.view.y);
  expect(result.animation).toEqual(['render', 'script', 'view']);
  expect(result.animationRects.render.x).toBeGreaterThan(result.animationRects.view.x);
  expect(result.animationRects.script.y).toBeGreaterThan(result.animationRects.view.y);
  expect(result.render).toEqual(['render', 'view']);
  expect(result.reset).toEqual(['custom', 'render', 'view']);
  expect(result.sameContent).toBe(true);
  expect(Object.values(result.created).every(count => count === 1)).toBe(true);
  expect(result.saved).toEqual(result.reset);
});

test('dispositions du workbench : panneaux enregistrés tardivement et disposition restaurée', async ({ page }) => {
  await page.route('**/__workbench_test__', route => route.fulfill({
    contentType: 'text/html', body: '<html><body><div id="host" style="width:1200px;height:800px"></div></body></html>',
  }));
  await page.goto('/__workbench_test__');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/ui/workbench.ts';
    const { Workbench } = await import(/* @vite-ignore */ modulePath) as typeof import('../../src/ui/workbench.ts');
    type Panel = import('../../src/ui/workbench.ts').WorkbenchPanel;
    const panel = (id: string, visible = false): Panel => ({
      id, title: id, visible, placement: { direction: 'right' },
      create: () => Object.assign(document.createElement('div'), { id: `content-${id}` }),
    });
    const host = document.getElementById('host')!;
    localStorage.clear();
    const first = new Workbench(host, [panel('view', true), panel('render', true)]);
    first.api.layout(1200, 800);
    first.applyPreset('animation');
    first.register(panel('script'));
    await Promise.resolve();
    const lateScript = first.isVisible('script') && !!document.getElementById('content-script');
    const scriptBelow = first.api.getPanel('script')!.group.element.getBoundingClientRect().y >
      first.api.getPanel('view')!.group.element.getBoundingClientRect().y;
    first.applyPreset('materials');
    first.applyPreset('render');
    first.register(panel('graph', true));
    const stalePending = first.isVisible('graph');
    first.resetLayout();
    first.register(panel('extra', true));
    const lateDefault = first.isVisible('extra');
    first.applyPreset('materials');
    first.hide('nodes');
    first.register(panel('nodes'));
    const explicitlyHidden = first.isVisible('nodes');
    first.applyPreset('creation');
    first.show('nodes');
    await new Promise(resolve => setTimeout(resolve, 350));
    const layout = localStorage.getItem('materialx-webgpu-engine.workbench.v1')!;
    first.api.dispose();
    host.replaceChildren();
    localStorage.setItem('materialx-webgpu-engine.workbench.v1', layout);
    const restored = new Workbench(host, [
      { ...panel('view', true), title: 'View' }, { ...panel('render', true), title: 'Render' },
    ]);
    const restoredScript = restored.isVisible('script');
    const restoredNodes = restored.isVisible('nodes');
    const restoredHistory = restored.canGoBack;
    restored.register({ ...panel('script'), title: 'Script editor' });
    const restoredTitles = ['view', 'render', 'script'].map(id => restored.api.getPanel(id)?.title);
    restored.setCompactMode(true);
    restored.setCompactMode(false);
    const desktopTitles = ['view', 'render', 'script'].map(id => restored.api.getPanel(id)?.title);
    await Promise.resolve();
    await Promise.resolve();
    const restoredContent = !!document.getElementById('content-script');
    restored.api.dispose();
    host.replaceChildren();
    localStorage.clear();
    const delayedView = new Workbench(host, [panel('render', true), panel('script')]);
    delayedView.api.layout(1200, 800);
    delayedView.applyPreset('animation');
    const beforeView = delayedView.api.panels.length;
    delayedView.register(panel('view', true));
    const lateViewOrder = delayedView.api.panels.map(item => item.id).sort();
    const lateViewRect = delayedView.api.getPanel('view')!.group.element.getBoundingClientRect();
    const lateRenderRect = delayedView.api.getPanel('render')!.group.element.getBoundingClientRect();
    const lateScriptRect = delayedView.api.getPanel('script')!.group.element.getBoundingClientRect();
    return { lateScript, scriptBelow, stalePending, lateDefault, explicitlyHidden, restoredScript, restoredNodes, restoredHistory, restoredContent, restoredTitles, desktopTitles,
      beforeView, lateViewOrder, lateRenderRight: lateRenderRect.x > lateViewRect.x, lateScriptBelow: lateScriptRect.y > lateViewRect.y };
  });
  expect(result).toEqual({
    lateScript: true, scriptBelow: true, stalePending: false, lateDefault: true,
    explicitlyHidden: false, restoredScript: true, restoredNodes: false, restoredHistory: false, restoredContent: true, beforeView: 0,
    restoredTitles: ['View', 'Render', 'Script editor'], desktopTitles: ['View', 'Render', 'Script editor'],
    lateViewOrder: ['render', 'script', 'view'], lateRenderRight: true, lateScriptBelow: true,
  });
});

for (const compact of [false, true]) {
  test(`navigation arrière des panneaux (${compact ? 'compact' : 'desktop'})`, async ({ page }) => {
    await page.route('**/__workbench_test__', route => route.fulfill({
      contentType: 'text/html', body: '<html><body><div id="host" style="width:1200px;height:800px"></div></body></html>',
    }));
    await page.goto('/__workbench_test__');
    const result = await page.evaluate(async compact => {
      const { Workbench } = await (new Function('return import("/src/ui/workbench.ts")')() as Promise<typeof import('../../src/ui/workbench.ts')>);
      localStorage.clear();
      const workbench = new Workbench(document.getElementById('host')!, ['view', 'script', 'graph', 'nodes'].map(id => ({
        id, title: id, visible: id === 'view', placement: { direction: 'right' },
        create: () => Object.assign(document.createElement('div'), { textContent: id }),
      })));
      if (compact) workbench.setCompactMode(true);
      const initial = workbench.canGoBack;
      const visits: string[] = [];
      const active = () => workbench.api.activePanel?.id ?? '';
      workbench.show('script');
      workbench.show('script');
      workbench.show('graph');
      workbench.goBack();
      visits.push(active());
      workbench.goBack();
      visits.push(active());
      const exhausted = workbench.canGoBack;
      workbench.goBack();
      visits.push(active());
      workbench.show('graph');
      workbench.show('nodes');
      workbench.goBack();
      workbench.show('script');
      workbench.goBack();
      visits.push(active());
      workbench.goBack();
      visits.push(active());
      const branched = workbench.canGoBack;
      workbench.show('script');
      workbench.show('graph');
      if (!compact) workbench.hide('script');
      workbench.goBack();
      visits.push(active());
      if (!compact) {
        workbench.api.getPanel('view')!.api.setActive();
        workbench.goBack();
        visits.push(active());
      }
      return { initial, exhausted, branched, visits };
    }, compact);
    expect(result.initial).toBe(false);
    expect(result.exhausted).toBe(false);
    expect(result.branched).toBe(false);
    expect(result.visits).toEqual(['script', 'view', 'view', 'graph', 'view', 'script', ...(!compact ? ['script'] : [])]);
  });
}

test('mode compact : un panneau, enregistrement tardif et restauration du bureau flottant', async ({ page }) => {
  await page.route('**/__workbench_test__', route => route.fulfill({
    contentType: 'text/html', body: '<html><body><div id="host" style="width:1200px;height:800px"></div></body></html>',
  }));
  await page.goto('/__workbench_test__');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/ui/workbench.ts';
    const { Workbench } = await import(/* @vite-ignore */ modulePath) as typeof import('../../src/ui/workbench.ts');
    type Panel = import('../../src/ui/workbench.ts').WorkbenchPanel;
    const counts: Record<string, number> = {};
    const panel = (id: string, visible = false): Panel => ({
      id, title: id, visible, placement: { direction: 'right', size: 300 },
      create: () => {
        counts[id] = (counts[id] ?? 0) + 1;
        return Object.assign(document.createElement('div'), { id: `content-${id}` });
      },
    });
    const key = 'materialx-webgpu-engine.workbench.v1';
    localStorage.clear();
    const workbench = new Workbench(document.getElementById('host')!, [panel('view', true), panel('render', true), panel('graph')]);
    workbench.api.layout(1200, 800);
    workbench.applyPreset('creation'); // script is registered later
    workbench.show('graph');
    workbench.api.addFloatingGroup(workbench.api.getPanel('graph')!, { width: 400, height: 300, position: { top: 20, left: 30 } });
    await Promise.resolve();
    const viewContent = document.getElementById('content-view');
    workbench.setCompactMode(true);
    const savedDesktop = localStorage.getItem(key);
    const initialCompact = workbench.api.panels.map(item => item.id);
    const maximized = workbench.api.getPanel('view')!.group.api.isMaximized();
    workbench.showCompact('mobile-scene');
    const waiting = workbench.api.panels.length === 0;
    workbench.register(panel('mobile-scene'));
    const lateCompact = workbench.api.panels.map(item => item.id);
    const lateMaximized = workbench.api.getPanel('mobile-scene')!.group.api.isMaximized();
    workbench.register(panel('script'));
    const noDesktopPanelInCompact = !workbench.isVisible('script');
    workbench.showCompact('script');
    workbench.hide('script');
    const closeReturnsToView = workbench.isVisible('view') && workbench.api.panels.length === 1;
    await new Promise(resolve => setTimeout(resolve, 350));
    const savedUnchanged = localStorage.getItem(key) === savedDesktop;
    workbench.setCompactMode(false);
    await Promise.resolve();
    const restored = workbench.api.panels.map(item => item.id).sort();
    const floating = workbench.api.getPanel('graph')!.group.api.location.type === 'floating';
    const sameContent = document.getElementById('content-view') === viewContent;
    workbench.showCompact('render');
    const automatic = workbench.api.panels.map(item => item.id);
    workbench.setCompactMode(false);
    await new Promise(resolve => setTimeout(resolve, 350));
    const persisted = Object.keys(JSON.parse(localStorage.getItem(key)!).panels).sort();
    return { initialCompact, maximized, waiting, lateCompact, lateMaximized, noDesktopPanelInCompact,
      closeReturnsToView, savedUnchanged, restored, floating, sameContent, automatic, persisted, counts };
  });
  expect(result.initialCompact).toEqual(['view']);
  expect(result.maximized).toBe(true);
  expect(result.waiting).toBe(true);
  expect(result.lateCompact).toEqual(['mobile-scene']);
  expect(result.lateMaximized).toBe(true);
  expect(result.noDesktopPanelInCompact).toBe(true);
  expect(result.closeReturnsToView).toBe(true);
  expect(result.savedUnchanged).toBe(true);
  expect(result.restored).toEqual(['graph', 'render', 'script', 'view']);
  expect(result.floating).toBe(true);
  expect(result.sameContent).toBe(true);
  expect(result.automatic).toEqual(['render']);
  expect(result.persisted).toEqual(result.restored);
  expect(Object.values(result.counts).every(count => count === 1)).toBe(true);
});

interface Editor {
  panel: Locator;
  /** CodeMirror's editable content (typing, shortcuts). */
  code: Locator;
  /** Colored tokens (`.tok-*`) live in the editor content. */
  highlight: Locator;
  completions: Locator;
  helper: Locator;
  status: Locator;
  xml: Locator;
}

function editor(page: Page): Editor {
  const panel = page.locator('#script-editor-panel');
  return {
    panel,
    code: panel.locator('.cm-content'),
    highlight: panel.getByTestId('script-code'),
    completions: page.locator('.cm-tooltip-autocomplete'),
    helper: panel.getByTestId('script-value-helper'),
    status: panel.getByTestId('script-status'),
    xml: page.getByTestId('script-xml'),
  };
}

/** Script text of the editor (the panel's `script` property). */
const scriptOf = (e: Editor): Promise<string> => e.panel.evaluate(element => (element as HTMLElement & { script: string }).script);

async function setScript(e: Editor, code: string): Promise<void> {
  // The editor leaves the DOM while the render view fills the screen: reopen it first.
  if (!await e.panel.isVisible()) await tapMobileNavigation(e.panel.page(), '[data-panel="script"]');
  await e.panel.evaluate((element, text) => { (element as HTMLElement & { script: string }).script = text; }, code);
}

const demo = (info: TestInfo): boolean => info.project.name === 'demo';

/** Give the viewer of a demo run time to read the screen. */
async function pause(page: Page, info: TestInfo, ms = 1500): Promise<void> {
  if (demo(info)) await page.waitForTimeout(ms);
}

async function type(page: Page, info: TestInfo, text: string): Promise<void> {
  await page.keyboard.type(text, { delay: demo(info) ? 70 : 0 });
}

/** CodeMirror ignores Enter for 75 ms after the completion list opens; a test types faster than that. */
async function acceptCompletion(page: Page): Promise<void> {
  await page.waitForTimeout(100);
  await page.keyboard.press('Enter');
}

async function openEditor(page: Page, url = '/'): Promise<Editor> {
  await page.goto(url);
  await tapMobileNavigation(page, '[data-panel="script"]');
  const e = editor(page);
  await expect(e.panel).toBeVisible();
  await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
  return e;
}

async function openGraphs(page: Page): Promise<void> {
  // The unified layout hides the activity bar; its « Material graph » toggle still opens the panel,
  // even for a material script that the scene graph does not list.
  const panel = page.locator('#script-graph-panel');
  if (!await panel.isVisible()) await page.locator('#activity-panels button[aria-label="Material graph"]').dispatchEvent('click');
  await expect(panel).toBeVisible();
}

async function openResults(page: Page): Promise<void> {
  // The results dialog (console, variables, parameters) opens from the activity bar's « Script results »
  // toggle, hidden by the unified layout, for material and scene scripts alike.
  if (await page.locator('#script-results-panel').isVisible()) return;
  await page.locator('#activity-panels button[aria-label="Script results"]').dispatchEvent('click');
  await expect(page.locator('#script-results-panel')).toBeVisible();
}

async function openSceneGraph(page: Page): Promise<void> {
  const panel = page.locator('#scene-graph-panel');
  if (!await panel.isVisible()) await page.locator('#activity-panels button[aria-label="Scene graph"]').dispatchEvent('click');
  await expect(panel).toBeVisible();
}

/** The whole script equals `text` (the editor is reopened when another panel fills the screen). */
async function expectScript(e: Editor, text: string): Promise<void> {
  if (!await e.panel.isVisible()) await tapMobileNavigation(e.panel.page(), '[data-panel="script"]');
  await expect.poll(() => scriptOf(e)).toBe(text);
}

/** Screenshot of the render view, which fills the screen in the unified layout (the results dialog closes). */
async function viewShot(page: Page): Promise<Screenshot> {
  if (await page.locator('#script-results-panel[open]').count()) await page.getByRole('button', { name: 'Close Script results' }).click();
  await openRenderView(page);
  await page.waitForTimeout(1000);
  return page.locator('#view').screenshot();
}

/** Back to the declared parameters in the script results dialog. */
async function openParameters(page: Page): Promise<void> {
  await tapMobileNavigation(page, '[data-panel="script"]');
  await openResults(page);
  await page.getByTestId('script-tab-parameters').click();
}

async function expectCode(e: Editor, text: string): Promise<void> {
  if (!await e.panel.isVisible()) await tapMobileNavigation(e.panel.page(), '[data-panel="script"]');
  await expect.poll(() => scriptOf(e)).toContain(text);
}

type Screenshot = Awaited<ReturnType<Locator['screenshot']>>;

/** Mean and maximum per-channel difference (0-255) between two PNG screenshots of equal size. */
async function imageDifference(page: Page, a: Screenshot, b: Screenshot): Promise<{ mean: number; max: number }> {
  return page.evaluate(async ([first, second]) => {
    const pixels = async (base64: string): Promise<ImageData> => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height);
    };
    const [x, y] = [await pixels(first), await pixels(second)];
    if (x.width !== y.width || x.height !== y.height) return { mean: 255, max: 255 };
    let sum = 0;
    let max = 0;
    for (let i = 0; i < x.data.length; i++) {
      const delta = Math.abs(x.data[i]! - y.data[i]!);
      sum += delta;
      max = Math.max(max, delta);
    }
    return { mean: sum / x.data.length, max };
  }, [a.toString('base64'), b.toString('base64')] as const);
}

/** Put the caret at the end of the first line containing `text`. */
async function caretOn(e: Editor, text: string): Promise<void> {
  const line = (await scriptOf(e)).split('\n').findIndex(candidate => candidate.includes(text));
  expect(line).toBeGreaterThanOrEqual(0);
  await e.code.click();
  await e.code.press('Control+Home');
  for (let i = 0; i < line; i++) await e.code.press('ArrowDown');
  await e.code.press('End');
}

test('colorise le script et signale les entrées inconnues', async ({ page }, info) => {
  const e = await openEditor(page);
  await expect(e.highlight.locator('.tok-node')).toContainText(['Fractal3d', 'Mix', 'StandardSurface']);
  await expect(e.highlight.locator('.tok-var').first()).toHaveText('noise');
  await expect(e.highlight.locator('.tok-input').first()).toHaveText('octaves');
  await expect(e.highlight.locator('.tok-output').first()).toHaveText('out');
  await expect(e.highlight.locator('.tok-comment')).toHaveCount(1);
  await expect(e.highlight.locator('.tok-number').first()).toHaveText('4');
  await pause(page, info, 2500);

  await caretOn(e, 'surface.thin_walled');
  await type(page, info, '\nsurface.bogus = 1;');
  await expect(e.highlight.locator('.tok-error')).toHaveText('bogus');
  await expect(e.status).toHaveClass(/error/);
  await expect(e.status).toContainText('has no input "bogus"');
  await pause(page, info, 2500);

  await e.code.press('Escape');
  await expect(e.panel).toBeHidden();
  await page.keyboard.press('F2');
  await expect(e.panel).toBeVisible();
});

test('débogue un script : point d’arrêt, variables, pas à pas, arrêt', async ({ page }, info) => {
  await page.goto('/');
  await page.locator('#view-scene-script').tap();
  const e = editor(page);
  await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
  await setScript(e, 'a = 1;\nb = a + 1;\nfor (let i = 0; i < 3; i++) {\n  c = i * 2;\n}\nlog("fin " + c);');
  await expect(e.status).toContainText('Script valide');
  await e.panel.locator('.cm-breakpoint-gutter .cm-gutterElement').nth(4).click();
  await clickScriptExecution(page, 'debug');
  await expect(e.status).toContainText('Pause ligne 4');
  await expect(e.panel.locator('.cm-paused-line')).toHaveCount(1);
  await openResults(page);
  const variables = page.getByTestId('script-variables');
  const cells = variables.locator('td');
  await expect(cells).toHaveText(['a', '1', 'b', '2']);
  await pause(page, info, 2500);
  await clickScriptExecution(page, 'step');
  await expect(cells).toHaveText(['a', '1', 'b', '2', 'c', '0']);
  await clickScriptExecution(page, 'pause');
  await expect(cells).toHaveText(['a', '1', 'b', '2', 'c', '2']);
  await pause(page, info);
  await clickScriptExecution(page, 'stop');
  await expect(e.status).toHaveText('Script arrêté à la ligne 4.');
  await tapMobileNavigation(page, '[data-panel="script"]');
  await expect(page.getByTestId('script-apply')).toBeEnabled();
  await expect(e.panel.locator('.cm-paused-line')).toHaveCount(0);
});

test('documente au survol, enregistre, ouvre un ancien lien et insère des modèles', async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const e = await openEditor(page);
  await e.panel.locator('.tok-input', { hasText: 'octaves' }).hover();
  await expect(page.getByTestId('script-hover')).toContainText('noise.octaves : entrée integer');
  await openGraphs(page);
  await expect(page.getByTestId('script-graph-summary')).toHaveText('Graphe : 3 nœuds, 2 liens.');
  // Editing in the litegraph canvas rewrites the script: the octaves widget's right arrow adds 1.
  const graph = page.locator('#script-graph-panel .mx-node-graph');
  await expect(graph.getByRole('button', { name: /Mini-carte du graphe/ })).toBeVisible();
  await expect(graph.getByRole('button', { name: 'Centrer le graphe' })).toBeVisible();
  const arrow = await graph.evaluate(element => (element as HTMLElement & {
    mxGraph: { point(id: string, kind: string, name: string): { x: number; y: number } | undefined };
  }).mxGraph.point('noise', 'widget', 'octaves'));
  await page.mouse.click(arrow!.x, arrow!.y);
  await expectCode(e, 'noise.octaves = 5;');
  await openGraphs(page);
  // « Ajouter un nœud en amont » lists nodes whose output has the input's type (color3 here).
  await graph.evaluate((element) => {
    void (element as HTMLElement & { mxGraph: { openUpstream(id: string, input: string): Promise<void> } })
      .mxGraph.openUpstream('surface', 'specular_color');
  });
  const picker = page.locator('#script-graph-panel .mx-graph-picker');
  await expect(picker.locator('strong')).toHaveText('En amont de specular_color (color3)');
  await expect(picker.getByRole('option', { name: /^blend\.out/ })).toBeVisible();
  await picker.getByRole('searchbox').fill('ND_image_color3');
  await page.keyboard.press('Enter');
  await expectCode(e, 'image = new Image("ND_image_color3");\nsurface.specular_color = image.out;');
  await pause(page, info);

  await e.panel.getByTestId('script-name').fill('essai');
  await e.panel.getByTestId('script-save').click();
  await openResults(page);
  await expect(page.getByTestId('script-console')).toContainText('Script « essai » enregistré dans Mes scripts.');
  await setScript(e, '');
  await e.panel.getByTestId('script-templates').selectOption({ label: 'Matériau procédural' });
  await expectCode(e, 'surface.base_color = blend.out;');
  await e.panel.getByTestId('script-library').selectOption('essai');
  await expectCode(e, 'noise.octaves = 5;');

  const link = await page.evaluate(async code => {
    const path = '/src/materialx/script-store.ts';
    const { shareLink } = await import(/* @vite-ignore */ path) as typeof import('../../src/materialx/script-store.ts');
    return shareLink(code);
  }, await scriptOf(e));
  const shared = await context.newPage();
  await shared.goto(link);
  const opened = editor(shared);
  await expect(opened.status).toContainText('lien de partage', { timeout: 30_000 });
  await expectCode(opened, 'noise.octaves = 5;');
  expect(shared.url()).not.toContain('#script=');
});

test('affiche les shaders d’extension P16 dans le graphe', async ({ page }) => {
  const e = await openEditor(page);
  await setScript(e, `
    lens = new LensShader(); lens.projection = "fisheye";
    filter = new LightFilterShader(); filter.lightPath = "/World/Spot"; filter.pattern = "grid";
    ground = new Plane(); prototype = new Sphere();
    scatterSettings = new ScatterShader();
    scatterSettings.surfacePath = ground.path; scatterSettings.prototypePath = prototype.path;
    scatterSettings.density = 4;
    p = new Position(); p.space = "world";
    split = new Separate3("ND_separate3_vector3"); split.in = p.out;
    height = new CustomAovShader(); height.source = "scalar"; height.scalar = split.outy;
  `);
  await expect(e.status).toContainText('Script valide');
  await openGraphs(page);
  await expect(page.getByTestId('script-graph-summary')).toHaveText('Graphe : 6 nœuds, 2 liens.');

  const graph = page.locator('#script-graph-panel .mx-node-graph');
  const widgets = await graph.evaluate(element => {
    const view = element as HTMLElement & { mxGraph: { point(id: string, kind: string, name: string): { x: number; y: number } | undefined } };
    return [
      view.mxGraph.point('lens', 'widget', 'projection'),
      view.mxGraph.point('filter', 'widget', 'pattern'),
      view.mxGraph.point('scatterSettings', 'widget', 'density'),
      view.mxGraph.point('height', 'widget', 'source'),
    ];
  });
  expect(widgets.every(Boolean)).toBe(true);
});

test('sépare le graphe MaterialX du graphe scène et génère sans exécuter', async ({ page }) => {
  const e = await openEditor(page);
  const source = (await readFile(join('examples', 'scripts', 'p30bis-graphe-scene.js'), 'utf8')).replace(/\r\n/g, '\n');
  await setScript(e, source);
  await expect(e.status).toContainText('Script valide');
  await openGraphs(page);
  await page.getByTestId('script-tab-scene-graph').click();
  await page.getByTestId('script-to-scene-graph').click();
  await expect(page.getByTestId('scene-graph-summary')).toContainText('Graphe éditable');
  await page.getByTestId('scene-graph-to-script').click();
  await expectCode(e, source);
  await expect(e.status).toContainText('il n’a pas été exécuté');

  await openGraphs(page);
  await expect(page.getByTestId('script-graph-summary')).toContainText('Graphe');
  await openGraphs(page);
  await page.getByTestId('script-tab-scene-graph').click();
  await expect(page.getByTestId('scene-graph-summary')).toContainText('Graphe éditable');
});

test('conserve la disposition du graphe de scène dans le brouillon', async ({ page }) => {
  const e = await openEditor(page);
  await setScript(e, 'ball = new Sphere();\nawait render(1);');
  await expect(e.status).toContainText('Script valide');
  await openGraphs(page);
  await page.getByTestId('script-tab-scene-graph').click();
  await page.getByTestId('script-to-scene-graph').click();
  const graph = page.getByTestId('scene-graph').locator('.mx-node-graph');
  const position = () => graph.evaluate(element => {
    const view = (element as HTMLElement & { mxGraph: {
      positions: ReadonlyMap<string, readonly [number, number]>;
    } }).mxGraph;
    return view.positions.get('ball');
  });
  const point = await graph.evaluate(element => {
    const view = (element as HTMLElement & { mxGraph: {
      select(id: string, center: boolean): void;
      point(id: string, kind: 'title'): { x: number; y: number } | undefined;
    } }).mxGraph;
    view.select('ball', true);
    return view.point('ball', 'title');
  });
  expect(point).toBeDefined();
  const before = await position();
  await page.mouse.move(point!.x, point!.y);
  await page.mouse.down();
  await page.mouse.move(point!.x + 80, point!.y + 60, { steps: 5 });
  await page.mouse.up();
  await expect.poll(position).not.toEqual(before);
  const moved = await position();
  await page.reload();
  await expect(page.locator('#scene-project-button')).toBeVisible();
  await tapMobileNavigation(page, '[data-panel="script"]');
  await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
  await openGraphs(page);
  await page.getByTestId('script-tab-scene-graph').click();
  await expect.poll(position).toEqual(moved);
});

test.describe('paramètres de shaders déclarés', () => {
  test('modifie surface et image dans le rendu sans réexécuter', async ({ baseURL }) => {
    test.setTimeout(300_000);
    const browser = await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    });
    const page = await browser.newPage({ hasTouch: true });
    try {
      await page.goto(baseURL!);
      const webgpu = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
      test.skip(!webgpu, 'WebGPU indisponible dans Chrome.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
      await tapMobileNavigation(page, '[data-panel="script"]');
      const e = editor(page);
      await setScript(e, `
surface = new StandardSurface();
surface.base_color = [0.1, 0.1, 0.9];
surface.specular_roughness = 0.5;
expose(surface, "base_color", "Couleur");
ball = new Sphere({ radius: 0.8, material: surface });
image = new ImageShader();
image.exposure = 0;
expose(image, "exposure", "Exposition image");
await postprocess(image.out);
render.resolution = 256;
render.backend = "raster";
setCamera({ eye: [0, 0, 4], target: [0, 0, 0], fov: 38 });
log("exécution unique");
await render(1);`);
      await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
      await clickScriptExecution(page, 'apply');
      await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
      await openResults(page);
      await page.getByTestId('script-tab-parameters').click();
      const parameters = page.getByTestId('script-parameters');
      await expect(parameters.locator('label')).toHaveCount(2);
      await expect(parameters).not.toContainText('specular_roughness');
      const before = await viewShot(page);
      await openParameters(page);
      const red = parameters.getByLabel('Couleur 1');
      await red.fill('0.9');
      await red.press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
      await expect(parameters.getByRole('alert')).toHaveCount(0);
      const afterSurface = await viewShot(page);
      await openParameters(page);
      expect((await imageDifference(page, before, afterSurface)).mean).toBeGreaterThan(0.1);
      const exposure = parameters.getByLabel('Exposition image');
      await exposure.fill('-2');
      await exposure.press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
      await expect(parameters.getByRole('alert')).toHaveCount(0);
      const afterImage = await viewShot(page);
      await openParameters(page);
      expect((await imageDifference(page, afterSurface, afterImage)).mean).toBeGreaterThan(1);
      await openParameters(page);
      await expect(page.getByTestId('script-console').getByText('exécution unique')).toHaveCount(1);
      await expectCode(e, 'surface.base_color = [0.1, 0.1, 0.9];');
    } finally {
      await browser.close();
    }
  });

  test('reconstruit la dispersion tout en conservant la scène interactive', async ({ baseURL }) => {
    test.setTimeout(300_000);
    const browser = await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    });
    const page = await browser.newPage({ hasTouch: true });
    try {
      await page.goto(baseURL!);
      test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
      await tapMobileNavigation(page, '[data-panel="script"]');
      const e = editor(page);
      await setScript(e, `
ground = new Plane({ width: 3, length: 3 });
anchor = new Sphere({ radius: 0.3 });
fire = new Fire(); fire.emission = 1; expose(fire, "emission", "Émission du volume");
flame = new Volume({ width: 1, height: 1, length: 1, translate: [2, 0, 0], material: fire });
surface = new StandardSurface(); surface.base_color = [0.8, 0.1, 0.1];
expose(surface, "base_color", "Couleur des instances");
prototype = new Sphere({ radius: 0.25, material: surface });
scattering = new ScatterShader();
scattering.surfacePath = ground.path;
scattering.prototypePath = prototype.path;
scattering.density = 0;
expose(scattering, "density", "Densité");
await scatter(scattering.out);
render.resolution = 256; render.backend = "raster";
setCamera({ eye: [3, 4, 5], target: [0, 0, 0], fov: 38 });
setTransform(anchor.path, transform({ translate: [2, 0.5, 0] }));
log("dispersion unique"); await render(1);`);
      await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
      await clickScriptExecution(page, 'apply');
      await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
      await openResults(page);
      await page.getByTestId('script-tab-parameters').click();
      const parameters = page.getByTestId('script-parameters');
      await parameters.getByLabel('Émission du volume').fill('10');
      await parameters.getByLabel('Émission du volume').press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
      expect(await parameters.getByRole('alert').allTextContents()).toEqual([]);
      const before = await viewShot(page);
      await openParameters(page);
      const density = parameters.getByLabel('Densité');
      await density.fill('1');
      await density.press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
      await expect(parameters.getByRole('alert')).toHaveCount(0);
      const after = await viewShot(page);
      await openParameters(page);
      expect((await imageDifference(page, before, after)).mean).toBeGreaterThan(0.1);
      const color = parameters.getByLabel('Couleur des instances 1');
      await color.fill('0.05');
      await color.press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
      await expect(parameters.getByRole('alert')).toHaveCount(0);
      const recolored = await viewShot(page);
      await openParameters(page);
      expect((await imageDifference(page, after, recolored)).mean).toBeGreaterThan(0.1);
      await parameters.getByLabel('Densité').fill('0');
      await parameters.getByLabel('Densité').press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
      await expect(parameters.getByRole('alert')).toHaveCount(0);
      expect((await imageDifference(page, before, await viewShot(page))).mean).toBeLessThan(0.3);
      await openParameters(page);
      await expect(page.getByTestId('script-console').getByText('dispersion unique')).toHaveCount(1);
    } finally {
      await browser.close();
    }
  });

  test('modifie un shader de volume procédural déclaré', async ({ baseURL }) => {
    test.setTimeout(300_000);
    const browser = await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    });
    const page = await browser.newPage({ hasTouch: true });
    try {
      await page.goto(baseURL!);
      test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
      await tapMobileNavigation(page, '[data-panel="script"]');
      const e = editor(page);
      await setScript(e, `
fire = new Fire();
fire.emission = 1;
expose(fire, "emission", "Émission");
bounds = new Volume({ width: 2, height: 3, length: 2, material: fire });
render.resolution = 256; render.backend = "raster";
setCamera({ eye: [3, 2, 5], target: [0, 0, 0], fov: 38 });
await render(1);`);
      await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
      await clickScriptExecution(page, 'apply');
      await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
      await openResults(page);
      await page.getByTestId('script-tab-parameters').click();
      const parameters = page.getByTestId('script-parameters');
      const before = await viewShot(page);
      await openParameters(page);
      const emission = parameters.getByLabel('Émission');
      await emission.fill('10');
      await emission.press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 180_000 });
      expect(await parameters.getByRole('alert').allTextContents()).toEqual([]);
      expect((await imageDifference(page, before, await viewShot(page))).mean).toBeGreaterThan(0.1);
    } finally {
      await browser.close();
    }
  });

  test('déplace un filtre entre deux spots sans réexécuter le script', async ({ baseURL }) => {
    test.setTimeout(300_000);
    const browser = await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    });
    const page = await browser.newPage({ hasTouch: true });
    try {
      await page.route('**/examples/scenes/p16-extension-light.usda', async route => {
        const response = await route.fetch();
        const source = await response.text();
        const secondSpot = `
    def SpotLight "SpotB"
    {
        float inputs:intensity = 24
        float inputs:shaping:cone:innerAngle = 22
        float inputs:shaping:cone:outerAngle = 42
        float3 xformOp:translate = (2, 4, 4)
        float3 xformOp:rotateXYZ = (-40, 0, 0)
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateXYZ"]
    }
`;
        await route.fulfill({ response, body: source.replace(/\}\s*$/, `${secondSpot}}`) });
      });
      await page.goto(baseURL!);
      test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
      await tapMobileNavigation(page, '[data-panel="script"]');
      const e = editor(page);
      await setScript(e, `
await scene("./examples/scenes/p16-extension-light.usda");
render.backend = "pathtracing"; render.resolution = 256;
await setLight("/World/Spot", { intensity: 30 });
filter = new LightFilterShader(); filter.lightPath = "/World/Spot";
expose(filter, "lightPath", "Lumière"); expose(filter, "scale", "Échelle");
await lightFilter(filter.out);
log("filtre unique"); await render(1);`);
      await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
      await clickScriptExecution(page, 'apply');
      await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
      await openResults(page);
      await page.getByTestId('script-tab-parameters').click();
      const parameters = page.getByTestId('script-parameters');
      await parameters.getByLabel('Lumière').fill('/World/SpotB');
      await parameters.getByLabel('Lumière').press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
      expect(await parameters.getByRole('alert').allTextContents()).toEqual([]);
      await parameters.getByLabel('Échelle').fill('7');
      await parameters.getByLabel('Échelle').press('Tab');
      await expect(parameters.locator('fieldset')).toBeEnabled({ timeout: 120_000 });
      expect(await parameters.getByRole('alert').allTextContents()).toEqual([]);
      await parameters.getByLabel('Lumière').fill('/World/Absent');
      await parameters.getByLabel('Lumière').press('Tab');
      await expect(parameters.getByRole('alert')).toContainText('Unknown light');
      await openParameters(page);
      await expect(page.getByTestId('script-console').getByText('filtre unique')).toHaveCount(1);
    } finally {
      await browser.close();
    }
  });
});

test('anime les déformeurs par les échantillons USD dans le viewer', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ hasTouch: true });
  try {
    await page.goto(baseURL!);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="script"]');
    const e = editor(page);
    await setScript(e, `
surface = new StandardSurface(); surface.base_color = [0.2, 0.4, 0.8];
twist = new Twist(); twist.axis = "X";
twist.keyframes = [{ time: 0, angle: 0 }, { time: 24, angle: 150 }];
ribbon = new Plane({ width: 2, length: 1, axis: "Z", resolution: 24, material: surface });
ribbon.deformers = [twist];
render.resolution = 256; render.backend = "raster";
setCamera({ eye: [2, 2, 5], target: [0, 0, 0], fov: 38 });
await render(1); await setTime(0);`);
    await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
    await clickScriptExecution(page, 'apply');
    await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
    await openRenderView(page);
    await expect(page.locator('#view-timeline')).toBeVisible();
    const gpuUpdates = await page.evaluate(() => performance.getEntriesByName('deformer:compute').length);
    expect(gpuUpdates).toBeGreaterThan(0);
    await expect(page.locator('#view-timeline-time')).toHaveAttribute('max', '24');
    const canvas = page.locator('#view');
    await page.waitForTimeout(1000);
    const before = await canvas.screenshot();
    await setScript(e, 'await setTime(24); await render(1);');
    await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
    await clickScriptExecution(page, 'apply');
    await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
    await openRenderView(page);
    expect(await page.evaluate(() => performance.getEntriesByName('deformer:compute').length)).toBeGreaterThan(gpuUpdates);
    await page.waitForTimeout(1000);
    expect((await imageDifference(page, before, await canvas.screenshot())).mean).toBeGreaterThan(0.1);
  } finally {
    await browser.close();
  }
});

test('affiche et commande la barre de temps pour un matériau animé', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ hasTouch: true });
  try {
    await page.goto(baseURL!);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="script"]');
    const e = editor(page);
    const apply = async (script: string) => {
      await setScript(e, script);
      await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
      await clickScriptExecution(page, 'apply');
      await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
      await openRenderView(page);
    };
    const scene = 'new Sphere({ material: surface }); render.resolution = 256; render.backend = "raster"; await render(1);';
    await apply(`surface = new StandardSurface(); ${scene}`);
    const bar = page.locator('#view-timeline');
    await expect(bar).toBeHidden();
    await apply(`clock = new Time(); surface = new StandardSurface(); surface.emission = clock.out; ${scene}`);
    await expect(bar).toBeVisible();
    const slider = page.locator('#view-timeline-time');
    const value = page.locator('#view-timeline-value');
    const button = page.locator('#view-timeline-play');
    await expect(slider).toHaveAttribute('max', '240');
    await slider.evaluate((element: HTMLInputElement) => {
      element.value = '120';
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(value).toContainText('120.0');
    await button.click();
    await expect(button).toHaveText('Stop');
    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(120);
    await button.click();
    await expect(button).toHaveText('Play');
    const stopped = await slider.inputValue();
    await page.waitForTimeout(300);
    await expect(slider).toHaveValue(stopped);
    await apply(`surface = new StandardSurface(); ${scene}`);
    await expect(bar).toBeHidden();
  } finally {
    await browser.close();
  }
});

test('ouvre la barre de temps d’une scène sonore et coupe ou rétablit le son', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ hasTouch: true });
  try {
    await page.goto(baseURL!);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="script"]');
    const e = editor(page);
    // Scène statique : seul le son (15 s) lui donne une horloge, qui le couvre entièrement.
    await setScript(e, `new Sphere(); render.resolution = 256; render.backend = "raster";
sound = new SoundShader({ duration: 15, notes: [{ time: 0, duration: 1, midi: 60 }, { time: 14, duration: 1, midi: 64 }] });
sound.code = \`fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(scoreInstrument(SAX, samp)); }\`;
await soundtrack(sound);
await render(1);`);
    await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
    await clickScriptExecution(page, 'apply');
    await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
    await openRenderView(page);
    await expect(page.locator('#view-timeline')).toBeVisible();
    await expect(page.locator('#view-timeline-time')).toHaveAttribute('max', '360');
    const play = page.locator('#view-timeline-play');
    const sound = page.locator('#view-timeline-sound');
    await expect(play).toHaveText('Play with sound');
    await expect(sound).toHaveText('Sound on');
    await sound.click();
    await expect(sound).toHaveText('Sound off');
    await expect(sound).toHaveAttribute('aria-pressed', 'false');
    await expect(play).toHaveText('Play');
    await sound.click();
    await expect(play).toHaveText('Play with sound');
  } finally {
    await browser.close();
  }
});

test('anime un maillage USD importé par treillis dans la vue', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ hasTouch: true });
  try {
    await page.goto(baseURL!);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="script"]');
    const e = editor(page);
    await setScript(e, `
surface = new StandardSurface(); surface.base_color = [0.1, 0.4, 0.8];
gem = await importMesh("./scenes/bench/p18-gem.usda", "/Gem");
gem.material = surface;
lattice = new Lattice(); lattice.offsets = Array(24).fill(0);
end = Array(24).fill(0);
for (const index of [2, 3, 6, 7]) end[index * 3] = 0.8;
lattice.keyframes = [{ time: 0, offsets: lattice.offsets }, { time: 24, offsets: end }];
gem.deformers = [lattice];
render.resolution = 256; render.backend = "raster";
setCamera({ eye: [3, 2, 5], target: [0, 0, 0], fov: 36 });
await render(1); await setTime(0);`);
    await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
    await clickScriptExecution(page, 'apply');
    await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
    await openRenderView(page);
    const canvas = page.locator('#view');
    await page.waitForTimeout(1000);
    const before = await canvas.screenshot();
    await setScript(e, 'await setTime(24); await render(1);');
    await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
    await clickScriptExecution(page, 'apply');
    await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
    await openRenderView(page);
    await page.waitForTimeout(1000);
    expect((await imageDifference(page, before, await canvas.screenshot())).mean).toBeGreaterThan(0.1);
  } finally {
    await browser.close();
  }
});

test('initialise le viewer avec les panneaux de rendu regroupés en onglets', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  try {
    for (const activeView of ['view', 'render']) {
      const page = await browser.newPage();
      const layout = {
        grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { views: ['render', 'view'], activeView, id: '2' }, size: 800 }], size: 800 }, width: 800, height: 800, orientation: 'HORIZONTAL' },
        panels: {
          render: { id: 'render', contentComponent: 'render', title: 'Rendu interactif' },
          view: { id: 'view', contentComponent: 'view', title: 'Vue' },
        },
        activeGroup: '2',
      };
      await page.addInitScript(value => localStorage.setItem('materialx-webgpu-engine.workbench.v1', JSON.stringify(value)), layout);
      await page.goto(baseURL!);
      test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      await expect(page.locator('#status')).toBeHidden();
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('capture une déformation animée avec obturateur en path tracing', async ({ baseURL }) => {
  test.setTimeout(480_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ acceptDownloads: true });
  const downloads: import('@playwright/test').Download[] = [];
  page.on('download', download => downloads.push(download));
  try {
    await page.goto(baseURL!);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="script"]');
    const e = editor(page);
    await setScript(e, `
surface = new StandardSurface(); surface.base_color = [0.2, 0.4, 0.8];
twist = new Twist(); twist.axis = "X";
twist.keyframes = [{ time: 0, angle: -120 }, { time: 12, angle: 0 }, { time: 24, angle: 120 }];
ribbon = new Plane({ width: 2, length: 1, axis: "Z", resolution: 16, material: surface });
ribbon.deformers = [twist];
render.resolution = 256; render.backend = "pathtracing"; render.depth = 2;
setCamera({ eye: [2, 2, 5], target: [0, 0, 0], fov: 38 });
await render(1); await setTime(0);
await capture("deformation-still.png", { samples: 32 });
await capture("deformation-blur.png", { samples: 32, shutter: [0, 24], steps: 8 });
await video("deformation-blur.webm", { start: 0, end: 24, fps: 2, samples: 4, shutter: [0, 2], steps: 2 });`);
    await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
    await clickScriptExecution(page, 'apply');
    await expect(e.status).toHaveText('Script exécuté.', { timeout: 360_000 });
    await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(3);
    const still = downloads.find(download => download.suggestedFilename() === 'deformation-still.png')!;
    const blur = downloads.find(download => download.suggestedFilename() === 'deformation-blur.png')!;
    const [stillPath, blurPath] = await Promise.all([still.path(), blur.path()]);
    expect(stillPath).not.toBeNull();
    expect(blurPath).not.toBeNull();
    const [first, second] = await Promise.all([readFile(stillPath!), readFile(blurPath!)]);
    expect((await imageDifference(page, first, second)).mean).toBeGreaterThan(0.1);
    const video = downloads.find(download => download.suggestedFilename() === 'deformation-blur.webm');
    expect(video).toBeDefined();
    expect((await readFile((await video!.path())!)).length).toBeGreaterThan(100);
  } finally {
    await browser.close();
  }
});

test('exporte une animation en vidéo lisible avec des images différentes', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ acceptDownloads: true });
  try {
    await page.goto(baseURL!);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="script"]');
    const e = editor(page);
    await setScript(e, `
surface = new StandardSurface(); surface.base_color = [0.2, 0.4, 0.8];
twist = new Twist(); twist.axis = "X";
twist.keyframes = [{ time: 0, angle: -120 }, { time: 24, angle: 120 }];
ribbon = new Plane({ width: 2, length: 1, axis: "Z", resolution: 16, material: surface });
ribbon.deformers = [twist];
render.resolution = 256; render.backend = "raster";
setCamera({ eye: [2, 2, 5], target: [0, 0, 0], fov: 38 });
await render(1); await setTime(12);
await video("animation.mp4", { start: 0, end: 24, fps: 8 });`);
    await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
    const downloadPromise = page.waitForEvent('download', { timeout: 180_000 });
    await clickScriptExecution(page, 'apply');
    const download = await downloadPromise;
    await expect(e.status).toHaveText('Script exécuté.', { timeout: 180_000 });
    expect(download.suggestedFilename()).toBe('animation.mp4');
    const path = await download.path();
    expect(path).not.toBeNull();
    const data = await readFile(path!);
    const result = await page.evaluate(async bytes => {
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'video/mp4' }));
      try {
        const video = document.createElement('video');
        video.muted = true;
        video.src = url;
        await new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve();
          video.onerror = () => reject(new Error('Cannot decode exported video.'));
        });
        video.currentTime = Math.min(0.01, video.duration / 2);
        await new Promise<void>((resolve, reject) => {
          video.onseeked = () => resolve();
          video.onerror = () => reject(new Error('Cannot seek exported video.'));
        });
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext('2d')!;
        context.drawImage(video, 0, 0);
        const first = context.getImageData(0, 0, canvas.width, canvas.height).data;
        video.currentTime = video.duration * 0.75;
        await new Promise<void>((resolve, reject) => {
          video.onseeked = () => resolve();
          video.onerror = () => reject(new Error('Cannot seek exported video.'));
        });
        context.drawImage(video, 0, 0);
        const last = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let difference = 0;
        for (let i = 0; i < first.length; i++) difference += Math.abs(first[i]! - last[i]!);
        return { duration: video.duration, width: canvas.width, height: canvas.height, difference: difference / first.length };
      } finally {
        URL.revokeObjectURL(url);
      }
    }, [...data]);
    expect(result.duration).toBeCloseTo(1, 1);
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
    expect(result.difference).toBeGreaterThan(0.1);
  } finally {
    await browser.close();
  }
});

test('préserve le script modifié et les instructions non représentables', async ({ page }) => {
  const e = await openEditor(page);
  const example = (await readFile(join('examples', 'scripts', 'p30bis-graphe-scene.js'), 'utf8')).replace(/\r\n/g, '\n');
  await setScript(e, example);
  await expect(e.status).toContainText('Script valide');
  await openGraphs(page);
  await page.getByTestId('script-tab-scene-graph').click();
  await page.getByTestId('script-to-scene-graph').click();
  await expect(page.getByTestId('scene-graph-summary')).toContainText('Graphe éditable');
  const changedScene = example.replace('render.resolution = 256;', 'render.resolution = 512;');
  await setScript(e, changedScene);
  await openSceneGraph(page);
  await page.getByTestId('scene-graph-to-script').click();
  await expect(page.getByTestId('scene-graph-error')).toContainText('Le script a changé');
  await expectScript(e, changedScene);

  const unsupported = changedScene.replace('await render(16);', 'if (true) { log("non converti"); }');
  await setScript(e, unsupported);
  await openSceneGraph(page);
  await page.getByTestId('script-to-scene-graph').click();
  await expect(page.getByTestId('scene-graph-summary')).toContainText('lecture seule');
  await expectScript(e, unsupported);
  await openSceneGraph(page);
  await page.getByTestId('scene-graph-to-script').click();
  await expectScript(e, unsupported);
});

test('IntelliSense propose les nœuds et leurs entrées/sorties issues des NodeDefs', async ({ page }, info) => {
  const e = await openEditor(page);
  await e.code.click();
  await e.code.press('Control+A');
  await e.code.press('Delete');

  await type(page, info, 'img = new Ima');
  await expect(e.completions).toBeVisible();
  await expect(e.completions.getByRole('option').first()).toContainText('Image');
  await pause(page, info);
  await acceptCompletion(page);
  await expect.poll(() => scriptOf(e)).toBe('img = new Image()');
  await page.keyboard.press('End');

  await type(page, info, ';\nimg.');
  await expect(e.completions.getByRole('option').first()).toContainText('file');
  await expect(e.completions).toContainText('entrée filename');
  await pause(page, info);
  await type(page, info, 'fi');
  await acceptCompletion(page);
  await type(page, info, ' = "wood.jpg";\nsurface = new StandardSurface();\nsurface.base_c');
  await expect(e.completions.getByRole('option').first()).toContainText('base_color');
  await pause(page, info);
  await acceptCompletion(page);

  await type(page, info, ' = img.');
  await expect(e.completions.getByRole('option').first()).toContainText('out');
  await expect(e.completions.getByRole('option').first()).toContainText('sortie color3');
  await pause(page, info);
  await acceptCompletion(page);
  await type(page, info, ';');

  await expect.poll(() => scriptOf(e)).toBe('img = new Image();\nimg.file = "wood.jpg";\nsurface = new StandardSurface();\nsurface.base_color = img.out;');
  await expect(e.status).toContainText('Script valide : 2 nœuds');
  await pause(page, info, 2500);
});

test('les helpers modifient couleur, booléen, entier et flottant', async ({ page }, info) => {
  const e = await openEditor(page);

  await caretOn(e, 'blend.fg');
  await expect(e.helper).toContainText('blend.fg : color3');
  const color = e.helper.getByTestId('helper-color');
  await expect(color).toHaveValue('#cc591a');
  await pause(page, info);
  await color.fill('#00ff00');
  await expectCode(e, 'blend.fg = [0, 1, 0];');
  await pause(page, info);

  await caretOn(e, 'surface.thin_walled');
  await expect(e.helper).toContainText('surface.thin_walled : boolean');
  await e.helper.getByTestId('helper-boolean').check();
  await expectCode(e, 'surface.thin_walled = true;');
  await pause(page, info);

  await caretOn(e, 'noise.octaves');
  await expect(e.helper).toContainText('noise.octaves : integer');
  await e.helper.getByTestId('helper-number').fill('6');
  await expectCode(e, 'noise.octaves = 6;');
  await pause(page, info);

  await caretOn(e, 'surface.specular_roughness');
  await expect(e.helper).toContainText('surface.specular_roughness : float');
  await e.helper.getByTestId('helper-range').fill('0.75');
  await expectCode(e, 'surface.specular_roughness = 0.75;');
  await expect(e.status).toContainText('Script valide');
  await pause(page, info, 2500);
});

test('convertit le script en XML MaterialX et le XML en script', async ({ page }, info) => {
  const e = await openEditor(page);

  await e.panel.getByTestId('script-to-xml').click();
  await expect(e.xml).toHaveValue(/<fractal3d name="noise" type="float" nodedef="ND_fractal3d_float">/);
  await expect(e.xml).toHaveValue(/<input name="mix" type="float" nodename="noise" \/>/);
  await expect(e.xml).toHaveValue(/<standard_surface name="surface" type="surfaceshader">/);
  await expect(e.xml).toHaveValue(/<surfacematerial name="material" type="material">/);
  await pause(page, info, 3000);

  const xml = await e.xml.inputValue();
  await e.xml.fill(xml.replace('<input name="octaves" type="integer" value="4" />', '<input name="octaves" type="integer" value="7" />'));
  await page.locator('#script-results-panel [data-action="from-xml"]').click();
  await expect(e.status).toContainText('Script généré');
  await expectCode(e, 'noise.octaves = 7;');
  await expectCode(e, 'material = new Surfacematerial();');
  await expectCode(e, 'material.surfaceshader = surface.out;');
  await expect(e.highlight.locator('.tok-node')).toContainText(['Surfacematerial']);
  await pause(page, info, 3000);

  await e.xml.fill('<materialx version="1.39"><bogus name="x" type="float" /></materialx>');
  await page.locator('#script-results-panel [data-action="from-xml"]').click();
  await expect(e.status).toContainText('Unknown node type <bogus>');
  await pause(page, info);
});

test('convertit le matériau courant (avec nodegraph) en script sans changer le rendu', async ({ page }, info) => {
  test.setTimeout(300_000);
  await page.goto(`${SOURCE_SCENE}&openpbr=./scenes/mtlx-library/Examples/StandardSurface/standard_surface_brick_procedural.mtlx`);
  const webgpu = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  test.skip(!webgpu, 'WebGPU indisponible dans ce navigateur.');
  await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
  await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
  await page.waitForTimeout(3000);
  const before = await page.locator('#view').screenshot();

  await tapMobileNavigation(page, '[data-panel="script"]');
  const e = editor(page);
  await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
  await e.panel.getByTestId('script-from-material').click();
  await expect(e.status).toHaveText('Script généré depuis le matériau de l’objet sélectionné.');
  await expectCode(e, 'M_BrickPattern = new Surfacematerial();');
  await expectCode(e, 'node_convert_1.in = 3;');
  await openResults(page);
  await page.getByTestId('script-tab-xml').click();
  await expect(e.xml).toHaveValue(/<surfacematerial name="M_BrickPattern" type="material">/);
  await pause(page, info, 3000);

  await clickScriptExecution(page, 'apply');
  await expect(e.status).toHaveText('Matériau appliqué.', { timeout: 180_000 });
  await page.getByRole('button', { name: 'Close Script', exact: true }).click();
  await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
  await page.waitForTimeout(3000);
  const difference = await imageDifference(page, before, await page.locator('#view').screenshot());
  console.log(`rendu avant/après : écart moyen ${difference.mean.toFixed(4)}, max ${difference.max}`);
  expect(difference.mean).toBeLessThan(0.5);
});

test('Scene and project propose les scripts de scène, sans liste dans le scripting', async ({ page }) => {
  test.setTimeout(180_000);
  const code = 'new Cube(); render.backend = "raster"; render.resolution = 128; await render(1); log("scene-picker-autostart");';
  await page.route('**/examples/scripts/egypte-stele-gros-plan.js?*', route => route.fulfill({
    contentType: 'application/javascript', body: `export default ${JSON.stringify(code)};`,
  }));
  const e = await openEditor(page);
  await expect(e.panel.getByTestId('script-examples')).toHaveCount(0);
  await page.locator('#scene-project-button').click();
  const menu = page.locator('#scene-creation-script');
  await expect(menu).toBeVisible();
  await expect(page.locator('#scene-creation-run')).toHaveCount(0);
  const options = menu.locator('option:not([value=""])');
  const labels = await options.allTextContents();
  expect(labels).toContain('egypte-stele.js');
  expect(labels).toContain('egypte-stele-gros-plan.js');
  await menu.selectOption({ label: 'egypte-stele-gros-plan.js' });
  await expect(page.locator('#canvas-container')).toBeVisible();
  await expect(page.locator('#mobile-scene')).not.toBeVisible();
  await expectCode(e, code);
  await page.locator('#scene-project-button').click();
  await expect(menu).toBeEnabled();
  await expect(menu).toBeVisible();
  // Running the scene script needs the WebGPU viewer.
  test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans ce navigateur.');
  // The console lives in the script results dialog, reachable once the editor is shown again.
  await tapMobileNavigation(page, '[data-panel="script"]');
  await openResults(page);
  await expect(page.getByTestId('script-console')).toContainText('scene-picker-autostart', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Close Script results' }).click();
  await expectCode(e, code);
  await expect(e.panel.getByTestId('script-examples')).toHaveCount(0);
});

test('pilote le viewer depuis un script : scène, rendu, matériau conditionnel', async ({ page }, info) => {
  test.setTimeout(300_000);
  await page.goto('/');
  const webgpu = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  test.skip(!webgpu, 'WebGPU indisponible dans ce navigateur.');
  await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
  await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });
  await tapMobileNavigation(page, '[data-panel="script"]');
  const e = editor(page);
  await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
  await setScript(e, `await scene("${SOURCE_SCENE.replace('/?entry=', '')}");
render.backend = "pathtracing";
render.depth = 4;
n = new Fractal3d("float");
surface = new StandardSurface();
surface.base_color = n.out > 0 ? [0.9, 0.2, 0.1] : [0.1, 0.2, 0.9];
surface.specular_roughness = Math.abs(n.out) * 0.5 + 0.2;
await assign(objects()[0], surface);
await render(4);`);
  await expect(e.status).toContainText('5 commandes viewer', { timeout: 30_000 });
  await pause(page, info);
  await clickScriptExecution(page, 'apply');
  await expect(e.status).toHaveText('Script exécuté.', { timeout: 240_000 });
  await expect(e.xml).toHaveValue(/<ifgreater name="ifgreater" type="color3">/);
  await expect(e.xml).toHaveValue(/<absval name="absval" type="float">/);
  await expect(page.locator('#pathtracing-spp')).toBeVisible();
  await page.getByRole('button', { name: 'Close Script', exact: true }).click();
  await pause(page, info, 4000);
});

test('applique le matériau scripté à l’objet sélectionné', async ({ page }, info) => {
  test.setTimeout(240_000);
  await page.goto(SOURCE_SCENE);
  const webgpu = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  test.skip(!webgpu, 'WebGPU indisponible dans ce navigateur.');
  await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
  await expect(page.locator('#busy-indicator')).toBeHidden({ timeout: 120_000 });

  await tapMobileNavigation(page, '[data-panel="script"]');
  const e = editor(page);
  await expect(e.status).toContainText('Script valide', { timeout: 30_000 });
  await caretOn(e, 'blend.fg');
  await e.helper.getByTestId('helper-color').fill('#20c040');
  await pause(page, info);
  await clickScriptExecution(page, 'apply');
  await expect(e.status).toHaveText('Matériau appliqué.', { timeout: 180_000 });
  await expect(page.locator('#status')).toBeHidden();
  await page.getByRole('button', { name: 'Close Script', exact: true }).click();
  await pause(page, info, 5000);
  await info.attach('rendu', { body: await page.locator('#view').screenshot(), contentType: 'image/png' });
});
