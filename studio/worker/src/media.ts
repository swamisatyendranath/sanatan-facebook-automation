import {
  Env,
  HttpError,
  ProjectRecord,
  arrayBufferToBase64,
  base64ToUint8Array,
  contentDispositionHeader,
  corsHeaders,
  decodeBase64ImageDataUrl,
  detectImageMime,
  jsonResponse,
  kvGetJson,
  kvPutJson,
  splitKeyList,
  timestampedMediaFilename,
} from "./types.js";
import { isDriveConnected, scheduleDriveBase64Upload, uploadBytesToDrive } from "./drive.js";

export const ASPECT_RATIO_DIMENSIONS: Record<string, [number, number]> = {
  "9:16": [768, 1365],
  "16:9": [1365, 768],
  "1:1": [1024, 1024],
  "4:5": [896, 1120],
};

export const IMAGE_STYLE_PRESETS: Record<string, { label: string; suffix: string; negative: string }> = {
  photorealistic_mythology: {
    label: "Photorealistic Mythology",
    suffix:
      "photorealistic live-action Indian mythological feature-film still, real human performer, lifelike skin texture, natural eyes and hands, handcrafted textiles and antique aged metal ornaments, anamorphic cinema lens depth, dramatic motivated lighting, subtle film grain, restrained cinematic grade",
    negative:
      "cartoon, anime, illustration, painting, plastic skin, CGI, collage, split panel, text, watermark, logo, extra limbs, deformed hands",
  },
  devotional_oil_painting: {
    label: "Devotional Oil Painting",
    suffix:
      "classical Indian devotional oil painting inspired by Raja Ravi Varma, rich luminous impasto brushwork, warm golden diya chiaroscuro, royal temple silk drapery, expressive serene eyes, museum canvas texture",
    negative:
      "3D render, CGI, digital vector flat art, neon cyber aesthetic, blurry, collage, text, watermark, extra fingers",
  },
  traditional_indian_miniature: {
    label: "Traditional Indian Miniature",
    suffix:
      "authentic traditional Pahari, Kangra, and Rajasthani Indian miniature painting, delicate fine brush linework, natural mineral pigments, ornate gold-leaf border accents, classical sacred courtyard composition",
    negative:
      "3D CGI, modern photography, bokeh blur, western comic style, neon, text, watermark, deformed anatomy",
  },
  cinematic_documentary: {
    label: "Cinematic Documentary",
    suffix:
      "high-end Indian spiritual documentary photograph, natural golden-hour temple courtyard daylight, authentic weathered stone and brass bell textures, candid reverent atmosphere, 35mm cinema optics",
    negative:
      "cartoon, anime, heavy CGI gloss, plastic skin, neon fantasy armor, text, watermark, collage",
  },
  spiritual_3d_unreal: {
    label: "Spiritual 3D Unreal",
    suffix:
      "epic Unreal Engine 5 devotional cinema still, volumetric golden divine light shafts, intricate carved golden temple architecture, detailed fabric simulation, 8K octanerender clarity",
    negative:
      "low-poly, flat 2D sketch, muddy textures, pixelated, text, watermark, collage, deformed face",
  },
  divine_watercolor: {
    label: "Divine Watercolor",
    suffix:
      "ethereal luminous Indian devotional watercolor and ink wash artwork, soft saffron and indigo pigment blooms, delicate expressive ink contours, textured handmade paper grain, tranquil sacred glow",
    negative:
      "harsh photorealistic flash, 3D plastic CGI, heavy dark mud, text, watermark, collage, extra limbs",
  },
};

export const IMAGE_MODEL_CHOICES: Record<string, string> = {
  auto: "Auto Best (NVIDIA FLUX.1-dev -> Google Imagen 3 / Gemini Image -> Cloudflare -> Pollinations)",
  gemini_imagen: "Google Imagen 3 / Gemini Image",
  nvidia: "NVIDIA NIM • FLUX.1-dev -> FLUX.1-schnell",
  cloudflare: "Cloudflare • FLUX.2-dev",
  pollinations: "Pollinations AI • FLUX / GPTImage",
};

export const VIDEO_ENGINE_CHOICES: Record<string, string> = {
  auto_cinematic: "Auto Cinematic (LTX-2.5 -> Wan 2.2)",
  ltx_2_5_motion: "LTX-2.5 / LTX-2 Motion",
  wan_2_2_realism: "Wan 2.2 I2V 14B Realism",
};

export const CAMERA_MOTION_PROMPTS: Record<string, string> = {
  dolly_push_in: "smooth controlled cinematic dolly push-in towards the subject, rich foreground-to-background parallax",
  pan_left_to_right: "steady graceful horizontal camera pan from left to right across the sacred scene",
  orbit_around_deity: "slow reverent semicircular camera orbit around the central deity or character",
  crane_tilt_up: "smooth uplifting crane tilt upward from sacred feet or altar towards radiant face and sky",
  gentle_breathing_ambient:
    "steady locked camera, gentle natural breathing motion, flowing cloth, softly flickering diyas and rising incense",
};

const DEFAULT_NVIDIA_IMAGE_MODELS = ["black-forest-labs/flux.1-dev", "black-forest-labs/flux.1-schnell"];
const DEFAULT_GEMINI_IMAGE_MODELS = [
  "gemini-2.5-flash-image",
  "imagen-3.0-generate-002",
  "imagen-4.0-generate-001",
  "imagen-4.0-fast-generate-001",
  "gemini-2.0-flash-exp-image-generation",
];
const DEFAULT_GEMINI_ENHANCE_MODELS = ["gemini-3.5-flash", "gemini-2.5-flash"];
const DEFAULT_CLOUDFLARE_IMAGE_MODELS = [
  "@cf/black-forest-labs/flux-1-schnell",
  "@cf/leonardo/lucid-origin",
  "@cf/stabilityai/stable-diffusion-xl-base-1.0",
];
const DEFAULT_HF_VIDEO_SPACES = [
  "Lightricks/LTX-2",
  "Lightricks/ltx-video-distilled",
  "zerogpu-aoti/wan2-2-fp8da-aoti-faster",
  "Wan-AI/Wan2.2-I2V-A14B",
];

function spaceUrl(spaceId: string): string {
  const [owner, name] = spaceId.split("/", 2);
  const host = `${owner}-${name}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `https://${host}.hf.space`;
}

