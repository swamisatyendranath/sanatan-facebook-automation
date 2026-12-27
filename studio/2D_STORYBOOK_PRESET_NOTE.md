# 2D Storybook Preset & Motion Config Note (`premium-upgrade`)

Reference clip analyzed: `1000023592.mp4` (`gemini_generated_video_c8b7c5b6.mp4`, **720×1280**, **9:16**, **10.027s**).

> Guardrails: Do **not** merge to `main`. Keep `studio/worker/src/hfPool.ts` (24h KV token resting), `imageApprovalGate`, and `studio/frontend/src/promptCache.js` (`modelVersion` separation) untouched.

## 1. Visual Style Target vs Current `flat_2d_storybook` Preset
Current preset in `studio/worker/src/media.ts` (`IMAGE_STYLE_PRESETS.flat_2d_storybook`) works well for flat 2D composition and zero 3D plastic sheen, but our live `720x1280` FLUX.2-dev keyframe test showed two tuning gaps vs `1000023592.mp4`:

| Attribute | Reference (`1000023592.mp4`) | Live Test (`flat_2d_storybook` + FLUX.2-dev) | Recommended Adjustment |
| :--- | :--- | :--- | :--- |
| Outlines | Soft, thin warm dark-brown ink lines blended into scene lighting | Slightly heavy black comic/sticker outline around the farmer | Replace `"crisp dark ink outlines"` with `"soft thin warm-brown ink linework harmonized with scene lighting"` |
| Greens / Palette | Muted sage-olive paddy greens + warm peach-amber sunrise haze | Brighter saturated grass green | Specify `"muted sage-olive crop greens, warm amber-peach sunrise wash, soft atmospheric depth haze"` |
| Shading | Unified flat-cel painterly storybook lighting (no plastic/3D gloss) | Flat cel-shaded, zero 3D/glossy plastic look | Keep `"no 3D render, no glossy plastic shading"` |
| Character Framing | Natural progression: wide sunrise village -> walking on bund -> bending -> close-up cupping soil & sprout | Full-body centered on muddy bund cupping soil & sprout | Use 2-beat shot list: wide establishing beat + medium/close-up hand-cupping beat |

## 2. Ready-to-Use Keyframe Config (`POST /api/studio/images/generate`)
```json
{
  "model_choice": "flux2",
  "aspect_ratio": "9:16",
  "style_preset": "flat_2d_storybook",
  "prompt": "Warm flat 2D Indian storybook hand-drawn cel illustration, vertical 9:16 sunrise rural paddy field. Golden amber rising sun over hazy rolling green hills, thatched mud huts with curling white smoke, birds in peach-amber sky, wet muddy bund dividing muted sage-olive rice fields with morning dewdrops on foreground grass. Gentle Indian farmer with tan pagri turban, vertical red-orange tilak, neat dark beard and curved mustache, off-white cotton kurta with rolled sleeves and white dhoti, red-and-white checkered gamchha over left shoulder, smiling warmly while cupping dark soil with one small green sprout in both five-fingered hands. Soft thin warm-brown ink linework, warm matte flat cel shading, unified sunrise atmospheric haze, zero 3D plastic or glossy shading.",
  "negative_prompt": "3D render, CGI, plastic skin, glossy shading, photorealistic, live-action photo, heavy black sticker outline, neon green, extra fingers, deformed hands, cropped head, watermark, text"
}
```

## 3. Ready-to-Use Motion Config (`POST /api/studio/videos/animate`)
```json
{
  "aspect_ratio": "9:16",
  "video_engine": "auto_cinematic",
  "camera_motion": "dolly_push_in",
  "duration_seconds": 5.0,
  "fps": 16,
  "motion_strength": 0.55,
  "subject_count": 1,
  "motion_prompt": "Warm flat 2D Indian storybook hand-drawn cel animation. Gentle slow dolly push-in along the wet muddy bund toward the smiling farmer in tan pagri, white kurta-dhoti, and red-checkered gamchha as he walks slowly and gently raises cupped hands holding dark soil with a tiny green sprout. Softly swaying rice grass blades, curling chimney smoke, drifting distant birds, light breeze fluttering the gamchha. Keep soft warm-brown ink outlines and matte amber-green cel colors with zero 3D morphing or glossy sheen.",
  "negative_prompt": "3D render, CGI, plastic skin, glossy shading, photorealistic, live-action morphing, extra hands, extra fingers, duplicate characters, split screen, collage, watermark, text overlay, cropped head, flickering outlines"
}
```

## 4. Recommended Future Shot Cadence (Matching `1000023592.mp4`)
- **0–2s**: Wide establishing sunrise village + huts + muddy bund path (ambient smoke, birds, swaying grass).
- **2–5s**: Medium-full tracking shot — farmer walking forward along bund.
- **5–10s**: Close-up beat — farmer gently cupping dark soil with tender green sprout in warm amber backlight.

## 5. Live Test Notes (Dec 27, 2026)
- **Keyframe (`@cf/black-forest-labs/flux-2-dev`)**: HTTP `200`, `720x1280` JPEG, `16.11s`, no fallback.
- **Video (`POST /api/studio/videos/animate`)**: Worker returned HTTP `202` with `status: "failed"` because all `10/10` HF ZeroGPU tokens are in 24h KV resting cooldown (`2.3–3.2h` remaining; `hfPool.ts` left untouched).
- **Anonymous fallback probe (`Lightricks/ltx-video-distilled`, `480x832`, 5s)**: HTTP `200` submit/SSE connect, then `event: error` (`data: null`) at `64.3s`.
- **Next step to produce MP4**: Re-run the exact payload in Section 3 once HF token `slot#9` exits cooldown (~`2.3h`), or run on a local/cloud `ffmpeg` Ken Burns fallback if approved.
