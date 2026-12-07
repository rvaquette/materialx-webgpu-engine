import { chromium, expect, test } from '@playwright/test';
import { tapMobileNavigation } from './mobile-navigation.ts';
import { readFileSync } from 'node:fs';

test('task history retains the interactive task and never revives completed jobs', async ({ page }) => {
  const html = readFileSync('index.html', 'utf8');
  const dialog = html.match(/<dialog id="tasks-dialog"[\s\S]*?<\/dialog>/)?.[0];
  if (!dialog) throw new Error('Task dialog missing');
  await page.route('**/__task_history_test__', route => route.fulfill({
    contentType: 'text/html', body: `<!doctype html><button id="open-tasks">Tâches</button>${dialog}`,
  }));
  await page.goto('/__task_history_test__');
  await page.evaluate(async () => {
    const { TaskCenter } = await (new Function('return import("/src/ui/tasks.ts")')() as Promise<typeof import('../../src/ui/tasks.ts')>);
    const center = new TaskCenter(document.querySelector<HTMLDialogElement>('#tasks-dialog')!, [document.querySelector<HTMLButtonElement>('#open-tasks')!]);
    const interactive = center.create('Rendu interactif', '', true);
    interactive.update({ state: 'finished' });
    for (let i = 0; i < 105; i++) {
      const task = center.create(`Export ${i}`, '');
      task.update({ state: 'finished', result: 'Résultat prêt.' });
      task.update({ state: 'running', result: 'Trop tard.' });
    }
    interactive.update({ state: 'running' });
  });
  await page.locator('#open-tasks').click();
  await expect(page.locator('.task-card')).toHaveCount(100);
  await expect(page.locator('.task-card').filter({ hasText: 'Rendu interactif' })).toContainText('Running');
  await expect(page.locator('.task-card').filter({ hasText: 'Export 104' })).toContainText('Résultat prêt.');
  await expect(page.locator('.task-card').filter({ hasText: 'Trop tard.' })).toHaveCount(0);
});

test('remote task follows server events, controls, results and disconnection', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window);
    let stream: ReadableStreamDefaultController<Uint8Array>;
    let rejectPause = false;
    const send = (event: string, value: object): void => {
      stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`));
    };
    Object.assign(window, {
      taskSend: send,
      taskDisconnect: () => stream.close(),
      taskRejectPause: (value: boolean) => { rejectPause = value; },
    });
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin !== 'http://localhost:8787') return nativeFetch(input, init);
      if (url.pathname === '/jobs') {
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            send('job', { id: 'test-job' });
            send('status', { stage: 'queued', position: 2 });
          },
        }), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (url.pathname.endsWith('/pause') && rejectPause) return new Response('refus', { status: 409 });
      if (url.pathname.endsWith('/pause')) send('status', { stage: 'paused' });
      else if (url.pathname.endsWith('/resume')) send('status', { stage: 'running' });
      else if (url.pathname.endsWith('/cancel')) send('done', { ok: false, message: 'Cancelled by the client.' });
      return new Response('{}', { status: 200 });
    };
  });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    const showRender = async () => {
      await tapMobileNavigation(page, '[data-panel="render"]');
    };
    const showRemote = async () => { await showRender(); await page.locator('#render-remote').click(); };
    const showTasks = async () => { await showRender(); await page.locator('#render-tasks').click(); };
    await showRemote();
    const remote = page.locator('#script-remote-panel');
    await remote.getByTestId('script-remote-settings').click();
    await page.locator('#view-render-settings').getByTestId('script-remote-url').fill('http://localhost:8787/');
    await page.keyboard.press('Escape');
    await remote.getByTestId('script-remote-run').click();
    await showTasks();
    const task = page.locator('.task-card').filter({ hasText: 'Script de rendu distant' }).first();
    await expect(task).toContainText('Queued');
    await expect(task).toContainText('2 avant');
    await expect(task.getByRole('button', { name: 'Pause' })).toHaveCount(0);
    await page.evaluate(() => (window as typeof window & { taskSend(event: string, value: object): void }).taskSend('status', { stage: 'running' }));
    await expect(task).toContainText('Running');
    await task.getByRole('button', { name: 'Pause' }).click();
    await expect(task).toContainText('Paused');
    await task.getByRole('button', { name: 'Reprendre' }).click();
    await expect(task).toContainText('Running');
    await page.evaluate(() => (window as typeof window & { taskRejectPause(value: boolean): void }).taskRejectPause(true));
    await task.getByRole('button', { name: 'Pause' }).click();
    await expect(task).toContainText('Commande distante impossible');
    await expect(task).toContainText('Running');
    const download = page.waitForEvent('download');
    await page.evaluate(() => (window as typeof window & { taskSend(event: string, value: object): void })
      .taskSend('file', { name: 'result.txt', data: btoa('result') }));
    expect((await download).suggestedFilename()).toBe('result.txt');
    await expect(task).toContainText('Running');
    await page.evaluate(() => (window as typeof window & { taskSend(event: string, value: object): void }).taskSend('done', { ok: true }));
    await expect(task).toContainText('Finished');
    await expect(task).toContainText('1 fichier(s) reçus');
    await page.locator('[data-tasks-close]').click();

    await showRemote();
    await remote.getByTestId('script-remote-run').click();
    await showTasks();
    const disconnected = page.locator('.task-card').filter({ hasText: 'Script de rendu distant' }).first();
    await expect(disconnected).toContainText('Queued');
    await page.evaluate(() => (window as typeof window & { taskDisconnect(): void }).taskDisconnect());
    await expect(disconnected).toContainText('Error');
    await expect(disconnected).toContainText('Connexion au serveur de rendu interrompue');
    await expect(disconnected).toContainText('aucune reprise distante');
    await page.locator('[data-tasks-close]').click();

    await showRemote();
    await remote.getByTestId('script-remote-run').click();
    await showTasks();
    const cancelled = page.locator('.task-card').filter({ hasText: 'Script de rendu distant' }).first();
    await expect(cancelled).toContainText('Queued');
    await cancelled.getByRole('button', { name: 'Arrêter' }).click();
    await expect(cancelled).toContainText('Stopped');
  } finally {
    await browser.close();
  }
});
