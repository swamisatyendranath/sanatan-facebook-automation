---
title: Sanatan Voice Clone
emoji: 🎙️
colorFrom: purple
colorTo: indigo
sdk: gradio
app_file: app.py
pinned: false
---

# Sanatan Voice Clone

A Hindi zero-shot voice-cloning Space using [AI4Bharat IndicF5](https://huggingface.co/ai4bharat/IndicF5).

## Setup

1. Sign in to Hugging Face and accept the access conditions on the IndicF5 model page.
2. Create a Gradio Space and select **ZeroGPU** hardware in Space Settings (if your account is eligible).
3. Create a Hugging Face **read** access token after accepting the model conditions. In Space **Settings → Variables and secrets**, add it as secret `HF_TOKEN`.
4. Upload `app.py` and `requirements.txt` from this folder.
5. Wait for the Space to build, then copy its Space ID (for example, `username/space-name`) into the Sanatan Studio backend secret `VOICE_CLONE_SPACE_ID`.
6. If the Space is private, also add `HF_TOKEN` to the Sanatan Studio backend environment; for a public Space this is usually not needed.

Free ZeroGPU has a limited daily quota and may queue requests. Free hosting eligibility and quota are controlled by Hugging Face and can change. Do not enable paid hardware or billing unless explicitly approved.

Only clone your own voice or a voice with explicit permission. The reference audio is handled temporarily for inference and is not written to a persistent voice database by this app.

## Model

AI4Bharat IndicF5 is licensed under MIT and supports Hindi and ten other Indian languages. It requires a reference recording and its exact transcript. English cloning is not included in this first Hindi release.
