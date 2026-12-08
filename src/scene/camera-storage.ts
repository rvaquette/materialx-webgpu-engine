import { isCameraPose, type CameraPose } from './camera-timeline.ts';

const PREFIX = 'materialx-webgpu-engine.scene-camera.v1:';

async function digest(data: BufferSource): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function scriptCameraKey(script: string): Promise<string> {
  return `script:${await digest(new TextEncoder().encode(script))}`;
}

export async function localCameraKey(file: File): Promise<string> {
  return `local:${await digest(await file.arrayBuffer())}`;
}

export function readSceneCamera(storage: Storage, key: string): CameraPose | undefined {
  const raw = storage.getItem(PREFIX + key);
  if (raw === null) return undefined;
  const pose: unknown = JSON.parse(raw);
  if (!isCameraPose(pose)) throw new Error('Cadrage enregistré invalide.');
  return pose;
}

export function saveSceneCamera(storage: Storage, key: string, pose: CameraPose): void {
  if (!isCameraPose(pose)) throw new Error('Cadrage caméra invalide.');
  storage.setItem(PREFIX + key, JSON.stringify(pose));
}
