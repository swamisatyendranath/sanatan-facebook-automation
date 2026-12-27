# Remotion + GSAP Overlay Authoring Rules

These rules apply to files under `src/overlays/`.

## Required constraints
- Keep overlay components modular and export named React components.
- Use Remotion's `useCurrentFrame()` and `useVideoConfig()` for all timeline-driven animation.
- Derive animation values from the current frame; do not use browser timers, random values, or wall-clock time in render compositions.
- Keep GSAP confined to optional DOM entrance helpers. Kill every GSAP tween/timeline during effect cleanup.
- Do not let GSAP mutate Remotion frame-clock elements; Remotion frame interpolation remains the source of truth for rendered video.
- Keep overlays pointer-transparent and avoid covering safe margins for 9:16 exports.
- Caption components must accept explicit text, start frame, duration, and styling props. Never fetch data inside a render component.
- Use CSS transforms and opacity for motion where possible; avoid layout-thrashing properties.
- Keep gold aura effects subtle and use `mix-blend-mode: screen` only on decorative layers.
- Do not modify imageApprovalGate, approval state, or the 24-hour Hugging Face token resting implementation when changing overlays.

## Validation
- Run `npm run build` from `studio/frontend`.
- Keep all overlay templates importable without making them part of the app's initial route.
- Test at 1080x1920 (9:16) and verify captions stay inside the lower safe area.
