# ACE-Step 1.5 on Kaggle — first smoke test

This is a manual proof-of-concept notebook for the Sanatan Songs Studio project.

## Why this is not connected to Render yet

Kaggle Kernels are batch notebook runs, not an always-on web server. The official Kaggle CLI supports pushing/running kernels and downloading their output, but that does not itself provide a persistent public inference endpoint. We must first prove the model runs and then separately validate whether automated job submission from the Render backend is permitted under Kaggle's current terms.

## Before running

1. Open the notebook in Kaggle by uploading/importing `ACE_Step_15_Kaggle_Test.ipynb`.
2. Keep the Kaggle notebook private.
3. In notebook Settings, choose a free GPU accelerator (T4 or P100 if offered) and enable Internet.
4. Run all cells from top to bottom.
5. The first run downloads dependencies and model weights; allow time and disk space for this.
6. The default test generates only one 60-second Hindi devotional sample. This conserves free GPU quota.
7. Listen to the result and record generation time, GPU model, peak VRAM, Hindi pronunciation and vocal quality.
8. Only after the 60-second sample succeeds, optionally edit the last test cell for 180 or 300 seconds and run it.

## Technical choices

- Official ACE-Step 1.5 Python inference API.
- `acestep-v15-turbo` (2B DiT), not XL.
- `thinking=False` and no initialized 5Hz LM for the first low-memory test.
- `vocal_language='hi'`; Hindi quality still needs an actual listening test.
- Male/female voice is only requested through the caption in this first test; do not assume a guaranteed voice selector.

## Important limits

- No paid GPU, paid API, tunnel, or persistent server is used.
- The notebook does not call Render, GitHub secrets, or any external callback.
- This is not a 24/7 service. Kaggle availability, quota, session duration and accelerator allocation are controlled by Kaggle and may change.
- Do not put Kaggle API tokens in this repository or notebook.
- Do not integrate automatic Render-to-Kaggle job submission until Kaggle's current Terms and usage rules have been checked.

## Official references

- ACE-Step repository: https://github.com/ACE-Music/ACE-Step-1.5
- ACE-Step installation guide: https://github.com/ACE-Music/ACE-Step-1.5/blob/main/docs/en/INSTALL.md
- ACE-Step inference guide: https://github.com/ACE-Music/ACE-Step-1.5/blob/main/docs/en/INFERENCE.md
- Kaggle Kernels CLI: https://github.com/Kaggle/kaggle-cli/blob/main/docs/kernels.md
