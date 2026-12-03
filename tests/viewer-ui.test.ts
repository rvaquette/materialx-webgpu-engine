import { afterEach, describe, expect, it, vi } from 'vitest';
import { MaterialParameterEditor } from '../src/material-parameter-editor.ts';
import { ImGui } from '@mori2003/jsimgui';
import type { MaterialParameter } from '../src/render/material-parameters.ts';
import { identifyLightingSource, lightingPreset } from '../src/render/lighting-presets.ts';

const controls = vi.hoisted(() => ({
  checkbox: '',
  selection: '',
  header: false,
  io: { ConfigFlags: 0, AddMouseSourceEvent: vi.fn(), AddMousePosEvent: vi.fn() },
  style: { ScrollbarSize: 14, GrabMinSize: 12, FramePadding: {}, ItemSpacing: {}, WindowPadding: { x: 8, y: 8 } },
  number: undefined as number | undefined,
  numberLabel: '',
  color: undefined as [number, number, number] | undefined,
}));
vi.mock('@mori2003/jsimgui', () => ({
  ImVec2: class { constructor(public x: number, public y: number) {} },
  ImVec4: class { constructor(public x: number, public y: number, public z: number, public w: number) {} },
  ImGuiCol: { ScrollbarBg: 14, ScrollbarGrab: 15, ScrollbarGrabHovered: 16, ScrollbarGrabActive: 17 },
  ImGuiWindowFlags: { NoMove: 1, NoResize: 2, NoCollapse: 4, NoSavedSettings: 8, AlwaysVerticalScrollbar: 16384 },
  ImGuiComboFlags: { None: 0, HeightLarge: 8 },
  ImGuiConfigFlags: { NavEnableKeyboard: 1 },
  ImGuiMouseSource: { _Mouse: 0, _TouchScreen: 1, _Pen: 2 },
  ImGuiImplOpenGL3: { Shutdown: vi.fn() },
  ImGuiImplWeb: { Init: vi.fn(async () => {}), BeginRender: vi.fn(), EndRender: vi.fn() },
  ImGui: {
    StyleColorsDark: vi.fn(), GetIO: () => controls.io, GetStyle: () => controls.style, SetNextWindowPos: vi.fn(), SetNextWindowSize: vi.fn(),
    PushStyleColorImVec4: vi.fn(), PopStyleColor: vi.fn(),
    Begin: () => true, End: vi.fn(), BeginDisabled: vi.fn(), EndDisabled: vi.fn(),
    SeparatorText: vi.fn(), Text: vi.fn(), TextWrapped: vi.fn(), SameLine: vi.fn(),
    SetNextItemWidth: vi.fn(), SetItemDefaultFocus: vi.fn(), EndCombo: vi.fn(), BeginCombo: vi.fn(() => true),
    GetContentRegionAvail: vi.fn(() => ({ x: 384, y: 600 })),
    GetTextLineHeightWithSpacing: () => 17,
    SetNextWindowSizeConstraints: vi.fn(), SetItemTooltip: vi.fn(),
    RadioButton: vi.fn(() => false), Button: vi.fn(() => false),
    Selectable: vi.fn((label: string) => {
      if (label !== controls.selection) return false;
      controls.selection = '';
      return true;
    }),
    Checkbox: vi.fn((label: string, value: [boolean]) => {
      if (label !== controls.checkbox) return false;
      value[0] = !value[0];
      return true;
    }),
    CollapsingHeader: vi.fn(() => controls.header), DestroyContext: vi.fn(),
    PushID: vi.fn(), PopID: vi.fn(), SliderFloat: () => false,
    ColorEdit3: vi.fn((_label: string, value: [number, number, number]) => {
      if (!controls.color) return false;
      value.splice(0, 3, ...controls.color);
      controls.color = undefined;
      return true;
    }),
    InputFloat: vi.fn((label: string, value: [number]) => {
      if (controls.number === undefined || (controls.numberLabel && controls.numberLabel !== label)) return false;
      value[0] = controls.number;
      controls.number = undefined;
      controls.numberLabel = '';
      controls.color = undefined;
      controls.style.ScrollbarSize = 14;
      return true;
    }),
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  controls.checkbox = '';
  controls.selection = '';
  controls.header = false;
  controls.number = undefined;
  controls.numberLabel = '';
  vi.useRealTimers();
});
describe('ImGui material parameter editing', () => {
  it('sends color picker edits as linear uniform values', async () => {
    vi.useFakeTimers();
    const parameter: MaterialParameter = {
      id: 'tint', input: 'transmissionTint', label: 'Tint', type: 'color3',
      value: [1, 1, 1], initial: [1, 1, 1], update: 'uniform',
    };
    const apply = vi.fn(async () => {});
    const editor = new MaterialParameterEditor({ parameters: () => [parameter], apply, error: vi.fn() });
    controls.color = [0.5, 1, 0];
    editor.draw();
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).toHaveBeenCalledWith(new Map([['tint', [expect.closeTo(0.214041), 1, 0]]]));
  });

  describe('lookdev lighting controls', () => {
    it('distinguishes presets, scene envmap and custom environments', () => {
      expect(identifyLightingSource(undefined)).toBe('scene');
      expect(identifyLightingSource(lightingPreset('studio'))).toBe('studio');
      expect(identifyLightingSource(lightingPreset('exterior'))).toBe('exterior');
      expect(identifyLightingSource(lightingPreset('gradient'))).toBe('gradient');
      expect(identifyLightingSource({ ...lightingPreset('studio'), exposure: 1 })).toBe('custom');
    });
  });

  it('coalesces edits and cancels pending rebuilds when the selected object changes', async () => {
    vi.useFakeTimers();
    const parameter: MaterialParameter = {
      id: 'roughness', input: 'roughness', label: 'Roughness', type: 'float',
      value: [0.2], initial: [0.2], update: 'rebuild',
    };
    const apply = vi.fn(async () => {});
    const editor = new MaterialParameterEditor({ parameters: () => [parameter], apply, error: vi.fn() });
    controls.number = 0.4;
    editor.draw();
    controls.number = 0.7;
    editor.draw();
    expect(apply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(180);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]).toEqual([new Map([['roughness', [0.7]]])]);
    controls.number = 0.9;
    editor.draw();
    editor.refresh();
    await vi.advanceTimersByTimeAsync(180);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('surfaces failed edits and restores authoritative values instead of keeping a success-shaped draft', async () => {
    vi.useFakeTimers();
    const failure = new Error('Material compilation failed');
    const error = vi.fn();
    const parameter: MaterialParameter = {
      id: 'roughness', input: 'roughness', label: 'Roughness', type: 'float',
      value: [0.2], initial: [0.2], update: 'uniform',
    };
    const editor = new MaterialParameterEditor({
      parameters: () => [parameter], apply: vi.fn(async () => { throw failure; }), error,
    });
    controls.number = 0.8;
    editor.draw();
    await vi.advanceTimersByTimeAsync(0);
    expect(error).toHaveBeenCalledWith(failure);
    vi.mocked(ImGui.InputFloat).mockClear();
    editor.draw();
    expect(ImGui.InputFloat).toHaveBeenCalledWith('Valeur 1', [0.2], 0, 0, '%.6g');
  });
});