function maskToken(token: string): string {
  if (token.length <= 10) return "***";
  return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

export function getHfTokensStatus(env: Env): Record<string, unknown> {
  const tokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
  return {
    configured: tokens.length > 0,
    token_count: tokens.length,
    tokens: tokens.map((tok, i) => ({
      slot: i + 1,
      masked: maskToken(tok),
      cooling_down: false,
      status: "ready",
    })),
  };
}

export function getStudioMediaStatus(env: Env): Record<string, unknown> {
  const cfAiReady = Boolean(env.AI || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN));
  const nvidiaKeys = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY);
  const geminiKeys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
  const hfTokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
  const nvidiaReady = nvidiaKeys.length > 0;
  const geminiReady = geminiKeys.length > 0;

  const primaryProvider = nvidiaReady
    ? "NVIDIA NIM"
    : geminiReady
      ? "Google Gemini / Imagen"
      : cfAiReady
        ? "Cloudflare Workers AI"
        : "Pollinations AI";

  const primaryModel = nvidiaReady
    ? DEFAULT_NVIDIA_IMAGE_MODELS[0]
    : geminiReady
      ? DEFAULT_GEMINI_IMAGE_MODELS[0]
      : cfAiReady
        ? DEFAULT_CLOUDFLARE_IMAGE_MODELS[0]
        : "pollinations/gptimage";

  return {
    image_generation_configured: true,
    nvidia_configured: nvidiaReady,
    nvidia_keys_count: nvidiaKeys.length,
    nvidia_image_models: DEFAULT_NVIDIA_IMAGE_MODELS,
    gemini_image_configured: geminiReady,
    gemini_keys_count: geminiKeys.length,
    gemini_image_models: DEFAULT_GEMINI_IMAGE_MODELS,
    gemini_enhance_models: DEFAULT_GEMINI_ENHANCE_MODELS,
    pollinations_configured: true,
    pollinations_api_key_configured: Boolean((env.POLLINATIONS_API_KEY || "").trim()),
    pollinations_models: ["gptimage", "flux"],
    cloudflare_configured: cfAiReady,
    cloudflare_models: DEFAULT_CLOUDFLARE_IMAGE_MODELS,
    hf_tokens_configured: hfTokens.length > 0,
    hf_fallback_configured: hfTokens.length > 0,
    hf_tokens_count: hfTokens.length,
    hf_image_models: ["black-forest-labs/FLUX.1-dev", "Qwen/Qwen-Image", "stabilityai/stable-diffusion-3.5-large"],
    hf_image_spaces: ["Qwen/Qwen-Image-2512", "Qwen/Qwen-Image", "black-forest-labs/FLUX.1-dev"],
    image_model_choices: Object.entries(IMAGE_MODEL_CHOICES).map(([id, label]) => ({ id, label })),
    reference_image_generation_configured: Boolean(cfAiReady || geminiReady),
    reference_image_model: geminiReady ? "gemini-2.5-flash-image" : DEFAULT_CLOUDFLARE_IMAGE_MODELS[0],
    provider: primaryProvider,
    model: primaryModel,
    image_model_quality: "NVIDIA FLUX.1-dev -> Google Imagen 3 / Gemini Image -> Cloudflare Workers AI -> Pollinations",
    style_presets: Object.entries(IMAGE_STYLE_PRESETS).map(([id, cfg]) => ({ id, label: cfg.label })),
    aspect_ratios: Object.keys(ASPECT_RATIO_DIMENSIONS),
    upscale_scales: [2, 4],
    camera_motions: Object.keys(CAMERA_MOTION_PROMPTS),
    video_engine_choices: Object.entries(VIDEO_ENGINE_CHOICES).map(([id, label]) => ({ id, label })),
    ai_video_provider_integrated: true,
    ai_video_async_jobs: true,
    ai_video_provider: "Hugging Face ZeroGPU",
    ai_video_model: DEFAULT_HF_VIDEO_SPACES[0],
    ai_video_spaces: DEFAULT_HF_VIDEO_SPACES,
    voiceover_generation_configured: geminiReady,
    prompt_enhancer_configured: true,
    voiceover_provider: "Gemini TTS",
  };
}

function composeStyledPrompt(opts: {
  prompt: string;
  stylePreset: string;
  aspectRatio: string;
  negativePrompt?: string;
  referenceLabels?: string[];
  referenceWeight?: number;
}): { fullPrompt: string; mergedNegative: string } {
  const preset = IMAGE_STYLE_PRESETS[opts.stylePreset] || IMAGE_STYLE_PRESETS.photorealistic_mythology;
  const framing =
    opts.aspectRatio === "9:16"
      ? "vertical 9:16 portrait composition"
      : opts.aspectRatio === "16:9"
        ? "wide 16:9 cinematic composition"
        : opts.aspectRatio === "4:5"
          ? "4:5 portrait composition"
          : "1:1 balanced square composition";
  const refPrefix =
    opts.referenceLabels && opts.referenceLabels.length > 0
      ? `Maintain exact character/subject likeness from reference (${opts.referenceLabels.join(", ")}, weight ${(opts.referenceWeight ?? 0.75).toFixed(2)}). `
      : "";
  const fullPrompt = `${refPrefix}${opts.prompt.trim()}, ${framing}, ${preset.suffix}`;
  const mergedNegative = [preset.negative, (opts.negativePrompt || "").trim()].filter(Boolean).join(", ");
  return { fullPrompt, mergedNegative };
}

