import { InteractiveViewer } from './render/viewer.ts';
import { parseMaterialXXml } from './materialx/xml.ts';
import { SCENE_CATALOG, SOURCE_SCENE_CATALOG } from './scene/scene-catalog.ts';
import { MATERIAL_CATALOG } from './scene/material-catalog.ts';
import { resolveSceneAssetEntry, scriptSceneAssetPath, SCENE_ASSET_BASE_URL } from './scene/scene-asset-url.ts';
import { setMaterialGraphPresenter, showMaterialGraph } from './material-graph-diagram.ts';
import { bindMaterialLibrary } from './material-library.ts';
import { sceneDeviceDescriptor } from './gpu/device.ts';
import { parseResolution, resolutionSize, VIEWER_RESOLUTIONS, type ViewerResolution } from './render/resolutions.ts';
import type { ViewerUiState, ViewerUiActions } from './viewer-ui.ts';
import type { LocalGltfScene } from './scene/local-gltf.ts';
import { downloadDisplayedAovPng, downloadPathTraceAovPfm, encodePathTraceAovPfm } from './render/aov-export.ts';
import { attachScriptEditor, type ScriptEditorAttachment, type ScriptRunControl } from './materialx/script-editor.ts';
import type { LoadedSceneGraphHost } from './materialx/loaded-scene-graph.ts';
import { NODE_REFERENCE_EVENT, type NodeReferenceRequest } from './materialx/node-reference.ts';
import { NodeReferencePanel } from './materialx/node-reference-panel.ts';
import { createScriptFunctionsPanel } from './materialx/script-functions-panel.ts';
import { nodePreviewScript } from './materialx/node-preview.ts';
import { FAST_MATERIAL_PREVIEW_SIZE } from './render/material-preview.ts';
import { isBakeableGraphOutputType } from './materialx/bake.ts';
import { activityButton } from './ui/layout.ts';
import { icon, setIconButton } from './ui/icons.ts';
import { Workbench } from './ui/workbench.ts';
import { describeInteractiveRender, interactiveTaskState, RenderControls } from './ui/render-controls.ts';
import { TaskCenter, type TaskHandle } from './ui/tasks.ts';
import { createRenderSettingsPanel, RenderSettingsPanel, renderPreset, type RenderPreset } from './ui/render-settings.ts';
import { loadScriptLibrary, runScript, ScriptError, toXml, type ScriptButton, type ScriptHost, type ScriptStats } from './materialx/script-api.ts';
import type { ViewClickEvent } from './scene/orbit-camera.ts';
import { downloadBlob } from './assets/download.ts';
import { DiagnosticJournal } from './diagnostics/journal.ts';
import type { ResolvedGraph } from './materialx/graph.ts';
import { captureRgba, type RgbaCapture } from './gpu/capture.ts';
import { describeGpuCapabilities, isMobileGpu } from './gpu/capabilities.ts';
import type { PathTraceView } from './render/pathtracing/display.ts';
import type { SceneLoadOptions } from './render/usd-scene-assets.ts';
import { identifyLightingSource, lightingPreset } from './render/lighting-presets.ts';
import { captureTurntable } from './render/turntable.ts';
import { decodeProject, encodeProject, projectCamera, restoreCamera, type Project } from './project.ts';
import type { ScriptStage } from './materialx/script-api.ts';
import { History } from './history.ts';
import { DEFAULT_IMAGE_SHADER } from './materialx/engine-shaders.ts';
import { schedulePlaybackFrames } from './ui/playback.ts';
import { bindViewClicks, bindViewSelection } from './ui/view-selection.ts';
import { bindExportAssistant, fileNameIssue, MAX_VIDEO_FRAMES } from './ui/export-assistant.ts';
import { localCameraKey, readSceneCamera, saveSceneCamera, scriptCameraKey } from './scene/camera-storage.ts';
import {
  cameraPose, copyCameraPose, focusCameraPoseOnBounds, removeCameraKeyframe, sampleCameraKeyframes,
  upsertCameraKeyframe, upsertCameraView,
  type CameraKeyframe, type CameraPose, type CameraView,
} from './scene/camera-timeline.ts';
import {
  ENDLESS_SOUND_SECONDS, MAX_SOUND_SECONDS, renderSoundShaderAudio, SOUND_LISTENER_RATE, SOUND_ROOM_SECONDS, soundListener, soundShaderEnd,
  soundShaderRenderer, SoundShaderPlayback, type SoundListener, type SoundRoomImpulse, type SoundShaderDefinition, type SoundVector,
} from './music/sound-shader.ts';
import type { RoomResponse } from './music/room-acoustics.ts';

/** In-memory entry of the scene built by a script's primitives (never fetched). */
const scriptStageEntry = (): string => new URL('./__script_stage__/scene.usda', document.baseURI).href;

let ui: ViewerUiState | undefined;
let statusIsError = false;
let viewStatusOutput: HTMLElement | undefined;
let cameraStatusOutput: HTMLOutputElement | undefined;
let exportProgress: ((message: string) => void) | undefined;
let scriptVideoTask: TaskHandle | undefined;
/** Frame being encoded by the script `video()` command, reported to the runner through __mxProgress. */
let videoProgress: { name: string; frame: number; count: number; elapsedSeconds: number } | undefined;

function setDiagnostics(kind: 'shader' | 'import', text: string): void {
  const messages = document.getElementById(`${kind}-messages`);
  if (messages) messages.textContent = text;
  const panel = document.getElementById(`${kind}-diagnostics`);
  if (panel) panel.hidden = !text;
}

function showBusy(busy: boolean): void {
  const indicator = document.getElementById('busy-indicator');
  if (indicator) indicator.hidden = !busy;
  document.getElementById('view')?.setAttribute('aria-busy', String(busy));
}

function setBusyMessage(text: string): void {
  exportProgress?.(text);
  if (text) scriptVideoTask?.update({ progress: text });
  const indicator = document.getElementById('busy-indicator');
  if (indicator && text) indicator.textContent = text;
  if (ui) ui.busyMessage = text;
}

function setStatus(text: string, error = true): void {
  statusIsError = error && text.length > 0;
  if (ui) ui.error = statusIsError ? text : '';
  if (!statusIsError) setBusyMessage(text);
  const output = viewStatusOutput ?? document.getElementById('status');
  if (output) { output.textContent = text; output.hidden = !statusIsError; }
  if (cameraStatusOutput) cameraStatusOutput.textContent = statusIsError ? text : '';
  if (statusIsError) showBusy(false);
}

