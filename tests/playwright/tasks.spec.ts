import { chromium, expect, test } from '@playwright/test';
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
  await expect(page.locator('.task-card').filter({ hasText: 'Rendu interactif' })).toContainText('En cours');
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
    await page.locator('#workflow-create').click();
    const editor = page.locator('#script-editor-panel');
    await expect(editor).toBeVisible();
    await editor.getByTestId('script-remote').locator('summary').click();
    await editor.getByTestId('script-remote-url').fill('http://localhost:8787/');
    await editor.getByTestId('script-remote-run').click();
    await page.locator('#open-tasks').click();
    const task = page.locator('.task-card').filter({ hasText: 'Script de rendu distant' }).first();
    await expect(task).toContainText('En attente');
    await expect(task).toContainText('2 avant');
    await expect(task.getByRole('button', { name: 'Pause' })).toHaveCount(0);
    await page.evaluate(() => (window as typeof window & { taskSend(event: string, value: object): void }).taskSend('status', { stage: 'running' }));
    await expect(task).toContainText('En cours');
    await task.getByRole('button', { name: 'Pause' }).click();
    await expect(task).toContainText('En pause');
    await task.getByRole('button', { name: 'Reprendre' }).click();
    await expect(task).toContainText('En cours');
    await page.evaluate(() => (window as typeof window & { taskRejectPause(value: boolean): void }).taskRejectPause(true));
    await task.getByRole('button', { name: 'Pause' }).click();
    await expect(task).toContainText('Commande distante impossible');
    await expect(task).toContainText('En cours');
    const download = page.waitForEvent('download');
    await page.evaluate(() => (window as typeof window & { taskSend(event: string, value: object): void })
      .taskSend('file', { name: 'result.txt', data: btoa('result') }));
    expect((await download).suggestedFilename()).toBe('result.txt');
    await expect(task).toContainText('En cours');
    await page.evaluate(() => (window as typeof window & { taskSend(event: string, value: object): void }).taskSend('done', { ok: true }));
    await expect(task).toContainText('Terminé');
    await expect(task).toContainText('1 fichier(s) reçus');
    await page.locator('[data-tasks-close]').click();

    await editor.getByTestId('script-remote-run').click();
    await page.locator('#open-tasks').click();
    const disconnected = page.locator('.task-card').filter({ hasText: 'Script de rendu distant' }).first();
    await expect(disconnected).toContainText('En attente');
    await page.evaluate(() => (window as typeof window & { taskDisconnect(): void }).taskDisconnect());
    await expect(disconnected).toContainText('En erreur');
    await expect(disconnected).toContainText('Connexion au serveur de rendu interrompue');
    await expect(disconnected).toContainText('aucune reprise distante');
    await page.locator('[data-tasks-close]').click();

    await editor.getByTestId('script-remote-run').click();
    await page.locator('#open-tasks').click();
    const cancelled = page.locator('.task-card').filter({ hasText: 'Script de rendu distant' }).first();
    await expect(cancelled).toContainText('En attente');
    await cancelled.getByRole('button', { name: 'Arrêter' }).click();
    await expect(cancelled).toContainText('Arrêté');
  } finally {
    await browser.close();
  }
});
