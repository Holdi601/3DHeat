/**
 * The clock of the figures' spinning parts and their idle sway, in seconds: it runs while the scene
 * plays and holds while it is paused. On the wall clock, a paused replay's rotors turned whenever the
 * view was drawn again, so the "still" picture was another one at every move of the camera.
 */
let seconds = 0;

export function advanceSpin(dt: number, running: boolean): void {
  // Wrapped before float32 loses the fraction.
  if (running && dt > 0) seconds = (seconds + dt) % 3600;
}

export function spinSeconds(): number {
  return seconds;
}
