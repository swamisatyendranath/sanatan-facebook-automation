# Build plan

## Milestone 1 — App foundation (committed)
- Responsive dark-and-gold React workspace
- PWA manifest and offline shell
- FastAPI backend and SQLite project records
- Reels and YouTube format presets
- GitHub Actions build-check workflow
- No generation API calls and no publishing actions

## Milestone 2 — Script and storyboard
- Gemini provider adapter on the backend only
- Hindi/English script generation
- Scene count and duration planner
- Editable scene list and prompt editor
- Save generated plan to the database
- Add explicit usage limits and a paid-provider kill switch

## Milestone 3 — Images and voice
- Provider interface for image generation
- Provider interface for TTS
- Scene-by-scene preview and regeneration
- Character/style reference handling
- Keep user's personal portrait out of deity artwork unless a project explicitly requests it

## Milestone 4 — Animation and editing
- Manual Google Flow handoff initially
- Optional official video API adapter only after pricing and access are verified
- FFmpeg worker for transitions, narration, subtitles, music and aspect-ratio exports
- Render progress, retries and error logs

## Milestone 5 — Hosting and Android install
- Deploy frontend and backend separately
- Configure HTTPS, CORS, persistent project storage and backend secrets
- Install the PWA from Chrome on Android
- Test on phone, tablet and desktop

## Release safeguards
- No automatic Facebook or YouTube publishing in the first release
- No paid API calls unless the user explicitly enables the provider
- Never store API keys in frontend code or public repository files
- Keep all work on premium-upgrade; do not modify main
