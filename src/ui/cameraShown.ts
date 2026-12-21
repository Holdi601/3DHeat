/**
 * Whether the camera's numbers stand over the view. A layout's own switch: on
 * from the start in the classic layout, off in the docks, where they are a
 * detail for whoever asks for it (the Views page, the search box, or G).
 */

import { useInspectStore } from '../state/inspectStore';
import { useShell } from './shell/shellStore';

const key = () => (useShell.getState().layout === 'docks' ? 'showCameraDocks' : 'showCamera');

export function useCameraShown(): boolean {
  const docks = useShell((s) => s.layout === 'docks');
  return useInspectStore((s) => (docks ? s.showCameraDocks : s.showCamera));
}

export const cameraShown = (): boolean => useInspectStore.getState()[key()];
export const setCameraShown = (on: boolean): void => useInspectStore.getState().patch({ [key()]: on });
