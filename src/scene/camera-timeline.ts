import type { OrbitCamera } from './orbit-camera.ts';
import type { Aabb } from '../geometry/bvh.ts';

export interface CameraPose {
  eye: [number, number, number];
  target: [number, number, number];
  distance: number;
  fovY: number;
  near: number;
  far: number;
  projection: 'perspective' | 'orthographic';
}

export interface CameraView {
  name: string;
  pose: CameraPose;
}

export interface CameraKeyframe {
  time: number;
  pose: CameraPose;
}

const finiteVector = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length === 3 && value.every(component => typeof component === 'number' && Number.isFinite(component));

export function isCameraPose(value: unknown): value is CameraPose {
  if (!value || typeof value !== 'object') return false;
  const pose = value as Record<string, unknown>;
  return finiteVector(pose.eye) && finiteVector(pose.target)
    && typeof pose.distance === 'number' && Number.isFinite(pose.distance) && pose.distance > 0
    && typeof pose.fovY === 'number' && Number.isFinite(pose.fovY) && pose.fovY > 0 && pose.fovY < Math.PI
    && typeof pose.near === 'number' && Number.isFinite(pose.near) && pose.near > 0
    && typeof pose.far === 'number' && Number.isFinite(pose.far) && pose.far > pose.near
    && (pose.projection === 'perspective' || pose.projection === 'orthographic');
}

export function isCameraView(value: unknown): value is CameraView {
  return !!value && typeof value === 'object'
    && typeof (value as CameraView).name === 'string' && !!(value as CameraView).name.trim()
    && isCameraPose((value as CameraView).pose);
}

export function isCameraKeyframe(value: unknown): value is CameraKeyframe {
  return !!value && typeof value === 'object'
    && typeof (value as CameraKeyframe).time === 'number' && Number.isFinite((value as CameraKeyframe).time)
    && isCameraPose((value as CameraKeyframe).pose);
}

export function cameraPose(orbit: OrbitCamera): CameraPose {
  return {
    eye: [...orbit.eye], target: [...orbit.target], distance: orbit.distance, fovY: orbit.fovY,
    near: orbit.near, far: orbit.far, projection: orbit.projection,
  };
}

export function copyCameraPose(pose: CameraPose): CameraPose {
  return { ...pose, eye: [...pose.eye], target: [...pose.target] };
}

export function focusCameraPoseOnBounds(pose: CameraPose, bounds: Aabb, aspect: number): CameraPose {
  if (!isCameraPose(pose) || !Number.isFinite(aspect) || aspect <= 0
      || ![...bounds.min, ...bounds.max].every(Number.isFinite)
      || bounds.min.some((value, i) => value > bounds.max[i]!)) {
    throw new RangeError('Camera focus requires a valid pose, bounds and aspect ratio.');
  }
  const target = bounds.min.map((value, i) => (value + bounds.max[i]!) * 0.5) as CameraPose['target'];
  const radius = Math.max(0.0001, Math.hypot(...bounds.max.map((value, i) => (value - bounds.min[i]!) * 0.5)));
  const tanHalfY = Math.tan(pose.fovY * 0.5);
  const halfAngle = Math.atan(Math.min(tanHalfY, tanHalfY * aspect));
  const distance = radius * 1.15
    / (pose.projection === 'perspective' ? Math.sin(halfAngle) : Math.tan(halfAngle));
  const direction = pose.eye.map((value, i) => value - pose.target[i]!);
  const directionLength = Math.hypot(...direction);
  const unitDirection = directionLength > 0
    ? direction.map(value => value / directionLength)
    : [0, 0, 1];
  const eye = target.map((value, i) => value + unitDirection[i]! * distance) as CameraPose['eye'];
  return {
    ...copyCameraPose(pose), eye, target, distance,
    near: Math.min(pose.near, Math.max(0.0001, distance - radius * 1.1)),
    far: Math.max(pose.far, distance + radius * 2),
  };
}

export function upsertCameraView(views: readonly CameraView[], name: string, pose: CameraPose): CameraView[] {
  const cleanName = name.trim();
  if (!cleanName) throw new RangeError('A named camera view needs a name.');
  if (!isCameraPose(pose)) throw new RangeError('Invalid camera pose.');
  const next = views.filter(view => view.name !== cleanName).map(view => ({ ...view, pose: copyCameraPose(view.pose) }));
  next.push({ name: cleanName, pose: copyCameraPose(pose) });
  return next;
}

export function upsertCameraKeyframe(keyframes: readonly CameraKeyframe[], time: number, pose: CameraPose): CameraKeyframe[] {
  if (!Number.isFinite(time)) throw new RangeError('Camera keyframe time must be finite.');
  if (!isCameraPose(pose)) throw new RangeError('Invalid camera pose.');
  const next = keyframes.filter(keyframe => keyframe.time !== time)
    .map(keyframe => ({ time: keyframe.time, pose: copyCameraPose(keyframe.pose) }));
  next.push({ time, pose: copyCameraPose(pose) });
  return next.sort((a, b) => a.time - b.time);
}

export function removeCameraKeyframe(keyframes: readonly CameraKeyframe[], time: number): CameraKeyframe[] {
  if (!Number.isFinite(time)) throw new RangeError('Camera keyframe time must be finite.');
  const next = keyframes.filter(keyframe => keyframe.time !== time)
    .map(keyframe => ({ time: keyframe.time, pose: copyCameraPose(keyframe.pose) }));
  if (next.length === keyframes.length) throw new RangeError(`No camera keyframe exists at time ${time}.`);
  return next;
}

export function sampleCameraKeyframes(keyframes: readonly CameraKeyframe[], time: number): CameraPose | undefined {
  if (!keyframes.length) return undefined;
  if (!Number.isFinite(time) || keyframes.some((key, index) => !isCameraKeyframe(key)
    || (index > 0 && keyframes[index - 1]!.time >= key.time))) {
    throw new RangeError('Camera keyframes must have finite, strictly increasing times.');
  }
  if (time <= keyframes[0]!.time) return copyCameraPose(keyframes[0]!.pose);
  const last = keyframes.at(-1)!;
  if (time >= last.time) return copyCameraPose(last.pose);
  const rightIndex = keyframes.findIndex(key => key.time >= time);
  const left = keyframes[rightIndex - 1]!;
  const right = keyframes[rightIndex]!;
  const t = (time - left.time) / (right.time - left.time);
  const mix = (a: number, b: number): number => a + (b - a) * t;
  return {
    eye: left.pose.eye.map((value, i) => mix(value, right.pose.eye[i]!)) as CameraPose['eye'],
    target: left.pose.target.map((value, i) => mix(value, right.pose.target[i]!)) as CameraPose['target'],
    distance: mix(left.pose.distance, right.pose.distance),
    fovY: mix(left.pose.fovY, right.pose.fovY),
    near: mix(left.pose.near, right.pose.near),
    far: mix(left.pose.far, right.pose.far),
    projection: t < 0.5 ? left.pose.projection : right.pose.projection,
  };
}
