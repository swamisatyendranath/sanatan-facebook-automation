# Google Flow local runner setup (staging)

This is an **unofficial** integration using `@swissmarley/gflow-cli` to operate the user's own logged-in Chrome session through the normal Google Flow interface. It is not made by Google. Google may change Flow's UI or apply account limits, so generation is not guaranteed.

## Why a local runner is required

GitHub-hosted runners do not contain your logged-in Google Chrome profile. The workflow therefore targets a self-hosted runner on your own computer, where Chrome and the Flow profile live. Keep the computer powered on, connected to the internet, and keep the runner process running for a workflow to start.

## One-time setup on your computer

1. On GitHub, open **Settings → Actions → Runners → New self-hosted runner** for this repository.
2. Select your computer's operating system and follow GitHub's displayed download/configuration commands. Do not paste the registration token into chat or commit it to the repository.
3. During runner configuration, add the extra label: `flow-runner`.
4. Run the runner interactively in the same desktop user account that will own Chrome. Do not install it as a background service for this first test; the browser needs a usable desktop session.
5. Install Node.js 20 or newer and Google Chrome on that computer.
6. In a normal Chrome window, run `npm install --global @swissmarley/gflow-cli`, then `gflow auth login` and finish Google sign-in yourself, including any 2-step verification. Then run `gflow doctor` to verify the session.
7. Keep the same computer account and its local gflow profile. Never upload the Chrome profile, cookies, or session files to GitHub or share them with anyone.

## Run a controlled test

Open **Actions → Google Flow Credit Test → Run workflow** on `premium-upgrade`.

- Choose `image` first. It requests exactly one vertical image.
- Only after reviewing that output, choose `video` to request one 8-second vertical clip.
- The output is uploaded as a GitHub Actions artifact; it is not posted to Facebook.

The test is manual-dispatch only. It does not add a daily schedule, change the existing publisher, publish to Facebook, or merge anything into `main`.

## Security and cost

- The CLI is third-party and unofficial. Review its source and license before installing.
- It drives the normal Flow UI; it does not provide an official Google API or a guarantee of uninterrupted operation.
- Each successful Flow generation can consume credits according to the model and current Flow pricing. Check the selected model and displayed credit cost in Flow before the first generation. This test caps each run at one output.
- Do not store Google passwords, cookies, browser profiles, or session tokens in GitHub Secrets or repository files.
- If Google asks for a login, CAPTCHA, security check, or unusual-activity verification, stop and complete the check manually in Chrome. Do not bypass it.
- Do not enable automatic daily generation or Facebook publishing until the test artifact has been inspected and approved.

## Troubleshooting

- If the workflow remains queued, the local runner is offline or does not have the `flow-runner` label.
- If `gflow doctor` says login is required, sign in again using `gflow auth login` in a normal Chrome window.
- If Flow's interface changes, the unofficial CLI may need an update; inspect its upstream release notes before retrying.
