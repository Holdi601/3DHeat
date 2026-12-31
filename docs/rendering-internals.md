---
title: Rendering internals
nav_order: 22
has_children: true
---

# Rendering internals

The viewer draws millions of dots as glowing blobs and adds them up. This section explains the tricks that keep that fast, and what the numbers in the stats overlay mean. Read it if the viewer feels slow, or if you want to work on the renderer.

```
data -> time window -> GPU filters -> sampling plan -> splat -> accumulate -> colour -> screen
```

To see how your own computer is doing, turn on **Developer tools** in the settings (the gear) and look at the stats box in the top right of the view: [Performance panel and stats overlay](performance-and-stats.md). New words (GPU, row, sprite, heatmap) are in the [glossary](glossary.md).

## The core problem

A sum of overlapping radial ramps costs *N* × π*r*² blended fragments per frame. At 100 million sprites of 8 px radius that is 2 × 10¹⁰ fragments - about a second of work on a high-end GPU. It cannot be brute-forced every frame, so the viewer combines:

- **time-sorted rows** - a timeline window is two binary searches, and playback cost follows the rows in the window, not the dataset;
- **nothing per row on the CPU per frame** - rows live in GPU memory, quantised; filters, group signs, the lifetime test, the window, culling and the slice are all evaluated in the vertex shader;
- **stratified sampling** with compensating weights when a frame cannot draw every row, and **progressive accumulation** that converges to the exact all-rows answer while the view is still ([Sampling and budgets](sampling-and-budgets.md), [Accumulation](accumulation.md));
- **a two-stage throttle** that trades sprites per frame, then heat resolution, for frame rate ([Sampling and budgets](sampling-and-budgets.md#the-adaptive-budget));
- **enforced memory budgets**, so a dataset that does not fit is truncated visibly rather than crashing ([GPU memory residency](gpu-memory.md)).

## One frame

The frame loop is [`Engine.frame`](https://github.com/Holdi601/3DHeat/blob/main/src/render/engine.ts). Everything that changes at frame rate - camera, playhead, budget - lives in the engine, not in the application state, so a frame costs no React work; the state is read once per frame and written back only for low-frequency readouts.

1. **New data?** A new dataset is announced (*Uploading N rows to the GPU*) on one frame and uploaded on the next, so the message is painted before the work blocks the thread. A new level is handed to the renderer; line heat routes are built or freed.
2. **Playhead** advances (capped at 0.1 s of wall time per frame), loops or stops.
3. **Camera** reads keys, mouse and gamepad; the axis mirror is folded into the view matrix; a depth-remap matrix turns three.js's OpenGL-style depth range into reverse-Z (near 1, far 0) wherever the renderer draws so: always on WebGPU, on WebGL2 with `EXT_clip_control` (see [`depth.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/depth.ts)).
4. **What is visible**: the time range from the timeline and history; the group sign table (visibility only under a split by a column); every active filter - column filters and the Entities selection - read as one pass flag per row; the difference split.
5. **Colour and curve tables** are rebuilt if their settings changed.
6. **Budget**: every candidate row is drawn, whatever the camera does; the adaptive part sets the heat's resolution only (with the developer tools' sampler it also sets a sprite budget).
7. **Signatures** decide what the accumulation buffer still means: a change to anything that alters what rows contribute or how (*geometry*), to the time window, or only to how the result is coloured (*composite*). See [Accumulation](accumulation.md#what-restarts-it).
8. **Sampling plan**: which blocks of rows to draw ([Sampling and budgets](sampling-and-budgets.md)).
9. **Accumulation mode**: reset, extend, moving average, running mean, or idle.
10. **Box replay geometry** (cubes, trails) on the CPU, only in that mode and only when not idle.
11. **Render**: the backend draws the scene (level, grid, axes, boxes, trails, ruler), splats the heat into the heat target, merges it into the accumulator, and composites heat over scene to the canvas.
12. **Auto-exposure** fires when its countdown reaches zero; the ruler's heat probe reads one pixel at most every 120 ms; readouts are published.

An idle frame - converged, nothing changed - skips the scene and the splatting. The scene and heat targets are the viewer's own framebuffers and keep their contents, so all it has to do is **recomposite**, one fullscreen pass; and after 30 such frames it does not even do that, because a canvas nobody draws to keeps its picture (`src/render/stillPicture.ts`). Some drivers let such a canvas fade away, so the picture is drawn again every two seconds, and at once when the window gets or loses the focus, is shown again, changes its size or its display, or a lost context comes back. Measured with a still replay at 60 Hz: on a graphics card the browser's drawing process falls from about 24 % to 6 % of one processor core (the card's own draw changes by less than its noise of about 2 W); without one, where the processor draws, from 6 to 13 cores to a quarter of one.

## Pages in this section

- [The two backends](backends.md) - WebGPU and WebGL2, how one is chosen, URL switches
- [Accumulation](accumulation.md) - reset, extend, moving average, running mean
- [Sampling and budgets](sampling-and-budgets.md) - the stratified sampler, exact mode, the adaptive budget
- [Half-float accumulation](half-float-accumulation.md) - range and precision on 16-bit targets
- [GPU memory residency](gpu-memory.md) - quantised row storage and the enforced GPU budget
- [Software rendering detection](software-rendering.md)
- [Performance panel and stats overlay](performance-and-stats.md)
