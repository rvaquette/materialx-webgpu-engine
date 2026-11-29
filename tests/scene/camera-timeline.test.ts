import { describe, expect, it } from 'vitest';
import { OrbitCamera } from '../../src/scene/orbit-camera.ts';
import {
  cameraPose, sampleCameraKeyframes, upsertCameraKeyframe, upsertCameraView,
} from '../../src/scene/camera-timeline.ts';

const initialPose = () => cameraPose(OrbitCamera.fromEyeTarget([0, 0, 5], [0, 0, 0], 1));

describe('camera views and timeline', () => {
  it('updates named views by name without sharing mutable camera vectors', () => {
    const pose = initialPose();
    const views = upsertCameraView([], 'Front', pose);
    pose.eye[2] = 99;
    expect(views[0]!.pose.eye).toEqual([0, 0, 5]);
    const updated = upsertCameraView(views, 'Front', { ...initialPose(), eye: [3, 0, 4] });
    expect(updated).toHaveLength(1);
    expect(updated[0]!.pose.eye).toEqual([3, 0, 4]);
    expect(() => upsertCameraView(updated, '  ', initialPose())).toThrow(/name/);
  });

  it('interpolates camera poses and clamps to the first and last keyframes', () => {
    const first = initialPose();
    const last = { ...initialPose(), eye: [10, 0, 5] as [number, number, number], target: [2, 0, 0] as [number, number, number],
      distance: 8, fovY: 0.9, projection: 'perspective' as const };
    const keys = upsertCameraKeyframe(upsertCameraKeyframe([], 24, last), 0, first);
    expect(keys.map(key => key.time)).toEqual([0, 24]);
    expect(sampleCameraKeyframes(keys, 12)).toMatchObject({
      eye: [5, 0, 5], target: [1, 0, 0], distance: 6.5, fovY: (Math.PI / 3 + 0.9) / 2, projection: 'perspective',
    });
    expect(sampleCameraKeyframes(keys, -1)).toEqual(first);
    expect(sampleCameraKeyframes(keys, 25)).toEqual(last);
    expect(sampleCameraKeyframes(upsertCameraKeyframe(keys, 24, last), 24)).toEqual(last);
    expect(() => sampleCameraKeyframes([{ time: 0, pose: first }, { time: 0, pose: last }], 0)).toThrow(/strictly increasing/);
  });

  it('moves along the view direction without changing camera orientation or distance', () => {
    const camera = OrbitCamera.fromEyeTarget([0, 0, 5], [0, 0, 0], 1);
    camera.moveForward(2);
    expect(camera.eye).toEqual([0, 0, 3]);
    expect(camera.target).toEqual([0, 0, -2]);
    expect(camera.distance).toBe(5);
  });
});
