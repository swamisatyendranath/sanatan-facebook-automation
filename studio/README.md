# Sanatan AI Video Studio

A free-first, installable web app for planning devotional videos and managing production projects.

## Current stage
This first scaffold provides:
- Responsive React + Vite PWA frontend
- Android-installable web app manifest
- FastAPI backend with SQLite project storage
- Reels (9:16) and YouTube (16:9) project presets
- No paid API calls, no publishing, and no changes to the existing automation pipeline

AI generation providers and the FFmpeg worker are deliberately separate next steps. The app does not pretend to generate videos until those providers are configured.

## Run locally

### Backend
```bash
cd studio/backend
python -m venv .venv
# Activate the environment, then:
pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### Frontend
In another terminal:
```bash
cd studio/frontend
npm install
npm run dev
```

Open the Vite URL shown in the terminal. The frontend expects the API at `http://localhost:8000` by default. Set `VITE_API_BASE_URL` to override it.

## Safety and cost controls
- Never put API keys in frontend code.
- Add provider keys only as backend environment secrets.
- Paid generation providers must remain disabled until explicitly enabled.
- The first milestone creates and saves project briefs only.
- Do not connect Facebook publishing or scheduled publishing in this studio MVP.
