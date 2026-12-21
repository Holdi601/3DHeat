/**
 * Eye level: the camera stands on the ground where it was looking, at a
 * person's eye height, level; once more (or Esc) and it is back where it was.
 * It only sets the camera: flying from there is as ever.
 */

import { create } from 'zustand';
import type { Engine } from '../../render/engine';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { unitsPerMetre } from '../replay/replayData';

/** A standing person's eyes, metres. */
export const EYE_HEIGHT = 1.7;

type Pose = ReturnType<Engine['cameraPose']> & { projection: 'perspective' | 'orthographic'; orthoHeight: number };

/** Where the camera was before it stood down; null while it is not at eye level. */
export const useEyeLevel = create<{ from: Pose | null }>(() => ({ from: null }));

/** Down to the ground in the middle of the picture, or back up; false when there is no ground there to stand on. */
export function toggleEyeLevel(engine: Engine): boolean {
  if (leaveEyeLevel(engine)) return true;
  const at = engine.worldAt(engine.canvas.clientWidth / 2, engine.canvas.clientHeight / 2);
  if (!at) return false;
  const pose = engine.cameraPose();
  const c = engine.camera;
  const from: Pose = { ...pose, projection: c.projection, orthoHeight: c.orthoHeight };
  // A followed unit holds the camera: standing down lets go of it.
  useReplayStore.getState().stopFollow();
  if (c.projection !== 'perspective') engine.setProjection('perspective');
  const d = useStore.getState().dataset;
  // Straight down has no heading: north then, as the map is drawn.
  const flat = Math.hypot(pose.forward.x, pose.forward.z);
  const forward = flat > 1e-6 ? { x: pose.forward.x / flat, y: 0, z: pose.forward.z / flat } : { x: 0, y: 0, z: -1 };
  engine.jumpTo({ x: at.x, y: at.y + EYE_HEIGHT * (d ? unitsPerMetre(d) : 1), z: at.z }, 'stand', forward);
  useEyeLevel.setState({ from });
  return true;
}

/** At eye level: to another storey's floor, `floor` its world height; looking as before. */
export function standOn(engine: Engine, floor: number): void {
  const pose = engine.cameraPose();
  const d = useStore.getState().dataset;
  engine.setCameraPose({ x: pose.position.x, y: floor + EYE_HEIGHT * (d ? unitsPerMetre(d) : 1), z: pose.position.z }, pose.forward);
}

/** Back up where the camera was; false when it was not at eye level. */
export function leaveEyeLevel(engine: Engine): boolean {
  const { from } = useEyeLevel.getState();
  if (!from) return false;
  useEyeLevel.setState({ from: null });
  if (engine.camera.projection !== from.projection) engine.setProjection(from.projection);
  engine.setCameraPose(from.position, from.forward);
  engine.camera.orthoHeight = from.orthoHeight;
  return true;
}

/** Another view picked: eye level is over, and there is nothing to go back to. */
export const forgetEyeLevel = () => {
  if (useEyeLevel.getState().from) useEyeLevel.setState({ from: null });
};
