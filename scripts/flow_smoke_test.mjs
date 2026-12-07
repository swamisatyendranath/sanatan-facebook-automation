import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const mode = process.env.FLOW_MEDIA || "image";
if (!["image", "video"].includes(mode)) {
  throw new Error("FLOW_MEDIA must be image or video");
}

const out = path.resolve("generated", "flow-test");
fs.mkdirSync(out, { recursive: true });

const imagePrompt = [
  "Create a premium cinematic devotional still for a Hindi Sanatan documentary.",
  "Lord Shiva in a serene meditative form above the snow-covered Himalayas,",
  "Kedarnath temple glowing with warm golden lamps in the foreground,",
  "deep midnight blue sky, subtle stars, realistic Himalayan atmosphere,",
  "rich natural details, sacred and dignified mood, cinematic lighting,",
  "photorealistic high-end film still, vertical 9:16 composition.",
  "No text, no letters, no watermark, no modern buildings."
].join(" ");

const videoPrompt = [
  "Cinematic devotional shot of the Kedarnath temple beneath the majestic",
  "Himalayas at blue hour, warm temple lamps flicker gently, thin clouds",
  "drift slowly across the mountain peaks, subtle snow particles in the air,",
  "slow smooth camera push-in, realistic atmospheric depth, reverent mood,",
  "premium documentary cinematography, natural motion, no text, no watermark."
].join(" ");

function run(args) {
  console.log("Running: gflow " + args.map(x => JSON.stringify(x)).join(" "));
  const result = spawnSync("gflow", args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: process.env
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("gflow exited with code " + result.status);
}

if (mode === "image") {
  run(["image", "--id", "sanatan-flow-smoke-image", "--prompt", imagePrompt,
       "--ratio", "9:16", "--outputs", "1", "--out", out]);
} else {
  run(["video", "--id", "sanatan-flow-smoke-video", "--prompt", videoPrompt,
       "--duration", "8", "--ratio", "9:16", "--out", out]);
}

const files = fs.readdirSync(out).filter(n => /\.(png|jpe?g|webp|mp4)$/i.test(n));
if (files.length === 0) throw new Error("Flow CLI completed but no image/video was found in " + out);
console.log("FLOW TEST OUTPUTS:", files.join(", "));