async function tryNvidiaImage(
  env: Env,
  opts: { fullPrompt: string; mergedNegative: string; aspectRatio: string; seed?: number | null; fallbackUsed: boolean },
) {
  const keys = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY);
  if (!keys.length) throw new Error("NVIDIA_API_KEY not configured.");
  const dims: Record<string, [number, number]> = {
    "1:1": [1024, 1024],
    "9:16": [832, 1216],
    "4:5": [832, 1216],
    "16:9": [1216, 832],
  };
  const [w, h] = dims[opts.aspectRatio] || [832, 1216];
  const models = splitKeyList(env.NVIDIA_IMAGE_MODELS).length
    ? splitKeyList(env.NVIDIA_IMAGE_MODELS)
    : DEFAULT_NVIDIA_IMAGE_MODELS;
  const errors: string[] = [];

  for (const model of models) {
    const isSchnell = model.toLowerCase().includes("schnell");
    const payload = isSchnell
      ? { prompt: opts.fullPrompt, cfg_scale: 0, width: w, height: h, steps: 4 }
      : { prompt: opts.fullPrompt, mode: "base", cfg_scale: 3.5, width: w, height: h, steps: 28 };
    for (const key of keys) {
      try {
        const resp = await fetch(`https://ai.api.nvidia.com/v1/genai/${model}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) {
          errors.push(`${model} HTTP ${resp.status}`);
          continue;
        }
        const data = (await resp.json()) as {
          artifacts?: Array<{ base64?: string }>;
          image?: string;
          data?: Array<{ b64_json?: string }>;
        };
        const b64 = data.artifacts?.[0]?.base64 || data.image || data.data?.[0]?.b64_json;
        if (b64) {
          const bytes = base64ToUint8Array(b64);
          return {
            mime_type: detectImageMime(bytes, "image/png"),
            image_data: b64,
            provider: "NVIDIA NIM",
            model,
            fallback_used: opts.fallbackUsed,
            reference_images_used: false,
            image_size: `${w}x${h}`,
          };
        }
      } catch (err) {
        errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  throw new Error(errors.join("; ") || "NVIDIA NIM image generation failed.");
}

async function tryGeminiImage(
  env: Env,
  opts: {
    fullPrompt: string;
    mergedNegative: string;
    width: number;
    height: number;
    aspectRatio: string;
    referenceImages: string[];
    fallbackUsed: boolean;
  },
) {
  const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
  if (!keys.length) throw new Error("GEMINI_API_KEY not configured.");
  const imagenRatio = ({ "9:16": "9:16", "16:9": "16:9", "1:1": "1:1", "4:5": "3:4" } as Record<string, string>)[opts.aspectRatio] || "9:16";
  const promptWithNeg = opts.mergedNegative ? `${opts.fullPrompt}\nAvoid: ${opts.mergedNegative}.` : opts.fullPrompt;
  const refParts = opts.referenceImages.slice(0, 4).map((ref) => {
    const parsed = decodeBase64ImageDataUrl(ref);
    return { inlineData: { mimeType: parsed.mimeType, data: parsed.b64 } };
  });
  const models = splitKeyList(env.GEMINI_IMAGE_MODELS).length
    ? splitKeyList(env.GEMINI_IMAGE_MODELS)
    : DEFAULT_GEMINI_IMAGE_MODELS;
  const errors: string[] = [];

  for (const model of models) {
    const isImagen = model.startsWith("imagen");
    if (isImagen && refParts.length > 0) continue;
    for (const apiKey of keys) {
      try {
        const endpoint = isImagen ? `${model}:predict` : `${model}:generateContent`;
        const body = isImagen
          ? {
              instances: [{ prompt: opts.fullPrompt }],
              parameters: { sampleCount: 1, aspectRatio: imagenRatio },
            }
          : {
              contents: [{ role: "user", parts: [...refParts, { text: promptWithNeg }] }],
              generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
            };
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${endpoint}?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        if (!resp.ok) {
          const txt = await resp.text();
          errors.push(`${model} HTTP ${resp.status}: ${txt.slice(0, 120)}`);
          if (resp.status === 400 || resp.status === 404) break;
          continue;
        }
        const data = (await resp.json()) as Record<string, unknown>;
        if (isImagen) {
          const preds = (data.predictions as Array<{ bytesBase64Encoded?: string; mimeType?: string }>) || [];
          const b64 = preds[0]?.bytesBase64Encoded;
          if (b64) {
            const bytes = base64ToUint8Array(b64);
            return {
              mime_type: preds[0]?.mimeType || detectImageMime(bytes, "image/png"),
              image_data: b64,
              provider: "Google Gemini / Imagen",
              model,
              fallback_used: opts.fallbackUsed,
              reference_images_used: false,
              image_size: `${opts.width}x${opts.height}`,
            };
          }
        } else {
          const candidates = (data.candidates as Array<{ content?: { parts?: Array<Record<string, unknown>> } }>) || [];
          const parts = candidates[0]?.content?.parts || [];
          for (const part of parts) {
            const inline = (part.inlineData || part.inline_data) as { data?: string; mimeType?: string; mime_type?: string } | undefined;
            if (inline?.data) {
              const bytes = base64ToUint8Array(inline.data);
              return {
                mime_type: inline.mimeType || inline.mime_type || detectImageMime(bytes, "image/png"),
                image_data: inline.data,
                provider: "Google Gemini / Imagen",
                model,
                fallback_used: opts.fallbackUsed,
                reference_images_used: refParts.length > 0,
                image_size: `${opts.width}x${opts.height}`,
              };
            }
          }
        }
        errors.push(`${model}: empty image response`);
        break;
      } catch (err) {
        errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  throw new Error(errors.join("; ") || "Google Gemini / Imagen generation failed.");
}

async function tryCloudflareWorkersAiImage(
  env: Env,
  opts: { fullPrompt: string; width: number; height: number; fallbackUsed: boolean },
) {
  const errors: string[] = [];
  const models = env.CLOUDFLARE_IMAGE_MODEL
    ? [env.CLOUDFLARE_IMAGE_MODEL.trim(), ...DEFAULT_CLOUDFLARE_IMAGE_MODELS]
    : DEFAULT_CLOUDFLARE_IMAGE_MODELS;

  if (env.AI) {
    for (const model of models) {
      try {
        const input = model.includes("flux-1-schnell")
          ? { prompt: opts.fullPrompt, steps: 6 }
          : { prompt: opts.fullPrompt, width: Math.min(1024, opts.width), height: Math.min(1024, opts.height) };
        const result = (await env.AI.run(model as keyof AiModels, input as never)) as unknown;
        if (result && typeof result === "object" && "image" in result && typeof (result as { image?: unknown }).image === "string") {
          const b64 = (result as { image: string }).image;
          const bytes = base64ToUint8Array(b64);
          return {
            mime_type: detectImageMime(bytes, "image/png"),
            image_data: b64,
            provider: "Cloudflare Workers AI",
            model,
            fallback_used: opts.fallbackUsed,
            reference_images_used: false,
            image_size: `${opts.width}x${opts.height}`,
          };
        }
        if (result instanceof ReadableStream || result instanceof Uint8Array || result instanceof ArrayBuffer) {
          const ab =
            result instanceof ReadableStream
              ? await new Response(result).arrayBuffer()
              : result instanceof Uint8Array
                ? result
                : result;
          const bytes = new Uint8Array(ab);
          if (bytes.byteLength > 256) {
            return {
              mime_type: detectImageMime(bytes, "image/png"),
              image_data: arrayBufferToBase64(bytes),
              provider: "Cloudflare Workers AI",
              model,
              fallback_used: opts.fallbackUsed,
              reference_images_used: false,
              image_size: `${opts.width}x${opts.height}`,
            };
          }
        }
      } catch (err) {
        errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const accId = (env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const apiToken = (env.CLOUDFLARE_API_TOKEN || "").trim();
  if (accId && apiToken) {
    for (const model of models) {
      try {
        const resp = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accId}/ai/run/${model}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: opts.fullPrompt }),
        });
        if (!resp.ok) {
          errors.push(`REST ${model} HTTP ${resp.status}`);
          continue;
        }
        const ct = (resp.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("application/json")) {
          const data = (await resp.json()) as { result?: { image?: string } };
          if (data.result?.image) {
            const bytes = base64ToUint8Array(data.result.image);
            return {
              mime_type: detectImageMime(bytes, "image/png"),
              image_data: data.result.image,
              provider: "Cloudflare Workers AI",
              model,
              fallback_used: opts.fallbackUsed,
              reference_images_used: false,
              image_size: `${opts.width}x${opts.height}`,
            };
          }
        } else {
          const bytes = new Uint8Array(await resp.arrayBuffer());
          if (bytes.byteLength > 256) {
            return {
              mime_type: detectImageMime(bytes, "image/png"),
              image_data: arrayBufferToBase64(bytes),
              provider: "Cloudflare Workers AI",
              model,
              fallback_used: opts.fallbackUsed,
              reference_images_used: false,
              image_size: `${opts.width}x${opts.height}`,
            };
          }
        }
      } catch (err) {
        errors.push(`REST ${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  throw new Error(errors.join("; ") || "Cloudflare Workers AI image generation unavailable.");
}

async function tryHfInferenceImage(
  env: Env,
  opts: { fullPrompt: string; width: number; height: number; fallbackUsed: boolean },
) {
  const tokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
  if (!tokens.length) throw new Error("HF_TOKEN not configured.");
  const models = ["black-forest-labs/FLUX.1-dev", "black-forest-labs/FLUX.1-schnell", "stabilityai/stable-diffusion-3.5-large"];
  const errors: string[] = [];
  for (const model of models) {
    for (const token of tokens) {
      try {
        const resp = await fetch(`https://router.huggingface.co/hf-inference/models/${model}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "image/png",
          },
          body: JSON.stringify({
            inputs: opts.fullPrompt,
            parameters: { width: Math.min(1024, opts.width), height: Math.min(1024, opts.height) },
          }),
        });
        if (!resp.ok) {
          errors.push(`${model} HTTP ${resp.status}`);
          continue;
        }
        const bytes = new Uint8Array(await resp.arrayBuffer());
        if (bytes.byteLength > 512) {
          return {
            mime_type: detectImageMime(bytes, "image/png"),
            image_data: arrayBufferToBase64(bytes),
            provider: "Hugging Face Inference",
            model,
            fallback_used: opts.fallbackUsed,
            reference_images_used: false,
            image_size: `${opts.width}x${opts.height}`,
          };
        }
      } catch (err) {
        errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  throw new Error(errors.join("; ") || "Hugging Face Inference failed.");
}

async function tryPollinationsImage(
  env: Env,
  opts: { fullPrompt: string; width: number; height: number; seed?: number | null; fallbackUsed: boolean },
) {
  const polW = Math.max(512, Math.floor(opts.width / 8) * 8);
  const polH = Math.max(512, Math.floor(opts.height / 8) * 8);
  const effSeed = opts.seed ?? 108;
  const shortPrompt = opts.fullPrompt.slice(0, 275);
  const encoded = encodeURIComponent(shortPrompt);
  const polKey = (env.POLLINATIONS_API_KEY || "").trim();
  const headers: Record<string, string> = { Accept: "image/*" };
  if (polKey) headers.Authorization = `Bearer ${polKey}`;

  const targets: Array<[string, string]> = [];
  if (polKey) {
    targets.push(["pollinations/gptimage", `https://gen.pollinations.ai/image/${encoded}?model=gptimage&width=${polW}&height=${polH}&seed=${effSeed}&nologo=true`]);
    targets.push(["pollinations/flux", `https://gen.pollinations.ai/image/${encoded}?model=flux&width=${polW}&height=${polH}&seed=${effSeed}&nologo=true`]);
  }
  targets.push(["pollinations/flux", `https://image.pollinations.ai/prompt/${encoded}?width=${polW}&height=${polH}&seed=${effSeed}&nologo=true&model=flux`]);

  const errors: string[] = [];
  for (const [modelLabel, targetUrl] of targets) {
    try {
      const resp = await fetch(targetUrl, { headers });
      if (!resp.ok) {
        errors.push(`${modelLabel} HTTP ${resp.status}`);
        continue;
      }
      const ct = (resp.headers.get("content-type") || "").toLowerCase();
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (ct.includes("text/html") || ct.includes("application/json") || bytes.byteLength < 1024) {
        errors.push(`${modelLabel}: invalid image payload (${bytes.byteLength} bytes)`);
        continue;
      }
      return {
        mime_type: detectImageMime(bytes, ct.split(";")[0].trim() || "image/jpeg"),
        image_data: arrayBufferToBase64(bytes),
        provider: "Pollinations AI",
        model: modelLabel,
        fallback_used: opts.fallbackUsed,
        reference_images_used: false,
        image_size: `${polW}x${polH}`,
      };
    } catch (err) {
      errors.push(`${modelLabel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(errors.join("; ") || "Pollinations AI failed.");
}

async function generateStudioImage(env: Env, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const prompt = String(body.prompt || "").trim();
  if (!prompt) throw new HttpError(422, "Prompt is required.");
  const aspectRatio = String(body.aspect_ratio || "9:16");
  const stylePreset = String(body.style_preset || "photorealistic_mythology");
  const rawChoice = String(body.model_choice || "auto").trim();
  const choiceMap: Record<string, string> = {
    auto_best: "auto",
    best: "auto",
    nvidia_nim: "nvidia",
    cloudflare_flux: "cloudflare",
    pollinations_flux: "pollinations",
  };
  const choice = choiceMap[rawChoice] || rawChoice;
  const negativePrompt = String(body.negative_prompt || "");
  const seed = typeof body.seed === "number" ? body.seed : null;
  const referenceImages = Array.isArray(body.reference_images) ? body.reference_images.map(String) : [];
  const referenceLabels = Array.isArray(body.reference_labels) ? body.reference_labels.map(String) : [];
  const referenceWeight = typeof body.reference_weight === "number" ? body.reference_weight : 0.75;

  const [width, height] = ASPECT_RATIO_DIMENSIONS[aspectRatio] || [768, 1365];
  const { fullPrompt, mergedNegative } = composeStyledPrompt({
    prompt,
    stylePreset,
    aspectRatio,
    negativePrompt,
    referenceLabels,
    referenceWeight,
  });

  const nvidiaReady = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY).length > 0 && !referenceImages.length;
  const geminiReady = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY).length > 0;
  const hfReady = splitKeyList(env.HF_TOKENS, env.HF_TOKEN).length > 0 && !referenceImages.length;
  const cfReady = Boolean(env.AI || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN));

  const runners: Array<[string, (fb: boolean) => Promise<Record<string, unknown>>]> = [];
  const addNvidia = () => nvidiaReady && runners.push(["NVIDIA NIM", (fb) => tryNvidiaImage(env, { fullPrompt, mergedNegative, aspectRatio, seed, fallbackUsed: fb })]);
  const addGemini = () => geminiReady && runners.push(["Google Gemini / Imagen", (fb) => tryGeminiImage(env, { fullPrompt, mergedNegative, width, height, aspectRatio, referenceImages, fallbackUsed: fb })]);
  const addCf = () => cfReady && runners.push(["Cloudflare Workers AI", (fb) => tryCloudflareWorkersAiImage(env, { fullPrompt, width, height, fallbackUsed: fb })]);
  const addHf = () => hfReady && runners.push(["Hugging Face Inference", (fb) => tryHfInferenceImage(env, { fullPrompt, width, height, fallbackUsed: fb })]);
  const addPol = () => runners.push(["Pollinations AI", (fb) => tryPollinationsImage(env, { fullPrompt, width, height, seed, fallbackUsed: fb })]);

  if (choice === "nvidia") {
    addNvidia(); addCf(); addGemini(); addPol();
  } else if (choice === "gemini_imagen") {
    addGemini(); addNvidia(); addCf(); addPol();
  } else if (choice === "cloudflare") {
    addCf(); addNvidia(); addGemini(); addPol();
  } else if (choice === "pollinations") {
    addPol(); addCf(); addGemini(); addNvidia();
  } else if (choice === "flux_2_dev" || choice === "flux_1_schnell" || choice === "qwen_image_2512") {
    addHf(); addCf(); addNvidia(); addGemini(); addPol();
  } else {
    if (referenceImages.length) {
      addGemini(); addCf(); addPol();
    } else {
      addNvidia(); addGemini(); addHf(); addCf(); addPol();
    }
  }

  const errors: string[] = [];
  for (let i = 0; i < runners.length; i += 1) {
    const [label, run] = runners[i];
    try {
      const res = await run(i > 0);
      return {
        ...res,
        style_preset: stylePreset,
        seed,
        model_choice: choice,
        ...(errors.length ? { primary_error: errors.join(" | ").slice(0, 450) } : {}),
      };
    } catch (err) {
      errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new HttpError(502, `All image providers failed: ${errors.join("; ").slice(0, 500)}`);
}

async function enhanceVisualPrompt(env: Env, body: Record<string, unknown>) {
  const cleaned = String(body.prompt || "").trim().replace(/\s+/g, " ");
  if (!cleaned) throw new HttpError(422, "Prompt is required.");
  const stylePreset = String(body.style_preset || "photorealistic_mythology");
  const aspectRatio = String(body.aspect_ratio || "9:16");
  const language = String(body.language || "Hindi");
  const preset = IMAGE_STYLE_PRESETS[stylePreset] || IMAGE_STYLE_PRESETS.photorealistic_mythology;
  const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);

  if (keys.length) {
    const systemPrompt =
      `Expand the user's short sacred/cinematic scene idea (${language}) into a vivid English image generation prompt while preserving core subject, deity/character, setting, and mood. ` +
      `Style: ${preset.label} (${preset.suffix}). Aspect ratio: ${aspectRatio}. ` +
      `Return strict JSON only with keys: enhanced_prompt (65-160 words), negative_prompt, camera_hint, lighting_notes.`;

    for (const model of DEFAULT_GEMINI_ENHANCE_MODELS) {
      for (const apiKey of keys) {
        try {
          const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\nUSER IDEA: ${cleaned}` }] }],
                generationConfig: { temperature: 0.65, responseMimeType: "application/json" },
              }),
            },
          );
          if (!resp.ok) {
            if (resp.status === 400 || resp.status === 404) break;
            continue;
          }
          const data = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
          const rawText = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
          const parsed = JSON.parse(rawText) as Record<string, string>;
          if (parsed.enhanced_prompt?.trim()) {
            return {
              original_prompt: cleaned,
              enhanced_prompt: parsed.enhanced_prompt.trim(),
              negative_prompt: (parsed.negative_prompt || preset.negative).trim(),
              camera_hint: (parsed.camera_hint || `${aspectRatio} devotional cinema framing`).trim(),
              lighting_notes: (parsed.lighting_notes || "Warm golden diya glow with subtle volumetric rim light").trim(),
              style_preset: stylePreset,
              provider: "Gemini",
              model,
            };
          }
        } catch {
          // try next key/model
        }
      }
    }
  }

  const ratioDesc = aspectRatio === "9:16" || aspectRatio === "4:5" ? "vertical 9:16 portrait framing" : "wide 16:9 cinema composition";
  return {
    original_prompt: cleaned,
    enhanced_prompt: `${cleaned}, captured in ${ratioDesc} in ${preset.label} style: ${preset.suffix}, illuminated by warm flickering brass diya glow and soft golden-hour volumetric temple rays.`,
    negative_prompt: preset.negative,
    camera_hint: ratioDesc,
    lighting_notes: "Warm golden brass diya key light with gentle atmospheric backlight",
    style_preset: stylePreset,
    provider: "Builtin Prompt Enhancer",
    model: "sanatan-template-enhancer",
  };
}

interface StudioAnimJob {
  job_id: string;
  kind: "animation";
  project_id: string | null;
  scene_number: number | null;
  status: "queued" | "running" | "succeeded" | "failed";
  progress_message: string;
  error: string;
  provider: string;
  model: string;
  video_engine: string;
  space_id: string;
  gradio_event_id?: string;
  gradio_api_name?: string;
  camera_motion: string;
  duration_seconds: number;
  fps: number;
  motion_strength: number;
  seed: number;
  mime_type: string | null;
  video_url: string | null;
  remote_video_url?: string | null;
  drive_autosaved?: boolean;
  created_at: number;
  updated_at: number;
}

async function uploadImageToGradioSpace(baseUrl: string, bytes: Uint8Array, mimeType: string, hfToken?: string): Promise<string> {
  const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
  const form = new FormData();
  form.append("files", new Blob([bytes], { type: mimeType }), `frame.${ext}`);
  const headers: Record<string, string> = {};
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;
  const resp = await fetch(`${baseUrl}/gradio_api/upload`, { method: "POST", headers, body: form });
  if (!resp.ok) throw new Error(`Gradio upload failed (${resp.status})`);
  const paths = (await resp.json()) as string[];
  if (!Array.isArray(paths) || !paths[0]) throw new Error("Gradio upload returned no file path.");
  return paths[0];
}

async function submitGradioCall(baseUrl: string, apiName: string, data: unknown[], hfToken?: string): Promise<string> {
  const cleanName = apiName.replace(/^\/+/, "");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;
  const resp = await fetch(`${baseUrl}/gradio_api/call/${cleanName}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ data }),
  });
  if (!resp.ok) throw new Error(`Gradio /call/${cleanName} HTTP ${resp.status}`);
  const out = (await resp.json()) as { event_id?: string };
  if (!out.event_id) throw new Error("Gradio call did not return event_id.");
  return out.event_id;
}

export async function handleMediaRoutes(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/media/status" && method === "GET") {
    return jsonResponse(getStudioMediaStatus(env), 200, request, env);
  }

  if (path === "/api/media/tokens-status" && method === "GET") {
    return jsonResponse(getHfTokensStatus(env), 200, request, env);
  }

  const sceneImgMatch = path.match(/^\/api\/projects\/([^/]+)\/scenes\/(\d+)\/image$/);
  if (sceneImgMatch && method === "POST") {
    const projectId = decodeURIComponent(sceneImgMatch[1]);
    const sceneNumber = Number(sceneImgMatch[2]);
    const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, "projects:index", []);
    const project = projects.find((p) => p.id === projectId);
    if (!project) throw new HttpError(404, "Project not found");

    const body = (await request.json()) as Record<string, unknown>;
    const result = await generateStudioImage(env, body);
    if (typeof result.image_data === "string" && result.image_data) {
      const mime = String(result.mime_type || "image/png");
      const ext = mime.includes("jpeg") ? "jpg" : "png";
      scheduleDriveBase64Upload(ctx, env, {
        b64Data: result.image_data,
        fileName: timestampedMediaFilename("Project", `${project.title}_Scene${String(sceneNumber).padStart(2, "0")}`, ext, `Scene${sceneNumber}`),
        mimeType: mime,
        sourceStudio: "projects",
        assetType: "image",
        projectId,
        projectTitle: project.title,
        sceneNumber,
        metadata: { provider: result.provider, model: result.model, style: body.style_preset },
      });
    }
    return jsonResponse({ project_id: projectId, scene_number: sceneNumber, ...result }, 200, request, env);
  }

  if (path === "/api/studio/images/generate" && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    const result = await generateStudioImage(env, body);
    if (typeof result.image_data === "string" && result.image_data) {
      const mime = String(result.mime_type || "image/png");
      const ext = mime.includes("jpeg") ? "jpg" : "png";
      scheduleDriveBase64Upload(ctx, env, {
        b64Data: result.image_data,
        fileName: timestampedMediaFilename("SanatanArt", String(body.prompt || "").slice(0, 48), ext, "artwork"),
        mimeType: mime,
        sourceStudio: "visuals",
        assetType: "image",
        metadata: { provider: result.provider, model: result.model, style: body.style_preset },
      });
    }
    return jsonResponse(result, 200, request, env);
  }

  if (path === "/api/studio/images/enhance-prompt" && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    return jsonResponse(await enhanceVisualPrompt(env, body), 200, request, env);
  }

  if (path === "/api/studio/images/upscale" && method === "POST") {
    const body = (await request.json()) as { image_data?: string; scale?: number };
    const { bytes, mimeType } = decodeBase64ImageDataUrl(String(body.image_data || ""), 16_000_000);
    const scale = body.scale === 4 ? 4 : 2;
    const hfToken = splitKeyList(env.HF_TOKENS, env.HF_TOKEN)[0];
    const spaces = ["ai-forever/Real-ESRGAN", "doevent/Face-Real-ESRGAN"];
    for (const sp of spaces) {
      try {
        const base = spaceUrl(sp);
        const uploadedPath = await uploadImageToGradioSpace(base, bytes, mimeType, hfToken);
        const eventId = await submitGradioCall(
          base,
          "predict",
          [{ path: uploadedPath }, scale === 4 ? "4x" : "2x"],
          hfToken,
        );
        const sseResp = await fetch(`${base}/gradio_api/call/predict/${eventId}`, {
          headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {},
        });
        if (sseResp.ok) {
          const text = await sseResp.text();
          const m = text.match(/event:\s*complete\s*\ndata:\s*(.+)/);
          if (m) {
            const parsed = JSON.parse(m[1]) as Array<{ url?: string; path?: string }>;
            const outUrl = parsed?.[0]?.url || (parsed?.[0]?.path ? `${base}/gradio_api/file=${parsed[0].path}` : "");
            if (outUrl) {
              const imgResp = await fetch(outUrl, { headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {} });
              if (imgResp.ok) {
                const outBytes = new Uint8Array(await imgResp.arrayBuffer());
                return jsonResponse(
                  {
                    image_data: arrayBufferToBase64(outBytes),
                    mime_type: detectImageMime(outBytes, "image/png"),
                    scale,
                    provider: `Hugging Face Real-ESRGAN (${sp})`,
                    fallback_used: false,
                  },
                  200,
                  request,
                  env,
                );
              }
            }
          }
        }
      } catch {
        // try next space
      }
    }
    throw new HttpError(
      502,
      "Cloud upscaler (Hugging Face Real-ESRGAN ZeroGPU) is temporarily busy. Try again shortly.",
    );
  }

  const sceneAnimMatch = path.match(/^\/api\/projects\/([^/]+)\/scenes\/(\d+)\/animate$/);
  if ((sceneAnimMatch || path === "/api/studio/animate") && method === "POST") {
    let projectId: string | null = null;
    let sceneNumber: number | null = null;
    if (sceneAnimMatch) {
      projectId = decodeURIComponent(sceneAnimMatch[1]);
      sceneNumber = Number(sceneAnimMatch[2]);
      const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, "projects:index", []);
      if (!projects.some((p) => p.id === projectId)) throw new HttpError(404, "Project not found");
    }
    const body = (await request.json()) as Record<string, unknown>;
    const { bytes, mimeType } = decodeBase64ImageDataUrl(String(body.image_data || ""), 8_000_000);
    const motionPrompt = String(body.motion_prompt || "gentle devotional temple lighting motion").trim();
    const cameraMotion = String(body.camera_motion || "dolly_push_in");
    const videoEngine = String(body.video_engine || "auto_cinematic");
    const durationSeconds = Number(body.duration_seconds || 3.5);
    const fps = body.fps === 24 ? 24 : 16;
    const motionStrength = Number(body.motion_strength || 0.65);
    const seed = Number(body.seed ?? 42);

    const spaceId = videoEngine === "wan_2_2_realism" ? "zerogpu-aoti/wan2-2-fp8da-aoti-faster" : "Lightricks/LTX-2";
    const jobId = `anim-${crypto.randomUUID().replace(/-/g, "")}`;
    const hfToken = splitKeyList(env.HF_TOKENS, env.HF_TOKEN)[0];
    const now = Date.now() / 1000;

    const job: StudioAnimJob = {
      job_id: jobId,
      kind: "animation",
      project_id: projectId,
      scene_number: sceneNumber,
      status: "queued",
      progress_message: "Queued for ZeroGPU image-to-video animation...",
      error: "",
      provider: "Hugging Face ZeroGPU",
      model: spaceId.split("/")[1] || spaceId,
      video_engine: videoEngine,
      space_id: spaceId,
      camera_motion: cameraMotion,
      duration_seconds: durationSeconds,
      fps,
      motion_strength: motionStrength,
      seed,
      mime_type: null,
      video_url: null,
      created_at: now,
      updated_at: now,
    };

    try {
      const base = spaceUrl(spaceId);
      const uploadedPath = await uploadImageToGradioSpace(base, bytes, mimeType, hfToken);
      const fullMotion = `${motionPrompt}. ${CAMERA_MOTION_PROMPTS[cameraMotion] || ""}`.trim();
      const apiName = spaceId.includes("wan") ? "generate_video" : "image_to_video";
      const args = spaceId.includes("wan")
        ? [{ path: uploadedPath }, fullMotion, Math.round(durationSeconds), seed]
        : [{ path: uploadedPath }, fullMotion, durationSeconds, seed];
      const eventId = await submitGradioCall(base, apiName, args, hfToken);
      job.gradio_event_id = eventId;
      job.gradio_api_name = apiName;
      job.status = "running";
      job.progress_message = `Generating video on ${spaceId}...`;
    } catch (err) {
      job.status = "failed";
      job.error = err instanceof Error ? err.message : String(err);
      job.progress_message = "ZeroGPU animation submission failed.";
    }

    await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, 1800);
    return jsonResponse(
      {
        ...(projectId ? { project_id: projectId, scene_number: sceneNumber } : {}),
        job_id: jobId,
        status: job.status,
        poll_url: `/api/studio/jobs/${jobId}`,
        provider: job.provider,
        model: job.model,
        video_engine: job.video_engine,
        space_id: job.space_id,
        camera_motion: cameraMotion,
        duration_seconds: durationSeconds,
        fps,
        motion_strength: motionStrength,
        seed,
        ...(job.error ? { error: job.error } : {}),
      },
      202,
      request,
      env,
    );
  }

  const jobStatusMatch = path.match(/^\/api\/studio\/jobs\/([^/]+)$/);
  if (jobStatusMatch && method === "GET") {
    const jobId = decodeURIComponent(jobStatusMatch[1]);
    const job = await kvGetJson<StudioAnimJob | null>(env.STUDIO_KV, `job:${jobId}`, null);
    if (!job) throw new HttpError(404, "Animation job not found or expired.");

    if ((job.status === "running" || job.status === "queued") && job.gradio_event_id && job.gradio_api_name) {
      const base = spaceUrl(job.space_id);
      const hfToken = splitKeyList(env.HF_TOKENS, env.HF_TOKEN)[0];
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const sseResp = await fetch(`${base}/gradio_api/call/${job.gradio_api_name}/${job.gradio_event_id}`, {
          headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {},
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (sseResp.ok) {
          const text = await sseResp.text();
          const errMatch = text.match(/event:\s*error\s*\ndata:\s*(.+)/);
          const okMatch = text.match(/event:\s*complete\s*\ndata:\s*(.+)/);
          if (errMatch) {
            job.status = "failed";
            job.error = errMatch[1].slice(0, 300);
          } else if (okMatch) {
            const parsed = JSON.parse(okMatch[1]) as Array<{ video?: { url?: string; path?: string }; url?: string; path?: string }>;
            const first = parsed?.[0];
            const videoObj = first?.video || first;
            const remoteUrl =
              videoObj?.url || (videoObj?.path ? `${base}/gradio_api/file=${videoObj.path}` : "");
            if (remoteUrl) {
              job.status = "succeeded";
              job.mime_type = "video/mp4";
              job.remote_video_url = remoteUrl;
              job.video_url = `/api/studio/jobs/${jobId}/video`;
              job.progress_message = "Video ready";
            }
          }
          job.updated_at = Date.now() / 1000;
          await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, 1800);
        }
      } catch {
        // Still running on HF ZeroGPU; return current status
      }
    }

    if (job.status === "succeeded" && job.remote_video_url && !job.drive_autosaved) {
      job.drive_autosaved = true;
      await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, 1800);
      const remoteUrl = job.remote_video_url;
      ctx.waitUntil(
        (async () => {
          try {
            if (!(await isDriveConnected(env))) return;
            const resp = await fetch(remoteUrl);
            if (!resp.ok) return;
            const bytes = new Uint8Array(await resp.arrayBuffer());
            await uploadBytesToDrive(env, {
              bytes,
              fileName: timestampedMediaFilename("SanatanMotion", jobId.slice(0, 12), "mp4", "motion"),
              mimeType: "video/mp4",
              sourceStudio: job.project_id ? "projects" : "visuals",
              assetType: "video",
              projectId: job.project_id,
              sceneNumber: job.scene_number,
              metadata: { provider: job.provider, model: job.model, fps: job.fps },
            });
          } catch {
            // ignore Drive autosave errors
          }
        })(),
      );
    }

    const out = { ...job };
    delete out.remote_video_url;
    delete out.gradio_event_id;
    delete out.gradio_api_name;
    return jsonResponse({ ...out, video_data: null }, 200, request, env);
  }

  const jobVideoMatch = path.match(/^\/api\/studio\/jobs\/([^/]+)\/video$/);
  if (jobVideoMatch && method === "GET") {
    const jobId = decodeURIComponent(jobVideoMatch[1]);
    const job = await kvGetJson<StudioAnimJob | null>(env.STUDIO_KV, `job:${jobId}`, null);
    if (!job || !job.remote_video_url) {
      throw new HttpError(404, "Animated video clip was not found or expired.");
    }
    const hfToken = splitKeyList(env.HF_TOKENS, env.HF_TOKEN)[0];
    const resp = await fetch(job.remote_video_url, { headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {} });
    if (!resp.ok) throw new HttpError(502, `Could not fetch generated video (HTTP ${resp.status}).`);
    return new Response(resp.body, {
      status: 200,
      headers: {
        ...corsHeaders(request, env),
        "Content-Type": job.mime_type || "video/mp4",
        "Content-Disposition": contentDispositionHeader(
          timestampedMediaFilename("SanatanMotion", jobId.slice(0, 16), "mp4", "animation"),
          true,
        ),
        "Cache-Control": "no-store",
      },
    });
  }

  if (path === "/api/media/download-temp" && method === "POST") {
    const form = await request.formData();
    const fileEntry = form.get("file");
    if (!fileEntry || typeof fileEntry === "string") throw new HttpError(400, "Export file is required.");
    const file = fileEntry as File;
    const rawName = String(form.get("filename") || file.name || "sanatan-media.bin");
    const cleanName = rawName.split(/[\\/]/).pop()?.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 180) || "sanatan-media.bin";
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength > 24 * 1024 * 1024) {
      throw new HttpError(413, "Export file exceeds 24 MB Cloudflare KV temporary download limit.");
    }
    const token = crypto.randomUUID().replace(/-/g, "");
    const meta = { filename: cleanName, mime: file.type || "application/octet-stream" };
    await env.STUDIO_KV.put(`dl:${token}`, bytes, { expirationTtl: 180, metadata: meta });
    return jsonResponse(
      {
        download_path: `/api/media/download-temp/${encodeURIComponent(token)}/${encodeURIComponent(cleanName)}`,
        filename: cleanName,
      },
      200,
      request,
      env,
    );
  }

  const dlGetMatch = path.match(/^\/api\/media\/download-temp(?:\/([^/]+)(?:\/([^/]+))?)?$/);
  if (dlGetMatch && method === "GET") {
    const token = decodeURIComponent(dlGetMatch[1] || "").trim();
    const fnameParam = dlGetMatch[2] ? decodeURIComponent(dlGetMatch[2]) : "";
    if (!token) throw new HttpError(400, "Missing download token.");
    const res = await env.STUDIO_KV.getWithMetadata<{ filename?: string; mime?: string }>(`dl:${token}`, "arrayBuffer");
    if (!res.value) {
      throw new HttpError(404, "Temporary download link expired. Tap Download again.");
    }
    await env.STUDIO_KV.delete(`dl:${token}`);
    const targetName = fnameParam || res.metadata?.filename || "sanatan-media.bin";
    return new Response(res.value, {
      status: 200,
      headers: {
        ...corsHeaders(request, env),
        "Content-Type": res.metadata?.mime || "application/octet-stream",
        "Content-Disposition": contentDispositionHeader(targetName, false),
        "Cache-Control": "no-store",
      },
    });
  }

  if (path === "/api/media/extract-audio" && method === "POST") {
    const form = await request.formData();
    const fileEntry = form.get("file");
    if (!fileEntry || typeof fileEntry === "string") throw new HttpError(400, "Media file is required.");
    const file = fileEntry as File;
    const ct = (file.type || "").toLowerCase();
    const name = (file.name || "audio.wav").toLowerCase();
    if (ct.startsWith("audio/") || /\.(wav|mp3|m4a|ogg|flac)$/.test(name)) {
      const ext = name.split(".").pop() || "wav";
      const outName = timestampedMediaFilename("ExtractedAudio", file.name.replace(/\.[^.]+$/, ""), ext, "Audio");
      return new Response(file.stream(), {
        status: 200,
        headers: {
          ...corsHeaders(request, env),
          "Content-Type": ct || "audio/wav",
          "Content-Disposition": contentDispositionHeader(outName, false),
          "X-Extracted-Filename": outName,
          "Access-Control-Expose-Headers": "Content-Disposition, X-Extracted-Filename",
          "Cache-Control": "no-store",
        },
      });
    }
    throw new HttpError(
      422,
      "Server-side video-to-audio transcoding requires FFmpeg (not available in Cloudflare Workers runtime). Please upload WAV/MP3/M4A audio directly.",
    );
  }

  return null;
}
