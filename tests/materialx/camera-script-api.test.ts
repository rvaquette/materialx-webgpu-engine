import { describe, expect, it } from 'vitest';
import { runScript, ScriptLibrary, type ScriptHost } from '../../src/materialx/script-api.ts';

describe('camera scripting API', () => {
  it('validates and forwards scene-camera, named-view and keyframe operations', async () => {
    const calls: unknown[][] = [];
    const host = {
      sceneRevision: () => 0,
      objects: () => [],
      renderSettings: () => ({}),
      setCamera: async (value: unknown) => { calls.push(['setCamera', value]); },
      sceneCameras: () => [{ path: '/World/Camera', projection: 'perspective' }],
      selectSceneCamera: async (path: string) => { calls.push(['selectSceneCamera', path]); },
      cameraViews: () => [{ name: 'Front' }],
      saveCameraView: async (name: string) => { calls.push(['saveCameraView', name]); },
      goToCameraView: async (name: string, duration?: number) => { calls.push(['goToCameraView', name, duration]); },
      addCameraKeyframe: async (time: number) => { calls.push(['addCameraKeyframe', time]); },
      removeCameraKeyframe: async (time: number) => { calls.push(['removeCameraKeyframe', time]); },
      setCameraTime: async (time: number) => { calls.push(['setCameraTime', time]); },
    } as unknown as ScriptHost;
    const run = await runScript(`
      setCamera({ eye: [0, 0, 5], target: [0, 0, 0], fov: 50, projection: "perspective", near: 0.1, far: 100 });
      await selectSceneCamera(sceneCameras()[0].path);
      await saveCameraView("Front");
      await goToCameraView("Front", 0.75);
      await addCameraKeyframe(12);
      await removeCameraKeyframe(12);
      await setCameraTime(6);
      log(cameraViews()[0].name);
    `, new ScriptLibrary([]), { host });

    expect(run.logs).toEqual(['Front']);
    expect(calls).toEqual([
      ['setCamera', { eye: [0, 0, 5], target: [0, 0, 0], fov: 50, projection: 'perspective', near: 0.1, far: 100 }],
      ['selectSceneCamera', '/World/Camera'],
      ['saveCameraView', 'Front'],
      ['goToCameraView', 'Front', 0.75],
      ['addCameraKeyframe', 12],
      ['removeCameraKeyframe', 12],
      ['setCameraTime', 6],
    ]);
  });

  it('rejects invalid camera projection, clipping and transition values', async () => {
    const options = { host: {} as ScriptHost };
    await expect(runScript('setCamera({ eye: [0,0,1], target: [0,0,0], projection: "fisheye" });',
      new ScriptLibrary([]), options)).rejects.toThrow(/projection/);
    await expect(runScript('setCamera({ eye: [0,0,1], target: [0,0,0], near: 4, far: 2 });',
      new ScriptLibrary([]), options)).rejects.toThrow(/far/);
    await expect(runScript('goToCameraView("Front", 31);', new ScriptLibrary([]), options)).rejects.toThrow(/duration/);
    await expect(runScript('removeCameraKeyframe(Infinity);', new ScriptLibrary([]), options)).rejects.toThrow(/finite time/);
  });
});
