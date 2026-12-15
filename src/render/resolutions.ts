// Render sizes offered by the viewer, its scripts, projects and exports.
/** Square sizes are numbers; other render sizes are named `"<width>x<height>"`. */
export type ViewerResolution = number | '1024x768' | '1280x720' | '1920x1080';
export const NAMED_RESOLUTIONS: Readonly<Record<string, readonly [number, number]>> = {
  '1024x768': [1024, 768], '1280x720': [1280, 720], '1920x1080': [1920, 1080],
};
export const VIEWER_RESOLUTIONS: readonly ViewerResolution[] = [128, 256, 512, 1024, '1024x768', '1280x720', '1920x1080'];

export function resolutionSize(size: ViewerResolution): [number, number] {
  return typeof size === 'number' ? [size, size] : [NAMED_RESOLUTIONS[size]![0], NAMED_RESOLUTIONS[size]![1]];
}

/** Resolution named by a UI or URL value, or undefined when it is not offered. */
export function parseResolution(value: string): ViewerResolution | undefined {
  const size = /^\d+$/.test(value) ? Number(value) : value;
  return VIEWER_RESOLUTIONS.find(candidate => candidate === size);
}

/** Resolution value of a canvas size, as offered in the UI (square sizes by width). */
export function resolutionOf(width: number, height: number): ViewerResolution {
  return VIEWER_RESOLUTIONS.find(size => typeof size === 'string' && NAMED_RESOLUTIONS[size]![0] === width
    && NAMED_RESOLUTIONS[size]![1] === height) ?? width;
}