async function main(): Promise<void> {
  const renderPanel = createRenderSettingsPanel();
  const remoteSettingsContainer = document.createElement('section');
  remoteSettingsContainer.className = 'mx-script-panel';
  remoteSettingsContainer.setAttribute('aria-label', 'Remote render settings');
  const renderTasks = renderPanel.querySelector<HTMLButtonElement>('#render-tasks')!;
  const renderExport = renderPanel.querySelector<HTMLButtonElement>('#render-export')!;
  const tasks = new TaskCenter(
    document.querySelector<HTMLDialogElement>('#tasks-dialog')!,
    [document.querySelector<HTMLButtonElement>('#open-tasks')!, renderTasks],
  );
  let scriptRenderTask: TaskHandle | undefined;
  const scriptOperation = async <T>(title: string, details: string, action: () => Promise<T>, signal?: AbortSignal,
    track?: (task: TaskHandle | undefined) => void, success = 'Fichier enregistré ou téléchargement lancé.'): Promise<T> => {
    const task = tasks.create(title, details);
    track?.(task);
    task.update({ state: 'running', progress: 'En cours…' });
    try {
      const result = await action();
      task.update({ state: 'finished', progress: '', result: success });
      return result;
    } catch (error) {
      task.update({ state: signal?.aborted ? 'stopped' : 'error', progress: '',
        result: signal?.aborted ? 'Arrêté.' : error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      track?.(undefined);
    }
  };
  // The script editor works without WebGPU; applying a material needs the viewer.
  let applyScriptMaterial: ((xml: string) => Promise<void>) | undefined;
  let selectedMaterial: (() => { graph: ResolvedGraph; name: string }) | undefined;
  let viewerHost: ScriptHost | undefined;
  let resolveViewerHost!: () => void;
  /** Resolved once the WebGPU viewer can run scene commands; rejected when it cannot start. */
  const viewerHostReady = new Promise<void>((resolve, reject) => {
    resolveViewerHost = resolve;
    failViewerHost = reject;
  });
  viewerHostReady.catch(() => {});
  /** Interactive script sessions (onFrame/onKey/onClick/addButton) in progress. */
  let scriptInteractive = 0;
  /** Running interactive session: clicks over the view and presses on the script's buttons. */
  let scriptClick: ((event: ViewClickEvent) => void) | undefined;
  let scriptButtonPress: ((id: number, value?: string) => void) | undefined;
  let loadedSceneGraphHost: LoadedSceneGraphHost | undefined;
  let refreshLoadedSceneGraph = (): void => {};
  let namedCameraViews: CameraView[] = [];
  let cameraKeyframes: CameraKeyframe[] = [];
  let sceneRevision = 0;
  let soundtrack: SoundShaderDefinition | undefined;
  let soundtrackPlayback: SoundShaderPlayback | undefined;
  // Kept across scenes: the timeline's sound button silences the soundtrack without stopping playback.
  let soundtrackMuted = false;
  let turntableController: AbortController | undefined;
  // Replaced once the UI state exists (state is declared further down): a soundtrack gives the scene a playable clock.
  let refreshSoundTimeline = (): void => {};
  // Sounds are heard from the camera: along its keyframes (sampled at 60 Hz), else where it is now.
  let listenerCache: { keys: CameraKeyframe[]; timeCodes: number; listener: SoundListener } | undefined;
  function soundtrackListener(): SoundListener {
    const timeCodes = state.animation?.timeline?.timeCodesPerSecond ?? 24;
    if (cameraKeyframes.length < 2) {
      const pose = activeCameraPose();
      return soundListener([{ eye: pose.eye, target: pose.target }]);
    }
    if (listenerCache?.keys !== cameraKeyframes || listenerCache.timeCodes !== timeCodes) {
      const end = Math.min(MAX_SOUND_SECONDS, Math.max(0, cameraKeyframes.at(-1)!.time / timeCodes));
      const poses = Array.from({ length: Math.ceil(end * SOUND_LISTENER_RATE) + 1 }, (_, i) =>
        sampleCameraKeyframes(cameraKeyframes, i / SOUND_LISTENER_RATE * timeCodes)!);
      listenerCache = { keys: cameraKeyframes, timeCodes, listener: soundListener(poses.map(pose => ({ eye: pose.eye, target: pose.target }))) };
    }
    return listenerCache.listener;
  }
  // Room acoustics (P49): rays traced over the visible meshes, once per scene revision and placement.
  let roomCache: { key: string; response: Promise<RoomResponse> } | undefined;
  function sceneRoom(options: { source?: SoundVector; listener?: SoundVector; rays?: number; speedOfSound?: number }): Promise<RoomResponse> {
    const pose = activeCameraPose();
    const listener = options.listener ?? pose.eye;
    const forward = [0, 1, 2].map(axis => pose.target[axis]! - pose.eye[axis]!);
    const length = Math.hypot(...forward) || 1;
    // By default the sound plays 1 m in front of the listener.
    const source = options.source ?? [0, 1, 2].map(axis => listener[axis]! + forward[axis]! / length) as unknown as SoundVector;
    const key = JSON.stringify([sceneRevision, source, listener, options.rays, options.speedOfSound]);
    if (roomCache?.key !== key) {
      const meshes = viewer.acousticMeshes();
      roomCache = {
        key,
        response: import('./music/room-acoustics-workers.ts').then(({ traceRoomInWorkers }) => traceRoomInWorkers(meshes, {
          source, listener: [listener[0]!, listener[1]!, listener[2]!],
          ...(options.rays === undefined ? {} : { rays: options.rays }),
          ...(options.speedOfSound === undefined ? {} : { speedOfSound: options.speedOfSound }),
          seconds: SOUND_ROOM_SECONDS,
        })),
      };
      roomCache.response.catch(() => { roomCache = undefined; });
    }
    return roomCache.response;
  }
  /** Impulse response of the scene for a sound setting `room`, heard from the camera. */
  const soundtrackRoom = (sound: SoundShaderDefinition): SoundRoomImpulse => async rate => {
    if (!sound.room) return undefined;
    const response = await sceneRoom({ ...sound.room, ...(sound.speedOfSound === undefined ? {} : { speedOfSound: sound.speedOfSound }) });
    return (await import('./music/room-acoustics.ts')).roomImpulseResponse(response, rate);
  };
  async function replaceSoundtrack(next?: SoundShaderDefinition): Promise<void> {
    // Compiles first: a WGSL error rejects the script's soundtrack() and keeps the current sound.
    if (next) await soundShaderRenderer(currentGpu.device, next);
    const previous = soundtrackPlayback;
    // A script replacing its sound during playback (onKey, buttons) keeps the timeline playing with the new sound.
    const wasPlaying = Boolean(next && state.animation?.playing);
    soundtrackPlayback = undefined;
    soundtrack = next;
    await previous?.close();
    soundtrackPlayback = next
      ? new SoundShaderPlayback(next, () => soundShaderRenderer(currentGpu.device, next),
        error => setStatus(`Echec de la lecture audio : ${error instanceof Error ? error.message : String(error)}`), soundtrackListener,
        soundtrackRoom(next))
      : undefined;
    if (soundtrackPlayback) soundtrackPlayback.muted = soundtrackMuted;
    refreshSoundTimeline();
    if (wasPlaying) actions.play?.(true);
  }
  const readyHost = (): ScriptHost => {
    if (!viewerHost) throw new Error('Le viewer WebGPU n’est pas prêt.');
    if (turntableController) throw new Error('Une capture turntable est en cours.');
    return viewerHost;
  };
  // Queries answer before the viewer is ready so live validation keeps working.
  // Pause/resume of running scripts (editor toolbar, remote render server); wired once the viewer exists.
  const scriptControl: ScriptRunControl = { pause: () => false, resume: () => false, wait: () => undefined };
  const scriptHost: ScriptHost = {
    loadScene: async entry => { await replaceSoundtrack(); await readyHost().loadScene(entry); },
    loadStage: async (stage, source) => { await replaceSoundtrack(); await readyHost().loadStage(stage, source); },
    updateStage: stage => readyHost().updateStage(stage),
    overlayStage: stage => readyHost().overlayStage!(stage),
    sceneRevision: () => sceneRevision,
    objects: () => viewerHost?.objects() ?? [],
    renderSettings: () => viewerHost?.renderSettings() ?? {},
    setRenderSetting: (name, value) => readyHost().setRenderSetting(name, value),
    setEnvironmentShader: settings => readyHost().setEnvironmentShader(settings),
    setImageShader: settings => readyHost().setImageShader(settings),
    setPathTracingView: view => readyHost().setPathTracingView(view),
    assignMaterial: (object, material) => readyHost().assignMaterial(object, material),
    render: samples => scriptOperation(`Rendu du script local${samples ? ` — ${samples} échantillons` : ''}`,
      'La pause et l’arrêt sont commandés depuis la tâche du script ; relancer depuis le script.',
      async () => {
        const host = readyHost();
        const target = viewer;
        const revision = sceneRevision;
        const device = currentGpu.device;
        const result = await host.render(samples);
        await device.queue.onSubmittedWorkDone();
        if (deviceLost || viewer !== target || currentGpu.device !== device || sceneRevision !== revision) {
          throw new Error('Périphérique ou scène changé pendant le rendu.');
        }
        return result;
      }, undefined, task => { scriptRenderTask = task; }, 'Image disponible dans la vue.'),
    saveImage: name => scriptOperation(`Image du script — ${name}`, 'Capture non interruptible ; relancer depuis le script.', () => readyHost().saveImage(name)),
    saveText: (name, text) => scriptOperation(`Fichier du script — ${name}`, 'Export non interruptible ; relancer depuis le script.', () => readyHost().saveText(name, text)),
    objectMaterial: object => viewerHost?.objectMaterial(object),
    stats: () => viewerHost?.stats(),
    waitForStop: timeout => readyHost().waitForStop(timeout),
    capture: (name, options) => scriptOperation(`Capture du script — ${name}`, 'Capture non interruptible ; relancer depuis le script.', () => readyHost().capture(name, options)),
    setSoundtrack: sound => replaceSoundtrack(sound),
    analyzeSound: async sound => (await import('./music/sound-analysis.ts')).soundAnalysis(currentGpu.device, sound),
    roomAcoustics: options => sceneRoom(options),
    video: async (name, options, signal) => {
      const task = tasks.create(`Vidéo du script — ${name}`, 'Arrêter le script pour annuler la vidéo. La relance recommence au début.');
      task.update({ state: 'running', progress: 'Préparation de la vidéo…' });
      const ownsProgress = !scriptVideoTask;
      if (ownsProgress) scriptVideoTask = task;
      try {
        await readyHost().video(name, options, signal);
        task.update({ state: 'finished', progress: '', result: `Fichier ${name} disponible ou téléchargement lancé.` });
      } catch (error) {
        task.update({ state: signal?.aborted ? 'stopped' : 'error', progress: '',
          result: signal?.aborted ? 'Vidéo annulée ; aucun fichier final.' : error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        if (ownsProgress) scriptVideoTask = undefined;
      }
    },
    saveAov: name => scriptOperation(`AOV du script — ${name}`, 'Export non interruptible ; relancer depuis le script.', () => readyHost().saveAov(name)),
    saveDiagnostics: name => readyHost().saveDiagnostics(name),
    diagnostics: () => viewerHost?.diagnostics() ?? [],
    capabilities: () => viewerHost?.capabilities(),
    timeline: () => viewerHost?.timeline(),
    time: () => viewerHost?.time() ?? 0,
    setTime: time => readyHost().setTime(time),
    setTransform: (object, matrix) => readyHost().setTransform(object, matrix),
    setVisibility: (object, visible) => readyHost().setVisibility(object, visible),
    lights: () => viewerHost?.lights() ?? [],
    setLight: (light, changes) => readyHost().setLight(light, changes),
    moveLightFilter: (from, to, settings) => readyHost().moveLightFilter(from, to, settings),
    setCamera: camera => readyHost().setCamera(camera),
    sceneCameras: () => viewerHost?.sceneCameras?.() ?? [],
    selectSceneCamera: path => readyHost().selectSceneCamera?.(path) ?? Promise.resolve(),
    cameraViews: () => namedCameraViews.map(view => ({ name: view.name })),
    saveCameraView: name => readyHost().saveCameraView?.(name) ?? Promise.resolve(),
    goToCameraView: (name, duration) => readyHost().goToCameraView?.(name, duration) ?? Promise.resolve(),
    addCameraKeyframe: time => readyHost().addCameraKeyframe?.(time) ?? Promise.resolve(),
    removeCameraKeyframe: time => readyHost().removeCameraKeyframe?.(time) ?? Promise.resolve(),
    setCameraTime: time => readyHost().setCameraTime?.(time) ?? Promise.resolve(),
    setSimulationInputs: (key, values) => readyHost().setSimulationInputs?.(key, values) ?? Promise.resolve(),
    variants: () => viewerHost?.variants() ?? [],
    setVariant: (path, set, variant) => readyHost().setVariant(path, set, variant),
    materialParameters: object => viewerHost?.materialParameters(object) ?? [],
    setMaterialParameters: (object, values) => readyHost().setMaterialParameters(object, values),
    camera: () => viewerHost?.camera?.(),
    interact: (session, signal) => readyHost().interact?.(session, signal) ?? Promise.resolve(),
    scriptButtons: buttons => viewerHost?.scriptButtons?.(buttons),
    scriptTexts: texts => viewerHost?.scriptTexts?.(texts),
    log: message => console.info(`[script] ${message}`),
  };
  const scriptLibrary = loadScriptLibrary(new URL(`${import.meta.env.BASE_URL}materialx/libraries`, document.baseURI).href);
  const scriptFilePrefix = SCENE_ASSET_BASE_URL
    ? `${SCENE_ASSET_BASE_URL}/`
    : new URL('.', document.baseURI).href;
  const sceneCreationScripts = Object.entries(import.meta.glob<string>('../examples/scripts/*.js', { query: '?raw', import: 'default', eager: true }))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, code]) => ({ label: path.split('/').at(-1)!, code }));
  // Dockview can detach inactive tabs from the document while restoring a saved layout.
  function required<T>(element: T | null): T {
    if (!element) throw new Error('Viewer controls are missing.');
    return element;
  }
  const viewContainer = required(document.querySelector<HTMLElement>('#canvas-container'));
  const viewSurface = required(viewContainer.querySelector<HTMLElement>('#view-surface'));
  const viewSizeToggle = required(viewContainer.querySelector<HTMLButtonElement>('#view-size-toggle'));
  const viewSettingsButton = required(viewContainer.querySelector<HTMLButtonElement>('#view-settings-button'));
  const viewSettingsDialog = required(document.querySelector<HTMLDialogElement>('#view-render-settings'));
  const viewSelectToggle = required(viewContainer.querySelector<HTMLButtonElement>('#view-select-toggle'));
  const viewSceneGraph = required(viewContainer.querySelector<HTMLButtonElement>('#view-scene-graph'));
  const viewSceneScript = required(viewContainer.querySelector<HTMLButtonElement>('#view-scene-script'));
  const viewSaveCamera = required(viewContainer.querySelector<HTMLButtonElement>('#view-save-camera'));
  const viewLoadCamera = required(viewContainer.querySelector<HTMLButtonElement>('#view-load-camera'));
  const viewCameraStatus = required(viewContainer.querySelector<HTMLOutputElement>('#view-camera-status'));
  const viewSelectionLabel = required(viewContainer.querySelector<HTMLOutputElement>('#view-selection-label'));
  const viewMaterialGraph = required(viewContainer.querySelector<HTMLButtonElement>('#view-material-graph'));
  const viewMaterialScript = required(viewContainer.querySelector<HTMLButtonElement>('#view-material-script'));
  let selectingObjects = false;
  setIconButton(viewSelectToggle, 'select', 'Select object', 'Select');
  setIconButton(viewSceneGraph, 'template', 'Scene graph', 'Scene graph');
  setIconButton(viewSceneScript, 'code', 'Scene script', 'Scene script');
  setIconButton(viewSaveCamera, 'camera', 'Save camera for this scene', 'Save camera');
  setIconButton(viewLoadCamera, 'upload', 'Load saved camera for this scene', 'Load camera');
  setIconButton(required(viewContainer.querySelector<HTMLButtonElement>('#view-lights')), 'bulb', 'Switch lights on or off', 'Lights');
  setIconButton(viewMaterialGraph, 'graph', 'Selected material graph', 'Material graph');
  setIconButton(viewMaterialScript, 'code', 'Selected material script', 'Material script');
  setIconButton(viewSizeToggle, 'minimize', 'Actual size (1:1)', 'Actual size');
  viewSizeToggle.addEventListener('click', () => {
    const actual = !viewSurface.hasAttribute('data-actual-size');
    viewSurface.toggleAttribute('data-actual-size', actual);
    viewSizeToggle.setAttribute('aria-pressed', String(actual));
    setIconButton(viewSizeToggle, actual ? 'maximize' : 'minimize', actual ? 'Fit image to view' : 'Actual size (1:1)',
      actual ? 'Fit view' : 'Actual size');
  });
  setIconButton(viewSettingsButton, 'sliders', 'Render settings', 'Settings');
  viewStatusOutput = required(viewContainer.querySelector<HTMLElement>('#status'));
  const cameraPanel = required(document.querySelector<HTMLElement>('#camera-panel'));
  cameraStatusOutput = required(cameraPanel.querySelector<HTMLOutputElement>('#camera-status'));
  const canvas = required(viewContainer.querySelector<HTMLCanvasElement>('#view'));
  const scenePanel = required(document.querySelector<HTMLElement>('#mobile-scene'));
  const sceneProject = required(scenePanel.querySelector<HTMLButtonElement>('#mobile-project'));
  const toolsDialog = required(document.querySelector<HTMLDialogElement>('#mobile-tools-dialog'));
  const showTools = (): void => { if (!toolsDialog.open) toolsDialog.showModal(); };
  const timelineBar = required(viewContainer.querySelector<HTMLElement>('#view-timeline'));
  const timelinePlay = required(viewContainer.querySelector<HTMLButtonElement>('#view-timeline-play'));
  const timelineSound = required(viewContainer.querySelector<HTMLButtonElement>('#view-timeline-sound'));
  const timelineTime = required(viewContainer.querySelector<HTMLInputElement>('#view-timeline-time'));
  const timelineValue = required(viewContainer.querySelector<HTMLOutputElement>('#view-timeline-value'));
  const scriptButtonBar = required(viewContainer.querySelector<HTMLElement>('#view-script-buttons'));
  // Presses made while the script body still runs are kept and handled when its session starts.
  const pendingScriptPresses: Array<{ id: number; value?: string }> = [];
  const pressScriptButton = (id: number, value?: string): void => {
    if (scriptButtonPress) {
      scriptButtonPress(id, value);
      return;
    }
    // A list only needs its last choice.
    const previous = value === undefined ? -1 : pendingScriptPresses.findIndex(press => press.id === id);
    if (previous >= 0) pendingScriptPresses.splice(previous, 1);
    pendingScriptPresses.push(value === undefined ? { id } : { id, value });
  };
  scriptButtonBar.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-script-button]');
    if (button) pressScriptButton(Number(button.dataset.scriptButton));
  });
  scriptButtonBar.addEventListener('change', event => {
    const select = (event.target as HTMLElement).closest<HTMLSelectElement>('select[data-script-button]');
    if (select) pressScriptButton(Number(select.dataset.scriptButton), select.value);
  });
  const scriptTextPanel = required(viewContainer.querySelector<HTMLElement>('#view-script-texts'));
  scriptTextPanel.addEventListener('click', () => { scriptTextPanel.toggleAttribute('data-folded'); });
  const sceneCameraSelect = required(cameraPanel.querySelector<HTMLSelectElement>('#camera-select'));
  const cameraProjection = required(cameraPanel.querySelector<HTMLSelectElement>('#camera-projection'));
  const cameraFov = required(cameraPanel.querySelector<HTMLInputElement>('#camera-fov'));
  const cameraTargetX = required(cameraPanel.querySelector<HTMLInputElement>('#camera-target-x'));
  const cameraTargetY = required(cameraPanel.querySelector<HTMLInputElement>('#camera-target-y'));
  const cameraTargetZ = required(cameraPanel.querySelector<HTMLInputElement>('#camera-target-z'));
  const cameraNear = required(cameraPanel.querySelector<HTMLInputElement>('#camera-near'));
  const cameraFar = required(cameraPanel.querySelector<HTMLInputElement>('#camera-far'));
  const cameraAperture = required(cameraPanel.querySelector<HTMLInputElement>('#camera-aperture'));
  const cameraFocusDistance = required(cameraPanel.querySelector<HTMLInputElement>('#camera-focus-distance'));
  const cameraViewName = required(cameraPanel.querySelector<HTMLInputElement>('#camera-view-name'));
  const cameraViewSelect = required(cameraPanel.querySelector<HTMLSelectElement>('#camera-view-select'));
  const cameraTransition = required(cameraPanel.querySelector<HTMLInputElement>('#camera-transition'));
  const cameraTimeline = required(cameraPanel.querySelector<HTMLInputElement>('#camera-time'));
  const cameraTimelineValue = required(cameraPanel.querySelector<HTMLOutputElement>('#camera-time-value'));
  const cameraPlay = required(cameraPanel.querySelector<HTMLButtonElement>('#camera-play'));
  const cameraRemoveKeyframe = required(cameraPanel.querySelector<HTMLButtonElement>('#camera-remove-keyframe'));
  // Dockable workbench: render view, interactive controls (F3), material graph and script editor (F2).
  const panelContent = (id: string): HTMLElement => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Element #${id} not found.`);
    return element;
  };
  let scriptEditor: ScriptEditorAttachment | undefined;
  const nodeLibrary = required(document.querySelector<HTMLDialogElement>('#node-library'));
  const scriptFunctionsLibrary = required(document.querySelector<HTMLDialogElement>('#script-functions-library'));
  required(scriptFunctionsLibrary.querySelector<HTMLElement>('#script-functions-content')).append(createScriptFunctionsPanel());
  const nodeReference = new NodeReferencePanel({
    library: scriptLibrary,
    async openExample(code) {
      if (!scriptEditor) throw new Error('The MaterialX script editor is not ready.');
      nodeLibrary.close();
      await scriptEditor.toggle(true);
      const editor = await scriptEditor.editor;
      editor.script = code;
      editor.focus();
    },
  });
  required(nodeLibrary.querySelector<HTMLElement>('#node-library-content')).append(nodeReference.element);
  nodeLibrary.addEventListener('close', () => nodeReference.setVisible(false));
  const workbench = new Workbench(document.getElementById('workbench')!, [
    { id: 'view', title: 'View', create: () => panelContent('canvas-container'), placement: { direction: 'within' }, visible: true },
    { id: 'render', title: 'Interactive render', create: () => renderPanel, placement: { direction: 'left', size: 380 }, visible: true },
    { id: 'graph', title: 'Material graph', create: () => panelContent('material-graph'), placement: { direction: 'right', size: 560 } },
    { id: 'mobile-scene', title: 'Scene', create: () => scenePanel, placement: { direction: 'within' } },
  ]);
  function showNodeLibrary(category?: string, nodeDef?: string, fromGraph = false): void {
    nodeReference.setGraphReturn(fromGraph ? () => {
      nodeLibrary.close();
      workbench.show('graph');
    } : undefined);
    if (category) nodeReference.open(category, nodeDef);
    if (!nodeLibrary.open) nodeLibrary.showModal();
    nodeReference.setVisible(true);
  }
  const navigationBack = required(document.querySelector<HTMLButtonElement>('#navigation-back'));
  navigationBack.innerHTML = icon('back');
  navigationBack.addEventListener('click', () => workbench.goBack());
  workbench.onNavigationChange(() => { navigationBack.disabled = !workbench.canGoBack; });
  const multiWindowButton = required(document.querySelector<HTMLButtonElement>('#multi-window'));
  setIconButton(multiWindowButton, 'dock', 'Split workspace');
  multiWindowButton.addEventListener('click', () => {
    const enabled = multiWindowButton.getAttribute('aria-pressed') !== 'true';
    multiWindowButton.setAttribute('aria-pressed', String(enabled));
    document.getElementById('app')!.toggleAttribute('data-multi-window', enabled);
    workbench.setMultiWindowMode(enabled);
  });
  // The material graph shows in its panel (non-modal); closing either closes the other.
  const materialGraph = panelContent('material-graph') as HTMLDialogElement;
  setIconButton(required(materialGraph.querySelector<HTMLButtonElement>('#material-node-reference')), 'info', 'Selected node information');
  for (const [target, name] of [
    ['material-options-popover', 'sliders'],
    ['material-export-popover', 'download'],
  ] as const) {
    const button = required(materialGraph.querySelector<HTMLButtonElement>(`[popovertarget="${target}"]`));
    setIconButton(button, name, button.textContent!);
  }
  setMaterialGraphPresenter((dialog) => {
    workbench.show('graph');
    if (!dialog.open) dialog.show();
  });
  materialGraph.addEventListener('close', () => {
    for (const popover of materialGraph.querySelectorAll<HTMLElement>(':popover-open')) popover.hidePopover();
    workbench.hide('graph');
  });
  workbench.onVisibilityChange((id, visible) => {
    if (id === 'graph' && !visible && materialGraph.open) materialGraph.close();
  });
  // Activity bar: panel toggles and material tools.
  for (const [id, panel, name, label, caption, shortcut] of [
    ['toggle-view-panel', 'view', 'monitor', 'Render view', 'View', undefined],
    ['toggle-render-panel', 'render', 'sliders', 'Interactive render: scene, rendering, materials (F3)', 'Render', 'F3'],
  ] as const) {
    const button = document.getElementById(id);
    if (!(button instanceof HTMLButtonElement)) continue;
    activityButton(button, name, label, caption);
    button.setAttribute('aria-pressed', String(workbench.isVisible(panel)));
    button.addEventListener('click', () => workbench.toggle(panel));
    workbench.onVisibilityChange((changed, visible) => { if (changed === panel) button.setAttribute('aria-pressed', String(visible)); });
    if (shortcut) {
      document.addEventListener('keydown', (event) => {
        if (event.key !== shortcut) return;
        event.preventDefault();
        workbench.toggle(panel);
      });
    }
  }
  const nodeReferenceButton = required(document.querySelector<HTMLButtonElement>('#toggle-node-reference-panel'));
  activityButton(nodeReferenceButton, 'book', 'MaterialX node reference', 'Nodes');
  nodeReferenceButton.addEventListener('click', () => showNodeLibrary());
  document.addEventListener(NODE_REFERENCE_EVENT, event => {
    const request = (event as CustomEvent<NodeReferenceRequest>).detail;
    showNodeLibrary(request.category, request.nodeDef);
  });
  for (const [id, name, label, caption] of [
    ['workflow-project', 'file', 'Project: open or save a project', 'Project'],
    ['workflow-create', 'code', 'Create: open the Script panel', 'Create'],
    ['workflow-render', 'sliders', 'Render: open render settings', 'Render'],
    ['open-export', 'download', 'Export: image, video or scene', 'Export'],
    ['open-tasks', 'pulse', 'Track render and export tasks', 'Tasks'],
    ['open-material-library', 'book', 'Material library for the selected object', 'Materials'],
    ['open-material-graph', 'graph', 'Material graph for the selected object', 'Graph'],
  ] as const) {
    const button = document.getElementById(id);
    if (button instanceof HTMLButtonElement) activityButton(button, name, label, caption);
  }
  scriptEditor = attachScriptEditor(document.getElementById('activity-panels'), {
    workbench,
    library: scriptLibrary,
    filePrefix: scriptFilePrefix,
    resolveAssetUrl: resolveSceneAssetEntry,
    scriptAssetPath: scriptSceneAssetPath,
    runControl: scriptControl,
    tasks,
    onShowResult: () => workbench.showCompact('view'),
    remoteView: viewContainer,
    remoteSettingsContainer,
    onRemoteSettings: () => showViewSettings('remote'),
    selectedObject: () => viewerHost ? state.objectPath : '',
    onApply: (xml) => {
      if (!applyScriptMaterial) throw new Error('Le viewer WebGPU n’est pas prêt.');
      return applyScriptMaterial(xml);
    },
    currentMaterial: () => {
      if (!selectedMaterial) throw new Error('Le viewer WebGPU n’est pas prêt.');
      return selectedMaterial();
    },
    host: scriptHost,
  });
  const sceneScriptSelect = required(scenePanel.querySelector<HTMLSelectElement>('#scene-creation-script'));
  const sceneScriptStatus = required(scenePanel.querySelector<HTMLOutputElement>('#scene-creation-status'));
  for (const [index, script] of sceneCreationScripts.entries()) {
    sceneScriptSelect.add(new Option(script.label, String(index)));
  }
  let sceneScriptGeneration = 0;
  let sceneScriptExecution: Promise<void> = Promise.resolve();
  sceneScriptSelect.addEventListener('change', () => {
    sceneScriptStatus.textContent = '';
    if (!sceneScriptSelect.value) return;
    const script = sceneCreationScripts[Number(sceneScriptSelect.value)];
    if (!script) {
      sceneScriptStatus.textContent = 'Unknown scene creation script.';
      setStatus(sceneScriptStatus.textContent);
      return;
    }
    const generation = ++sceneScriptGeneration;
    const previousExecution = sceneScriptExecution;
    workbench.showCompact('view');
    sceneScriptExecution = (async () => {
      if (!scriptEditor) throw new Error('The MaterialX script editor is not ready.');
      const editor = await scriptEditor.editor;
      if (generation !== sceneScriptGeneration) return;
      editor.stop();
      await previousExecution;
      if (generation !== sceneScriptGeneration) return;
      editor.setScriptKind('scene');
      editor.script = script.code;
      sceneScriptStatus.textContent = `Running scene script: ${script.label}`;
      // A script picked while the viewer initializes runs once its scene commands can execute.
      await viewerHostReady;
      if (generation !== sceneScriptGeneration) return;
      await editor.apply();
    })().catch(error => {
      if (generation !== sceneScriptGeneration) return;
      sceneScriptStatus.textContent = `Scene script: ${error instanceof Error ? error.message : String(error)}`;
      setStatus(sceneScriptStatus.textContent);
    }).finally(() => {
      if (generation === sceneScriptGeneration) sceneScriptSelect.value = '';
    });
  });
  document.getElementById('workflow-create')?.addEventListener('click', () => workbench.show('script'));
  viewSceneScript.addEventListener('click', () => {
    workbench.showCompact('script');
    void (async () => {
      if (!scriptEditor) throw new Error('The MaterialX script editor is not ready.');
      const editor = await scriptEditor.editor;
      editor.setScriptKind('scene');
      editor.focus();
    })().catch(error => setStatus(`Script de scène : ${error instanceof Error ? error.message : String(error)}`));
  });
  viewSceneGraph.addEventListener('click', () => {
    void (async () => {
      if (!scriptEditor) throw new Error('The MaterialX script editor is not ready.');
      const editor = await scriptEditor.editor;
      if (loadedSceneGraphHost && state.entry !== scriptStageEntry()) editor.showLoadedSceneGraph(loadedSceneGraphHost);
      else editor.showSceneGraph();
      refreshLoadedSceneGraph = () => editor.refreshLoadedSceneGraph();
    })().catch(error => setStatus(`Graphe de scène : ${error instanceof Error ? error.message : String(error)}`));
  });
  document.getElementById('workflow-render')?.addEventListener('click', () => workbench.show('render'));
  required(renderPanel.querySelector<HTMLButtonElement>('#render-remote')).addEventListener('click', () => workbench.showCompact('script-remote'));
  const closeOnOutsideClick = (dialog: HTMLDialogElement): void => {
    const outside = (event: MouseEvent | PointerEvent): boolean => {
      const rect = dialog.getBoundingClientRect();
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
    };
    let pointerStartedOutside = false;
    dialog.addEventListener('pointerdown', event => { pointerStartedOutside = outside(event); });
    dialog.addEventListener('click', event => {
      if (event.target === dialog && pointerStartedOutside && outside(event)) dialog.close();
      pointerStartedOutside = false;
    });
  };
  closeOnOutsideClick(toolsDialog);
  closeOnOutsideClick(viewSettingsDialog);
  let captureCurrentRender: (() => Promise<RgbaCapture>) | undefined;
  const sceneProjectButton = document.querySelector<HTMLButtonElement>('#scene-project-button');
  if (sceneProjectButton) {
    const quickView = document.querySelector<HTMLButtonElement>('#quick-view');
    const quickTools = required(document.querySelector<HTMLButtonElement>('#quick-tools'));
    setIconButton(sceneProjectButton, 'template', 'Scene and project');
    sceneProjectButton.addEventListener('click', () => workbench.showCompact('mobile-scene'));
    workbench.onVisibilityChange(() => {
      sceneProjectButton.setAttribute('aria-pressed', String(workbench.isVisible('mobile-scene')));
    });
    quickTools.innerHTML = icon('wand');
    quickTools.addEventListener('click', () => {
      showTools();
      quickTools.setAttribute('aria-expanded', 'true');
    });
    toolsDialog.addEventListener('close', () => quickTools.setAttribute('aria-expanded', 'false'));
    const preview = document.querySelector<HTMLElement>('#quick-preview');
    const previewCanvas = document.querySelector<HTMLCanvasElement>('#quick-preview-canvas');
    const previewStatus = document.querySelector<HTMLOutputElement>('#quick-preview-status');
    if (quickView && preview && previewCanvas && previewStatus) {
      quickView.innerHTML = icon('eye');
      let generation = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const closePreview = (): void => {
        generation++;
        clearTimeout(timer);
        preview.hidden = true;
        quickView.setAttribute('aria-expanded', 'false');
      };
      const updatePreview = async (version: number): Promise<void> => {
        try {
          const context = previewCanvas.getContext('2d');
          if (!context) throw new Error('Preview canvas is unavailable.');
          const remote = viewContainer.querySelector<HTMLElement>('#remote-render-view');
          const image = remote?.querySelector<HTMLImageElement>('img');
          let source: CanvasImageSource;
          let width: number;
          let height: number;
          if (remote && !remote.hidden) {
            if (!image?.complete || !image.naturalWidth) throw new Error('Waiting for a remote frame.');
            source = image;
            width = image.naturalWidth;
            height = image.naturalHeight;
          } else {
            if (!captureCurrentRender) throw new Error('Render view is not ready.');
            const capture = await captureCurrentRender();
            if (version !== generation) return;
            const scratch = document.createElement('canvas');
            scratch.width = capture.width;
            scratch.height = capture.height;
            const scratchContext = scratch.getContext('2d');
            if (!scratchContext) throw new Error('Preview canvas is unavailable.');
            scratchContext.putImageData(new ImageData(new Uint8ClampedArray(capture.rgba), capture.width, capture.height), 0, 0);
            source = scratch;
            width = capture.width;
            height = capture.height;
          }
          context.fillStyle = '#101014';
          context.fillRect(0, 0, 128, 128);
          const scale = Math.min(128 / width, 128 / height);
          context.drawImage(source, (128 - width * scale) / 2, (128 - height * scale) / 2, width * scale, height * scale);
          previewStatus.textContent = '';
        } catch (error) {
          if (version !== generation) return;
          previewStatus.textContent = error instanceof Error ? error.message : String(error);
        }
        if (version === generation) timer = setTimeout(() => void updatePreview(version), 1000);
      };
      quickView.addEventListener('click', () => {
        if (!preview.hidden) { closePreview(); return; }
        preview.hidden = false;
        quickView.setAttribute('aria-expanded', 'true');
        void updatePreview(++generation);
      });
      document.getElementById('quick-preview-open')?.addEventListener('click', () => {
        closePreview();
        workbench.showCompact('view');
      });
      document.addEventListener('pointerdown', event => {
        if (!preview.hidden && event.target instanceof Node && !preview.contains(event.target) && !quickView.contains(event.target)) closePreview();
      });
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !preview.hidden) {
          closePreview();
          quickView.focus();
          event.preventDefault();
        }
      });
    }
    for (const [id, name, label, caption] of [
      ['mobile-node-reference', 'book', 'Nodes Library', 'Nodes Library'],
      ['mobile-script-functions', 'book', 'Script Functions', 'Script Functions'],
      ['mobile-material-library', 'book', 'Materials Library', 'Materials Library'],
    ] as const) {
      const button = document.getElementById(id);
      if (button instanceof HTMLButtonElement) activityButton(button, name, label, caption);
    }
    document.getElementById('mobile-node-reference')?.addEventListener('click', () => {
      toolsDialog.close();
      showNodeLibrary();
    });
    document.getElementById('mobile-script-functions')?.addEventListener('click', () => {
      toolsDialog.close();
      scriptFunctionsLibrary.showModal();
    });
    for (const [mobileId, desktopId] of [
      ['mobile-material-library', 'open-material-library'],
    ] as const) {
      document.getElementById(mobileId)?.addEventListener('click', () => {
        toolsDialog.close();
        document.getElementById(desktopId)?.click();
      });
    }
    const viewport = window.visualViewport;
    const resizeForKeyboard = (): void => {
      document.getElementById('app')?.style.setProperty('--script-viewport-height', `${viewport?.height ?? window.innerHeight}px`);
    };
    viewport?.addEventListener('resize', resizeForKeyboard);
    resizeForKeyboard();
    workbench.showCompact('view');
  }
  const params = new URLSearchParams(location.search);
  const runnerMode = params.has('mxRunner');
  const initialEntry = params.get('entry') ?? (SCENE_CATALOG[0] ?? SOURCE_SCENE_CATALOG[0]!).entry;
  const initialBackend = params.get('backend') ?? 'raster';
  const resolutionParam = params.get('res') ?? '128';
  const initialResolution = parseResolution(resolutionParam);
  const initialSceneUrl = new URL(initialEntry, document.baseURI);
  const scenePath = initialSceneUrl.pathname;
  const isPackagedScene = SCENE_ASSET_BASE_URL &&
    initialSceneUrl.href.startsWith(`${SCENE_ASSET_BASE_URL}/scenes/`);
  const isLocalScene = initialSceneUrl.origin === location.origin && /(?:^|\/)scenes\//.test(scenePath);
  if ((!isPackagedScene && !isLocalScene) || initialEntry.split('/').includes('..') ||
      !(/\.((usda?)|gltf|glb)$/i.test(scenePath) || /\/scene\.json$/i.test(scenePath))) {
    throw new Error('Invalid scene entry: expected USD, glTF, GLB or scene.json under /scenes/.');
  }
  if (initialBackend !== 'raster' && initialBackend !== 'pathtracing') throw new Error('Unsupported backend.');
  if (initialResolution === undefined) throw new Error(`Interactive resolution must be one of ${VIEWER_RESOLUTIONS.join(', ')}.`);
  if (!('gpu' in navigator)) {
    setStatus('WebGPU is not available in this browser.');
    failViewerHost(new Error('WebGPU is not available in this browser.'));
    return;
  }
  const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> =>
    Promise.race([promise, new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), ms))]);
  async function requestGpu(): Promise<{ adapter: GPUAdapter; device: GPUDevice } | undefined> {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 500 * attempt));
      const adapter = await withTimeout(navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }), 10000);
      const device = adapter ? await withTimeout(adapter.requestDevice(sceneDeviceDescriptor(adapter)), 10000) : undefined;
      if (adapter && device) return { adapter, device };
    }
    return undefined;
  }
  const gpu = await requestGpu();
  if (!gpu) {
    setStatus('No WebGPU adapter found.');
    failViewerHost(new Error('No WebGPU adapter found.'));
    return;
  }
  const { device } = gpu;
  // Replaced after a device loss; script operations use the current one.
  let currentGpu = gpu;
  (globalThis as { __mxGpu?: unknown }).__mxGpu = gpu;
  async function captureScriptPreview(
    code: string, objectPath: string, signal: AbortSignal, material?: { path: string; compiled?: string },
  ) {
    const previewViewer = new InteractiveViewer({
      device: currentGpu.device, width: FAST_MATERIAL_PREVIEW_SIZE, height: FAST_MATERIAL_PREVIEW_SIZE, outputFormat: 'rgba8unorm',
    });
    const entry = new URL('./__node_reference__/scene.usda', document.baseURI).href;
    let stageLoad: Promise<void> | undefined;
    let runFailed = false;
    const previewHost: ScriptHost = {
      ...scriptHost,
      loadStage(stage) {
        stageLoad = (async () => {
          signal.throwIfAborted();
          const { importUsdaLayer } = await import('./render/usd-scene-assets.ts');
          const imported = await importUsdaLayer(entry, stage.usda, stage.materials);
          signal.throwIfAborted();
          await previewViewer.load(entry, new Map(), false, { imported });
        })();
        return stageLoad;
      },
      // The preview shows the script's primitives alone, without the scene loaded by scene().
      overlayStage: stage => (stage ? previewHost.loadStage(stage) : Promise.resolve()),
    };
    try {
      await runScript(code, await scriptLibrary, { host: previewHost, signal });
      if (stageLoad) await stageLoad;
      signal.throwIfAborted();
      if (material) {
        const path = new URL(material.path, document.baseURI).href;
        const compiled = material.compiled ? new URL(material.compiled, document.baseURI).href : undefined;
        await previewViewer.setObjectMaterial(objectPath, path, compiled);
      }
      return await previewViewer.captureObjectMaterialPreview(objectPath, {
        target: 'object', backend: 'raster',
      }, signal);
    } catch (error) {
      runFailed = true;
      throw error;
    } finally {
      let stageFailure: unknown;
      if (stageLoad) {
        try { await stageLoad; } catch (error) { stageFailure = error; }
      }
      previewViewer.dispose();
      if (stageFailure !== undefined && !runFailed && !signal.aborted) throw stageFailure;
      if (stageFailure !== undefined && signal.aborted) {
        console.warn('Node reference preview stage failed after cancellation.', stageFailure);
      }
    }
  }
  nodeReference.setPreviewRenderer((code, signal) => captureScriptPreview(code, '/World/previewSphere', signal));
  let deviceLost = false;
  const journal = new DiagnosticJournal();
  const reportGpuError = (event: Event): void => {
    const message = (event as GPUUncapturedErrorEvent).error.message;
    journal.record({ level: 'error', code: 'uncaptured-gpu-error', message });
    console.error(`WebGPU error: ${message}`);
    if (ui) {
      ui.shaderErrors += `${ui.shaderErrors ? '\n\n' : ''}WebGPU - validation\n${message}`;
      setDiagnostics('shader', ui.shaderErrors);
    }
    setStatus(`WebGPU : ${message}`);
  };
  device.addEventListener('uncapturederror', reportGpuError);
  [canvas.width, canvas.height] = resolutionSize(initialResolution);
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('No WebGPU canvas context.');
  const outputFormat = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format: outputFormat, alphaMode: 'opaque' });
  const localFiles = document.getElementById('local-scene-files') as HTMLInputElement | null;
  const localFolder = document.getElementById('local-scene-folder') as HTMLInputElement | null;
  let localScene: LocalGltfScene | undefined;
  /** Scene of the last script's primitives, reloadable from the scene list. */
  let scriptStage: SceneLoadOptions | undefined;
  let projectStage: ScriptStage | undefined;
  let scriptStageCameraKey: string | undefined;
  let activeSceneCameraKey: string | undefined;
  const state: ViewerUiState = {
    entry: initialEntry, scenes: [...SCENE_CATALOG], resolution: initialResolution, pathTracingDepth: 12, pathTracingFireflyClamp: 0,
    rasterQuality: 'interactive', backend: initialBackend, environmentEnabled: true, lightingSource: 'scene', denoise: false,
    exposure: 0, tonemap: 'acesFilmic',
    status: undefined, busy: true, busyMessage: 'Initialisation...', error: '', shaderErrors: '', warnings: '',
    objectPath: '', objects: [], materialPath: '',
    turntable: { lights: [], running: false, message: '' },
  };
  // From here on, a new soundtrack refreshes the timeline (replaced by refreshAnimation once the viewer exists).
  refreshSoundTimeline = () => syncTimeline();
  function syncTimeline(): void {
    const animation = state.animation;
    const timeline = animation?.timeline;
    timelineBar.hidden = !timeline;
    timelinePlay.disabled = state.busy;
    timelineTime.disabled = state.busy;
    if (!animation || !timeline) return;
    timelinePlay.textContent = animation.playing ? 'Stop' : soundtrackPlayback && !soundtrackMuted ? 'Play with sound' : 'Play';
    timelineSound.hidden = !soundtrackPlayback;
    timelineSound.textContent = soundtrackMuted ? 'Sound off' : 'Sound on';
    timelineSound.setAttribute('aria-pressed', String(!soundtrackMuted));
    timelineTime.min = String(timeline.start);
    timelineTime.max = String(timeline.end);
    timelineTime.value = String(animation.time);
    timelineValue.value = `${animation.time.toFixed(1)} / ${timeline.end}`;
  }
  ui = state;
  if (!state.scenes.some(scene => scene.entry === initialEntry)) state.scenes.push({ entry: initialEntry, label: initialEntry });
  let operationBusy = false;
  let hasLoadedScene = false;
  let sceneChanging = false;
  let shaderBusy = false;
  let shaderBusyMessage = 'Préparation du path tracer...';
  let renderControls: RenderControls | undefined;
  let updateInteractiveTask = (): void => {};
  let syncMobileScene = (): void => {};
  const viewerCallbacks: Pick<ConstructorParameters<typeof InteractiveViewer>[0], 'onStatus' | 'onShaderErrors' | 'onDiagnostic'> = {
    onDiagnostic: diagnostic => {
      journal.record(diagnostic);
      if (diagnostic.level === 'error') console.error(diagnostic.message, diagnostic.detail ?? '');
      else if (diagnostic.level === 'warning') console.warn(diagnostic.message, diagnostic.detail ?? '');
    },
    onStatus: status => {
      if (deviceLost) return;
      state.status = status;
      scriptRenderTask?.update({ progress: describeInteractiveRender(status, !!state.pathTracingStopped) });
      state.backend = status.backend;
      if (state.pathTracingStopped && !status.pathTracingPaused) state.pathTracingStopped = false;
      renderControls?.update(status, !!state.pathTracingStopped, operationBusy || deviceLost);
      updateInteractiveTask();
      state.environmentEnabled = status.environmentEnabled;
      const pathTracerBackend = status.backend === 'pathtracing';
      const spp = document.getElementById('pathtracing-spp');
      if (spp) {
        spp.hidden = !pathTracerBackend || status.pathTracer !== 'ready';
        const unit = status.backend === 'pathtracing' && status.pathTracingAdaptive ? 'sweeps' : 'spp';
        spp.textContent = `${status.samples} ${unit}${status.pathTracingPaused ? ' (pause)' : ''}`;
      }
      if (status.loading && operationBusy) {
        const { stage, pendingGeometry, pendingTextures } = status.loading;
        setBusyMessage(stage === 'geometry' ? `Aperçu : ${pendingGeometry} géométries à charger...`
          : `Matériaux : ${pendingTextures} textures à charger...`);
      }
      if (status.fallback && !sceneChanging) setStatus(`Rendu raster à la place du path tracer : ${status.fallback.reason}`);
      shaderBusy = pathTracerBackend && (status.pathTracer === 'idle' || status.pathTracer === 'compiling');
      if (shaderBusy) {
        const tracerName = 'path tracer';
        shaderBusyMessage = status.pathTracer === 'compiling'
          ? `Compilation des shaders du ${tracerName}...`
          : `Préparation du ${tracerName}...`;
        if (!operationBusy) setBusyMessage(shaderBusyMessage);
      } else if (!operationBusy) setBusyMessage('');
      showBusy(operationBusy || shaderBusy);
      if (!sceneChanging && pathTracerBackend && status.pathTracer === 'error') {
        const tracerName = 'path tracer';
        setStatus(`Echec de preparation ou de compilation du ${tracerName}. Consulter les erreurs WGSL.`);
      }
      else if (!sceneChanging && status.backend === 'pathtracing' && status.denoiser.state === 'error') setStatus(`Echec denoiser JS : ${status.denoiser.error}`);
    },
    onShaderErrors: errors => {
      for (const error of errors) {
        journal.record({ level: 'error', code: error.line > 0 ? 'shader-compilation' : 'backend-preparation', message: `${error.shader}: ${error.message}` },
          { name: error.shader, line: error.line, column: error.column, source: error.source });
      }
      state.shaderErrors = errors.map(error => `${error.shader}${error.line > 0 ? ` (${error.line}:${error.column})` : ''}\n${error.message}${error.source ? `\n> ${error.source}` : ''}`).join('\n\n');
      setDiagnostics('shader', state.shaderErrors);
    },
  };
  let viewer = new InteractiveViewer({ device, context, outputFormat, canvas, streaming: true, ...viewerCallbacks });
  captureCurrentRender = () => viewer.captureDisplay();
  let historyNotice = '';
  const history = new History(() => {
    state.history = { ...(history.undoLabel ? { undo: history.undoLabel } : {}),
      ...(history.redoLabel ? { redo: history.redoLabel } : {}),
      ...(historyNotice ? { notice: historyNotice } : {}), busy: history.busy };
  });
  state.history = { busy: false };
  const forgetHistory = (): void => {
    if (history.undoLabel || history.redoLabel) historyNotice = 'Historique effacé : opération non restaurable.';
    history.clear();
  };
  function materialSnapshot(path: string) {
    const material = viewer.projectMaterial(path);
    if (!material) throw new Error(`Le matériau de ${path} ne possède pas de graphe restaurable.`);
    return material;
  }
  async function stopPlayback(): Promise<void> {
    if (state.animation?.playing) {
      state.animation.playing = false;
      cancelPlayback();
      syncTimeline();
    }
    await Promise.all([...pendingTimeUpdates]);
  }
  async function recordHistory<T>(label: string, read: () => T, apply: (value: T) => void | Promise<void>, edit: () => void | Promise<void>): Promise<void> {
    await stopPlayback();
    historyNotice = '';
    await history.record(label, read, apply, edit);
  }

  const activeCameraPose = (): CameraPose => {
    const orbit = viewer.sceneOrbit;
    if (!orbit) throw new Error('Aucune scène chargée.');
    return cameraPose(orbit);
  };
  const activeCameraState = () => ({
    pose: activeCameraPose(),
    selectedCameraPath: viewer.selectedCameraPath,
  });
  const restoreCameraPose = async (pose: CameraPose): Promise<void> => {
    await viewer.setCamera(pose);
  };
  const restoreCameraState = async (state: ReturnType<typeof activeCameraState>): Promise<void> => {
    if (state.selectedCameraPath && viewer.sceneCameras.some(camera => camera.path === state.selectedCameraPath)) {
      await viewer.selectSceneCamera(state.selectedCameraPath);
    } else {
      viewer.clearSceneCameraSelection();
    }
    await restoreCameraPose(state.pose);
  };
  function refreshCameraControls(): void {
    const sceneCameras = viewer.sceneCameras;
    sceneCameraSelect.replaceChildren(new Option('Interactive view', ''));
    for (const camera of sceneCameras) sceneCameraSelect.add(new Option(`${camera.path} (${camera.projection})`, camera.path));
    sceneCameraSelect.value = viewer.selectedCameraPath ?? '';
    sceneCameraSelect.disabled = sceneCameras.length === 0;
    const orbit = viewer.sceneOrbit;
    viewSaveCamera.disabled = !orbit || !activeSceneCameraKey;
    viewLoadCamera.disabled = !orbit || !activeSceneCameraKey;
    for (const control of [cameraProjection, cameraFov, cameraTargetX, cameraTargetY, cameraTargetZ, cameraNear, cameraFar]) {
      control.disabled = !orbit;
    }
    const imageShader = viewer.projectShaders.image;
    cameraAperture.disabled = !orbit || viewer.backend !== 'pathtracing';
    cameraFocusDistance.disabled = !orbit || viewer.backend !== 'pathtracing';
    cameraPanel.querySelector<HTMLButtonElement>('#camera-focus-object')!.disabled = !orbit || !state.objectPath;
    if (orbit) {
      const pose = cameraPose(orbit);
      cameraProjection.value = pose.projection;
      cameraFov.value = (pose.fovY * 180 / Math.PI).toFixed(1);
      cameraTargetX.value = String(pose.target[0]);
      cameraTargetY.value = String(pose.target[1]);
      cameraTargetZ.value = String(pose.target[2]);
      cameraNear.value = String(pose.near);
      cameraFar.value = String(pose.far);
      cameraAperture.value = String(imageShader?.apertureRadius ?? 0);
      cameraFocusDistance.value = String(imageShader?.focusDistance ?? 5);
    }
    cameraViewSelect.replaceChildren(new Option('Choose a view', ''));
    for (const view of namedCameraViews) cameraViewSelect.add(new Option(view.name, view.name));
    const keys = cameraKeyframes;
    cameraTimeline.hidden = keys.length === 0;
    cameraTimelineValue.hidden = keys.length === 0;
    cameraPlay.hidden = keys.length < 2;
    cameraRemoveKeyframe.hidden = keys.length === 0;
    cameraRemoveKeyframe.disabled = !keys.some(key => key.time === Number(cameraTimeline.value));
    if (keys.length) {
      const start = keys[0]!.time, end = keys.at(-1)!.time;
      cameraTimeline.min = String(start);
      cameraTimeline.max = String(Math.max(start + 1, end));
      cameraTimeline.value = String(Math.min(end, Math.max(start, Number(cameraTimeline.value) || start)));
      cameraTimelineValue.value = `${Number(cameraTimeline.value).toFixed(2)} / ${end.toFixed(2)}`;
    }
  }
  async function editCamera(label: string, edit: () => Promise<void>): Promise<void> {
    await recordHistory(label, activeCameraState, restoreCameraState, edit);
    refreshCameraControls();
  }
  async function transitionCamera(pose: CameraPose, durationSeconds: number): Promise<void> {
    const start = activeCameraPose();
    await editCamera('Transition de caméra', async () => {
      if (durationSeconds <= 0) {
        await restoreCameraPose(pose);
        return;
      }
      const track = [
        { time: 0, pose: start },
        { time: durationSeconds, pose },
      ];
      const started = performance.now();
      for (;;) {
        const time = Math.min(durationSeconds, (performance.now() - started) / 1000);
        const next = sampleCameraKeyframes(track, time);
        if (next) await restoreCameraPose(next);
        if (time >= durationSeconds) break;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
    });
  }
  async function applyCameraTime(time: number): Promise<void> {
    const pose = sampleCameraKeyframes(cameraKeyframes, time);
    if (pose) await restoreCameraPose(pose);
    cameraTimelineValue.value = `${time.toFixed(2)} / ${(cameraKeyframes.at(-1)?.time ?? time).toFixed(2)}`;
  }
  /** The animation clock also drives the camera keys, as in video export (unless the camera track plays on its own). */
  async function followCameraKeys(time: number): Promise<void> {
    if (cameraKeyframes.length < 2 || cameraTimelinePlaying) return;
    cameraTimeline.value = String(time);
    await applyCameraTime(time);
  }
  let cameraTimelinePlaying = false;
  let cameraTimelineTask: Promise<void> | undefined;
  async function stopCameraTimeline(): Promise<void> {
    cameraTimelinePlaying = false;
    await cameraTimelineTask;
  }
  async function playCameraTimeline(): Promise<void> {
    if (cameraTimelinePlaying || cameraKeyframes.length < 2) return;
    cameraTimelinePlaying = true;
    cameraPlay.textContent = 'Stop';
    const keys = cameraKeyframes.map(key => ({ time: key.time, pose: copyCameraPose(key.pose) }));
    try {
      await editCamera('Lecture de la caméra', async () => {
        const start = keys[0]!.time, end = keys.at(-1)!.time;
        const started = performance.now();
        while (cameraTimelinePlaying) {
          const time = Math.min(end, start + (performance.now() - started) * 0.024);
          cameraTimeline.value = String(time);
          await applyCameraTime(time);
          if (time >= end) break;
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
      });
    } finally {
      await stopCameraTimeline();
      cameraPlay.textContent = 'Play camera';
      refreshCameraControls();
    }
  }
  async function saveCameraView(name: string): Promise<void> {
    await recordHistory('Enregistrement de vue caméra', () => namedCameraViews, value => {
      namedCameraViews = value;
      refreshCameraControls();
    }, async () => {
      namedCameraViews = upsertCameraView(namedCameraViews, name, activeCameraPose());
    });
    refreshCameraControls();
  }
  const viewLightsPopover = required(viewContainer.querySelector<HTMLElement>('#view-lights-popover'));
  const refreshLightsPopover = (): void => {
    const toggle = (name: string, checked: boolean, read: () => boolean, apply: (enabled: boolean) => void): HTMLElement => {
      const label = document.createElement('label');
      label.style.cssText = 'display:flex;gap:8px;align-items:center;min-height:32px';
      const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked });
      input.addEventListener('change', () => {
        const enabled = input.checked;
        void operation('Lumière :', () => recordHistory('Lumière', read, apply, () => apply(enabled)))
          .finally(refreshLightsPopover);
      });
      label.append(input, name);
      return label;
    };
    const lights = viewer.lights.filter(light => light.type !== 'dome').map(({ path }) => toggle(
      path.split('/').pop() ?? path, viewer.lightEnabled(path),
      () => viewer.lightEnabled(path), enabled => viewer.setLightEnabled(path, enabled)));
    const environment = toggle('Environment (HDRI / sky)', viewer.environmentEnabled, () => viewer.environmentEnabled,
      enabled => { viewer.setEnvironmentEnabled(enabled); state.environmentEnabled = enabled; });
    viewLightsPopover.replaceChildren(Object.assign(document.createElement('h3'), { textContent: 'Lights' }),
      ...lights, environment);
  };
  viewLightsPopover.addEventListener('beforetoggle', event => {
    if ((event as ToggleEvent).newState === 'open') refreshLightsPopover();
  });
  viewSaveCamera.addEventListener('click', () => {
    try {
      if (operationBusy || deviceLost || !activeSceneCameraKey) throw new Error('Aucune scène disponible.');
      saveSceneCamera(localStorage, activeSceneCameraKey, activeCameraPose());
      viewCameraStatus.value = 'Cadrage enregistré.';
    } catch (error) {
      viewCameraStatus.value = '';
      setStatus(`Enregistrement du cadrage : ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  viewLoadCamera.addEventListener('click', () => {
    void (async () => {
      if (operationBusy || deviceLost || !activeSceneCameraKey) throw new Error('Aucune scène disponible.');
      const pose = readSceneCamera(localStorage, activeSceneCameraKey);
      if (!pose) throw new Error('Aucun cadrage enregistré pour cette scène.');
      await editCamera('Chargement du cadrage', () => restoreCameraPose(pose));
      viewCameraStatus.value = 'Cadrage restauré.';
    })().catch(error => {
      viewCameraStatus.value = '';
      setStatus(`Chargement du cadrage : ${error instanceof Error ? error.message : String(error)}`);
    });
  });
  async function restoreSavedSceneCamera(key: string | undefined): Promise<void> {
    if (!key) return;
    try {
      const pose = readSceneCamera(localStorage, key);
      if (pose) await restoreCameraPose(pose);
    } catch (error) {
      setStatus(`Restauration du cadrage : ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  /**
   * Scripts add or remove thousands of keys: an undo entry per key would clone and compare the
   * whole track each time (quadratic), so their edits are not restorable and drop the history.
   */
  async function editCameraKeyframes(label: string, undoable: boolean, edit: () => void): Promise<void> {
    if (undoable) {
      await recordHistory(label, () => cameraKeyframes, value => {
        cameraKeyframes = value;
        refreshCameraControls();
      }, edit);
    } else {
      await stopPlayback();
      if (history.undoLabel || history.redoLabel) forgetHistory();
      edit();
    }
    refreshCameraControls();
  }
  async function deleteCameraKeyframe(time: number, undoable = true): Promise<void> {
    await editCameraKeyframes('Suppression de clé caméra', undoable, () => {
      cameraKeyframes = removeCameraKeyframe(cameraKeyframes, time);
    });
  }
  async function addCameraKeyframe(time: number, undoable = true): Promise<void> {
    await editCameraKeyframes('Clé de caméra', undoable, () => {
      cameraKeyframes = upsertCameraKeyframe(cameraKeyframes, time, activeCameraPose());
    });
  }

  sceneCameraSelect.addEventListener('change', () => {
    const path = sceneCameraSelect.value;
    void editCamera(path ? 'Sélection de caméra' : 'Retour à la vue interactive', async () => {
      if (path) await viewer.selectSceneCamera(path);
      else viewer.clearSceneCameraSelection();
    })
      .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  const applyCameraSettings = (): void => {
    const fovDegrees = Number(cameraFov.value);
    const fov = fovDegrees * Math.PI / 180;
    const target = [Number(cameraTargetX.value), Number(cameraTargetY.value), Number(cameraTargetZ.value)] as const;
    const near = Number(cameraNear.value);
    const far = Number(cameraFar.value);
    const projection = cameraProjection.value;
    if (!Number.isFinite(fovDegrees) || fovDegrees < 1 || fovDegrees > 179
        || !target.every(Number.isFinite)
        || !Number.isFinite(near) || near <= 0
        || !Number.isFinite(far) || far <= near
        || (projection !== 'perspective' && projection !== 'orthographic')) {
      setStatus('Caméra invalide : le champ doit être entre 1 et 179°, le plan proche positif et le plan éloigné supérieur.');
      refreshCameraControls();
      return;
    }
    const pose = activeCameraPose();
    const offset = target.map((value, i) => value - pose.target[i]!);
    const eye = pose.eye.map((value, i) => value + offset[i]!);
    void editCamera('Paramètres de caméra', () => viewer.setCamera({ ...pose, eye, target, fovY: fov, near, far, projection }))
      .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  };
  cameraProjection.addEventListener('change', applyCameraSettings);
  cameraFov.addEventListener('change', applyCameraSettings);
  cameraNear.addEventListener('change', applyCameraSettings);
  cameraFar.addEventListener('change', applyCameraSettings);
  cameraTargetX.addEventListener('change', applyCameraSettings);
  cameraTargetY.addEventListener('change', applyCameraSettings);
  cameraTargetZ.addEventListener('change', applyCameraSettings);
  const applyDepthOfField = (): void => {
    const apertureRadius = Number(cameraAperture.value);
    const focusDistance = Number(cameraFocusDistance.value);
    if (!Number.isFinite(apertureRadius) || apertureRadius < 0
        || !Number.isFinite(focusDistance) || focusDistance <= 0) {
      setStatus('Profondeur de champ invalide : ouverture positive ou nulle et mise au point strictement positive.');
      refreshCameraControls();
      return;
    }
    if (apertureRadius > 0 && viewer.backend !== 'pathtracing') {
      setStatus('La profondeur de champ nécessite le path tracing MaterialX.');
      refreshCameraControls();
      return;
    }
    void recordHistory('Profondeur de champ', () => viewer.projectShaders.image,
      value => viewer.setImageShader(value),
      () => viewer.setImageShader({
        ...DEFAULT_IMAGE_SHADER, ...viewer.projectShaders.image, apertureRadius, focusDistance,
      }))
      .then(refreshCameraControls)
      .catch(error => setStatus(`Profondeur de champ : ${error instanceof Error ? error.message : String(error)}`));
  };
  cameraAperture.addEventListener('change', applyDepthOfField);
  cameraFocusDistance.addEventListener('change', applyDepthOfField);
  cameraPanel.querySelector<HTMLButtonElement>('#camera-focus-object')!.addEventListener('click', () => {
    if (!state.objectPath) return;
    const bounds = viewer.objectBounds(state.objectPath);
    if (!bounds) {
      setStatus(`Impossible de recentrer la caméra : aucun maillage pour ${state.objectPath}.`);
      return;
    }
    const aspect = (canvas.clientWidth || canvas.width) / (canvas.clientHeight || canvas.height);
    const pose = focusCameraPoseOnBounds(activeCameraPose(), bounds, aspect);
    void editCamera('Recentrage sur la sélection', () => viewer.setCamera(pose))
      .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraPanel.querySelector<HTMLButtonElement>('#camera-reset')!.addEventListener('click', () => {
    void editCamera('Réinitialisation de caméra', async () => viewer.resetCameraToScene())
      .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraPanel.querySelector<HTMLButtonElement>('#camera-forward')!.addEventListener('click', () => {
    void editCamera('Déplacement de caméra', async () => viewer.moveCamera(viewer.sceneOrbit!.distance * 0.1))
      .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraPanel.querySelector<HTMLButtonElement>('#camera-back')!.addEventListener('click', () => {
    void editCamera('Déplacement de caméra', async () => viewer.moveCamera(-viewer.sceneOrbit!.distance * 0.1))
      .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraPanel.querySelector<HTMLButtonElement>('#camera-save-view')!.addEventListener('click', () => {
    void saveCameraView(cameraViewName.value).catch(error => setStatus(`Vue caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraPanel.querySelector<HTMLButtonElement>('#camera-apply-view')!.addEventListener('click', () => {
    const view = namedCameraViews.find(candidate => candidate.name === cameraViewSelect.value);
    if (!view) return;
    const duration = Number(cameraTransition.value);
    if (!Number.isFinite(duration) || duration < 0 || duration > 30) {
      setStatus('La durée de transition doit être comprise entre 0 et 30 secondes.');
      return;
    }
    void transitionCamera(view.pose, duration).catch(error => setStatus(`Transition caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraPanel.querySelector<HTMLButtonElement>('#camera-add-keyframe')!.addEventListener('click', () => {
    void addCameraKeyframe(Number(cameraTimeline.value)).catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraRemoveKeyframe.addEventListener('click', () => {
    void deleteCameraKeyframe(Number(cameraTimeline.value))
      .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraPlay.addEventListener('click', () => {
    if (cameraTimelinePlaying) cameraTimelinePlaying = false;
    else {
      cameraTimelineTask = playCameraTimeline().catch(error => setStatus(
        `Animation caméra : ${error instanceof Error ? error.message : String(error)}`,
      )).finally(() => { cameraTimelineTask = undefined; });
    }
  });
  let cameraScrubStart: CameraPose | undefined;
  cameraTimeline.addEventListener('pointerdown', () => { cameraScrubStart = activeCameraPose(); });
  cameraTimeline.addEventListener('focus', () => { cameraScrubStart ??= activeCameraPose(); });
  cameraTimeline.addEventListener('input', () => {
    const time = Number(cameraTimeline.value);
    cameraTimelineValue.value = `${time.toFixed(2)} / ${(cameraKeyframes.at(-1)?.time ?? time).toFixed(2)}`;
    cameraRemoveKeyframe.disabled = !cameraKeyframes.some(key => key.time === time);
    void applyCameraTime(time).catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  cameraTimeline.addEventListener('change', () => {
    const before = cameraScrubStart;
    cameraScrubStart = undefined;
    if (!before) return;
    let read = 0;
    const after = activeCameraPose();
    void history.record('Déplacement sur la timeline caméra', () => read++ === 0 ? before : after, restoreCameraPose, async () => {})
      .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
  });
  bindViewSelection(canvas, {
    enabled: () => selectingObjects,
    select: (x, y) => {
      if (operationBusy || deviceLost) return;
      try { actions.object(viewer.pickObject(x, y) ?? ''); }
      catch (error) { setStatus(`Sélection : ${error instanceof Error ? error.message : String(error)}`); }
    },
  });
  // Interactive scripts (onClick): registered after the selection, which consumes its own clicks.
  bindViewClicks(canvas, {
    enabled: () => scriptClick !== undefined && !selectingObjects,
    click: (x, y, event) => {
      if (deviceLost || !viewer.sceneOrbit) return;
      scriptClick?.({ x, y, button: event.button, shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey,
        meta: event.metaKey, ray: viewer.viewRay(x, y) });
    },
  });
  const activeCameraPointers = new Set<number>();
  let cameraGestureStart: ReturnType<typeof activeCameraState> | undefined;
  function recordCameraGesture(before: ReturnType<typeof activeCameraState>, label: string): void {
    requestAnimationFrame(() => {
      if (!viewer.sceneOrbit) return;
      const after = activeCameraState();
      let read = 0;
      void recordHistory(label, () => read++ === 0 ? before : after, restoreCameraState, async () => {})
        .catch(error => setStatus(`Caméra : ${error instanceof Error ? error.message : String(error)}`));
    });
  }
  canvas.addEventListener('pointerdown', event => {
    if (!viewer.sceneOrbit) return;
    if (activeCameraPointers.size === 0) cameraGestureStart = activeCameraState();
    activeCameraPointers.add(event.pointerId);
  }, { capture: true });
  const finishCameraPointer = (event: PointerEvent): void => {
    activeCameraPointers.delete(event.pointerId);
    if (activeCameraPointers.size !== 0 || !cameraGestureStart) return;
    const before = cameraGestureStart;
    cameraGestureStart = undefined;
    recordCameraGesture(before, 'Mouvement de caméra');
  };
  canvas.addEventListener('pointerup', finishCameraPointer, { capture: true });
  canvas.addEventListener('pointercancel', finishCameraPointer, { capture: true });
  canvas.addEventListener('wheel', () => {
    if (activeCameraPointers.size !== 0 || !viewer.sceneOrbit) return;
    recordCameraGesture(activeCameraState(), 'Zoom de caméra');
  }, { capture: true, passive: true });
  refreshCameraControls();

  async function recordMaterial(path: string, label: string, edit: () => Promise<void>): Promise<void> {
    await recordHistory(label, () => materialSnapshot(path), async material => {
      await viewer.restoreProjectMaterials([[path, material]]);
    }, edit);
    refreshAnimation();
  }
  const diagnosticsJson = (): string =>
    journal.export({ scene: state.entry, backend: viewer.backend, gpuMemory: viewer.gpuMemory, status: state.status });
  viewer.setBackend(initialBackend);

  const graphButton = document.querySelector<HTMLButtonElement>('#open-material-graph');
  const graphDialog = materialGraph;
  const libraryButton = document.querySelector<HTMLButtonElement>('#open-material-library');
  const libraryDialog = document.querySelector<HTMLDialogElement>('#material-library');
  const mobileLibraryButton = document.querySelector<HTMLButtonElement>('#mobile-material-library');
  viewMaterialGraph.addEventListener('click', () => graphButton?.click());
  viewMaterialScript.addEventListener('click', () => {
    if (operationBusy || deviceLost || !state.objectPath || !scriptEditor) return;
    const path = state.objectPath;
    void (async () => {
      await scriptEditor.toggle(true);
      const editor = await scriptEditor.editor;
      if (state.objectPath !== path || operationBusy || deviceLost) throw new Error('La sélection a changé.');
      await editor.materialToScript();
      editor.focus();
    })().catch(error => setStatus(`Script du matériau : ${error instanceof Error ? error.message : String(error)}`));
  });
  if (graphButton && graphDialog) {
    graphButton.onclick = () => {
      const path = state.objectPath;
      const target = viewer;
      const material = target.objects.find(object => object.path === path)?.material ?? '';
      function ensureEditable() {
        if (operationBusy || deviceLost || viewer !== target || state.objectPath !== path) {
          throw new Error('Le matériau ne peut pas être modifié pendant cette opération.');
        }
      }
      async function editMaterial(message: string, edit: () => Promise<void>) {
        ensureEditable();
        setBusy(true, message);
        try { await recordMaterial(path, 'Modification du matériau', edit); }
        finally { setBusy(false); }
      }
      async function editGraph(edit: () => Promise<void>) {
        await editMaterial('Compilation du graphe du matériau...', edit);
        const updated = target.objectSurfaceGraph(path);
        if (!updated) throw new Error('Graphe de surface indisponible après recompilation.');
        return updated;
      }
      showMaterialGraph(graphDialog, target.objectSurfaceGraph(path), material, {
        tasks,
        onShowResult: () => workbench.showCompact('view'),
        onShowReference(category, nodeDef) {
          showNodeLibrary(category, nodeDef, true);
        },
        parameters: nodeId => target.objectParameters(path, nodeId),
        nodeDefinitions: () => target.objectNodeDefinitions(path),
        outputs: (nodeId, input) => target.objectGraphOutputs(path, nodeId, input),
        diagnostics: nodeId => target.objectSurfaceInputDiagnostics(path, nodeId),
        backendDiagnostics: () => target.objectMaterialBackendDiagnostics(path),
        async apply(changes) {
          await editMaterial('Application des paramètres du matériau...', () => target.setObjectParameters(path, changes));
          return target.objectSurfaceGraph(path);
        },
        canUnlinkInput: (nodeId, input) => target.canUnlinkObjectGraphInput(path, nodeId, input),
        setInputLink: (nodeId, input, sourceId, output) =>
          editGraph(() => target.setObjectGraphInputLink(path, nodeId, input, sourceId, output)),
        setInputValue: (nodeId, input, value) =>
          editGraph(() => target.setObjectGraphInputValue(path, nodeId, input, value)),
        addNode: (nodeId, input, nodeDef, output) =>
          editGraph(() => target.addObjectNode(path, nodeId, input, nodeDef, output)),
        addNodeDownstream: (sourceId, output, nodeDef, input) =>
          editGraph(() => target.addObjectNodeDownstream(path, sourceId, output, nodeDef, input)),
        variants: () => target.objectMaterialVariants(path),
        variantGraph: slot => target.objectMaterialVariantGraph(path, slot),
        textureSource: file => target.objectTextureExportSource(path, file),
        bakeMaterial: (width, height) => target.bakeObjectMaterial(path, width, height),
        exportSceneGlb: () => target.exportSceneGlb(),
        exportSceneUsd: () => target.exportSceneUsd(),
        saveVariant(slot) {
          ensureEditable();
          target.saveObjectMaterialVariant(path, slot);
        },
        applyVariant: slot => editGraph(() => target.applyObjectMaterialVariant(path, slot)),
        capturePreview(options, signal) {
          ensureEditable();
          return target.captureObjectMaterialPreview(path, options, signal);
        },
        async captureNodePreview(snapshot, nodeId, output, signal) {
          ensureEditable();
          const node = snapshot.nodes.get(nodeId);
          const outputType = node?.nodeDef?.outputs?.find(candidate => candidate.name === output)?.type ?? node?.type;
          if (outputType && isBakeableGraphOutputType(outputType)) {
            return target.captureNodeOutputPreview(snapshot, nodeId, output, signal);
          }
          const code = nodePreviewScript(snapshot, nodeId, output, await scriptLibrary);
          return captureScriptPreview(code, '/World/mxPreviewSphere', signal);
        },
        async captureVariants(options, signal) {
          ensureEditable();
          setBusy(true, 'Calcul des aperçus A/B…');
          try { return await target.captureObjectMaterialVariants(path, options, signal); }
          finally { setBusy(false); }
        },
      }, undefined, path);
    };
  }
  function setBusy(busy: boolean, message?: string): void {
    operationBusy = busy;
    state.busy = busy;
    syncTimeline();
    for (const button of [graphButton, libraryButton, mobileLibraryButton]) {
      if (button) button.disabled = busy;
    }
    if (busy) setStatus('', false);
    if (busy && message) setBusyMessage(message);
    if (!busy && !statusIsError) setStatus('', false);
    if (!busy && shaderBusy) setBusyMessage(shaderBusyMessage);
    showBusy(!statusIsError && (operationBusy || shaderBusy));
    if (localFiles) localFiles.disabled = busy;
    if (localFolder) localFolder.disabled = busy;
    renderControls?.update(state.status, !!state.pathTracingStopped, busy || deviceLost);
    refreshViewSelection();
    refreshLoadedSceneGraph();
    updateInteractiveTask();
    syncMobileScene();
  }

  function refreshViewSelection(): void {
    const object = state.objects.find(item => item.path === state.objectPath);
    const hasGraph = !!object && !!viewer.objectSurfaceGraph(object.path);
    viewSelectionLabel.hidden = !object;
    viewSelectionLabel.textContent = object ? `${object.path.split('/').at(-1)} · ${object.material}` : '';
    viewSelectionLabel.title = object?.path ?? '';
    viewMaterialGraph.disabled = !object || operationBusy || deviceLost;
    viewMaterialScript.hidden = !hasGraph;
    viewMaterialScript.disabled = operationBusy || deviceLost;
    viewSelectToggle.disabled = operationBusy || deviceLost;
    scriptEditor?.refreshSelection();
  }

  function refreshMaterialSelection(): void {
    const selected = viewer.objects.find(object => object.path === state.objectPath)?.assetPath;
    const material = MATERIAL_CATALOG.find(item => new URL(item.path, document.baseURI).href === selected);
    state.materialPath = material?.path ?? '';
    if (graphButton) graphButton.hidden = !state.objectPath;
    for (const button of [libraryButton, mobileLibraryButton]) if (button) button.hidden = false;
    if (graphDialog?.open) graphDialog.close();
    if (libraryDialog?.open) libraryDialog.close();
    refreshViewSelection();
  }

  let cancelPlaybackFrames: (() => void) | undefined;
  let playbackVersion = 0;
  let timeSeekVersion = 0;
  function cancelPlayback(): void {
    playbackVersion++;
    cancelPlaybackFrames?.();
    cancelPlaybackFrames = undefined;
  }
  const pendingTimeUpdates = new Set<Promise<void>>();
  function updateTime(target: InteractiveViewer, time: number): Promise<void> {
    const update = target.setTime(time);
    pendingTimeUpdates.add(update);
    void update.then(() => pendingTimeUpdates.delete(update), () => pendingTimeUpdates.delete(update));
    return update;
  }
  function refreshAnimation(): void {
    cancelPlayback();
    const timeline = viewer.timeline;
    const variantSets = viewer.variantSets;
    // Without a USD time range, the clock also runs for a soundtrack and covers the sound and the
    // camera keys, so "Play with sound" can play it to the end (a sound without end gets 10 minutes).
    const audioEnd = soundtrack ? (soundShaderEnd(soundtrack) ?? ENDLESS_SOUND_SECONDS) * 24 : 0;
    const clockEnd = Math.max(240, viewer.time + 24, Math.ceil(audioEnd), ...(soundtrack ? cameraKeyframes.map(key => key.time) : []));
    const range = timeline?.animated ? { start: timeline.start, end: timeline.end, timeCodesPerSecond: timeline.timeCodesPerSecond }
      : viewer.hasTimeDependentMaterial || soundtrack ? { start: Math.min(0, viewer.time), end: clockEnd, timeCodesPerSecond: 24 } : undefined;
    state.animation = range || variantSets.length ? {
      ...(range ? { timeline: range } : {}),
      time: viewer.time, playing: false, temporalHistory: viewer.pathTracingTemporalHistory, variantSets,
    } : undefined;
    syncTimeline();
  }
  refreshSoundTimeline = refreshAnimation;

  function play(previous: number, target: InteractiveViewer, version = playbackVersion): void {
    cancelPlaybackFrames = schedulePlaybackFrames(async now => {
      const animation = state.animation;
      const timeline = animation?.timeline;
      if (!animation?.playing || !timeline || viewer !== target || deviceLost || version !== playbackVersion) return false;
      if (!operationBusy) {
        let time = soundtrackPlayback?.playing
          ? soundtrackPlayback.time * timeline.timeCodesPerSecond
          : animation.time + Math.min(0.25, (now - previous) / 1000) * timeline.timeCodesPerSecond;
        if (time > timeline.end) {
          time = timeline.start;
          if (soundtrackPlayback) {
            void soundtrackPlayback.play(timeline.start / timeline.timeCodesPerSecond).catch((error: unknown) =>
              setStatus(`Echec de la lecture audio : ${error instanceof Error ? error.message : String(error)}`));
          }
        }
        animation.time = time;
        syncTimeline();
        previous = now;
        await updateTime(target, time);
        await followCameraKeys(time);
      } else {
        previous = now;
      }
      return true;
    }, (error: unknown) => {
      if (version === playbackVersion && state.animation) {
        state.animation.playing = false;
        syncTimeline();
      }
      setStatus(`Echec de l'animation : ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  function refreshObjects(): void {
    state.objects = viewer.objects;
    if (state.turntable) state.turntable.lights = viewer.lights.filter(light => light.type !== 'dome' && light.type !== 'unknown');
    if (!state.objects.some(object => object.path === state.objectPath)) state.objectPath = '';
    viewer.setSelectedObjectPath(state.objectPath || undefined);
    refreshCameraControls();
    refreshMaterialSelection();
    refreshLoadedSceneGraph();
    syncMobileScene();
  }

  selectedMaterial = () => {
    if (!state.objectPath) throw new Error('Sélectionner d’abord un objet de la scène.');
    const graph = viewer.objectSurfaceGraph(state.objectPath);
    if (!graph) throw new Error('L’objet sélectionné n’a pas de graphe MaterialX.');
    const name = viewer.objects.find(object => object.path === state.objectPath)?.material ?? 'material';
    return { graph, name: name.split('/').filter(Boolean).at(-1) ?? 'material' };
  };
  applyScriptMaterial = async (xml) => {
    if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
    if (!state.objectPath) throw new Error('Sélectionner d’abord un objet de la scène.');
    // The viewer re-reads the document whenever the scene reloads, so the URL is kept alive.
    const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
    forgetHistory();
    setBusy(true, 'Application du matériau scripté...');
    try { await viewer.setObjectMaterial(state.objectPath, url); }
    finally {
      refreshObjects();
      refreshAnimation();
      setBusy(false);
    }
  };

  async function loadEntry(entry: string, preserveCamera = false, restoreSavedCamera = !preserveCamera): Promise<boolean> {
    forgetHistory();
    await stopCameraTimeline();
    if (!preserveCamera && state.entry !== entry) {
      namedCameraViews = [];
      cameraKeyframes = [];
    }
    sceneChanging = hasLoadedScene;
    if (sceneChanging) {
      state.shaderErrors = '';
      state.warnings = '';
      setDiagnostics('shader', '');
      setDiagnostics('import', '');
    }
    setBusy(true, `Chargement de ${entry}...`);
    let imported: LocalGltfScene | undefined;
    try {
      const config = SCENE_CATALOG.find(scene => scene.entry === entry);
      const sceneUrl = new URL(entry, document.baseURI);
      if (config?.materialOverride) sceneUrl.hash = '';
      const url = sceneUrl.href;
      if (/\.(gltf|glb)$/i.test(new URL(url).pathname)) {
        const { importLocalGltf } = await import('./scene/local-gltf.ts');
        imported = await importLocalGltf([], undefined, url);
      }
      const localFile = imported?.localFiles?.entry ?? (localScene?.entry === entry ? localScene.localFiles?.entry : undefined);
      const cameraKey = entry === scriptStageEntry() ? scriptStageCameraKey
        : localFile ? await localCameraKey(localFile) : `url:${url}`;
      const materialOverride = config?.materialOverride;
      const overrides = materialOverride
        ? new Map([[materialOverride.objectPath, {
          assetPath: new URL(materialOverride.assetPath, document.baseURI).href,
          materialName: materialOverride.materialName,
        }]])
        : new Map();
      // An explicit ?res= wins on the initial load.
      if (config?.resolution && !preserveCamera && (hasLoadedScene ? state.entry !== entry : !params.has('res'))) {
        await resizeViewer(config.resolution);
      }
      await viewer.load(url, overrides, preserveCamera, {
        ...(imported ? imported.options : {}),
        ...(!imported && localScene?.entry === entry ? localScene.options : {}),
        ...(scriptStage && entry === scriptStageEntry() ? scriptStage : {}),
        ...(config?.textureRoot ? { textureRoot: new URL(config.textureRoot, document.baseURI).href } : {}),
      });
      activeSceneCameraKey = cameraKey;
      viewCameraStatus.value = '';
      if (restoreSavedCamera) await restoreSavedSceneCamera(cameraKey);
      refreshCameraControls();
      sceneRevision++;
      state.entry = entry;
      state.pathTracingDepth = viewer.pathTracingDepth;
      state.objectPath = '';
      refreshObjects();
      refreshAnimation();
      if (localScene && (imported || localScene.entry !== entry)) {
        state.scenes = state.scenes.filter(scene => scene.entry !== localScene?.entry || !scene.label.startsWith('Local - '));
        localScene.dispose();
        localScene = undefined;
      }
      if (imported) localScene = imported;
      state.warnings = localScene?.warnings.join('\n\n') ?? '';
      setDiagnostics('import', state.warnings);
      hasLoadedScene = true;
      return true;
    } catch (error) {
      imported?.dispose();
      if (!deviceLost) setStatus(`Echec du chargement: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    } finally {
      sceneChanging = false;
      setBusy(false);
    }
  }

  async function openLocalFiles(input: HTMLInputElement): Promise<void> {
    const files = Array.from(input.files ?? []);
    if (!files.length) return;
    workbench.showCompact('view');
    setBusy(true, 'Import des fichiers glTF...');
    let imported: LocalGltfScene | undefined;
    const previous = localScene;
    try {
      const { importLocalGltf } = await import('./scene/local-gltf.ts');
      imported = await importLocalGltf(files);
      localScene = imported;
      if (!await loadEntry(imported.entry)) {
        localScene = previous;
        imported.dispose();
        return;
      }
      state.scenes = state.scenes.filter(scene => scene.entry !== previous?.entry);
      state.scenes.push({ label: `Local - ${imported.name}`, entry: imported.entry });
      previous?.dispose();
    } catch (error) {
      localScene = previous;
      imported?.dispose();
      console.error('Local glTF import failed:', error);
      setStatus(`Echec de l'import glTF : ${error instanceof Error ? error.message : String(error)}`);
    } finally { input.value = ''; setBusy(false); }
  }
  localFiles?.addEventListener('change', () => void openLocalFiles(localFiles));
  localFolder?.addEventListener('change', () => void openLocalFiles(localFolder));

  async function operation(message: string, action: () => Promise<void>): Promise<void> {
    setBusy(true, message);
    try { await action(); }
    catch (error) { setStatus(`${message} ${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  }
  function recordUi<T>(label: string, read: () => T, apply: (value: T) => void | Promise<void>, value: T): void {
    void operation(`${label} :`, () => recordHistory(label, read, apply, () => apply(value)));
  }
  function traverseHistory(direction: 'undo' | 'redo'): void {
    if (operationBusy || deviceLost || history.busy) return;
    void operation(direction === 'undo' ? 'Annulation :' : 'Rétablissement :', async () => {
      await stopPlayback();
      await history[direction]();
      refreshObjects();
      refreshAnimation();
    });
  }
  async function resizeViewer(size: ViewerResolution): Promise<void> {
    forgetHistory();
    await viewer.resize(...resolutionSize(size));
    state.resolution = size;
  }
  // Stopping or pausing the interactive render also holds timeline playback (and its sound);
  // restarting or resuming the render plays on from there.
  let playbackHeldByRender = false;
  const holdPlayback = (): void => {
    if (!state.animation?.playing) return;
    actions.play?.(false);
    playbackHeldByRender = true;
  };
  const releasePlayback = (): void => {
    if (!playbackHeldByRender) return;
    playbackHeldByRender = false;
    actions.play?.(true);
  };
  const actions: ViewerUiActions = {
    undo: () => traverseHistory('undo'),
    redo: () => traverseHistory('redo'),
    // A scene opened from the menu starts from its own look: a script's environment (`environment()`)
    // and image shader (`postprocess()`, lens) would otherwise stay on it. Lighting presets stay.
    scene: entry => {
      void (async () => {
        if (identifyLightingSource(viewer.projectShaders.environment) === 'custom') await viewer.setEnvironmentShader(undefined);
        if (viewer.projectShaders.image) {
          viewer.setImageShader(undefined);
          refreshCameraControls();
        }
        await loadEntry(entry);
      })();
    },
    resolution: size => { void operation('Redimensionnement du rendu...', async () => {
      await resizeViewer(size);
    }); },
    pathTracingDepth: depth => {
      forgetHistory();
      viewer.setPathTracingDepth(depth);
      state.pathTracingDepth = viewer.pathTracingDepth;
    },
    pathTracingFireflyClamp: value => {
      viewer.setPathTracingFireflyClamp(value);
      state.pathTracingFireflyClamp = viewer.pathTracingFireflyClamp;
    },
    quality: quality => recordUi('Profil raster', () => viewer.rasterQuality, async value => { await viewer.setRasterQuality(value); state.rasterQuality = value; }, quality),
    backend: backend => recordUi('Moteur de rendu', () => viewer.backend, value => {
      viewer.setBackend(value);
      state.backend = value;
      refreshCameraControls();
    }, backend),
    environment: enabled => recordUi('Environnement', () => state.environmentEnabled, value => { viewer.setEnvironmentEnabled(value); state.environmentEnabled = value; }, enabled),
    lightingPreset: preset => {
      const read = () => ({ shader: viewer.projectShaders.environment, enabled: state.environmentEnabled });
      const apply = async (value: ReturnType<typeof read>) => {
        await viewer.setEnvironmentShader(value.shader);
        viewer.setEnvironmentEnabled(value.enabled);
        state.environmentEnabled = value.enabled;
        refreshAnimation();
      };
      recordUi('Éclairage', read, apply, { shader: preset === 'scene' ? undefined : lightingPreset(preset),
        enabled: true });
    },
    turntable: options => {
      if (operationBusy || deviceLost || turntableController) return;
      const target = viewer;
      const controller = new AbortController();
      const task = tasks.create('Capture turntable', 'Arrêt possible ; la relance recommence au début depuis Rendu.');
      const cancel = (): void => { controller.abort(); task.update({ progress: 'Annulation en cours…', actions: [] }); };
      task.update({ state: 'running', progress: 'Préparation de la capture…', actions: [{ label: 'Arrêter', run: cancel }] });
      const panel = state.turntable!;
      turntableController = controller;
      panel.running = true;
      panel.message = 'Préparation de la capture…';
      if (state.animation?.playing) {
        state.animation.playing = false;
        cancelPlayback();
      }
      const pointerEvents = canvas.style.pointerEvents;
      canvas.style.pointerEvents = 'none';
      setBusy(true, 'Capture turntable…');
      void (async () => {
        try {
          if (target.backend !== 'pathtracing') throw new Error('Sélectionnez le path tracing.');
          if (outputFormat !== 'rgba8unorm' && outputFormat !== 'bgra8unorm') throw new Error('Format de sortie non pris en charge.');
          const check = () => {
            controller.signal.throwIfAborted();
            if (deviceLost || viewer !== target) throw new Error('Périphérique ou scène perdu pendant la capture.');
          };
          await Promise.all([...pendingTimeUpdates]);
          check();
          const rotation = target.turntable(options.target, options.path);
          const images = await captureTurntable({
            ...options, signal: controller.signal, ...rotation,
            progress: (done, total) => {
              panel.message = `Capture turntable : ${done} / ${total} images.`;
              task.update({ progress: panel.message });
              setBusyMessage(panel.message);
            },
            capture: async () => {
              const image = await captureRgba(currentGpu.device, canvas.width, canvas.height, {
                pathTrace: view => target.renderPathTraceTo(view, options.samples, undefined, check),
              }, check, outputFormat);
              const offscreen = new OffscreenCanvas(image.width, image.height);
              const context = offscreen.getContext('2d');
              if (!context) throw new Error('Encodage PNG indisponible.');
              context.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
              const blob = await offscreen.convertToBlob({ type: 'image/png' });
              return new Uint8Array(await blob.arrayBuffer());
            },
          });
          check();
          if (options.frames === 1) downloadBlob(new Blob([images['turntable_001.png']!], { type: 'image/png' }), 'turntable_001.png');
          else {
            const { zipSync } = await import('three/addons/libs/fflate.module.js');
            check();
            downloadBlob(new Blob([zipSync(images, { level: 0 })], { type: 'application/zip' }), 'turntable.zip');
          }
          panel.message = 'Capture terminée : téléchargement lancé.';
          task.update({ state: 'finished', progress: '', result: panel.message });
        } catch (error) {
          panel.message = controller.signal.aborted ? 'Capture annulée ; aucune image téléchargée.'
            : `Échec de la capture : ${error instanceof Error ? error.message : String(error)}`;
          task.update({ state: controller.signal.aborted ? 'stopped' : 'error', progress: '', result: panel.message });
        } finally {
          canvas.style.pointerEvents = pointerEvents;
          panel.running = false;
          turntableController = undefined;
          if (!deviceLost && viewer === target) setBusy(false);
        }
      })();
    },
    cancelTurntable: () => { turntableController?.abort(); },
    denoise: enabled => recordUi('Débruitage', () => state.denoise, value => { viewer.setPathTracingDenoise(value); state.denoise = value; }, enabled),
    compareDenoiser: enabled => viewer.setPathTracingDenoiserComparison(enabled),
    adaptive: enabled => recordUi('Échantillonnage adaptatif', () => viewer.pathTracingAdaptive, value => viewer.setPathTracingAdaptive(value), enabled),
    pathTracingView: view => recordUi('Vue de rendu', () => viewer.pathTracingView, value => viewer.setPathTracingView(value), view),
    exportAov: () => {
      const current = state.status;
      const selectedView = current?.pathTracingView;
      if (current?.backend !== 'pathtracing' || current.pathTracer !== 'ready' ||
          selectedView === undefined || selectedView === 'beauty') {
        setStatus('Sélectionnez un AOV path tracing prêt avant de l’exporter.');
        return;
      }
      void operation('Export de l’AOV...', async () => {
        await scriptOperation(`Export AOV PNG — ${selectedView}`, 'Export non interruptible ; relancer depuis les réglages avancés.', async () => {
          await device.queue.onSubmittedWorkDone();
          await downloadDisplayedAovPng(canvas, state.entry, selectedView);
        });
      });
    },
    exportAovHdr: () => {
      const current = state.status;
      const selectedView = current?.pathTracingView;
      if (current?.backend !== 'pathtracing' || current.pathTracer !== 'ready' ||
          selectedView === undefined || selectedView === 'beauty' || current.samples === 0) {
        setStatus('Attendez des samples dans un AOV path tracing avant de l’exporter en HDR.');
        return;
      }
      void operation('Export HDR de l’AOV...', async () => {
        await scriptOperation(`Export AOV HDR — ${selectedView}`, 'Export non interruptible ; relancer depuis les réglages avancés.', async () => {
          const image = await viewer.readPathTracingAov();
          await downloadPathTraceAovPfm(state.entry, selectedView, image);
        });
      });
    },
    limits: limits => recordUi('Limites de rendu', () => viewer.pathTracingLimits, value => viewer.setPathTracingLimits(value), limits),
    restartPathTracing: () => {
      if (state.backend !== 'raster' && (state.status?.samples ?? 0) > 0 && !globalThis.confirm('Relancer le rendu interactif ? L’accumulation actuelle sera perdue.')) return;
      state.pathTracingStopped = false;
      viewer.restartPathTracing();
      releasePlayback();
    },
    exposure: value => recordUi('Exposition', () => ({
      override: viewer.snapshotState().settings.exposure, display: state.exposure,
    }), next => { viewer.setExposure(next.override); state.exposure = next.display; }, { override: value, display: value }),
    tonemap: value => recordUi('Tonemapping', () => state.tonemap, async next => { await viewer.setTonemap(next); state.tonemap = next; }, value),
    pause: () => {
      if (state.pathTracingStopped) { actions.restartPathTracing(); return; }
      const pausing = !viewer.pathTracingPaused;
      recordUi('Pause du rendu', () => viewer.pathTracingPaused, value => viewer.setPathTracingPaused(value), pausing);
      if (pausing) holdPlayback(); else releasePlayback();
    },
    openFiles: folder => (folder ? localFolder : localFiles)?.click(),
    object: path => {
      state.objectPath = path;
      viewer.setSelectedObjectPath(path || undefined);
      refreshCameraControls();
      refreshMaterialSelection();
      syncMobileScene();
    },
    time: time => {
      if (!state.animation) return;
      forgetHistory();
      actions.play?.(false);
      state.animation.time = time;
      syncTimeline();
      const target = viewer;
      const version = ++timeSeekVersion;
      void (async () => {
        await Promise.all([...pendingTimeUpdates]);
        if (version === timeSeekVersion && viewer === target) {
          await updateTime(target, time);
          await followCameraKeys(time);
        }
      })().catch((error: unknown) => setStatus(`Echec de l'animation : ${error instanceof Error ? error.message : String(error)}`));
    },
    play: playing => {
      if (!state.animation?.timeline) return;
      playbackHeldByRender = false;
      if (playing) forgetHistory();
      state.animation.playing = playing;
      syncTimeline();
      cancelPlayback();
      if (playing) {
        const target = viewer;
        const version = playbackVersion;
        const timeline = state.animation.timeline;
        const audioStart = soundtrackPlayback?.play(state.animation.time / timeline.timeCodesPerSecond);
        void Promise.all([...pendingTimeUpdates, ...(audioStart ? [audioStart] : [])]).then(() => {
          if (state.animation?.playing && viewer === target && version === playbackVersion) play(performance.now(), target, version);
        }, (error: unknown) => {
          if (version === playbackVersion && state.animation) {
            state.animation.playing = false;
            syncTimeline();
          }
          setStatus(`Echec de la lecture : ${error instanceof Error ? error.message : String(error)}`);
        });
      } else if (soundtrackPlayback?.playing) {
        const timeline = state.animation.timeline;
        const time = Math.max(timeline.start, Math.min(timeline.end,
          soundtrackPlayback.pause() * timeline.timeCodesPerSecond));
        state.animation.time = time;
        syncTimeline();
        const target = viewer;
        const version = ++timeSeekVersion;
        void Promise.all([...pendingTimeUpdates]).then(async () => {
          if (version === timeSeekVersion && viewer === target) {
            await updateTime(target, time);
            await followCameraKeys(time);
          }
        }).catch((error: unknown) => setStatus(`Echec de la pause audio : ${error instanceof Error ? error.message : String(error)}`));
      }
    },
    temporalHistory: samples => recordUi('Historique temporel', () => viewer.pathTracingTemporalHistory, value => {
      viewer.setPathTracingTemporalHistory(value);
      if (state.animation) state.animation.temporalHistory = value;
    }, samples),
    variant: (path, set, variant) => { void operation('Changement de variante...', async () => {
      forgetHistory();
      const playing = state.animation?.playing ?? false;
      try { await viewer.setVariant(path, set, variant); }
      finally {
        refreshObjects();
        refreshAnimation();
        if (playing) actions.play?.(true);
      }
    }); },
    material: path => { void operation('Application du matériau...', async () => {
      forgetHistory();
      const compiled = MATERIAL_CATALOG.find(item => item.path === path)?.compiled;
      try {
        await viewer.setObjectMaterial(
          state.objectPath,
          path ? new URL(path, document.baseURI).href : undefined,
          compiled ? new URL(compiled, document.baseURI).href : undefined,
        );
      }
      finally { refreshObjects(); refreshAnimation(); }
    }); },
  };
  viewSelectToggle.addEventListener('click', () => {
    selectingObjects = !selectingObjects;
    viewSelectToggle.setAttribute('aria-pressed', String(selectingObjects));
    viewSurface.toggleAttribute('data-selecting', selectingObjects);
    if (!selectingObjects) actions.object('');
  });
  const interactiveTask = tasks.create('Interactive render', 'Pausing preserves accumulation as long as the scene does not change. Restarting resets the samples.', true);
  let interactiveCompletionReady = false;
  let interactiveCompletionError = '';
  let pendingInteractiveCompletion: object | undefined;
  const stopInteractive = (): void => {
    forgetHistory();
    holdPlayback();
    state.pathTracingStopped = true;
    viewer.stopInteractiveRendering();
    renderControls?.update(state.status, true, operationBusy || deviceLost);
    updateInteractiveTask();
  };
  updateInteractiveTask = () => {
    const status = state.status;
    const available = !!status && (status.backend === 'raster' || status.pathTracer === 'ready')
      && !status.fallback && !operationBusy && !deviceLost;
    const candidate = !!status && status.backend !== 'raster' && status.pathTracer === 'ready' && !status.fallback
      && !state.pathTracingStopped && !deviceLost && !!status.pathTracingProgress?.stopReason;
    if (!candidate) {
      pendingInteractiveCompletion = undefined;
      interactiveCompletionReady = false;
      interactiveCompletionError = '';
    } else if (!interactiveCompletionReady && !interactiveCompletionError && !pendingInteractiveCompletion) {
      const marker = {};
      const device = currentGpu.device;
      const target = viewer;
      pendingInteractiveCompletion = marker;
      void device.queue.onSubmittedWorkDone().then(() => {
        if (pendingInteractiveCompletion !== marker) return;
        pendingInteractiveCompletion = undefined;
        if (deviceLost || currentGpu.device !== device || viewer !== target) return;
        interactiveCompletionReady = true;
        updateInteractiveTask();
      }, (error: unknown) => {
        if (pendingInteractiveCompletion !== marker) return;
        pendingInteractiveCompletion = undefined;
        interactiveCompletionError = `GPU completion failed: ${error instanceof Error ? error.message : String(error)}`;
        updateInteractiveTask();
      });
    }
    const stateName = interactiveTaskState(status, !!state.pathTracingStopped, deviceLost, interactiveCompletionReady, !!interactiveCompletionError);
    interactiveTask.update({ state: stateName, progress: deviceLost ? 'WebGPU device lost.'
      : interactiveCompletionError || describeInteractiveRender(status, !!state.pathTracingStopped),
      result: stateName === 'finished' ? 'Image available in the view.' : '',
      actions: available ? [
        ...(status.backend !== 'raster' && !state.pathTracingStopped && !status.pathTracingProgress?.stopReason
          ? [{ label: status.pathTracingPaused ? 'Resume' : 'Pause', run: () => actions.pause() }] : []),
        ...(!state.pathTracingStopped ? [{ label: 'Stop', run: stopInteractive }] : []),
        { label: 'Restart', run: () => actions.restartPathTracing() },
      ] : [] });
  };
  updateInteractiveTask();
  const renderControlsElement = document.getElementById('render-controls');
  if (typeof HTMLElement !== 'undefined' && renderControlsElement instanceof HTMLElement) {
    renderControls = new RenderControls(renderControlsElement, {
      pause: () => actions.pause(),
      stop: stopInteractive,
      restart: () => actions.restartPathTracing(),
    });
    renderControls.update(state.status, !!state.pathTracingStopped, operationBusy || deviceLost);
  }
  const sceneSelect = scenePanel.querySelector('#mobile-scene-select');
  const reloadScene = scenePanel.querySelector('#mobile-scene-reload');
  const objectSelect = scenePanel.querySelector('#mobile-object-select');
  const openMobileFiles = scenePanel.querySelector('#mobile-open-files');
  if (typeof HTMLSelectElement !== 'undefined' && sceneSelect instanceof HTMLSelectElement
    && objectSelect instanceof HTMLSelectElement && openMobileFiles instanceof HTMLButtonElement && reloadScene instanceof HTMLButtonElement) {
    syncMobileScene = () => {
      sceneSelect.replaceChildren(...state.scenes.map(scene => new Option(scene.label, scene.entry)));
      sceneSelect.value = state.entry;
      sceneSelect.disabled = state.busy;
      reloadScene.disabled = state.busy || deviceLost || !hasLoadedScene;
      objectSelect.replaceChildren(new Option('No object selected', ''), ...state.objects.map(object => new Option(object.path, object.path)));
      objectSelect.value = state.objectPath;
      objectSelect.disabled = state.busy || state.objects.length === 0;
      openMobileFiles.disabled = state.busy;
    };
    sceneSelect.addEventListener('change', () => {
      workbench.showCompact('view');
      actions.scene(sceneSelect.value);
    });
    reloadScene.addEventListener('click', async () => {
      if (state.busy || deviceLost || !hasLoadedScene) return;
      if (!confirm('Recharger entièrement la scène source ? Les modifications locales de la scène seront perdues.')) return;
      workbench.showCompact('view');
      if (await loadEntry(state.entry)) {
        namedCameraViews = [];
        cameraKeyframes = [];
        viewer.restartPathTracing();
        refreshCameraControls();
      }
    });
    objectSelect.addEventListener('change', () => actions.object(objectSelect.value));
    openMobileFiles.addEventListener('click', () => actions.openFiles(false));
    syncMobileScene();
  }
  timelinePlay.addEventListener('click', () => actions.play?.(!state.animation?.playing));
  timelineSound.addEventListener('click', () => {
    soundtrackMuted = !soundtrackMuted;
    if (soundtrackPlayback) soundtrackPlayback.muted = soundtrackMuted;
    syncTimeline();
  });
  timelineTime.addEventListener('input', () => actions.time?.(Number(timelineTime.value)));
  /**
   * Pause requested by the remote render server (__mxControl): the path tracer stops accumulating
   * and the running script waits before its next statement. Waits do not time out meanwhile.
   */
  let held: { resume: Promise<void>; release: () => void; tracer: boolean } | undefined;
  scriptControl.pause = () => {
    if (!held) {
      let release!: () => void;
      const resume = new Promise<void>(resolve => { release = resolve; });
      const tracer = viewer.backend !== 'raster' && !viewer.pathTracingPaused;
      if (tracer) { forgetHistory(); viewer.setPathTracingPaused(true); }
      held = { resume, release, tracer };
    }
    return true;
  };
  scriptControl.resume = () => {
    if (held) {
      if (held.tracer) { forgetHistory(); viewer.setPathTracingPaused(false); }
      held.release();
      held = undefined;
    }
    return false;
  };
  scriptControl.wait = () => held?.resume;
  /** Polls `done` every 100 ms; fails after `seconds` (paused time excluded) or when the device is lost. */
  async function waitFor(done: () => boolean, seconds: number, what: string): Promise<void> {
    let end = performance.now() + seconds * 1000;
    while (!done()) {
      if (deviceLost) throw new Error(`Périphérique WebGPU perdu pendant l’attente : ${what}.`);
      if (performance.now() > end) throw new Error(`Délai dépassé (${seconds} s) : ${what}.`);
      await new Promise(resolve => setTimeout(resolve, 100));
      if (held) end += 100;
    }
  }
  /** Lets the viewer draw the current state before an image is saved. */
  async function nextFrame(): Promise<void> {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await currentGpu.device.queue.onSubmittedWorkDone();
  }
  const projectHostBase: Pick<ScriptHost, 'loadScene' | 'loadStage' | 'objects' | 'renderSettings'> = {
    async loadScene(entry) {
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      const resolvedEntry = resolveSceneAssetEntry(entry);
      if (!state.scenes.some(scene => scene.entry === resolvedEntry)) state.scenes.push({ entry: resolvedEntry, label: entry });
      if (!await loadEntry(resolvedEntry)) throw new Error(state.error || `Échec du chargement de ${entry}.`);
    },
    async loadStage(stage, source) {
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      const entry = scriptStageEntry();
      const { importUsdaLayer } = await import('./render/usd-scene-assets.ts');
      const options = { imported: await importUsdaLayer(entry, stage.usda, stage.materials) };
      // Reloading the scripted scene (a primitive changed) keeps the camera.
      const reload = state.entry === entry;
      scriptStageCameraKey = source ? await scriptCameraKey(source.script) : undefined;
      scriptStage = options;
      if (!state.scenes.some(scene => scene.entry === entry)) state.scenes.push({ entry, label: 'Script - primitives' });
      if (!await loadEntry(entry, reload, source?.firstLoad ?? !reload)) throw new Error(state.error || 'Échec du chargement de la scène du script.');
      projectStage = { usda: stage.usda, materials: new Map(stage.materials) };
    },
    objects: () => viewer.objects.map(object => object.path),
    renderSettings: () => {
      const limits = viewer.pathTracingLimits;
      const budget = viewer.gpuMemory.budget;
      return {
        backend: state.backend, resolution: state.resolution, depth: state.pathTracingDepth, quality: state.rasterQuality,
        environment: state.environmentEnabled, denoise: state.denoise, exposure: state.exposure, tonemap: state.tonemap,
        view: viewer.pathTracingView, adaptive: viewer.pathTracingAdaptive, noiseTarget: limits.targetRelativeError,
        stopOnConvergence: limits.stopOnConvergence, timeBudget: limits.timeBudgetSeconds, paused: viewer.pathTracingPaused,
        compare: state.status?.denoiserComparison ?? false, temporalHistory: viewer.pathTracingTemporalHistory,
        memoryBudget: budget === undefined ? 0 : budget / 2 ** 20,
      };
    },
  };
      const projectInput = document.querySelector<HTMLInputElement>('#project-file');
      const saveProjectButton = document.querySelector<HTMLButtonElement>('#save-project');
      const openProjectButton = document.querySelector<HTMLButtonElement>('#open-project');
      const projectDialog = required(document.querySelector<HTMLDialogElement>('#project-dialog'));
      const projectName = required(document.querySelector<HTMLInputElement>('#project-name'));
      const projectStatus = required(document.querySelector<HTMLOutputElement>('#project-status'));
      const closeProjectButton = required(document.querySelector<HTMLButtonElement>('#close-project'));
      let projectRunning = false;
      async function saveProject(name: string): Promise<string> {
            await Promise.all([...pendingTimeUpdates]);
            const snapshot = viewer.snapshotState();
            const scene = snapshot.scene;
            if (!scene) throw new Error('Aucune scène chargée.');
            if (scene.options.structuralEdits) {
              throw new Error('Les modifications structurelles des scènes importées ne sont pas encore prises en charge dans les projets. Recharger la scène source avant de sauvegarder un projet.');
            }
            if (scene.compiledOverrides.size || scene.options.variantSelections?.size) {
              throw new Error('Les matériaux compilés et sélections de variantes USD ne sont pas pris en charge.');
            }
            const { ProjectAssetCollector } = await import('./project-assets.ts');
            const collector = new ProjectAssetCollector();
            let source: NonNullable<Project['source']>;
            let stage: Project['stage'];
            if (state.entry === scriptStageEntry() && projectStage) {
              source = { kind: 'script' };
              stage = { usda: projectStage.usda, materials: await Promise.all([...projectStage.materials].map(async ([path, xml]) =>
                [path, await collector.xml(xml, new URL(path, scene.entry).href)] as [string, string])) };
            } else if (localScene?.localFiles && localScene.entry === state.entry) {
              const { entry, files } = localScene.localFiles;
              const pathOf = (file: File): string => (file.webkitRelativePath || file.name).replaceAll('\\', '/');
              source = { kind: 'gltf', entry: pathOf(entry), files: await Promise.all(files.map(async file => {
                return { path: pathOf(file), data: await collector.file(file) };
              })) };
              stage = { usda: '#usda 1.0', materials: [] };
            } else {
              if (!/^https?:/i.test(scene.entry)) throw new Error(`Scène non portable : ${scene.entry}.`);
              source = { kind: 'external', url: scene.entry,
                ...(scene.options.textureRoot ? { textureRoot: new URL(scene.options.textureRoot, document.baseURI).href } : {}) };
              stage = { usda: '#usda 1.0', materials: [] };
            }
            const overrides: Project['overrides'] = [];
            for (const [path, override] of scene.overrides) {
              const response = await fetch(override.assetPath);
              if (!response.ok) throw new Error(`Matériau inaccessible : ${override.assetPath}`);
              overrides.push([path, { xml: await collector.xml(await response.text(), override.assetPath), materialName: override.materialName }]);
            }
            const materials = await collector.materials(viewer.projectMaterials(), (path, file) => viewer.objectTextureExportSource(path, file));
            if ([...scene.parameters.keys()].some(path => !materials.some(([key]) => key === path))) {
              throw new Error('Un matériau modifié ne possède pas de graphe éditable.');
            }
            const editor = await scriptEditor!.editor;
            const sceneGraph = editor.sceneGraphState();
            const project: Project = {
              format: 'materialx-webgpu-project', version: 2, source,
              script: editor.script,
              ...(sceneGraph ? { sceneGraph } : {}),
              stage,
              overrides, materials,
              scene: { time: scene.time, camera: projectCamera(scene.orbit),
                cameraViews: namedCameraViews, cameraKeyframes,
                transforms: [...scene.transforms].map(([path, matrix]) => [path, [...matrix]]),
                visibility: [...scene.visibility], lights: [...scene.lights] },
              settings: snapshot.settings, shaders: viewer.projectShaders,
              resolution: state.resolution, memoryBudget: viewer.gpuMemory.budget ?? null, objectPath: state.objectPath,
            };
            const json = encodeProject(project);
            downloadBlob(new Blob([json], { type: 'application/json' }), name);
            return `Textures incorporées : ${collector.dependencies.size}${collector.dependencies.size ? `\n${[...collector.dependencies].join('\n')}` : ''}.\n${source.kind === 'gltf'
              ? `Fichiers glTF incorporés : ${source.files.map(file => file.path).join(', ')}.`
              : source.kind === 'external' ? `Scène externe référencée : ${source.url}. Ses dépendances transitives restent externes et doivent être accessibles.`
                : 'Scène de script incorporée.'} Le script peut nécessiter ses propres ressources pour être réexécuté.`;
      }
      if (saveProjectButton && openProjectButton && projectInput) {
        const workflowProject = required(document.querySelector<HTMLButtonElement>('#workflow-project'));
        workflowProject.disabled = sceneProject.disabled = false;
        for (const button of [workflowProject, sceneProject]) {
          button.addEventListener('click', () => {
            projectStatus.textContent = '';
            projectDialog.showModal();
          });
        }
        closeProjectButton.onclick = () => { if (!projectRunning) projectDialog.close(); };
        projectDialog.addEventListener('cancel', event => { if (projectRunning) event.preventDefault(); });
        const projectOperation = async (message: string, success: string, action: () => Promise<void | string>): Promise<void> => {
          if (operationBusy || deviceLost || projectRunning) {
            projectStatus.textContent = 'Le viewer est occupé ou indisponible.';
            return;
          }
          projectRunning = true;
          saveProjectButton.disabled = openProjectButton.disabled = closeProjectButton.disabled = projectName.disabled = true;
          projectStatus.textContent = message;
          setBusy(true, message);
          try {
            const detail = await action();
            projectStatus.textContent = detail ? `${success}\n${detail}` : success;
          } catch (error) {
            const detail = `${message} ${error instanceof Error ? error.message : String(error)}`;
            projectStatus.textContent = detail;
            setStatus(detail);
          } finally {
            projectRunning = false;
            saveProjectButton.disabled = openProjectButton.disabled = closeProjectButton.disabled = projectName.disabled = false;
            setBusy(false);
          }
        };
        openProjectButton.onclick = () => {
          if (operationBusy || deviceLost || projectRunning) projectStatus.textContent = 'Le viewer est occupé ou indisponible.';
          else projectInput.click();
        };
        saveProjectButton.onclick = () => {
          const name = projectName.value.trim();
          const issue = fileNameIssue(name);
          if (issue) {
            projectStatus.textContent = issue;
            return;
          }
          void projectOperation('Enregistrement du projet…', `Projet enregistré : téléchargement de ${name}.mxproject lancé.`,
            () => saveProject(`${name}.mxproject`));
        };
        projectInput.onchange = () => {
          const file = projectInput.files?.[0];
          projectInput.value = '';
          if (!file) return;
          void projectOperation('Ouverture du projet…', 'Projet ouvert.', async () => {
            const project = decodeProject(await file.text());
            const editor = await scriptEditor!.editor;
            await editor.validateSceneGraphState(project.script, project.sceneGraph);
            forgetHistory();
            cameraTimelinePlaying = false;
            if (state.animation?.playing) {
              state.animation.playing = false;
              cancelPlayback();
            }
            await Promise.all([...pendingTimeUpdates]);
            let entry = scriptStageEntry();
            const stage = { usda: project.stage.usda, materials: new Map(project.stage.materials) };
            let options: SceneLoadOptions;
            let imported: LocalGltfScene | undefined;
            if (project.source?.kind === 'gltf') {
              const { projectFile } = await import('./project-assets.ts');
              const source = project.source;
              const files = source.files.map(file => projectFile(file.path, file.data));
              const entryFile = files.find(file => file.name === source.entry);
              const { importLocalGltf } = await import('./scene/local-gltf.ts');
              imported = await importLocalGltf(files, entryFile);
              entry = imported.entry;
              options = imported.options;
            } else if (project.source?.kind === 'external') {
              entry = project.source.url;
              const response = await fetch(entry);
              if (!response.ok) throw new Error(`Scène externe inaccessible : ${entry} (HTTP ${response.status}).`);
              if (/\.(gltf|glb)$/i.test(new URL(entry).pathname)) {
                const { importLocalGltf } = await import('./scene/local-gltf.ts');
                imported = await importLocalGltf([], undefined, entry);
                options = imported.options;
              } else options = { ...(project.source.textureRoot ? { textureRoot: project.source.textureRoot } : {}) };
            } else {
              const { importUsdaLayer } = await import('./render/usd-scene-assets.ts');
              options = { imported: await importUsdaLayer(entry, stage.usda, stage.materials) };
              if (options.imported!.scene.materials.some(material => !stage.materials.has(material.assetPath))) {
                throw new Error('Une référence de matériau de la scène n’est pas incorporée.');
              }
            }
            options = { ...options, strictTextures: true };
            try {
              const overrides = new Map(project.overrides.map(([path, material]) => [path, {
                assetPath: URL.createObjectURL(new Blob([material.xml], { type: 'application/xml' })), materialName: material.materialName,
              }]));
              const size = project.resolution;
              sceneRevision++;
              await viewer.resize(...resolutionSize(size));
              await viewer.setMemoryBudget(project.memoryBudget ?? undefined);
              await viewer.setEnvironmentShader(project.shaders.environment);
              viewer.setImageShader(undefined);
              await viewer.restoreState({
                scene: { entry, options, overrides, compiledOverrides: new Map(), time: project.scene.time,
                  orbit: restoreCamera(project.scene.camera, canvas.width / canvas.height),
                  transforms: new Map(project.scene.transforms as Array<[string, import('./scene/transforms.ts').Mat4]>),
                  visibility: new Map(project.scene.visibility), lights: new Map(project.scene.lights), parameters: new Map() },
                settings: project.settings,
              });
              scriptStageCameraKey = !project.source || project.source.kind === 'script'
                ? await scriptCameraKey(project.script) : undefined;
              activeSceneCameraKey = scriptStageCameraKey ?? (imported?.localFiles?.entry
                ? await localCameraKey(imported.localFiles.entry) : `url:${new URL(entry, document.baseURI).href}`);
              viewCameraStatus.value = '';
              await restoreSavedSceneCamera(activeSceneCameraKey);
              namedCameraViews = project.scene.cameraViews ?? [];
              cameraKeyframes = project.scene.cameraKeyframes ?? [];
              refreshCameraControls();
              viewer.setImageShader(project.shaders.image);
              await viewer.restoreProjectMaterials(project.materials);
              scriptStage = project.source?.kind === 'gltf' || project.source?.kind === 'external' ? undefined : options;
              projectStage = scriptStage ? stage : undefined;
              localScene?.dispose();
              localScene = imported;
              state.entry = entry;
              if (!state.scenes.some(scene => scene.entry === entry)) state.scenes.push({ entry,
                label: imported ? `Local - ${imported.name}` : project.source?.kind === 'external' ? entry : 'Script - primitives' });
              state.resolution = size;
              state.pathTracingDepth = viewer.pathTracingDepth;
              state.pathTracingFireflyClamp = viewer.pathTracingFireflyClamp;
              state.rasterQuality = project.settings.rasterQuality;
              state.denoise = project.settings.denoise;
              state.exposure = project.settings.exposure ?? 0;
              state.tonemap = project.settings.tonemap;
              state.objectPath = project.objectPath;
              editor.restoreSceneGraphState(project.script, project.sceneGraph);
              refreshObjects();
              refreshAnimation();
              hasLoadedScene = true;
              projectDialog.close();
              workbench.showCompact('view');
              return project.source?.kind === 'external'
                ? `Scène externe : ${entry}. Ses dépendances transitives doivent rester accessibles.`
                : 'Ressources incorporées restaurées. Le script peut nécessiter ses propres ressources pour être réexécuté.';
            } catch (error) {
              if (imported && localScene !== imported) imported.dispose();
              throw error;
            }
          });
        };
      }
  async function saveDisplayedImage(name: string, check?: () => void): Promise<void> {
    await nextFrame();
    await currentGpu.device.queue.onSubmittedWorkDone();
    check?.();
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(value => value ? resolve(value) : reject(new Error('Le navigateur n’a pas pu encoder le rendu en PNG.')), 'image/png');
    });
    check?.();
    await saveScriptFile(name, blob);
  }
  viewerHost = {
    ...projectHostBase,
    sceneRevision: () => sceneRevision,
    async overlayStage(stage) {
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      if (!state.entry || state.entry === scriptStageEntry()) throw new Error('Aucune scène chargée par scene() pour recevoir les objets du script.');
      await stopPlayback();
      forgetHistory();
      setBusy(true, 'Ajout des objets du script à la scène...');
      try {
        const { importSceneOverlay } = await import('./render/usd-scene-assets.ts');
        await viewer.setSceneOverlay(stage ? await importSceneOverlay(scriptStageEntry(), stage.usda, stage.materials) : undefined);
        sceneRevision++;
        state.objectPath = '';
        refreshObjects();
        refreshAnimation();
      } finally {
        setBusy(false);
      }
    },
    async updateStage(stage) {
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      await stopPlayback();
      const snapshot = viewer.snapshotState();
      if (!snapshot.scene || state.entry !== scriptStageEntry() || snapshot.scene.entry !== scriptStageEntry()) {
        throw new Error('La scène du script n’est plus active.');
      }
      const materials = viewer.snapshotEditableMaterials();
      const entry = scriptStageEntry();
      setBusy(true, 'Mise à jour de la dispersion...');
      try {
        const { importUsdaLayer } = await import('./render/usd-scene-assets.ts');
        const options = { ...snapshot.scene.options, imported: await importUsdaLayer(entry, stage.usda, stage.materials) };
        forgetHistory();
        await viewer.restoreState({ ...snapshot, scene: { ...snapshot.scene, options } });
        await viewer.restoreEditableMaterials(materials);
        scriptStage = options;
        projectStage = { usda: stage.usda, materials: new Map(stage.materials) };
        refreshObjects();
        refreshAnimation();
      } finally {
        setBusy(false);
      }
    },
    // Values are validated by the script runtime (RENDER_SETTINGS) before reaching the viewer.
    async setRenderSetting(name, value) {
      forgetHistory();
      if (name === 'backend') {
        viewer.setBackend(value as ViewerUiState['backend']);
        state.backend = value as ViewerUiState['backend'];
        refreshCameraControls();
      }
      else if (name === 'resolution') {
        const size = value as ViewerUiState['resolution'];
        await viewer.resize(...resolutionSize(size));
        state.resolution = size;
      } else if (name === 'depth') { viewer.setPathTracingDepth(value as number); state.pathTracingDepth = viewer.pathTracingDepth; }
      else if (name === 'quality') { await viewer.setRasterQuality(value as ViewerUiState['rasterQuality']); state.rasterQuality = value as ViewerUiState['rasterQuality']; }
      else if (name === 'environment') { viewer.setEnvironmentEnabled(value as boolean); state.environmentEnabled = value as boolean; }
      else if (name === 'denoise') { viewer.setPathTracingDenoise(value as boolean); state.denoise = value as boolean; }
      else if (name === 'exposure') { viewer.setExposure(value as number); state.exposure = value as number; }
      else if (name === 'tonemap') { await viewer.setTonemap(value as ViewerUiState['tonemap']); state.tonemap = value as ViewerUiState['tonemap']; }
      else if (name === 'view') viewer.setPathTracingView(value as PathTraceView);
      else if (name === 'adaptive') viewer.setPathTracingAdaptive(value as boolean);
      else if (name === 'noiseTarget') viewer.setPathTracingLimits({ ...viewer.pathTracingLimits, targetRelativeError: value as number });
      else if (name === 'stopOnConvergence') viewer.setPathTracingLimits({ ...viewer.pathTracingLimits, stopOnConvergence: value as boolean });
      else if (name === 'timeBudget') viewer.setPathTracingLimits({ ...viewer.pathTracingLimits, timeBudgetSeconds: value as number });
      else if (name === 'paused') viewer.setPathTracingPaused(value as boolean);
      else if (name === 'compare') {
        // The comparison needs a paused render: wait for the frame drawn by the pause first.
        await currentGpu.device.queue.onSubmittedWorkDone();
        viewer.setPathTracingDenoiserComparison(value as boolean);
        if (value) {
          await waitFor(() => state.status?.denoiser.state === 'ready' || state.status?.denoiser.state === 'error', 120, 'débruitage de la comparaison');
          if (state.status?.denoiser.state === 'error') throw new Error(`Échec du débruitage : ${state.status.denoiser.error}`);
          await nextFrame();
        }
      } else if (name === 'temporalHistory') {
        viewer.setPathTracingTemporalHistory(value as number);
        if (state.animation) state.animation.temporalHistory = value as number;
      } else if (name === 'memoryBudget') {
        setBusy(true, 'Application du budget mémoire GPU...');
        try { await viewer.setMemoryBudget(value as number > 0 ? value as number * 2 ** 20 : undefined); }
        finally {
          refreshObjects();
          setBusy(false);
        }
      }
      else throw new Error(`Paramètre de rendu inconnu : ${name}.`);
    },
    async setEnvironmentShader(settings) {
      forgetHistory();
      await viewer.setEnvironmentShader(settings);
      refreshAnimation();
    },
    async setImageShader(settings) {
      forgetHistory();
      viewer.setImageShader(settings);
      refreshCameraControls();
    },
    async setPathTracingView(view) {
      viewer.setPathTracingView(view);
    },
    async assignMaterial(object, material) {
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      if (!viewer.objects.some(candidate => candidate.path === object)) {
        throw new Error(`Objet inconnu : ${object}. Objets : ${viewer.objects.map(candidate => candidate.path).join(', ')}.`);
      }
      // Generated documents stay readable for later scene reloads, like applied script materials.
      const url = 'xml' in material ? URL.createObjectURL(new Blob([material.xml], { type: 'application/xml' })) : material.url;
      const compiled = 'url' in material
        ? MATERIAL_CATALOG.find(item => new URL(item.path, document.baseURI).href === material.url)?.compiled : undefined;
      forgetHistory();
      setBusy(true, `Application du matériau à ${object}...`);
      try { await viewer.setObjectMaterial(object, url, compiled ? new URL(compiled, document.baseURI).href : undefined); }
      finally {
        refreshObjects();
        refreshAnimation();
        setBusy(false);
      }
    },
    async render(samples) {
      if (viewer.pathTracingPaused) { forgetHistory(); viewer.setPathTracingPaused(false); }
      if (state.backend === 'raster') {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        return 1;
      }
      viewer.restartPathTracing();
      if (!samples) {
        await nextFrame();
        return state.status?.samples ?? 0;
      }
      let last = -1;
      let lastProgress = performance.now();
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (deviceLost) throw new Error('Périphérique WebGPU perdu pendant le rendu.');
        const status = state.status;
        if (status?.pathTracer === 'error') throw new Error('Échec de préparation du path tracer.');
        if (status?.fallback) throw new Error(`Rendu raster à la place du path tracer : ${status.fallback.reason}`);
        if (status?.pathTracer === 'ready' && status.samples >= samples) return status.samples;
        // Convergence or the time budget can stop the accumulation before the requested count.
        if (status?.pathTracer === 'ready' && status.pathTracingProgress?.stopReason) return status.samples;
        if (held) { lastProgress = performance.now(); continue; }
        if (status && (status.samples !== last || status.pathTracer !== 'ready')) { last = status.samples; lastProgress = performance.now(); }
        if (performance.now() - lastProgress > 60_000) throw new Error(`Rendu bloqué à ${last} échantillons sur ${samples}.`);
      }
    },
    stats() {
      const status = state.status;
      const memory = viewer.gpuMemory;
      const progress = status?.pathTracingProgress;
      const metrics = status?.pathTracingMetrics;
      const stats = {
        backend: viewer.backend, drawnBy: status?.fallback ? 'raster' : viewer.backend, fallback: status?.fallback?.reason,
        pathTracer: status?.pathTracer ?? 'idle', samples: status?.samples ?? 0,
        adaptive: viewer.pathTracingAdaptive, paused: viewer.pathTracingPaused,
        elapsed: progress?.elapsedSeconds, stopReason: progress?.stopReason,
        samplesPerSecond: metrics?.sweepsPerSecond, noise: metrics?.relativeNoise, maxNoise: metrics?.maximumRelativeNoise,
        variance: metrics?.relativeVariance, remaining: metrics?.convergenceRemainingSeconds, budgetRemaining: metrics?.budgetRemainingSeconds,
        time: viewer.time, warnings: status?.warnings ?? 0,
        gpuMemory: {
          total: memory.total, peak: memory.peak, textures: memory.textures, buffers: memory.buffers,
          ...(memory.budget !== undefined ? { budget: memory.budget } : {}), textureLimit: memory.textureLimit,
        },
      };
      return Object.fromEntries(Object.entries(stats).filter(([, value]) => value !== undefined)) as unknown as ScriptStats;
    },
    async waitForStop(timeout) {
      const limits = viewer.pathTracingLimits;
      if (viewer.backend !== 'pathtracing') throw new Error('converge() demande render.backend = "pathtracing".');
      if (!limits.stopOnConvergence && limits.timeBudgetSeconds === 0) {
        throw new Error('converge() demande render.stopOnConvergence = true ou un render.timeBudget.');
      }
      if (viewer.pathTracingPaused) { forgetHistory(); viewer.setPathTracingPaused(false); }
      await waitFor(() => {
        const status = state.status;
        if (status?.pathTracer === 'error') throw new Error('Échec de préparation du path tracer.');
        if (status?.fallback) throw new Error(`Rendu raster à la place du path tracer : ${status.fallback.reason}`);
        return status?.pathTracer === 'ready' && status.pathTracingProgress?.stopReason !== undefined;
      }, timeout, 'arrêt du path tracer');
      await nextFrame();
    },
    async capture(name, options) {
      if (viewer.backend !== 'pathtracing') throw new Error('capture() demande render.backend = "pathtracing".');
      if (outputFormat !== 'rgba8unorm' && outputFormat !== 'bgra8unorm') throw new Error(`Format de sortie non pris en charge : ${outputFormat}.`);
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      const target = viewer;
      setBusy(true, `Capture de ${options.samples} échantillons${options.shutter ? ' avec flou de mouvement' : ''}${options.denoise ? ' débruitée' : ''}...`);
      try {
        const image = await captureRgba(currentGpu.device, canvas!.width, canvas!.height, {
          pathTrace: view => target.renderPathTraceTo(view, options.samples, options.shutter, undefined, options.denoise),
        }, () => { if (deviceLost || viewer !== target) throw new Error('Périphérique WebGPU perdu pendant la capture.'); }, outputFormat);
        const offscreen = new OffscreenCanvas(image.width, image.height);
        offscreen.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
        await saveScriptFile(name, await offscreen.convertToBlob({ type: 'image/png' }));
      } finally {
        setBusy(false);
      }
    },
    async video(name, options, signal) {
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      if (viewer.backend !== 'raster' && viewer.backend !== 'pathtracing') throw new Error('La vidéo demande le moteur raster ou path tracing.');
      if (viewer.backend !== 'pathtracing' && options.shutter) throw new Error('Le flou de mouvement vidéo demande le path tracing.');
      if (viewer.backend !== 'pathtracing' && options.denoise) throw new Error('Le débruitage vidéo demande le path tracing.');
      if (outputFormat !== 'rgba8unorm' && outputFormat !== 'bgra8unorm') throw new Error(`Format de sortie non pris en charge : ${outputFormat}.`);
      await stopCameraTimeline();
      const target = viewer;
      const backend = target.backend;
      const timeCodesPerSecond = target.timeline?.timeCodesPerSecond ?? 24;
      const count = Math.ceil((options.end - options.start) * options.fps / timeCodesPerSecond);
      if (!Number.isSafeInteger(count) || count < 1 || count > MAX_VIDEO_FRAMES) {
        throw new Error(`La vidéo doit contenir entre 1 et ${MAX_VIDEO_FRAMES} images.`);
      }
      soundtrackPlayback?.pause();
      if (state.animation?.playing) {
        state.animation.playing = false;
        cancelPlayback();
        syncTimeline();
      }
      setBusy(true, 'Préparation de la vidéo...');
      let originalTime: number | undefined;
      let originalCamera: ReturnType<typeof activeCameraState> | undefined;
      try {
        await Promise.all([...pendingTimeUpdates]);
        const check = () => {
          signal?.throwIfAborted();
          if (deviceLost || viewer !== target || target.backend !== backend) throw new Error('Périphérique, scène ou moteur changé pendant la vidéo.');
        };
        check();
        originalTime = target.time;
        originalCamera = activeCameraState();
        const { Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget, CanvasSource, AudioBufferSource } = await import('mediabunny');
        const canvas2d = new OffscreenCanvas(canvas.width, canvas.height);
        const context = canvas2d.getContext('2d');
        if (!context) throw new Error('Encodage vidéo indisponible : canvas 2D.');
        const mp4 = /\.mp4$/i.test(name);
        const soundtrackBuffer = soundtrack
          ? await renderSoundShaderAudio(await soundShaderRenderer(currentGpu.device, soundtrack), options.start / timeCodesPerSecond,
            (options.end - options.start) / timeCodesPerSecond, soundtrackListener(), await soundtrackRoom(soundtrack)(soundtrack.sampleRate))
          : undefined;
        check();
        const buffer = new BufferTarget();
        const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(), target: buffer });
        const source = new CanvasSource(canvas2d, { codec: mp4 ? 'avc' : 'vp9', bitrate: 8_000_000, keyFrameInterval: 2, latencyMode: 'quality' });
        output.addVideoTrack(source, { frameRate: options.fps, maximumPacketCount: count });
        const audioSource = soundtrackBuffer
          ? new AudioBufferSource({ codec: mp4 ? 'aac' : 'opus', bitrate: 128_000 })
          : undefined;
        if (audioSource) output.addAudioTrack(audioSource);
        let finalized = false;
        const videoStarted = performance.now();
        try {
          await output.start();
          for (let frame = 0; frame < count; frame++) {
            check();
            videoProgress = { name, frame, count, elapsedSeconds: (performance.now() - videoStarted) / 1000 };
            const progress = Math.round((frame + 1) * 100 / count);
            setBusyMessage(`Vidéo : ${progress} % (${frame + 1} / ${count} images)...`);
            const time = options.start + frame * timeCodesPerSecond / options.fps;
            await updateTime(target, time);
            check();
            const cameraPose = sampleCameraKeyframes(cameraKeyframes, time);
            if (cameraPose) await restoreCameraPose(cameraPose);
            check();
            if (backend === 'raster') await target.prepareRaster();
            const shutter = options.shutter && {
              open: time + options.shutter.open, close: time + options.shutter.close,
              ...(options.shutter.steps !== undefined ? { steps: options.shutter.steps } : {}),
            };
            const image = await captureRgba(currentGpu.device, canvas.width, canvas.height, backend === 'raster'
              ? { raster: view => target.renderRasterTo(view) }
              : { pathTrace: view => target.renderPathTraceTo(view, options.samples, shutter, check, options.denoise) }, check, outputFormat);
            context.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
            await source.add(frame / options.fps, 1 / options.fps);
          }
          check();
          source.close();
          if (audioSource && soundtrackBuffer) {
            await audioSource.add(soundtrackBuffer);
            audioSource.close();
          }
          await output.finalize();
          finalized = true;
          check();
          if (!buffer.buffer) throw new Error('La vidéo encodée est vide.');
          await saveScriptFile(name, new Blob([buffer.buffer], { type: mp4 ? 'video/mp4' : 'video/webm' }));
        } finally {
          videoProgress = undefined;
          if (!finalized) await output.cancel();
        }
      } finally {
        try {
          if (originalTime !== undefined && !deviceLost && viewer === target) {
            await updateTime(target, originalTime);
            if (state.animation) state.animation.time = originalTime;
            syncTimeline();
            if (originalCamera) await restoreCameraState(originalCamera);
          }
        } finally {
          if (!deviceLost && viewer === target) setBusy(false);
        }
      }
    },
    async saveAov(name) {
      const view = viewer.pathTracingView;
      if (viewer.backend !== 'pathtracing' || view === 'beauty' || !state.status?.samples) {
        throw new Error('save(".pfm") demande render.view = un AOV du path tracer et des échantillons.');
      }
      const image = await viewer.readPathTracingAov();
      await saveScriptFile(name, new Blob([encodePathTraceAovPfm(image)], { type: 'application/octet-stream' }));
    },
    saveDiagnostics: name => saveScriptFile(name, new Blob([diagnosticsJson()], { type: 'application/json' })),
    diagnostics: () => journal.records.map(record => ({ level: record.level, message: record.message, ...(record.code ? { code: record.code } : {}) })),
    capabilities: () => ({ ...describeGpuCapabilities(currentGpu.device, currentGpu.adapter.info), mobile: isMobileGpu({ adapterInfo: currentGpu.adapter.info }) }),
    timeline() {
      const timeline = viewer.timeline;
      return timeline?.animated ? { start: timeline.start, end: timeline.end, fps: timeline.timeCodesPerSecond } : undefined;
    },
    time: () => viewer.time,
    async setTime(time) {
      forgetHistory();
      await updateTime(viewer, time);
      if (state.animation) state.animation.time = time;
      syncTimeline();
    },
    async setTransform(object, matrix) {
      await recordHistory('Transformation de l’objet', () => viewer.snapshotState().scene?.transforms.get(object),
        value => viewer.setObjectTransform(object, value), () => viewer.setObjectTransform(object, matrix));
    },
    async setVisibility(object, visible) {
      await recordHistory('Visibilité de l’objet', () => viewer.snapshotState().scene?.visibility.get(object),
        value => viewer.setObjectVisible(object, value), () => viewer.setObjectVisible(object, visible));
    },
    lights: () => viewer.lights,
    async setLight(light, changes) {
      const next = changes && {
        ...(changes.intensity !== undefined ? { intensity: changes.intensity } : {}),
        ...(changes.exposure !== undefined ? { exposure: changes.exposure } : {}),
        ...(changes.color !== undefined ? { color: [changes.color[0]!, changes.color[1]!, changes.color[2]!] as [number, number, number] } : {}),
        ...(changes.transform !== undefined ? { transform: [...changes.transform] } : {}),
        ...(changes.filter !== undefined ? { filter: { ...changes.filter } } : {}),
      };
      await recordHistory('Lumière', () => viewer.snapshotState().scene?.lights.get(light),
        value => { viewer.setLight(light); if (value) viewer.setLight(light, value); },
        () => viewer.setLight(light, next));
    },
    async moveLightFilter(from, to, settings) {
      if (from === to) throw new Error('Les deux chemins de lumière doivent être distincts.');
      if (!viewer.lights.some(light => light.path === from)) throw new Error(`Lumière inconnue : ${from}.`);
      const read = () => {
        const lights = viewer.snapshotState().scene?.lights;
        return [lights?.get(from), lights?.get(to)] as const;
      };
      const previous = read()[0];
      viewer.setLight(to, { filter: settings });
      forgetHistory();
      viewer.setLight(from);
      if (previous) {
        const { filter: _filter, ...rest } = previous;
        if (Object.keys(rest).length) viewer.setLight(from, rest);
      }
    },
    camera() {
      const orbit = viewer.sceneOrbit;
      if (!orbit) return undefined;
      const pose = cameraPose(orbit);
      return { eye: pose.eye, target: pose.target, fov: pose.fovY * 180 / Math.PI, near: pose.near, far: pose.far,
        distance: pose.distance, projection: pose.projection };
    },
    interact(session, signal) {
      const target = viewer;
      return new Promise<void>((resolve, reject) => {
        let frame = 0;
        let last: number | undefined;
        let busy = false;
        const finish = (error?: unknown): void => {
          cancelAnimationFrame(frame);
          target.setKeyHandler(undefined);
          scriptClick = undefined;
          scriptButtonPress = undefined;
          scriptInteractive--;
          signal.removeEventListener('abort', onAbort);
          if (error === undefined) resolve();
          else reject(error);
        };
        const onAbort = (): void => finish();
        const tick = (now: number): void => {
          frame = requestAnimationFrame(tick);
          if (busy) return;
          const seconds = last === undefined ? 0 : (now - last) / 1000;
          last = now;
          busy = true;
          session.frame(seconds, target.heldKeys()).then(() => { busy = false; }, finish);
        };
        scriptInteractive++;
        signal.addEventListener('abort', onAbort, { once: true });
        target.setKeyHandler(event => session.key(event));
        scriptClick = event => session.click(event);
        scriptButtonPress = (id, value) => session.button(id, value);
        for (const press of pendingScriptPresses.splice(0)) session.button(press.id, press.value);
        frame = requestAnimationFrame(tick);
        if (signal.aborted) finish();
      });
    },
    scriptButtons(buttons: readonly ScriptButton[]) {
      // The run's controls are gone: presses waiting for its session are dropped.
      if (!buttons.length) pendingScriptPresses.length = 0;
      scriptButtonBar.replaceChildren(...buttons.map(entry => {
        if (entry.choices) {
          const label = document.createElement('label');
          const select = document.createElement('select');
          select.dataset.scriptButton = String(entry.id);
          select.append(...entry.choices.map(choice => new Option(choice, choice, false, choice === entry.value)));
          label.append(entry.label, select);
          return label;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = entry.label;
        button.dataset.scriptButton = String(entry.id);
        button.setAttribute('aria-pressed', String(entry.active));
        return button;
      }));
      scriptButtonBar.hidden = buttons.length === 0;
    },
    scriptTexts(texts: readonly string[]) {
      scriptTextPanel.replaceChildren(...texts.map(text => {
        const block = document.createElement('div');
        block.textContent = text;
        return block;
      }));
      scriptTextPanel.hidden = texts.length === 0;
    },
    async setCamera(camera) {
      // Interactive scripts move the camera every frame: no undo entry, playback keeps running.
      const edit = scriptInteractive > 0 ? (_label: string, run: () => Promise<void>) => run() : editCamera;
      await edit('Modification de caméra', () => viewer.setCamera({
        eye: camera.eye, target: camera.target,
        ...(camera.fov !== undefined ? { fovY: camera.fov * Math.PI / 180 } : {}),
        ...(camera.near !== undefined ? { near: camera.near } : {}),
        ...(camera.far !== undefined ? { far: camera.far } : {}),
        ...(camera.distance !== undefined ? { distance: camera.distance } : {}),
        ...(camera.projection !== undefined ? { projection: camera.projection } : {}),
      }));
    },
    sceneCameras: () => viewer.sceneCameras,
    async selectSceneCamera(path) {
      await editCamera('Sélection de caméra', () => viewer.selectSceneCamera(path));
    },
    async saveCameraView(name) { await saveCameraView(name); },
    async goToCameraView(name, durationSeconds = 0) {
      const view = namedCameraViews.find(candidate => candidate.name === name);
      if (!view) throw new Error(`Unknown camera view: ${name}`);
      await transitionCamera(view.pose, durationSeconds);
    },
    async addCameraKeyframe(time) { await addCameraKeyframe(time, false); },
    async removeCameraKeyframe(time) { await deleteCameraKeyframe(time, false); },
    async setCameraTime(time) {
      await editCamera('Temps de caméra', () => applyCameraTime(time));
    },
    async setSimulationInputs(key, values) { viewer.setSimulationInputs(key, values); },
    variants: () => viewer.variantSets,
    async setVariant(path, set, variant) {
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      forgetHistory();
      setBusy(true, 'Changement de variante...');
      try { await viewer.setVariant(path, set, variant); }
      finally {
        refreshObjects();
        refreshAnimation();
        setBusy(false);
      }
    },
    materialParameters(object) {
      if (!viewer.objects.some(candidate => candidate.path === object)) throw new Error(`Objet inconnu : ${object}.`);
      return viewer.objectParameters(object);
    },
    async setMaterialParameters(object, values) {
      if (operationBusy || deviceLost) throw new Error('Une opération du viewer est en cours.');
      const known = new Set(viewer.objectParameters(object).map(parameter => parameter.id));
      const unknown = [...values.keys()].filter(id => !known.has(id));
      if (unknown.length) throw new Error(`Paramètres inconnus sur ${object} : ${unknown.join(', ')}. Voir materialParameters("${object}").`);
      setBusy(true, 'Application des paramètres du matériau...');
      try { await recordMaterial(object, 'Paramètres du matériau', () => viewer.setObjectParameters(object, values)); }
      finally { setBusy(false); }
    },
    async saveImage(name) {
      if (viewer.backend === 'raster') {
        if (outputFormat !== 'rgba8unorm' && outputFormat !== 'bgra8unorm') throw new Error(`Format de sortie non pris en charge : ${outputFormat}.`);
        const target = viewer;
        await target.prepareRaster();
        const image = await captureRgba(currentGpu.device, canvas!.width, canvas!.height, {
          raster: view => target.renderRasterTo(view),
        }, () => {
          if (deviceLost || viewer !== target || target.backend !== 'raster') {
            throw new Error('La scène ou le moteur a changé pendant la capture raster.');
          }
        }, outputFormat);
        const offscreen = new OffscreenCanvas(image.width, image.height);
        offscreen.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
        await saveScriptFile(name, await offscreen.convertToBlob({ type: 'image/png' }));
        return;
      }
      // Settings applied just before (exposure, view...) are drawn by the next frame.
      await saveDisplayedImage(name);
    },
    saveText: (name, text) => saveScriptFile(name, new Blob([text], { type: 'application/xml' })),
    objectMaterial(object) {
      const graph = viewer.objectSurfaceGraph(object);
      if (!graph) return undefined;
      const name = viewer.objects.find(candidate => candidate.path === object)?.material ?? 'material';
      return { graph, name: name.split('/').filter(Boolean).at(-1) ?? 'material' };
    },
  };
  resolveViewerHost();
  loadedSceneGraphHost = {
    read() {
      if (deviceLost || !viewer.snapshotState().scene) throw new Error('La scène chargée est indisponible.');
      const objects = new Map(viewer.objects.map(object => [object.path, object]));
      return {
        revision: sceneRevision, entry: state.entry, busy: operationBusy,
        structuralEditable: viewer.canEditSceneStructure, lights: viewer.sceneLights,
        render: projectHostBase.renderSettings(),
        objects: viewer.objectStates.map(object => {
          const material = objects.get(object.path);
          if (!material) throw new Error(`Matériau introuvable : ${object.path}.`);
          return { ...object, material: material.material, hasGraph: !!viewer.objectSurfaceGraph(object.path),
            parameters: viewer.objectParameters(object.path) };
        }),
      };
    },
    async apply(edit, revision) {
      if (operationBusy || deviceLost || turntableController || sceneRevision !== revision) {
        throw new Error('La scène a changé ou une opération du viewer est en cours.');
      }
      if (edit.kind === 'parameter') {
        await readyHost().setMaterialParameters(edit.path, new Map([[edit.parameter, edit.value]]));
        return;
      }
      setBusy(true, 'Modification de la scène chargée...');
      try {
        if (edit.kind === 'render') await readyHost().setRenderSetting(edit.name, edit.value);
        else if (edit.kind === 'transform') await readyHost().setTransform(edit.path, edit.matrix);
        else if (edit.kind === 'visibility') await readyHost().setVisibility(edit.path, edit.visible);
        else if (edit.kind === 'light') await readyHost().setLight(edit.path, edit.changes);
        else if (edit.kind === 'structure') {
          const capture = () => ({
            snapshot: viewer.snapshotState(), materials: viewer.snapshotEditableMaterials(),
            pose: activeCameraPose(),
          });
          // Mesh-source functions stay in these snapshots; History clones only their indices.
          const states: ReturnType<typeof capture>[] = [];
          let index = 0;
          await recordHistory('Structure de la scène', () => {
            states[index] ??= capture();
            return index;
          }, async index => {
            const previous = states[index];
            if (!previous) throw new Error('État de structure absent de l’historique.');
            await viewer.restoreState(previous.snapshot);
            await viewer.restoreEditableMaterials(previous.materials);
            await restoreCameraPose(previous.pose);
            sceneRevision++;
          }, async () => {
            await viewer.editSceneStructure(edit.edit);
            sceneRevision++;
            index++;
            if (edit.edit.kind === 'remove' && state.objectPath === edit.edit.path) state.objectPath = '';
          });
        }
        else {
          const source = edit.source === undefined ? undefined : materialSnapshot(edit.source);
          await recordHistory('Affectation du matériau', () => viewer.projectMaterial(edit.path), async previous => {
            if (previous) await viewer.restoreProjectMaterials([[edit.path, previous]]);
            else await viewer.setObjectMaterial(edit.path);
          }, async () => {
            if (source) await viewer.restoreProjectMaterials([[edit.path, source]]);
            else await viewer.setObjectMaterial(edit.path);
          });
        }
      } finally {
        refreshObjects();
        refreshAnimation();
        setBusy(false);
      }
    },
    openMaterial(path, revision) {
      if (operationBusy || deviceLost || sceneRevision !== revision) throw new Error('La scène a changé ou le viewer est occupé.');
      actions.object(path);
      graphButton?.click();
    },
  };
  exportProgress = bindExportAssistant({
    tasks,
    openButton: renderExport,
    context: () => {
      const timeline = viewer.timeline;
      return {
        backend: viewer.backend, width: canvas.width, height: canvas.height, outputFormat,
        busy: operationBusy || deviceLost || !hasLoadedScene || !!turntableController,
        ...(state.status?.fallback?.reason ? { fallback: state.status.fallback.reason } : {}),
        ...(timeline ? { timeline: { start: timeline.start, end: timeline.end, fps: timeline.timeCodesPerSecond } } : {}),
      };
    },
    resize: async size => {
      if (operationBusy || deviceLost || turntableController || !hasLoadedScene) throw new Error('Le viewer est occupé ou indisponible.');
      setBusy(true, 'Redimensionnement du rendu…');
      try { await resizeViewer(size); }
      finally { setBusy(false); }
    },
    codec: async (format, width, height, fps) => {
      const { canEncodeVideo } = await import('mediabunny');
      return canEncodeVideo(format === 'mp4' ? 'avc' : 'vp9', { width, height, frameRate: fps, bitrate: 8_000_000, latencyMode: 'quality' });
    },
    run: async (request, signal) => {
      if (operationBusy || deviceLost || turntableController || !hasLoadedScene) throw new Error('Le viewer est occupé ou indisponible.');
      const name = `${request.name}.${request.format}`;
      if (request.kind === 'video') {
        await readyHost().video(name, { start: request.start, end: request.end, fps: request.fps, samples: viewer.backend === 'pathtracing' ? request.samples : 1 }, signal);
      } else if (request.kind === 'image' && viewer.backend === 'pathtracing') {
        await readyHost().capture(name, { samples: request.samples });
      } else {
        const target = viewer;
        setBusy(true, 'Préparation de l’export…');
        try {
          if (request.kind === 'image') await readyHost().saveImage(name);
          else {
            const blob = request.format === 'glb' ? await target.exportSceneGlb() : await target.exportSceneUsd();
            if (deviceLost || viewer !== target) throw new Error('Le périphérique ou la scène a changé pendant l’export.');
            downloadBlob(blob, name);
          }
        } finally { setBusy(false); }
      }
    },
  });
  /** Files saved by scripts: written by the command-line runner when present, downloaded otherwise. */
  async function saveScriptFile(name: string, blob: Blob): Promise<void> {
    const sink = (globalThis as { __mxSaveFile?: (name: string, base64: string) => Promise<void> }).__mxSaveFile;
    if (!sink) {
      downloadBlob(blob, name.split(/[\\/]/).at(-1)!);
      return;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    await sink(name, btoa(binary));
  }
  // Entry point of `npm run script` (scripts/run-material-script.mjs). Normal viewer startup waits
  // for its initial scene; runner mode skips that scene so only the script's scene is loaded.
  let initialSceneLoaded!: () => void;
  const initialScene = new Promise<void>(resolve => { initialSceneLoaded = resolve; });
  // Polled by the runner to show the progress of long renders.
  (globalThis as { __mxProgress?: unknown }).__mxProgress = () => ({
    ...viewerHost?.stats(), entry: hasLoadedScene ? state.entry : undefined, held: Boolean(held), video: videoProgress,
  });
  (globalThis as { __mxControl?: unknown }).__mxControl = (action: 'pause' | 'resume'): boolean =>
    action === 'pause' ? scriptControl.pause() : scriptControl.resume();
  (globalThis as { __mxRunScript?: unknown }).__mxRunScript = async (code: string, args?: Record<string, string>) => {
    try {
      await initialScene;
      const library = await scriptLibrary;
      const run = await runScript(code, library, {
        args, host: scriptHost, filePrefix: scriptFilePrefix, resolveAssetUrl: resolveSceneAssetEntry,
        hooks: { pausable: true, beforeLine: () => scriptControl.wait() },
      });
      return { ok: true, nodes: run.nodes.length, viewerCommands: run.viewerCommands, logs: run.logs, xml: toXml(run, library) };
    } catch (error) {
      return {
        ok: false, message: error instanceof Error ? error.message : String(error),
        ...(error instanceof ScriptError && error.line !== undefined ? { line: error.line } : {}),
      };
    }
  };
  (globalThis as { __mxRunGrid?: unknown }).__mxRunGrid = async (
    request: { script: string; width: number; height: number; samples: number; sampleOffset: number },
  ) => {
    await initialScene;
    const forbidden = (): never => { throw new ScriptError('Grille : le script prépare une scène statique ; rendu, export et vidéo sont pilotés par la grille.'); };
    const library = await scriptLibrary;
    const run = await runScript(request.script, library, {
      host: {
        ...scriptHost, render: forbidden, capture: forbidden, video: forbidden, waitForStop: forbidden,
        saveImage: forbidden, saveText: forbidden, saveAov: forbidden, saveDiagnostics: forbidden,
      },
      filePrefix: scriptFilePrefix,
      resolveAssetUrl: resolveSceneAssetEntry,
      hooks: { pausable: true, beforeLine: () => scriptControl.wait() },
    });
    if (state.animation?.playing || turntableController) throw new Error('Grille : les animations en cours ne sont pas prises en charge.');
    if (viewer.backend !== 'pathtracing') throw new Error('Grille : sélectionner render.backend = "pathtracing".');
    await viewer.resize(request.width, request.height);
    const target = viewer;
    const revision = sceneRevision;
    const snapshot = target.snapshotState();
    const scene = await target.exportSceneUsd();
    const { unzipSync } = await import('three/addons/libs/fflate.module.js');
    const entries = unzipSync(new Uint8Array(await scene.arrayBuffer()));
    const sceneFiles = await Promise.all(Object.keys(entries).sort().map(async name => {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', entries[name]!.slice().buffer));
      return [name, Array.from(digest)];
    }));
    const fingerprint = new Uint8Array(await crypto.subtle.digest('SHA-256', await new Blob([
      JSON.stringify(sceneFiles), JSON.stringify({
        depth: snapshot.settings.depth, environment: snapshot.settings.environmentEnabled,
        exposure: snapshot.settings.exposure, tonemap: snapshot.settings.tonemap,
      }), JSON.stringify(snapshot.scene ? {
        eye: snapshot.scene.orbit.eye, viewProjection: snapshot.scene.orbit.viewProj(),
        backgroundProjection: snapshot.scene.orbit.backgroundViewProj(),
      } : undefined), String(target.time), toXml(run, library),
    ]).arrayBuffer()));
    const sceneHash = Array.from(fingerprint, byte => byte.toString(16).padStart(2, '0')).join('');
    const values = await target.renderGridContribution(request.samples, request.sampleOffset, () => {
      if (deviceLost || viewer !== target || sceneRevision !== revision) throw new Error('Grille : périphérique ou scène changé pendant le rendu.');
    }, () => scriptControl.wait());
    const bytes = new Uint8Array(values.buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const info = currentGpu.adapter.info;
    return { sceneHash, data: btoa(binary), exposure: snapshot.settings.exposure ?? 0, tonemap: snapshot.settings.tonemap,
      gpu: { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } };
  };
  if (libraryButton && libraryDialog) {
    const openLibrary = bindMaterialLibrary(libraryDialog, MATERIAL_CATALOG, actions.material, {
      capturePreview: (entry, signal) => captureScriptPreview(
        'previewSphere = new Sphere();\npreviewSurface = new StandardSurface();\npreviewSphere.material = previewSurface;',
        '/World/previewSphere', signal, { path: entry.path, ...(entry.compiled ? { compiled: entry.compiled } : {}) },
      ),
    });
    libraryButton.onclick = () => {
      if (!operationBusy && !deviceLost) openLibrary(state.objectPath, state.materialPath);
    };
  }
  const applyRenderPreset = (preset: RenderPreset): void => {
    if (operationBusy || deviceLost) return;
    const settings = renderPreset(state.backend, preset);
    void operation('Préréglage de rendu :', async () => {
      await resizeViewer(settings.resolution);
      if (settings.quality !== undefined) {
        await viewer.setRasterQuality(settings.quality);
        state.rasterQuality = settings.quality;
      }
      if (settings.depth !== undefined) {
        viewer.setPathTracingDepth(settings.depth);
        state.pathTracingDepth = viewer.pathTracingDepth;
      }
    });
  };
  const turntableControls = { target: 'object' as const, path: '', angle: 0, frames: 12, samples: 16 };
  const renderSettings = new RenderSettingsPanel(renderPanel, state, actions, applyRenderPreset, turntableControls);
  const popupPanel = createRenderSettingsPanel(true, 'view-render');
  const popupSettings = new RenderSettingsPanel(popupPanel, state, actions, applyRenderPreset, turntableControls);
  const settingsTabs = document.createElement('div');
  settingsTabs.className = 'mx-settings-tabs';
  settingsTabs.setAttribute('role', 'tablist');
  settingsTabs.setAttribute('aria-label', 'Settings sections');
  remoteSettingsContainer.id = 'remote-render-settings-panel';
  const settingsSections = [
    { id: 'render', title: 'Render', panel: popupPanel },
    { id: 'camera', title: 'Camera', panel: cameraPanel },
    { id: 'remote', title: 'Remote', panel: remoteSettingsContainer },
  ] as const;
  type SettingsTab = typeof settingsSections[number]['id'];
  let settingsTab: SettingsTab = 'render';
  const selectSettingsTab = (id: SettingsTab): void => {
    settingsTab = id;
    for (const section of settingsSections) {
      const selected = section.id === id;
      section.panel.hidden = !selected;
      const button = required(settingsTabs.querySelector<HTMLButtonElement>(`#settings-tab-${section.id}`));
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    viewSettingsDialog.scrollTop = 0;
  };
  for (const [index, section] of settingsSections.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `settings-tab-${section.id}`;
    button.textContent = section.title;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', section.panel.id);
    section.panel.setAttribute('role', 'tabpanel');
    section.panel.setAttribute('aria-labelledby', button.id);
    button.addEventListener('click', () => selectSettingsTab(section.id));
    button.addEventListener('keydown', event => {
      const next = event.key === 'ArrowRight' ? (index + 1) % settingsSections.length
        : event.key === 'ArrowLeft' ? (index + settingsSections.length - 1) % settingsSections.length
          : event.key === 'Home' ? 0 : event.key === 'End' ? settingsSections.length - 1 : undefined;
      if (next === undefined) return;
      event.preventDefault();
      const target = settingsSections[next]!;
      selectSettingsTab(target.id);
      required(settingsTabs.querySelector<HTMLButtonElement>(`#settings-tab-${target.id}`)).focus();
    });
    settingsTabs.append(button);
  }
  const popupActions = required(popupPanel.querySelector<HTMLElement>('.mx-render-actions'));
  const popupExport = required(popupPanel.querySelector<HTMLButtonElement>('#view-render-export'));
  for (const action of ['remote', 'tasks', 'export'] as const) {
    required(popupPanel.querySelector<HTMLButtonElement>(`#view-render-${action}`)).addEventListener('click', () => {
      viewSettingsDialog.close();
      required(renderPanel.querySelector<HTMLButtonElement>(`#render-${action}`)).click();
    });
  }
  function showViewSettings(tab?: SettingsTab): void {
    if (viewSettingsButton.disabled) {
      setStatus('Settings : le viewer n’est pas encore prêt.');
      return;
    }
    void (async () => {
      if (!scriptEditor) throw new Error('The MaterialX script editor is not ready.');
      await scriptEditor.editor;
      viewSettingsDialog.append(settingsTabs, popupActions, ...settingsSections.map(section => section.panel));
      selectSettingsTab(tab ?? settingsTab);
      popupSettings.update();
      popupExport.disabled = renderExport.disabled;
      if (!viewSettingsDialog.open) viewSettingsDialog.showModal();
    })().catch(error => setStatus(`Settings : ${error instanceof Error ? error.message : String(error)}`));
  }
  viewSettingsButton.addEventListener('click', () => showViewSettings());
  viewSettingsDialog.addEventListener('close', () => {
    settingsTabs.remove();
    popupActions.remove();
    for (const section of settingsSections) section.panel.remove();
  });
  let environmentShader = viewer.projectShaders.environment;
  state.lightingSource = identifyLightingSource(environmentShader);
  let settingsFrame = 0;
  const syncSettings = (): void => {
    try {
      const shader = viewer.projectShaders.environment;
      if (shader !== environmentShader) {
        environmentShader = shader;
        state.lightingSource = identifyLightingSource(shader);
      }
      renderSettings.update();
      if (viewSettingsDialog.open) {
        popupSettings.update();
        popupExport.disabled = renderExport.disabled;
      }
      settingsFrame = requestAnimationFrame(syncSettings);
    } catch (error) {
      console.error('Render settings synchronization failed:', error);
      const message = error instanceof Error ? error.message : String(error);
      journal.record({ level: 'error', code: 'render-settings-error', message });
      setStatus(`Réglages de rendu : ${message}`);
    }
  };
  settingsFrame = requestAnimationFrame(syncSettings);
  const stopUi = (): void => cancelAnimationFrame(settingsFrame);
  viewSettingsButton.disabled = false;
  document.getElementById('app')?.classList.add('ui-ready');

  let recoveries = 0;
  let lastLoss = -Infinity;
  function watchDevice(watched: GPUDevice): void {
    void watched.lost.then(async info => {
      if (info.reason === 'destroyed') return;
      console.error(`WebGPU device lost (${info.reason}): ${info.message}`);
      journal.record({ level: 'warning', code: 'device-lost', message: `GPU device lost (${info.reason}): ${info.message}` });
      deviceLost = true;
      forgetHistory();
      setBusy(true, 'Réinitialisation du moteur WebGPU...');
      // Losses less than a minute apart count as one episode: restoring the same state again
      // would lose the device again (e.g. a path-tracing kernel the driver cannot run).
      const now = performance.now();
      if (now - lastLoss > 60_000) recoveries = 0;
      lastLoss = now;
      if (++recoveries > 3) {
        journal.record({ level: 'error', code: 'device-recovery-failed', message: 'GPU device lost more than three times in a row.' });
        setStatus(`GPU perdu (${info.message || info.reason}). Recharger la page.`);
        return;
      }
      // Scene, camera, material overrides and edits, time and settings survive the new device.
      let snapshot = viewer.snapshotState();
      const tracer = snapshot.settings.backend;
      let fallbackMessage = '';
      if (recoveries > 1 && tracer !== 'raster') {
        snapshot = { ...snapshot, settings: { ...snapshot.settings, backend: 'raster' } };
        const reason = `le GPU a été perdu ${recoveries} fois pendant le rendu path tracing`;
        journal.record({ level: 'warning', code: 'backend-fallback', message: `Restored with raster: ${reason}.`, detail: { backend: tracer } });
        fallbackMessage = `Rendu raster à la place du path tracer : ${reason}.`;
      }
      viewer.dispose();
      try {
        const next = await requestGpu();
        if (!next) throw new Error('Aucun adaptateur WebGPU disponible.');
        (globalThis as { __mxGpu?: unknown }).__mxGpu = next;
        currentGpu = next;
        next.device.addEventListener('uncapturederror', reportGpuError);
        context!.configure({ device: next.device, format: outputFormat, alphaMode: 'opaque' });
        viewer = new InteractiveViewer({ device: next.device, context: context!, outputFormat, canvas: canvas!, streaming: true, ...viewerCallbacks });
        deviceLost = false;
        watchDevice(next.device);
        setBusy(true, 'Restauration de la scène...');
        try {
          await viewer.restoreState(snapshot);
        } finally {
          setBusy(false);
        }
        state.pathTracingDepth = viewer.pathTracingDepth;
        state.pathTracingFireflyClamp = viewer.pathTracingFireflyClamp;
        refreshObjects();
        refreshAnimation();
        journal.record({ level: 'info', code: 'device-restored', message: 'GPU device recreated; scene and settings restored.' });
        if (fallbackMessage) setStatus(fallbackMessage);
      } catch (error) {
        journal.record({ level: 'error', code: 'device-recovery-failed', message: `GPU device recovery failed: ${String(error)}` });
        setStatus(`GPU perdu : ${String(error)}. Recharger la page.`);
      }
    });
  }
  watchDevice(device);
  globalThis.addEventListener?.('pagehide', event => {
    if (!(event instanceof PageTransitionEvent) || !event.persisted) {
      stopUi();
      viewer.dispose();
      localScene?.dispose();
    }
  });

  if (!runnerMode) {
    await loadEntry(initialEntry);
    const initialMaterial = params.get('openpbr');
    if (initialMaterial && !statusIsError) {
      await operation('Chargement du matériau initial...', async () => {
        const assetPath = new URL(initialMaterial, document.baseURI).href;
        const response = await fetch(assetPath);
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${assetPath}`);
        const documentXml = parseMaterialXXml(await response.text());
        if (documentXml.querySelector('parsererror')) throw new Error('Invalid MaterialX XML.');
        const materialName = documentXml.getElementsByTagName('surfacematerial')[0]?.getAttribute('name');
        if (!materialName) throw new Error('No surfacematerial in this MaterialX document.');
        await viewer.load(new URL(initialEntry, document.baseURI).href,
          new Map(viewer.objects.map(object => [object.path, { assetPath, materialName }])), true);
        refreshObjects();
      });
    }
  }
  initialSceneLoaded();
}

/** Rejects the viewer readiness awaited by scene scripts (set by main). */
let failViewerHost: (error: unknown) => void = () => {};

void main().catch((error: unknown) => {
  console.error('Viewer initialization failed:', error);
  failViewerHost(error);
  setStatus(`Echec de l'initialisation : ${error instanceof Error ? error.message : String(error)}`);
});
