import { describe, expect, it } from 'vitest';
import {
  AUDIO_BANDS, AUDIO_FRAME_VALUES, AUDIO_MAX_HZ, AUDIO_MIN_HZ, audioFramesSpan, audioFrequency, audioLevelAt, audioSpectrumAt,
  audioWindowSize, type SoundAnalysis,
} from '../../src/music/sound-analysis.ts';

describe('sound analysis', () => {
  it('interpolates between frames and bands and reads zero outside the analysed sound', () => {
    const data = new Float32Array(2 * AUDIO_FRAME_VALUES);
    data[0] = 0.25;
    data[AUDIO_FRAME_VALUES] = 0.75;
    data[AUDIO_FRAME_VALUES + 1 + AUDIO_BANDS - 2] = 0.25;
    data[AUDIO_FRAME_VALUES + AUDIO_BANDS] = 0.75;
    const analysis: SoundAnalysis = { frames: 2, data };
    expect(audioLevelAt(analysis, 0.5 / 60)).toBeCloseTo(0.5, 6);
    expect(audioLevelAt(analysis, 1.5 / 60)).toBeCloseTo(0.375, 6);
    expect(audioLevelAt(analysis, -1)).toBe(0);
    expect(audioLevelAt(analysis, 1)).toBe(0);
    expect(audioSpectrumAt(analysis, 1 / 60, (AUDIO_BANDS - 1.5) / (AUDIO_BANDS - 1))).toBeCloseTo(0.5, 6);
    expect(audioSpectrumAt(analysis, 1 / 60, 2)).toBeCloseTo(0.75, 6);
    expect(audioFrequency(0)).toBe(AUDIO_MIN_HZ);
    expect(audioFrequency(1)).toBeCloseTo(AUDIO_MAX_HZ, 6);
  });

  it('sizes the windows to the sample rate and reads the samples of the long window before each chunk', () => {
    expect([8000, 44_100, 48_000, 96_000].map(audioWindowSize)).toEqual([512, 2048, 2048, 2048]);
    // Frames 480 to 959 at 44.1 kHz: the long window (4 × 2048) of anchor 480, up to the anchor after frame 959.
    expect(audioFramesSpan(44_100, 480, 960)).toEqual([480 * 735 - 8192, 960 * 735]);
  });
});
