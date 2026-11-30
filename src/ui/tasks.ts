export type TaskState = 'queued' | 'running' | 'paused' | 'finished' | 'stopped' | 'error';

export interface TaskAction {
  label: string;
  run(): void | Promise<void>;
}

export interface TaskUpdate {
  state?: TaskState;
  progress?: string;
  result?: string;
  actions?: readonly TaskAction[];
}

export interface TaskHandle {
  update(update: TaskUpdate): void;
}

const labels: Record<TaskState, string> = {
  queued: 'En attente', running: 'En cours', paused: 'En pause',
  finished: 'Terminé', stopped: 'Arrêté', error: 'En erreur',
};
const terminal = (state: TaskState): boolean => state === 'finished' || state === 'stopped' || state === 'error';

/** Per-page task history; it does not persist scripts, credentials or result files. */
export class TaskCenter {
  readonly #list: HTMLElement;
  readonly #empty: HTMLElement;
  readonly #entries: { state: TaskState; element: HTMLElement; keep: boolean }[] = [];

  constructor(dialog: HTMLDialogElement, buttons: readonly HTMLButtonElement[]) {
    const list = dialog.querySelector<HTMLElement>('[data-tasks-list]');
    const empty = dialog.querySelector<HTMLElement>('[data-tasks-empty]');
    const close = dialog.querySelector<HTMLButtonElement>('[data-tasks-close]');
    if (!list || !empty || !close) throw new Error('Vue des tâches manquante.');
    this.#list = list;
    this.#empty = empty;
    for (const button of buttons) button.addEventListener('click', () => { if (!dialog.open) dialog.showModal(); });
    close.addEventListener('click', () => dialog.close());
  }

  create(title: string, details: string, reversible = false): TaskHandle {
    const element = document.createElement('article');
    element.className = 'task-card';
    const heading = document.createElement('h3');
    const state = document.createElement('strong');
    const progress = document.createElement('p');
    const result = document.createElement('p');
    const explanation = document.createElement('p');
    const error = document.createElement('p');
    const actions = document.createElement('div');
    heading.textContent = title;
    state.setAttribute('aria-live', 'polite');
    result.setAttribute('role', 'status');
    explanation.textContent = details;
    error.setAttribute('role', 'alert');
    actions.className = 'task-actions';
    element.append(heading, state, progress, result, explanation, error, actions);
    this.#list.prepend(element);
    this.#empty.hidden = true;
    const entry = { state: 'queued' as TaskState, element, keep: reversible };
    this.#entries.unshift(entry);
    // Keep active jobs even when the history exceeds the limit.
    while (this.#entries.length > 100) {
      let index = this.#entries.length - 1;
      while (index >= 0 && (!terminal(this.#entries[index]!.state) || this.#entries[index]!.keep || this.#entries[index] === entry)) index--;
      if (index < 0) break;
      this.#entries.splice(index, 1)[0]!.element.remove();
    }
    let currentActions: readonly TaskAction[] = [];
    let actionKey = '';
    let actionPending = false;
    const drawActions = (): void => {
      const key = `${actionPending}:${currentActions.map(action => action.label).join('\0')}`;
      if (key === actionKey) return;
      actionKey = key;
      actions.replaceChildren(...currentActions.map(action => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = action.label;
        button.disabled = actionPending;
        button.addEventListener('click', () => {
          if (actionPending) return;
          actionPending = true;
          error.textContent = '';
          drawActions();
          void Promise.resolve().then(() => action.run()).catch((reason: unknown) => {
            error.textContent = `Commande impossible : ${reason instanceof Error ? reason.message : String(reason)}`;
          }).finally(() => { actionPending = false; drawActions(); });
        });
        return button;
      }));
    };
    const update = (change: TaskUpdate): void => {
      if (!reversible && terminal(entry.state)) return;
      if (change.state !== undefined) entry.state = change.state;
      if (state.textContent !== labels[entry.state]) state.textContent = labels[entry.state];
      if (change.progress !== undefined) progress.textContent = change.progress;
      if (change.result !== undefined) result.textContent = change.result;
      if (change.actions !== undefined) currentActions = change.actions;
      if (!reversible && terminal(entry.state)) currentActions = [];
      drawActions();
    };
    update({});
    return { update };
  }
}
