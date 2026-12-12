---
title: Gamepad and HOTAS
parent: Camera and controls
nav_order: 1
---

# Gamepad and HOTAS

You can fly the camera with an Xbox-style controller instead of the keyboard. Use it when you want to lean back and look around a big scene. Its input **adds** to the keyboard's, so you can use both at once.

## Connect a controller

1. Plug the controller in (or pair it).
2. Click the view and press any button on the controller. Browsers only show a controller after its first input.
3. Open **Camera & scene → Gamepad**. The device list shows it with `●`.
4. Push the left stick to fly, the right stick to look. If the camera drifts with the sticks centred, raise **Deadzone**.

Any device the browser maps to the standard gamepad layout works. A flight stick or throttle (HOTAS) is ignored by default; see below.

## Mapping

| Control | Effect |
|---|---|
| Left stick | Move: forward/back and strafe |
| Right stick | Look: yaw and pitch, at *Look speed* degrees per second at full deflection |
| `RT` / `LT` (analogue) | Up / down; in the parallel projection, zoom in / out |
| `RB` (held) | 6× faster |
| `LB` (held) | 15% speed |
| `A` (held) | 3× sprint (combines with RB/LB) |
| `Y` (press) | Frame the action (the dense part of the data, as `F` does) |
| `X` (held) | The [quick wheel](keyboard-reference.md#quick-wheel): tilt either stick toward an action, let go of X to do it; `B` closes it. The sticks fly nothing while it is open |

Button numbers follow the standard layout: A 0, B 1, X 2, Y 3, LB 4, RB 5, LT 6, RT 7; sticks on axes 0-1 (left) and 2-3 (right).

## The Gamepad settings

In **Camera & scene → Gamepad**. **Settings** / **Hide** opens the tuning controls.

| Control | Default | Range (jog) | Meaning |
|---|---|---|---|
| **Enabled** | on | | |
| Device status | | | Every connected device, `●` when followed, `○` when not, with *- not an XInput pad, ignored* or *- not an XInput pad, used anyway* for non-standard devices. With none: *No pad detected. Browsers only reveal a controller after it sends its first input - press a button on it.* |
| **Use device** | *XInput pads only (recommended)* | | Shown when a non-standard device is connected. Choose a device by name to follow it instead. |
| **Look speed** | 150°/s | 20-540 (5000) | Turning rate at full right-stick deflection. |
| **Deadzone** | 12% | 0-50% (95%) | Radial: a diagonal push never leaks into one axis alone. Raise it if the camera drifts with the sticks centred. |
| **Stick curve** | x² | linear (1) to x⁴ (16) | Response exponent after the deadzone: finer control near the centre, still full speed at the rim. |
| **Invert stick Y** | off | | |
| **Swap sticks** | off | | Move on the right stick, look on the left. |

The stick shaping: with deflection *m* (the length of the stick vector) and deadzone *d*, output = ((m - d) / (1 - d)) ^ curve along the stick's direction, and 0 inside the deadzone.

## Why only standard pads by default

The Gamepad API reports **every** HID device with axes - flight sticks, throttles, pedals, wheels - and those do not rest at centre: a twist axis or a throttle lever sits at full deflection when nobody touches it. Read as a stick, that is a permanent full-speed input no deadzone can suppress, and the camera spins on its own from the moment the page loads (and every heat mode looks broken too, because a moving camera restarts the accumulation every frame).

So a device is followed only when the browser reports `mapping: "standard"`, its way of saying "an XInput-style pad with the axes where you expect them". Other devices are listed and marked ignored, and **Use device** opts into one explicitly - for flying the camera with a HOTAS, for example. Once a pad is followed the camera stays with it, so two controllers do not fight over the camera depending on enumeration order.

**HOTAS:** only axes 0-3 (two sticks) and the standard buttons are read. A throttle or pedals on other axes do nothing, and a stick or throttle whose axes do not rest at centre may need a larger **Deadzone**.

Browsers hide a controller until it has sent its first input, so a plugged-in pad that has not been touched does not exist yet as far as the page is concerned.

## Smooth frames with a controller plugged in

Asking the browser for the controllers can take up to a tenth of a second in the desktop app (seen while a big level loads). So 3DHeat learns which devices are plugged in from the browser's own "connected" / "disconnected" messages and only reads the controllers while one that can move the camera is there: a standard pad, or the device chosen under **Use device**. A flight stick or throttle on its own is never read. A pad nobody has touched for 3 seconds is read about seven times a second instead of every frame; the first touch makes it every frame again (a button press waits at most 0.15 s). The camera and the quick wheel share one reading a frame.
