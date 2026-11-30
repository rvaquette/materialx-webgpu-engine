import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportGeneralSceneIdentityManifest, importGeneralSceneGraph } from '../../src/materialx/scene-graph-general.ts';
import { loadDraft, saveDraft } from '../../src/materialx/script-store.ts';

afterEach(() => vi.unstubAllGlobals());

describe('script draft persistence', () => {
  it('reads legacy drafts and atomically saves the script and scene graph', () => {
    let value = 'old = new Sphere();';
    vi.stubGlobal('localStorage', {
      getItem: () => value,
      setItem: (_key: string, next: string) => { value = next; },
    });
    expect(loadDraft()).toEqual({ code: value });
    const code = 'ball = new Sphere();';
    const state = {
      identity: exportGeneralSceneIdentityManifest(importGeneralSceneGraph(code)),
      positions: [['ball', 10, 20]] as Array<[string, number, number]>,
    };
    saveDraft(code, state);
    expect(loadDraft()).toEqual({ code, sceneGraph: state });
    expect(() => saveDraft('changed', state)).toThrow('ne correspond pas au script');
    expect(loadDraft()).toEqual({ code, sceneGraph: state });
  });
});
