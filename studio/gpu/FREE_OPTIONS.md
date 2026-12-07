# Free-first ACE-Step workflow for Songs Studio

## Finding

There are two credible free ways to audition ACE-Step 1.5 without keeping a Colab runtime open:

1. **ACE Music hosted ACE-Step v1.5 XL** — easiest for the owner to use from an Android tablet. It runs in the browser; no local GPU, Colab, or Render tunnel is needed. The provider currently documents free ACE-Step v1.5 generation, supported MP3 downloads, and commercial-use permission for this model, subject to its Terms and rights in user-supplied material.
2. **Official Hugging Face ACE-Step ZeroGPU Space** — a public shared demo that allocates GPU on demand. Free accounts currently receive 5 minutes of ZeroGPU GPU time per 24 hours, and requests may queue. This is a demo/limited audition route, not a guaranteed always-on API for a production backend.

## Recommended immediate workflow

Use ACE Music first to test Hindi/Sanskrit lyrics and style prompts:
- Open https://acemusic.ai/ace-step/
- Sign in and complete the welcome flow.
- In Create, choose **ACE-Step v1.5 XL** explicitly.
- Choose Custom and enter the user's own lyrics and music direction.
- Check the model and any displayed terms before generating.
- Download the MP3 and save it to the tablet.

Important: other ACE Music models/features can have different credits, download restrictions, and commercial-use conditions. Verify the model picker says ACE-Step v1.5 XL before each generation. Do not use other models assuming they share the same free terms.

## Hugging Face ZeroGPU audition

- Open https://huggingface.co/spaces/ACE-Music/Ace-Step-v1.5
- Sign in to Hugging Face if prompted.
- Use the public demo and test a short song first.
- Free-account ZeroGPU quota is currently documented as 5 minutes per 24 hours; unauthenticated quota is 2 minutes. Shared queue/availability can vary.
- The public Space is not a promise of an always-on private API, and its Gradio API interface can change. Do not wire an undocumented/private endpoint into production.

## Integration decision for this repository

Do not point Render at the ACE Music website or the public Space as if either were an official stable REST API. The official ACE-Step REST API adapter in this repository expects a native authenticated API with `/health`, `/v1/models`, `/release_task`, `/query_result`, and `/v1/audio`. The hosted website and public Gradio demo are user-facing services; no stable public native ACE-Step REST endpoint is documented for third-party use.

Therefore, keep the current ACE-Step native adapter intact. Use the free hosted workflow for immediate manual generation and quality testing. For direct in-app automated generation, a self-hosted GPU service or an explicitly documented API provider is required. Do not scrape browser requests, bypass queues, or use undocumented endpoints.

## Privacy and content rights

Only submit lyrics, recordings, and references the user owns or has permission to use. Review the provider's current privacy policy and terms before uploading unpublished or sensitive material. Keep all API tokens private.
