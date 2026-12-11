import { describe, expect, it } from 'vitest';
import { localCameraKey, readSceneCamera, saveSceneCamera, scriptCameraKey } from '../../src/scene/camera-storage.ts';
import { cameraPose } from '../../src/scene/camera-timeline.ts';
import { OrbitCamera } from '../../src/scene/orbit-camera.ts';

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

describe('saved scene cameras', () => {
  it('isolates scenes, replaces saved poses, and rejects damaged data', () => {
    const storage = new MemoryStorage();
    const pose = cameraPose(OrbitCamera.fromEyeTarget([0, 0, 5], [0, 0, 0], 1));
    saveSceneCamera(storage, 'scene-a', pose);
    expect(readSceneCamera(storage, 'scene-b')).toBeUndefined();
    expect(readSceneCamera(storage, 'scene-a')).toEqual(pose);
    const next = { ...pose, target: [1, 0, 0] as [number, number, number] };
    saveSceneCamera(storage, 'scene-a', next);
    expect(readSceneCamera(storage, 'scene-a')).toEqual(next);
    storage.setItem(storage.key(0)!, '{"eye":[]}');
    expect(() => readSceneCamera(storage, 'scene-a')).toThrow('Cadrage enregistré invalide');
  });

  it('identifies script text and local files independently of temporary URLs', async () => {
    expect(await scriptCameraKey('one')).toBe(await scriptCameraKey('one'));
    expect(await scriptCameraKey('one')).not.toBe(await scriptCameraKey('two'));
    const first = new File(['scene data'], 'first.glb');
    const renamed = new File(['scene data'], 'renamed.glb');
    const changed = new File(['other data'], 'first.glb');
    expect(await localCameraKey(first)).toBe(await localCameraKey(renamed));
    expect(await localCameraKey(first)).not.toBe(await localCameraKey(changed));
  });
});
