# Sanatan Video Studio — Production Architecture

## Product decisions

- Character source: AI-generated deity characters.
- Voice modes: user-owned voice (only with explicit consent) and licensed/available AI voices.
- Film direction: research-led documentary with cinematic mythological recreations.
- Target duration: up to five minutes for the first complete-film workflow.
- Aspect ratios: 9:16 and 16:9.
- Export targets: 1080p master, optional 1440p and 2160p (4K) enhancement/export.
- Cost policy: free-first; no paid provider, paid API, or Google Flow credit may be invoked without explicit user approval.

## System topology

The Android/tablet browser is a control surface, not a render machine.

1. React/Vite frontend: project brief, director plan, character bible, scene review, voice controls, job progress, export settings.
2. FastAPI orchestration API: validates requests, stores project/job state, dispatches provider adapters, records checkpoints and errors.
3. Existing SQL database: project metadata, production profile, scene manifests, job status and provider metadata. Do not store large video binaries in SQL.
4. Media storage adapter: browser IndexedDB for current prototype; later use a user-approved object-storage provider. Store durable asset references and checksums in SQL.
5. Provider adapters: Gemini (existing script/TTS access), Cloudflare Workers AI (existing still-image access), optional public Gradio/Hugging Face inference for Wan video and speech/lip-sync models.
6. Render worker: FFmpeg for assembly, audio mixing, subtitles, scaling and encoding. GPU-dependent enhancement must run remotely, never on the user's tablet.

## Production state machine

`brief_saved -> researching -> script_ready -> character_bible_ready -> storyboard_ready -> assets_generating -> voice_ready -> assembly_ready -> quality_check -> export_ready`

Each scene is an independently retryable job. Jobs must be idempotent where possible and persist progress after each stage. A failed provider must not silently switch to a paid provider. Provider unavailability should pause the job or use an explicitly labelled fallback.

## Documentary director output contract

The director should produce structured JSON containing:
- documentary thesis, hook, chapter outline and full narration;
- claim ledger with source/reference, confidence and classification (scriptural text, traditional belief, historical claim, modern interpretation);
- character bible IDs and reference-image requirements;
- scene list with duration, narration/dialogue, visual prompt, motion prompt, camera plan, lighting, sound design and continuity notes;
- voice assignment per narration/dialogue segment;
- required lip-sync flag per scene;
- thumbnail and metadata.

Do not present a traditional belief as a verified scientific or historical fact. Keep citations/source notes attached to factual claims.

## Character consistency

Each deity character receives a stable character ID and a versioned bible:
- approved master image and derived front/side/full-body references;
- face, hair, skin/fur, body proportions, costume, crown, jewellery, ornaments, attributes and colour palette;
- negative constraints against identity drift and unwanted redesign;
- reference image attached to every scene generation request where supported.

A prompt-only identity lock is insufficient. Use image/reference conditioning when the provider supports it. Record provider/model/seed/reference IDs for reproducibility. Character matching remains a quality-control target, not an absolute guarantee.

## Video generation adapter

Define a provider-neutral adapter contract:
- capability discovery (text-to-video, image-to-video, max duration, supported aspect ratios, resolution);
- submit job, poll job, retrieve output, cancel if supported;
- quota/queue status, retry-after, timeout and provider error;
- output URL/asset metadata and checksum.

Wan 2.2 public Gradio Spaces may be tested as an optional free queue. They are community-hosted, can disappear, change API shape, impose queues or quotas, and are not a guaranteed production dependency. Do not hardcode a single public Space as guaranteed infrastructure. No unofficial Google Flow automation is part of the default pipeline.

## Voice and dialogue

Voice configuration is per segment, not only per project:
- source: AI voice or user-owned voice sample;
- language, voice ID, emotion, pace, pitch/style instructions;
- consent and license metadata for any cloned or third-party voice.

Narration is normally voice-over. Run lip-sync only for explicit on-screen dialogue shots. Do not animate deity mouths for off-screen narration. Lip-sync models require remote GPU; gracefully mark unavailable when no free GPU is available.

## Rendering and 4K enhancement

Keep a high-quality intermediate master and never overwrite it with an upscaled copy.

- 1080p export: 1920x1080 landscape or 1080x1920 portrait.
- 1440p export: 2560x1440 landscape or 1440x2560 portrait.
- 4K export: 3840x2160 landscape or 2160x3840 portrait.
- Preserve source frame rate by default (normally 24 fps for documentary); frame interpolation is an optional separate operation.
- Upscaling is not native 4K generation and cannot guarantee recovery of missing detail.
- Standard resize: FFmpeg scaling with a high-quality filter.
- AI enhancement: optional Real-ESRGAN/video upscaler on remote GPU, if a genuinely free endpoint is available.
- Audio must be copied/re-encoded without drift; verify duration, frame size, frame rate, audio stream and output readability after export.
- 4K processing must not run in the Android browser. If no free remote worker is available, offer 1080p/2K export or queue the 4K job; never trigger paid compute automatically.

## Free-first safeguards

- Every provider has an explicit enabled/configured state and a quota/availability response.
- No paid provider fallback.
- No Flow credit use without explicit approval.
- Bounded retries and exponential backoff; do not burn quota in infinite loops.
- Persist scene checkpoints so completed scenes are not regenerated.
- Show whether a scene is true generated video, still-image motion, or a fallback.
- Never claim a finished AI film when only still-image pan/zoom was rendered.

## Delivery phases

### Phase 1 — Production data model and director contract
Character bible, claim ledger, scene manifest, job states and capability reporting. No video credits used.

### Phase 2 — Remote video proof of concept
One approved deity reference image -> one 4–8 second image-to-video clip through a public free inference queue. Measure queue time, output quality and consistency.

### Phase 3 — Voice Studio
AI voice selection and user-owned voice sample workflow with consent, plus per-segment voice settings.

### Phase 4 — Dialogue lip-sync proof
One short dialogue shot on a free remote GPU endpoint. Integrate only after successful repeatable test.

### Phase 5 — Cloud assembly and export
FFmpeg-based 1080p master, audio/subtitle mixing, scene continuity checks and downloadable result.

### Phase 6 — Optional 2K/4K enhancement
Separate export job using standard scaling first and optional AI enhancement when a free remote worker is available.

## Current implementation truth

The current Studio already has project creation, Gemini plan generation, Cloudflare still-image generation, Gemini TTS and browser-side pan/zoom WebM assembly with optional browser FFmpeg MP4 conversion. It does not yet have a true AI image-to-video provider, persistent cloud media storage, a remote render worker, multi-voice/voice-cloning controls, dialogue lip-sync, or 2K/4K export. These capabilities must be added and tested in phases; the current still-image renderer must remain clearly labelled as a draft.
