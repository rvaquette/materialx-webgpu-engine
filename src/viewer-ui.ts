import type { ViewerStatus, BackendKind } from './render/viewer.ts';
import type { RasterQuality } from './render/raster/ir-forward.ts';
import type { PathTraceView } from './render/pathtracing/display.ts';
import type { LightingPreset, LightingSource } from './render/lighting-presets.ts';
import type { TurntableTarget } from './render/turntable.ts';
import type { ViewerResolution } from './render/resolutions.ts';

export interface ViewerUiState {
  entry: string;
  scenes: Array<{ label: string; entry: string }>;
  resolution: ViewerResolution;
  pathTracingDepth: number;
  pathTracingFireflyClamp: number;
  rasterQuality: RasterQuality;
  backend: BackendKind;
  environmentEnabled: boolean;
  lightingSource: LightingSource;
  denoise: boolean;
  exposure: number;
  tonemap: 'none' | 'reinhard' | 'acesFilmic';
  status: ViewerStatus | undefined;
  pathTracingStopped?: boolean;
  busy: boolean;
  busyMessage: string;
  error: string;
  shaderErrors: string;
  warnings: string;
  objectPath: string;
  objects: ReadonlyArray<{ path: string; material: string; assetPath?: string }>;
  materialPath: string;
  history?: { undo?: string; redo?: string; notice?: string; busy: boolean };
  turntable?: { lights: ReadonlyArray<{ path: string; type: string }>; running: boolean; message: string };
  /** Present when the scene has a time range or variant sets. */
  animation?: ViewerUiAnimation | undefined;
}

export interface ViewerUiAnimation {
  timeline?: { start: number; end: number; timeCodesPerSecond: number };
  time: number;
  playing: boolean;
  temporalHistory: number;
  variantSets: ReadonlyArray<{ path: string; set: string; variants: readonly string[]; selection?: string }>;
}

export interface ViewerUiActions {
  undo?: () => void;
  redo?: () => void;
  scene: (entry: string) => void;
  resolution: (size: ViewerResolution) => void;
  pathTracingDepth: (depth: number) => void;
  pathTracingFireflyClamp: (value: number) => void;
  quality: (quality: RasterQuality) => void;
  backend: (backend: BackendKind) => void;
  environment: (enabled: boolean) => void;
  lightingPreset: (preset: LightingPreset | 'scene') => void;
  turntable?: (options: { target: TurntableTarget; path: string; angle: number; frames: number; samples: number }) => void;
  cancelTurntable?: () => void;
  denoise: (enabled: boolean) => void;
  compareDenoiser: (enabled: boolean) => void;
  adaptive: (enabled: boolean) => void;
  pathTracingView: (view: PathTraceView) => void;
  exportAov: () => void;
  exportAovHdr: () => void;
  limits: (limits: ViewerStatus['pathTracingLimits']) => void;
  restartPathTracing: () => void;
  exposure: (value: number) => void;
  tonemap: (value: 'none' | 'reinhard' | 'acesFilmic') => void;
  pause: () => void;
  openFiles: (folder: boolean) => void;
  object: (path: string) => void;
  material: (path: string) => void;
  time?: (time: number) => void;
  play?: (playing: boolean) => void;
  temporalHistory?: (samples: number) => void;
  variant?: (path: string, set: string, variant: string) => void;
}
