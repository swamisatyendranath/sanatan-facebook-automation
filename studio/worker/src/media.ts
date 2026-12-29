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
import {
  HfCallError,
  HfRotationSession,
  callWithHfTokenRotation,
  createHfRotationSession,
  extractGradioFileUrl,
  getHfTokensStatus,
  getMergedHfTokens,
  isExplicitZeroGpuQuotaExhausted,
  isQuotaOrRateLimitError,
  joinGradioQueue,
  recordHfTokenFailure,
  runGradioQueueCall,
  sleep,
  spaceUrl,
  submitGradioCall,
  uploadBytesToGradio,
  waitGradioCallResult,
  waitGradioQueueResult,
} from "./hfPool.js";

export { getHfTokensStatus };

export const ASPECT_RATIO_DIMENSIONS: Record<string, [number, number]> = {
  "9:16": [720, 1280],
  "16:9": [1280, 720],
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
  flat_2d_storybook: {
    label: "Flat 2D Storybook / Comic",
    suffix:
      "clean flat 2D Indian devotional storybook illustration, expressive crisp dark ink outlines, warm cel-shaded flat color palette, charming hand-drawn comic storytelling aesthetic, consistent stylized character proportions, clear readable silhouettes, gentle layered illustrated background",
    negative:
      "photorealistic, live-action photo, 3D render, CGI, plastic skin, blurry photography, text, watermark, logo, extra limbs, deformed hands",
  },
};

function isPhotorealisticPreset(stylePreset: string): boolean {
  return stylePreset === "photorealistic_mythology" || stylePreset === "cinematic_documentary";
}

export const IMAGE_MODEL_CHOICES: Record<string, string> = {
  auto: "Auto High-Quality (Kolors -> Qwen Image 2.1 Turbo -> FLUX.2-dev -> FLUX.1-dev)",
  kolors: "Kolors • Hugging Face (Character Focus, SSE v3)",
  qwen_image: "Qwen-Image • Hugging Face (ZeroGPU #1)",
  qwen_image_2512: "Qwen Image 2512 • Hugging Face (High Detail)",
  gemini_imagen: "Google Gemini / Imagen Image",
  nvidia: "NVIDIA NIM • FLUX.1-dev (Manual Only)",
  cloudflare: "Cloudflare • FLUX.1-schnell / FLUX.2-dev",
  flux2: "FLUX.2-dev • Cloudflare Workers AI (Cinematic)",
  pollinations: "Pollinations AI • GPTImage / FLUX (Manual Only)",
};

export const VIDEO_ENGINE_CHOICES: Record<string, string> = {
  auto_cinematic: "Auto Cinematic (LTX-2.5 / LTX-2.3 -> LTX-Distilled -> Wan 2.2)",
  ltx_2_5_motion: "LTX-2.5 / LTX-2 Motion (Fast LTX Priority)",
  wan_2_2_realism: "Wan 2.2 I2V 14B Lightning Realism",
};

export const CAMERA_MOTION_PROMPTS: Record<string, string> = {
  dolly_push_in: "smooth controlled cinematic dolly push-in towards the subject, rich foreground-to-background parallax",
  pan_left_to_right: "steady graceful horizontal camera pan from left to right across the sacred scene",
  orbit_around_deity: "subtle reverent 15-degree side-arc parallax drift keeping the subject front-facing without awkward twisting",
  crane_tilt_up: "smooth uplifting crane tilt upward from sacred feet or altar towards radiant face and sky",
  gentle_breathing_ambient:
    "steady locked camera, gentle natural breathing motion, flowing cloth, softly flickering diyas and rising incense",
};

// Verified 2026-12-27 on Hugging Face API:
// - Kolors (https://kwai-kolors-kolors.hf.space): Gradio 5.25.2 /gradio_api/info HTTP 200,
//   api_name="infer" (fn_index=2), SSE v3 two-step queue enabled, width/height 256-1024 (step 32).
// - Qwen-Image-3.0 has NO public HF model/Space endpoint (Qwen/Qwen-Image-3 and
//   Qwen/Qwen-Image-3.0 return HTTP 401; hosted cloud-only via Alibaba Cloud Model Studio).
//   Do NOT guess URLs; keep verified Qwen 2.1 Turbo / Qwen-Image / Qwen-Image-2512 below.
const KOLORS_SPACE_ID = "Kwai-Kolors/Kolors";
const KOLORS_BASE_URL = "https://kwai-kolors-kolors.hf.space";
const KOLORS_API_NAME = "infer";
const KOLORS_QUEUE_TIMEOUT_MS = 28_000;
const KOLORS_NEGATIVE_GUARD =
  "plastic skin, glossy, waxy, airbrushed, CGI sheen, cropped head, cut off hands, extra fingers, missing fingers, deformed trident";
const DEFAULT_QWEN_IMAGE_SPACES = [
  "hugging-apps/qwen-qwen-image-2-1-turbo",
  "Qwen/Qwen-Image",
  "Qwen/Qwen-Image-2512",
];
// Verified 2026-12-27: Qwen/Qwen-Image-Edit-2511 (https://qwen-qwen-image-edit-2511.hf.space)
// is RUNNING on zero-a10g with /gradio_api/info HTTP 200 (multi-image /infer contract).
const DEFAULT_QWEN_IMAGE_EDIT_SPACES = [
  "hugging-apps/qwen-qwen-image-2-1-turbo",
  "Qwen/Qwen-Image-Edit-2511",
  "Qwen/Qwen-Image-Edit",
];
const DEFAULT_HF_FLUX_SPACES = ["black-forest-labs/FLUX.1-dev", "multimodalart/FLUX.1-merged"];
const DEFAULT_NVIDIA_IMAGE_MODELS = ["black-forest-labs/flux.1-dev", "black-forest-labs/flux.1-schnell"];
const DEFAULT_IMAGEN3_MODELS = [
  "imagen-3.0-generate-002",
  "imagen-4.0-generate-001",
  "imagen-4.0-fast-generate-001",
];
const DEFAULT_GEMINI_SAFETY_IMAGE_MODELS = [
  "gemini-2.5-flash-image",
  "gemini-2.0-flash-exp-image-generation",
];
const DEFAULT_GEMINI_IMAGE_MODELS = [
  ...DEFAULT_IMAGEN3_MODELS,
  ...DEFAULT_GEMINI_SAFETY_IMAGE_MODELS,
];
const DEFAULT_GEMINI_ENHANCE_MODELS = ["gemini-3.5-flash", "gemini-2.5-flash"];
const DEFAULT_CLOUDFLARE_IMAGE_MODELS = [
  "@cf/black-forest-labs/flux-2-dev",
  "@cf/leonardo/lucid-origin",
  "@cf/black-forest-labs/flux-1-schnell",
];
const DEFAULT_LTX_VIDEO_SPACES = [
  "munavirkk/ltx-2-5-video-studio",
  "Lightricks/LTX-2-3",
  "Lightricks/ltx-video-distilled",
];
const DEFAULT_WAN_VIDEO_SPACES = [
  "Saravutw/WAN2.2_I2V_LIGHTNING_4-8step_custom",
  "zerogpu-aoti/wan2-2-fp8da-aoti-faster",
  "AST-1320/Wan-2.2-14B-Image-to-Video-Lightning",
];
const DEFAULT_HF_VIDEO_SPACES = [...DEFAULT_LTX_VIDEO_SPACES, ...DEFAULT_WAN_VIDEO_SPACES];
const DEFAULT_VIDEO_UPSCALE_SPACES = [
  "kramp/video-upscaler",
  "mushroom2508/video_upscaler",
  "Virwirl/ltx-2-5-pixel-video-upscaler",
];

function resolveTarget4kVideoDimensions(
  aspectRatio?: unknown,
  sourceWidth?: unknown,
  sourceHeight?: unknown,
): { width: number; height: number; aspect_ratio: string; label: string } {
  const raw = String(aspectRatio || "auto").trim();
  const sw = Number(sourceWidth) || 0;
  const sh = Number(sourceHeight) || 0;
  let normalized = raw;
  if (!normalized || normalized === "auto") {
    if (sw > 0 && sh > 0) {
      const ratio = sw / sh;
      if (ratio < 0.85) normalized = "9:16";
      else if (ratio > 1.15) normalized = "16:9";
      else normalized = "1:1";
    } else {
      normalized = "9:16";
    }
  }
  if (normalized === "16:9") {
    return { width: 3840, height: 2160, aspect_ratio: "16:9", label: "4K Landscape (3840x2160)" };
  }
  if (normalized === "1:1") {
    return { width: 2160, height: 2160, aspect_ratio: "1:1", label: "4K Square (2160x2160)" };
  }
  return { width: 2160, height: 3840, aspect_ratio: "9:16", label: "4K Portrait (2160x3840)" };
}

export function getStudioMediaStatus(env: Env): Record<string, unknown> {
  const cfAiReady = Boolean(env.AI || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN));
  const nvidiaKeys = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY);
  const geminiKeys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);
  const hfTokens = getMergedHfTokens(env);
  const nvidiaReady = nvidiaKeys.length > 0;
  const geminiReady = geminiKeys.length > 0;
  const hfReady = hfTokens.length > 0;

  const primaryProvider = hfReady
    ? "Hugging Face Kolors"
    : geminiReady
      ? "Google Gemini Image"
      : cfAiReady
        ? "Cloudflare Workers AI"
        : nvidiaReady
          ? "NVIDIA NIM"
          : "Pollinations AI";

  const primaryModel = hfReady
    ? KOLORS_SPACE_ID
    : geminiReady
      ? DEFAULT_GEMINI_SAFETY_IMAGE_MODELS[0]
      : cfAiReady
        ? DEFAULT_CLOUDFLARE_IMAGE_MODELS[0]
        : nvidiaReady
          ? DEFAULT_NVIDIA_IMAGE_MODELS[0]
          : "pollinations/gptimage";

  return {
    image_generation_configured: true,
    kolors_configured: hfReady,
    kolors_space: KOLORS_BASE_URL,
    qwen_image_configured: hfReady,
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
    hf_tokens_configured: hfReady,
    hf_fallback_configured: hfReady,
    hf_tokens_count: hfTokens.length,
    hf_image_models: [
      KOLORS_SPACE_ID,
      "hugging-apps/qwen-qwen-image-2-1-turbo",
      "Qwen/Qwen-Image",
      "Qwen/Qwen-Image-2512",
      "Qwen/Qwen-Image-Edit-2511",
      "Qwen/Qwen-Image-Edit",
    ],
    hf_image_spaces: DEFAULT_QWEN_IMAGE_SPACES,
    image_model_choices: Object.entries(IMAGE_MODEL_CHOICES).map(([id, label]) => ({ id, label })),
    reference_image_generation_configured: Boolean(hfReady || cfAiReady || geminiReady),
    reference_image_model: hfReady
      ? "hugging-apps/qwen-qwen-image-2-1-turbo"
      : geminiReady
        ? "gemini-2.5-flash-image"
        : "@cf/black-forest-labs/flux-2-dev",
    provider: primaryProvider,
    model: primaryModel,
    image_model_quality:
      `Kolors (Character Focus, SSE v3) -> Qwen Image 2.1 Turbo (Fallback 1, ${hfTokens.length}x HF Tokens) -> Cloudflare FLUX.2-dev (Fallback 2) -> NVIDIA NIM -> Imagen 3 / Gemini Image -> HF FLUX.1-dev (matte-skin prompt guard)`,
    style_presets: Object.entries(IMAGE_STYLE_PRESETS).map(([id, cfg]) => ({ id, label: cfg.label })),
    aspect_ratios: Object.keys(ASPECT_RATIO_DIMENSIONS),
    upscale_scales: [2, 4],
    video_upscale_supported: true,
    video_upscale_spaces: DEFAULT_VIDEO_UPSCALE_SPACES,
    video_upscale_targets: { "9:16": "2160x3840", "16:9": "3840x2160", "1:1": "2160x2160" },
    camera_motions: Object.keys(CAMERA_MOTION_PROMPTS),
    video_engine_choices: Object.entries(VIDEO_ENGINE_CHOICES).map(([id, label]) => ({ id, label })),
    ai_video_provider_integrated: true,
    ai_video_async_jobs: true,
    ai_video_provider: "Hugging Face ZeroGPU",
    ai_video_model: DEFAULT_HF_VIDEO_SPACES[0],
    ai_video_spaces: DEFAULT_HF_VIDEO_SPACES,
    ai_lipsync_integrated: true,
    lipsync_spaces: ["fffiloni/EchoMimic", "gyrus2/lip-sync-generator", "akin23/SadTalker-API"],
    voiceover_generation_configured: true,
    prompt_enhancer_configured: true,
    voiceover_provider: "Gemini TTS -> NVIDIA Magpie -> HF Indic -> Edge Neural Hindi",
  };
}

const DEVOTIONAL_ROYAL_JEWELRY_SUFFIX =
  "cinematic depth of field, ultra-sharp natural textures on woven silk vastram and filigree antique gold temple jewelry, carved sacred stone temple architecture in atmospheric background, warm volumetric brass diya glow and soft golden sunlight shafts, anatomically accurate body proportions, symmetrical eyes, well-formed natural hands and five-fingered mudras";

const DEVOTIONAL_ASCETIC_TEXTURE_SUFFIX =
  "cinematic depth of field, ultra-sharp natural woven cotton, linen, wood, and earth textures, realistic skin pores and natural lighting, authentic traditional Indian courtyard or forest ashram environment, anatomically accurate body proportions, symmetrical eyes, well-formed natural hands with five fingers";

const DEFAULT_VIDEO_NEGATIVE_PROMPT =
  "extra limbs, extra arms, extra fingers, fused fingers, duplicate characters, double characters, split screen, split panel, collage, cropped head, cropped feet, morphing faces, distorted face, watermark, text overlay";

const DEVOTIONAL_ANATOMY_NEGATIVE =
  "malformed hands, fused fingers, extra fingers, missing fingers, mutated anatomy, extra limbs, distorted face";

function hasAsceticOrNoCrownCue(text: string): boolean {
  const low = text.toLowerCase();
  if (low.includes("mohini") || low.includes("silk saree")) {
    // Scenes featuring Mohini keep rich silk/temple-jewelry texture detail.
    return false;
  }
  return [
    "sudama",
    "सुदामा",
    "torn white dhoti",
    "worn white dhoti",
    "poor brahmin",
    "ascetic brahmin",
    "no crown",
    "no gold",
    "no jewelry",
    "no jewellery",
    "humble cloth",
    "puffed rice",
    "tiger skin",
    "tiger-skin",
    "vyaghra",
    "ash-smeared",
    "tripundra",
    "matted jata",
    "no golden metal crown",
    "bhasmasura",
    "भस्मासुर",
    "lord shiva",
    "mahadev",
    "महादेव",
  ].some((cue) => low.includes(cue));
}

function normalizeImageInputDataUrl(raw: string): string {
  const cleaned = String(raw || "").trim();
  if (!cleaned) return "";
  if (cleaned.startsWith("data:image/") && cleaned.includes(";base64,")) return cleaned;
  if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) return cleaned;
  const mime = cleaned.startsWith("/9j/")
    ? "image/jpeg"
    : cleaned.startsWith("UklGR")
      ? "image/webp"
      : "image/png";
  return `data:${mime};base64,${cleaned}`;
}

function composeStyledPrompt(opts: {
  prompt: string;
  stylePreset: string;
  aspectRatio: string;
  negativePrompt?: string;
  referenceLabels?: string[];
  referenceWeight?: number;
  referenceCount?: number;
}): { fullPrompt: string; mergedNegative: string } {
  const preset = IMAGE_STYLE_PRESETS[opts.stylePreset] || IMAGE_STYLE_PRESETS.photorealistic_mythology;
  const framing =
    opts.aspectRatio === "9:16"
      ? "vertical 9:16 full-frame portrait composition, full-body or wide environmental framing with generous headroom above the head and clear space below feet, subject centered safely inside vertical margins, no awkward waist or foot crop"
      : opts.aspectRatio === "16:9"
        ? "wide 16:9 cinematic composition with full-frame breathing room and balanced foreground-to-background depth"
        : opts.aspectRatio === "4:5"
          ? "4:5 portrait composition with generous headroom and uncropped subject"
          : "1:1 balanced square composition with uncropped subject";
  const weightStr = (opts.referenceWeight ?? 0.75).toFixed(2);
  const refCount = opts.referenceCount || 0;
  let refPrefix = "";
  if (refCount >= 2) {
    const labelStr = opts.referenceLabels?.length ? opts.referenceLabels.join(" and ") : "each character";
    refPrefix = `MULTI-CHARACTER SCENE (${labelStr}): Render ALL characters as clearly separated, distinct individuals in frame with their own distinct face, gender, posture, and attire — never merge outfits or omit any character. `;
  } else if (refCount === 1) {
    const singleLabel = opts.referenceLabels?.[0] ? `${opts.referenceLabels[0]} ` : "";
    refPrefix = `Preserve ONLY the face, complexion, hair/headwear, and canonical costume identity of ${singleLabel}(weight ${weightStr}); completely replace any studio/reference backdrop and neutral standing pose with the exact setting and action below. `;
  }
  const userSubject = opts.prompt.trim();
  const isPhotoStyle = isPhotorealisticPreset(opts.stylePreset);
  const textureSuffix = isPhotoStyle
    ? hasAsceticOrNoCrownCue(userSubject)
      ? DEVOTIONAL_ASCETIC_TEXTURE_SUFFIX
      : DEVOTIONAL_ROYAL_JEWELRY_SUFFIX
    : "clean cohesive composition, consistent character design and color palette, clear expressive faces and five-fingered hands";
  const frameLead = isPhotoStyle
    ? "single continuous undivided camera photograph, one unified focal scene, "
    : opts.stylePreset === "flat_2d_storybook"
      ? "clean single-frame flat 2D storybook illustration, full-body head-to-toe clearly visible with generous headroom above head and ground visible beneath feet, never legs-only or cropped torso, "
      : "single unified illustrated artwork frame, ";
  const fullPrompt = `${refPrefix}${frameLead}${userSubject}, ${framing}, ${preset.suffix}, ${textureSuffix}`;
  const splitPanelNegative = isPhotoStyle
    ? "split screen, split panel, top and bottom panel, diptych, comic panels, storyboard grid, collage"
    : opts.stylePreset === "flat_2d_storybook"
      ? ""
      : "split screen, top and bottom panel, diptych, collage";
  const mergedNegative = [preset.negative, DEVOTIONAL_ANATOMY_NEGATIVE, splitPanelNegative, (opts.negativePrompt || "").trim()]
    .filter(Boolean)
    .join(", ");
  return { fullPrompt, mergedNegative };
}

async function downloadGradioImageBytes(
  base: string,
  spaceId: string,
  out: unknown[],
  token?: string,
): Promise<Uint8Array> {
  const imgUrl = extractGradioFileUrl(base, out?.[0]);
  if (!imgUrl) throw new HfCallError(`${spaceId}: empty Gradio image output`, 502, false);
  const imgResp = await fetch(imgUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!imgResp.ok) {
    throw new HfCallError(
      `${spaceId} image download HTTP ${imgResp.status}`,
      imgResp.status,
      isQuotaOrRateLimitError(imgResp.status),
    );
  }
  const bytes = new Uint8Array(await imgResp.arrayBuffer());
  if (bytes.byteLength < 512) throw new HfCallError(`${spaceId}: image too small`, 502, false);
  const detectedMime = detectImageMime(bytes, "");
  if (!detectedMime) {
    const contentType = imgResp.headers.get("content-type") || "unknown";
    throw new HfCallError(`${spaceId}: invalid non-image response (${contentType})`, 502, false);
  }
  return bytes;
}

async function tryQwenImage(
  env: Env,
  opts: {
    fullPrompt: string;
    aspectRatio: string;
    width: number;
    height: number;
    guidance: number;
    seed: number | null;
    spaces: string[];
    session?: HfRotationSession;
    fallbackUsed: boolean;
  },
): Promise<Record<string, unknown>> {
  const gradioRatio = opts.aspectRatio === "4:5" ? "3:4" : opts.aspectRatio;
  const errors: string[] = [];

  for (const sp of opts.spaces) {
    const base = spaceUrl(sp);
    const isQwen21Turbo = sp.toLowerCase().includes("qwen-image-2-1-turbo") || sp.toLowerCase().includes("qwen-qwen-image-2-1-turbo");
    const isFast = sp.toLowerCase().includes("fast");
    const apiName = isQwen21Turbo ? "generate" : "infer";
    const args = isQwen21Turbo
      ? [opts.fullPrompt, [], opts.seed ?? 108, 1024, gradioRatio]
      : [
          opts.fullPrompt,
          opts.seed ?? 0,
          opts.seed == null,
          gradioRatio,
          isFast ? 1 : Math.max(1, Math.min(10, opts.guidance || 4)),
          isFast ? 8 : 28,
          false,
        ];

    try {
      const { result, tokenIndex } = await callWithHfTokenRotation(
        env,
        async (token) => {
          const out = await runGradioQueueCall(base, apiName, args, token, isQwen21Turbo ? 25_000 : 35_000);
          return await downloadGradioImageBytes(base, sp, out, token);
        },
        true,
        opts.session,
        2,
        42,
      );

      return {
        mime_type: detectImageMime(result, "image/webp"),
        image_data: arrayBufferToBase64(result),
        provider: "Hugging Face Qwen-Image",
        model: sp,
        token_slot: tokenIndex >= 0 ? tokenIndex + 1 : 0,
        fallback_used: opts.fallbackUsed,
        reference_images_used: false,
        image_size: `${opts.width}x${opts.height}`,
      };
    } catch (err) {
      errors.push(`${sp}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(errors.join("; ") || "Qwen-Image ZeroGPU generation failed.");
}

function clampKolorsDimensions(aspectRatio: string, width: number, height: number): [number, number] {
  if (aspectRatio === "9:16") return [576, 1024];
  if (aspectRatio === "16:9") return [1024, 576];
  if (aspectRatio === "1:1") return [1024, 1024];
  if (aspectRatio === "4:5") return [832, 1024];

  const srcW = Math.max(256, Number(width) || 576);
  const srcH = Math.max(256, Number(height) || 1024);
  const scale = Math.min(1, 1024 / Math.max(srcW, srcH));
  const round32 = (v: number) => Math.max(256, Math.min(1024, Math.round((v * scale) / 32) * 32));
  return [round32(srcW), round32(srcH)];
}

function mergeKolorsNegativePrompt(baseNegative?: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of [KOLORS_NEGATIVE_GUARD, baseNegative || ""].join(",").split(",")) {
    const cleaned = part.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  }
  return out.join(", ");
}

async function runKolorsSseQueueCall(
  baseUrl: string,
  apiName: string,
  data: unknown[],
  hfToken?: string,
  timeoutMs = KOLORS_QUEUE_TIMEOUT_MS,
): Promise<unknown[]> {
  const cleanName = apiName.replace(/^\/+/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  try {
    // Step 1: Submit job to Gradio 5 SSE v3 queue
    const submitHeaders: Record<string, string> = { "Content-Type": "application/json" };
    if (hfToken) submitHeaders.Authorization = `Bearer ${hfToken}`;
    const submitResp = await fetch(`${baseUrl}/gradio_api/call/${cleanName}`, {
      method: "POST",
      headers: submitHeaders,
      body: JSON.stringify({ data }),
      signal: controller.signal,
    });
    if (!submitResp.ok) {
      const txt = await submitResp.text().catch(() => "");
      throw new HfCallError(
        `Kolors /call/${cleanName} HTTP ${submitResp.status}: ${txt.slice(0, 140)}`,
        submitResp.status,
        isQuotaOrRateLimitError(submitResp.status, txt),
      );
    }
    const submitJson = (await submitResp.json()) as { event_id?: string };
    if (!submitJson.event_id) {
      throw new HfCallError("Kolors SSE queue submit returned no event_id.", 502, false);
    }

    // Step 2: Stream SSE v3 results until complete/error or strict timeout
    const streamHeaders: Record<string, string> = { Accept: "text/event-stream" };
    if (hfToken) streamHeaders.Authorization = `Bearer ${hfToken}`;
    const sseResp = await fetch(`${baseUrl}/gradio_api/call/${cleanName}/${encodeURIComponent(submitJson.event_id)}`, {
      headers: streamHeaders,
      signal: controller.signal,
    });
    if (!sseResp.ok || !sseResp.body) {
      const txt = await sseResp.text().catch(() => "");
      throw new HfCallError(
        `Kolors SSE stream HTTP ${sseResp.status}: ${txt.slice(0, 140)}`,
        sseResp.status,
        isQuotaOrRateLimitError(sseResp.status, txt),
      );
    }

    reader = sseResp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent = "";
    let currentDataLines: string[] = [];

    const handleEventBlock = (): unknown[] | null => {
      if (!currentEvent && !currentDataLines.length) return null;
      const evtName = currentEvent.trim().toLowerCase();
      const payload = currentDataLines.join("\n").trim();
      currentEvent = "";
      currentDataLines = [];

      if (evtName === "error") {
        const errMsg = (payload || "Kolors SSE queue error").slice(0, 260);
        const isQuota = isQuotaOrRateLimitError(502, errMsg);
        throw new HfCallError(errMsg, isQuota ? 429 : 502, isQuota);
      }
      if (evtName === "complete") {
        if (!payload || payload === "null") {
          throw new HfCallError("Kolors SSE queue completed with empty payload.", 502, false);
        }
        const parsed = JSON.parse(payload) as unknown;
        if (!Array.isArray(parsed)) {
          throw new HfCallError("Kolors SSE queue completed with non-array output.", 502, false);
        }
        return parsed;
      }
      return null;
    };

    while (true) {
      const { value, done } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = done ? "" : (lines.pop() || "");

      for (const rawLine of lines) {
        if (rawLine === "") {
          const completed = handleEventBlock();
          if (completed) return completed;
          continue;
        }
        if (rawLine.startsWith(":")) continue;
        if (rawLine.startsWith("event:")) {
          currentEvent = rawLine.slice(6).trim();
        } else if (rawLine.startsWith("data:")) {
          currentDataLines.push(rawLine.slice(5).trim());
        }
      }

      if (done) {
        const completed = handleEventBlock();
        if (completed) return completed;
        break;
      }
    }

    throw new HfCallError("Kolors SSE queue stream ended before complete event.", 504, false);
  } catch (err) {
    if (err instanceof HfCallError) throw err;
    if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
      // Do not mark token as quota-exhausted on slow queue timeouts so failover stays clean.
      throw new HfCallError(`Kolors SSE queue timed out after ${timeoutMs}ms.`, 504, false);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (reader) {
      await reader.cancel().catch(() => {});
    }
  }
}

async function tryKolorsImage(
  env: Env,
  opts: {
    fullPrompt: string;
    mergedNegative?: string;
    aspectRatio: string;
    width: number;
    height: number;
    guidance: number;
    seed: number | null;
    referenceImages?: string[];
    imageInfluenceScale?: number;
    numInferenceSteps?: number;
    session?: HfRotationSession;
    fallbackUsed: boolean;
  },
): Promise<Record<string, unknown>> {
  const [kolorsW, kolorsH] = clampKolorsDimensions(opts.aspectRatio, opts.width, opts.height);
  const negativePrompt = mergeKolorsNegativePrompt(opts.mergedNegative);
  const seedVal = opts.seed != null ? Math.max(0, Math.min(2_147_483_647, Math.round(opts.seed))) : 0;
  const randomizeSeed = opts.seed == null;
  const guidanceScale = Math.max(0.0, Math.min(10.0, opts.guidance || 5.0));
  const steps = Math.max(10, Math.min(50, Math.round(opts.numInferenceSteps ?? 25)));
  const singleRefRaw = opts.referenceImages?.length === 1 ? opts.referenceImages[0] : "";
  const hasRef = Boolean(singleRefRaw);
  const decodedRef = hasRef ? decodeBase64ImageDataUrl(singleRefRaw) : null;
  const influenceScale = hasRef
    ? Math.max(0.0, Math.min(1.0, opts.imageInfluenceScale ?? 0.65))
    : 0.5;

  const { result, tokenIndex } = await callWithHfTokenRotation(
    env,
    async (token) => {
      let imageArg: Record<string, unknown> | null = null;
      if (decodedRef) {
        const ext = decodedRef.mimeType.includes("jpeg") ? "jpg" : decodedRef.mimeType.includes("webp") ? "webp" : "png";
        const fileName = `kolors_ref.${ext}`;
        const uploadedPath = await uploadBytesToGradio(KOLORS_BASE_URL, decodedRef.bytes, decodedRef.mimeType, fileName, token);
        imageArg = {
          path: uploadedPath,
          url: `${KOLORS_BASE_URL}/gradio_api/file=${uploadedPath}`,
          mime_type: decodedRef.mimeType,
          orig_name: fileName,
          is_stream: false,
          meta: { _type: "gradio.FileData" },
        };
      }
      // Verified live /config & /gradio_api/info order on https://kwai-kolors-kolors.hf.space (fn_index=2, api_name="infer"):
      // [prompt, ip_adapter_image, ip_adapter_scale, negative_prompt, seed, randomize_seed, width, height, guidance_scale, num_inference_steps]
      const args = [
        opts.fullPrompt,
        imageArg,
        influenceScale,
        negativePrompt,
        seedVal,
        randomizeSeed,
        kolorsW,
        kolorsH,
        guidanceScale,
        steps,
      ];
      const out = await runKolorsSseQueueCall(KOLORS_BASE_URL, KOLORS_API_NAME, args, token, KOLORS_QUEUE_TIMEOUT_MS);
      return await downloadGradioImageBytes(KOLORS_BASE_URL, KOLORS_SPACE_ID, out, token);
    },
    true,
    opts.session,
    2,
    42,
  );

  return {
    mime_type: detectImageMime(result, "image/webp"),
    image_data: arrayBufferToBase64(result),
    provider: "Hugging Face Kolors",
    model: KOLORS_SPACE_ID,
    token_slot: tokenIndex >= 0 ? tokenIndex + 1 : 0,
    fallback_used: opts.fallbackUsed,
    reference_images_used: hasRef,
    image_size: `${kolorsW}x${kolorsH}`,
  };
}

async function tryQwenImageEdit(
  env: Env,
  opts: {
    fullPrompt: string;
    aspectRatio: string;
    referenceImages: string[];
    referenceLabels?: string[];
    width: number;
    height: number;
    guidance: number;
    seed: number | null;
    session?: HfRotationSession;
    fallbackUsed: boolean;
  },
): Promise<Record<string, unknown>> {
  if (!opts.referenceImages.length) {
    throw new Error("Reference image is required for Qwen-Image-Edit.");
  }
  const gradioRatio = opts.aspectRatio === "4:5" ? "3:4" : opts.aspectRatio;
  const decodedRefs = opts.referenceImages.slice(0, 4).map((ref) => decodeBase64ImageDataUrl(ref));
  const cleanLabels = (opts.referenceLabels || []).map((l) => String(l || "").trim()).filter(Boolean);
  const primaryLabel = cleanLabels[0] || "this character";
  const allLabels = cleanLabels.length >= 2 ? cleanLabels.join(" and ") : primaryLabel;
  const editPrompt =
    decodedRefs.length >= 2
      ? `Preserve ONLY the exact facial identity, complexion, hair/headwear, and canonical costume of EACH referenced character (${allLabels}) from their portraits while placing ALL referenced characters as clearly separated distinct individuals in a COMPLETELY NEW dynamic pose, framing, and brand-new environment matching the scene below (DO NOT keep neutral studio backdrops, static standing poses, or merge outfits): ${opts.fullPrompt}`
      : `Preserve ONLY the exact facial identity, skin tone, hair/headwear, and canonical costume of ${primaryLabel} from the reference portrait, while placing them in a COMPLETELY NEW dynamic pose, framing, and brand-new environment matching the scene below (DO NOT keep the neutral/studio/previous backdrop or static standing pose from the reference): ${opts.fullPrompt}`;
  const candidateSpaces =
    decodedRefs.length >= 2
      ? DEFAULT_QWEN_IMAGE_EDIT_SPACES.filter((s) => {
          const lower = s.toLowerCase();
          return (
            lower.includes("qwen-image-2-1-turbo") ||
            lower.includes("qwen-qwen-image-2-1-turbo") ||
            lower.includes("qwen-image-edit-2511")
          );
        })
      : DEFAULT_QWEN_IMAGE_EDIT_SPACES;
  const errors: string[] = [];

  for (const sp of candidateSpaces) {
    const base = spaceUrl(sp);
    const spLower = sp.toLowerCase();
    const isQwen21Turbo = spLower.includes("qwen-image-2-1-turbo") || spLower.includes("qwen-qwen-image-2-1-turbo");
    const isQwenEdit2511 = spLower.includes("qwen-image-edit-2511");
    try {
      const { result, tokenIndex } = await callWithHfTokenRotation(
        env,
        async (token) => {
          const uploadList = isQwen21Turbo || isQwenEdit2511 ? decodedRefs : decodedRefs.slice(0, 1);
          const uploadedFileDatas = [];
          for (let i = 0; i < uploadList.length; i += 1) {
            const ref = uploadList[i];
            const ext = ref.mimeType.includes("jpeg") ? "jpg" : ref.mimeType.includes("webp") ? "webp" : "png";
            const fileName = `ref_character_${i}.${ext}`;
            const uploadedPath = await uploadBytesToGradio(base, ref.bytes, ref.mimeType, fileName, token);
            uploadedFileDatas.push({
              path: uploadedPath,
              url: `${base}/gradio_api/file=${uploadedPath}`,
              mime_type: ref.mimeType,
              orig_name: fileName,
              is_stream: false,
              meta: { _type: "gradio.FileData" as const },
            });
          }
          const galleryPayload = uploadedFileDatas.map((fd, i) => ({
            image: fd,
            caption: opts.referenceLabels?.[i]?.trim() || null,
          }));
          const apiName = isQwen21Turbo ? "generate" : "infer";
          const args = isQwen21Turbo
            ? [
                editPrompt,
                galleryPayload,
                opts.seed ?? 108,
                1024,
                gradioRatio,
              ]
            : isQwenEdit2511
              ? [
                  // Verified /gradio_api/info contract on Qwen/Qwen-Image-Edit-2511
                  galleryPayload,
                  editPrompt,
                  opts.seed ?? 0,
                  opts.seed == null,
                  Math.max(1, Math.min(10, opts.guidance || 4)),
                  28,
                  Math.max(256, Math.min(2048, opts.height || 1024)),
                  Math.max(256, Math.min(2048, opts.width || 1024)),
                  false,
                ]
              : [
                  uploadedFileDatas[0],
                  editPrompt,
                  opts.seed ?? 0,
                  opts.seed == null,
                  Math.max(1, Math.min(10, opts.guidance || 4)),
                  28,
                  false,
                ];
          const out = await runGradioQueueCall(base, apiName, args, token, 40_000);
          // Unwrap Gallery list[{image: FileData, caption}] outputs locally without modifying hfPool.ts
          const firstItem = Array.isArray(out?.[0]) ? out[0][0] : out?.[0];
          const unwrapped =
            firstItem && typeof firstItem === "object" && "image" in (firstItem as Record<string, unknown>)
              ? (firstItem as Record<string, unknown>).image
              : firstItem;
          return await downloadGradioImageBytes(base, sp, [unwrapped], token);
        },
        true,
        opts.session,
        3,
        42,
      );

      return {
        mime_type: detectImageMime(result, "image/webp"),
        image_data: arrayBufferToBase64(result),
        provider: "Hugging Face Qwen-Image-Edit",
        model: sp,
        token_slot: tokenIndex >= 0 ? tokenIndex + 1 : 0,
        fallback_used: opts.fallbackUsed,
        reference_images_used: true,
        image_size: `${opts.width}x${opts.height}`,
      };
    } catch (err) {
      errors.push(`${sp}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(errors.join("; ") || "Qwen-Image-Edit ZeroGPU generation failed.");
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
          if (resp.status === 404 || resp.status === 401) break;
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

async function tryHfFluxImage(
  env: Env,
  opts: {
    fullPrompt: string;
    aspectRatio: string;
    guidance: number;
    seed: number | null;
    spacesOverride?: string[];
    session?: HfRotationSession;
    fallbackUsed: boolean;
  },
): Promise<Record<string, unknown>> {
  const dims: Record<string, [number, number]> = {
    "1:1": [1024, 1024],
    "9:16": [768, 1344],
    "4:5": [896, 1120],
    "16:9": [1344, 768],
  };
  const [w, h] = dims[opts.aspectRatio] || [768, 1344];
  const errors: string[] = [];
  const spaces = opts.spacesOverride?.length ? opts.spacesOverride : DEFAULT_HF_FLUX_SPACES;

  for (const sp of spaces) {
    const base = spaceUrl(sp);
    const isMergedFast = sp.toLowerCase().includes("merged");
    const steps = isMergedFast ? 8 : 20;
    const gScale = Math.max(1, Math.min(3.5, opts.guidance || 3.5));
    const fluxPrompt = `${opts.fullPrompt}. Natural matte skin texture, visible fine pores and subtle film grain. Avoid plastic skin, glossy skin, waxy skin, airbrushed skin, and CGI sheen.`;
    const args = [fluxPrompt, opts.seed ?? 0, opts.seed == null, w, h, gScale, steps];
    try {
      const { result, tokenIndex } = await callWithHfTokenRotation(
        env,
        async (token) => {
          const out = await runGradioQueueCall(base, "infer", args, token, 35_000);
          return await downloadGradioImageBytes(base, sp, out, token);
        },
        true,
        opts.session,
        2,
        42,
      );
      return {
        mime_type: detectImageMime(result, "image/webp"),
        image_data: arrayBufferToBase64(result),
        provider: "Hugging Face FLUX.1-dev",
        model: sp,
        token_slot: tokenIndex >= 0 ? tokenIndex + 1 : 0,
        fallback_used: opts.fallbackUsed,
        reference_images_used: false,
        image_size: `${w}x${h}`,
      };
    } catch (err) {
      errors.push(`${sp}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(errors.join("; ") || "HF ZeroGPU FLUX.1-dev generation failed.");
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
    modelsOverride?: string[];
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
  const envModels = splitKeyList(env.GEMINI_IMAGE_MODELS);
  const models = opts.modelsOverride?.length
    ? opts.modelsOverride
    : envModels.length
      ? envModels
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

const CF_BACKUP_QUALITY_PROMPT_SUFFIX =
  "authentic natural skin texture, sacred Indian cinematic realism, clean borderless artwork, no text, no watermark, no signature, no 3D render plastic look";

async function extractCfAiImageResult(
  result: unknown,
  model: string,
  width: number,
  height: number,
  fallbackUsed: boolean,
  referenceImagesUsed: boolean,
): Promise<Record<string, unknown> | null> {
  if (result && typeof result === "object" && "image" in result && typeof (result as { image?: unknown }).image === "string") {
    const b64 = (result as { image: string }).image;
    const bytes = base64ToUint8Array(b64);
    return {
      mime_type: detectImageMime(bytes, "image/png"),
      image_data: b64,
      provider: "Cloudflare Workers AI",
      model,
      fallback_used: fallbackUsed,
      reference_images_used: referenceImagesUsed,
      image_size: `${width}x${height}`,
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
        fallback_used: fallbackUsed,
        reference_images_used: referenceImagesUsed,
        image_size: `${width}x${height}`,
      };
    }
  }
  return null;
}

async function runCloudflareFlux2Dev(
  env: Env,
  opts: {
    cfPrompt: string;
    width: number;
    height: number;
    decodedRefs: Array<{ bytes: Uint8Array; mimeType: string; b64: string }>;
    fallbackUsed: boolean;
  },
): Promise<Record<string, unknown>> {
  const form = new FormData();
  form.append("prompt", opts.cfPrompt);
  form.append("width", String(opts.width));
  form.append("height", String(opts.height));
  form.append("steps", "20");
  opts.decodedRefs.forEach((d, idx) => {
    const ext = d.mimeType.includes("jpeg") ? "jpg" : d.mimeType.includes("webp") ? "webp" : "png";
    form.append(`input_image_${idx}`, new Blob([d.bytes], { type: d.mimeType }), `ref_${idx}.${ext}`);
  });
  const formReq = new Request("https://workers-ai.local/multipart", { method: "POST", body: form });
  const res = (await env.AI!.run("@cf/black-forest-labs/flux-2-dev" as keyof AiModels, {
    multipart: {
      body: formReq.body as unknown as object,
      contentType: formReq.headers.get("content-type") || "multipart/form-data",
    },
  } as never)) as unknown;
  const parsed = await extractCfAiImageResult(
    res,
    "@cf/black-forest-labs/flux-2-dev",
    opts.width,
    opts.height,
    opts.fallbackUsed,
    opts.decodedRefs.length > 0,
  );
  if (!parsed) throw new Error("@cf/black-forest-labs/flux-2-dev: empty response");
  return parsed;
}

async function tryCloudflareWorkersAiImage(
  env: Env,
  opts: {
    fullPrompt: string;
    mergedNegative?: string;
    width: number;
    height: number;
    referenceImages?: string[];
    fallbackUsed: boolean;
  },
) {
  const errors: string[] = [];
  const hasRefs = Boolean(opts.referenceImages && opts.referenceImages.length > 0);
  const cfPrompt = hasRefs
    ? `Preserve the exact face, facial structure, eyes, tilak, crown, jewelry, and identity from the reference image: ${opts.fullPrompt}, ${CF_BACKUP_QUALITY_PROMPT_SUFFIX}`
    : `${opts.fullPrompt}, ${CF_BACKUP_QUALITY_PROMPT_SUFFIX}`;

  if (hasRefs) {
    if (!env.AI) {
      throw new Error("Cloudflare Workers AI binding unavailable for reference image-to-image.");
    }
    const decodedRefs = opts.referenceImages!.slice(0, 4).map((ref) => decodeBase64ImageDataUrl(ref));
    try {
      return await runCloudflareFlux2Dev(env, {
        cfPrompt,
        width: opts.width,
        height: opts.height,
        decodedRefs,
        fallbackUsed: opts.fallbackUsed,
      });
    } catch (err) {
      errors.push(`@cf/black-forest-labs/flux-2-dev: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      const primaryRef = decodedRefs[0];
      const img2imgInput = {
        prompt: cfPrompt,
        negative_prompt: opts.mergedNegative || "deformed face, wrong identity, watermark, text",
        image_b64: primaryRef.b64,
        strength: 0.55,
        guidance: 7.5,
        num_steps: 20,
      };
      const res = (await env.AI.run("@cf/runwayml/stable-diffusion-v1-5-img2img" as keyof AiModels, img2imgInput as never)) as unknown;
      const parsed = await extractCfAiImageResult(
        res,
        "@cf/runwayml/stable-diffusion-v1-5-img2img",
        opts.width,
        opts.height,
        opts.fallbackUsed,
        true,
      );
      if (parsed) return parsed;
      errors.push("@cf/runwayml/stable-diffusion-v1-5-img2img: empty response");
    } catch (err) {
      errors.push(`@cf/runwayml/stable-diffusion-v1-5-img2img: ${err instanceof Error ? err.message : String(err)}`);
    }

    throw new Error(errors.join("; ") || "Cloudflare reference image-to-image generation failed.");
  }

  const models = env.CLOUDFLARE_IMAGE_MODEL
    ? [env.CLOUDFLARE_IMAGE_MODEL.trim(), ...DEFAULT_CLOUDFLARE_IMAGE_MODELS]
    : DEFAULT_CLOUDFLARE_IMAGE_MODELS;

  if (env.AI) {
    for (const model of models) {
      try {
        if (model.includes("flux-2-dev")) {
          return await runCloudflareFlux2Dev(env, {
            cfPrompt,
            width: opts.width,
            height: opts.height,
            decodedRefs: [],
            fallbackUsed: opts.fallbackUsed,
          });
        }
        const input = model.includes("flux-1-schnell")
          ? { prompt: cfPrompt, steps: 8 }
          : { prompt: cfPrompt, width: Math.min(1024, opts.width), height: Math.min(1024, opts.height) };
        const result = (await env.AI.run(model as keyof AiModels, input as never)) as unknown;
        const parsed = await extractCfAiImageResult(result, model, opts.width, opts.height, opts.fallbackUsed, false);
        if (parsed) return parsed;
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
        const restBody = model.includes("flux-1-schnell")
          ? { prompt: cfPrompt, steps: 8 }
          : { prompt: cfPrompt, width: Math.min(1024, opts.width), height: Math.min(1024, opts.height) };
        const resp = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accId}/ai/run/${model}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify(restBody),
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
    kolors: "kolors",
    "kwai-kolors": "kolors",
    "kwai-kolors/kolors": "kolors",
    "qwen-image": "qwen_image",
    "qwen-image-2512": "qwen_image_2512",
    nvidia_nim: "nvidia",
    cloudflare_flux: "cloudflare",
    cloudflare_flux2: "flux2",
    flux_2: "flux2",
    pollinations_flux: "pollinations",
  };
  const choice = choiceMap[rawChoice] || rawChoice;
  const guidance = typeof body.guidance === "number" ? body.guidance : 4.5;
  const negativePrompt = String(body.negative_prompt || "");
  const seed = typeof body.seed === "number" ? body.seed : null;
  const rawRefs: string[] = [];
  if (Array.isArray(body.reference_images)) {
    for (const item of body.reference_images) {
      const normalized = normalizeImageInputDataUrl(String(item || ""));
      if (normalized) rawRefs.push(normalized);
    }
  }
  if (!rawRefs.length && typeof body.reference_image === "string") {
    const normalized = normalizeImageInputDataUrl(body.reference_image);
    if (normalized) rawRefs.push(normalized);
  }
  if (!rawRefs.length && typeof body.image_base64 === "string") {
    const normalized = normalizeImageInputDataUrl(body.image_base64);
    if (normalized) rawRefs.push(normalized);
  }
  const referenceImages = rawRefs;
  const referenceLabels = Array.isArray(body.reference_labels) ? body.reference_labels.map(String) : [];
  const referenceWeight = typeof body.reference_weight === "number" ? body.reference_weight : 0.75;

  const [width, height] = ASPECT_RATIO_DIMENSIONS[aspectRatio] || [720, 1280];
  const { fullPrompt, mergedNegative } = composeStyledPrompt({
    prompt,
    stylePreset,
    aspectRatio,
    negativePrompt,
    referenceLabels,
    referenceWeight,
    referenceCount: referenceImages.length,
  });

  const nvidiaReady = splitKeyList(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY).length > 0 && !referenceImages.length;
  const geminiReady = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY).length > 0;
  const hfReady = getMergedHfTokens(env).length > 0;
  const cfReady = Boolean(env.AI || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN));
  const hfSession = createHfRotationSession();

  const hasSingleRef = referenceImages.length === 1;
  const hasMultiRef = referenceImages.length >= 2;
  const hasAnyRef = hasSingleRef || hasMultiRef;
  const runners: Array<[string, (fb: boolean) => Promise<Record<string, unknown>>]> = [];
  const addKolors = () =>
    !hasMultiRef &&
    hfReady &&
    runners.push([
      "Kolors (HF SSE v3)",
      (fb) =>
        tryKolorsImage(env, {
          fullPrompt,
          mergedNegative,
          aspectRatio,
          width,
          height,
          guidance,
          seed,
          referenceImages: hasSingleRef ? referenceImages : [],
          imageInfluenceScale: hasSingleRef ? referenceWeight : undefined,
          session: hfSession,
          fallbackUsed: fb,
        }),
    ]);
  const addQwen = (spaces = DEFAULT_QWEN_IMAGE_SPACES) =>
    (!referenceImages.length || hasMultiRef) &&
    runners.push(["Qwen-Image (HF ZeroGPU)", (fb) => tryQwenImage(env, { fullPrompt, aspectRatio, width, height, guidance, seed, spaces, session: hfSession, fallbackUsed: fb })]);
  const addQwenEdit = () =>
    hasAnyRef &&
    runners.push(["Qwen-Image-Edit (HF ZeroGPU)", (fb) => tryQwenImageEdit(env, { fullPrompt, aspectRatio, referenceImages, referenceLabels, width, height, guidance, seed, session: hfSession, fallbackUsed: fb })]);
  const addNvidia = () =>
    nvidiaReady &&
    runners.push(["NVIDIA NIM", (fb) => tryNvidiaImage(env, { fullPrompt, mergedNegative, aspectRatio, seed, fallbackUsed: fb })]);
  const addHfFlux = (spacesOverride?: string[]) =>
    (!referenceImages.length || hasMultiRef) &&
    runners.push(["FLUX.1-dev (HF ZeroGPU)", (fb) => tryHfFluxImage(env, { fullPrompt, aspectRatio, guidance, seed, spacesOverride, session: hfSession, fallbackUsed: fb })]);
  const addImagen3 = () =>
    geminiReady &&
    !referenceImages.length &&
    runners.push([
      "Google Imagen 3",
      (fb) => tryGeminiImage(env, { fullPrompt, mergedNegative, width, height, aspectRatio, referenceImages, modelsOverride: DEFAULT_IMAGEN3_MODELS, fallbackUsed: fb }),
    ]);
  const addGeminiSafety = () =>
    geminiReady &&
    runners.push([
      "Google Gemini Image",
      (fb) => tryGeminiImage(env, { fullPrompt, mergedNegative, width, height, aspectRatio, referenceImages, modelsOverride: DEFAULT_GEMINI_SAFETY_IMAGE_MODELS, fallbackUsed: fb }),
    ]);
  const addCfFlux2 = () =>
    cfReady &&
    runners.push([
      "Cloudflare FLUX.2-dev (Fallback 2)",
      (fb) =>
        tryCloudflareWorkersAiImage(
          { ...env, CLOUDFLARE_IMAGE_MODEL: "@cf/black-forest-labs/flux-2-dev" },
          { fullPrompt, mergedNegative, width, height, referenceImages, fallbackUsed: fb },
        ),
    ]);
  const addCf = () =>
    cfReady &&
    runners.push([
      referenceImages.length ? "Cloudflare Workers AI (Ref Edit)" : "Cloudflare Workers AI",
      (fb) => tryCloudflareWorkersAiImage(env, { fullPrompt, mergedNegative, width, height, referenceImages, fallbackUsed: fb }),
    ]);
  const addPol = () =>
    !referenceImages.length &&
    runners.push(["Pollinations AI", (fb) => tryPollinationsImage(env, { fullPrompt, width, height, seed, fallbackUsed: fb })]);

  if (choice === "flux2") {
    runners.push(["Cloudflare FLUX.2-dev (Cinematic)", (fb) => tryCloudflareWorkersAiImage(
      { ...env, CLOUDFLARE_IMAGE_MODEL: "@cf/black-forest-labs/flux-2-dev" },
      { fullPrompt, mergedNegative, width, height, referenceImages, fallbackUsed: fb },
    )]);
  } else if (choice === "cloudflare") {
    addCf();
  } else if (choice === "pollinations") {
    addPol();
  } else if (choice === "kolors") {
    if (hasAnyRef) {
      if (hasSingleRef && hfReady) addKolors();
      if (hfReady) addQwenEdit();
      addCfFlux2();
      addGeminiSafety();
      if (hasMultiRef && hfReady) addQwen(DEFAULT_QWEN_IMAGE_SPACES);
    } else {
      if (hfReady) addKolors();
      if (hfReady) addQwen(DEFAULT_QWEN_IMAGE_SPACES);
      addCfFlux2();
      addNvidia();
      addImagen3();
      addGeminiSafety();
      if (hfReady) addHfFlux(["black-forest-labs/FLUX.1-dev"]);
    }
  } else if (choice === "nvidia") {
    addNvidia();
    if (hfReady) {
      if (hasAnyRef) addQwenEdit();
      else addQwen(["Qwen/Qwen-Image", "Qwen/Qwen-Image-2512", "multimodalart/Qwen-Image-Fast"]);
    }
    if (hfReady) addHfFlux(["black-forest-labs/FLUX.1-dev"]);
    addGeminiSafety();
    addCf();
  } else if (choice === "gemini_imagen") {
    addGeminiSafety();
    addImagen3();
    if (hfReady) {
      if (hasAnyRef) addQwenEdit();
      else addQwen(["Qwen/Qwen-Image", "Qwen/Qwen-Image-2512", "multimodalart/Qwen-Image-Fast"]);
    }
    addCf();
  } else if (choice === "qwen_image_2512") {
    if (hasAnyRef) {
      addCf();
      addGeminiSafety();
      if (hfReady) addQwenEdit();
      if (hasMultiRef) addQwen(["Qwen/Qwen-Image-2512", "Qwen/Qwen-Image"]);
    } else {
      addQwen(["Qwen/Qwen-Image-2512", "Qwen/Qwen-Image", "multimodalart/Qwen-Image-Fast"]);
      if (hfReady) addHfFlux(["black-forest-labs/FLUX.1-dev"]);
      addGeminiSafety();
      addCf();
    }
  } else if (choice === "qwen_image") {
    if (hasAnyRef) {
      addCf();
      addGeminiSafety();
      if (hfReady) addQwenEdit();
      if (hasMultiRef) addQwen(DEFAULT_QWEN_IMAGE_SPACES);
    } else {
      addQwen(DEFAULT_QWEN_IMAGE_SPACES);
      addCfFlux2();
      addGeminiSafety();
      if (hfReady) addHfFlux(["black-forest-labs/FLUX.1-dev"]);
    }
  } else {
    // Auto High-Quality Priority:
    // - 1+ Character Ref: 1) Cloudflare FLUX.2-dev Ref Edit -> 2) Gemini Image -> 3) Qwen-Image-Edit-2511 (single ref) -> 4) Qwen/FLUX text safety net
    // - Text-only: Primary) Kolors (HF SSE v3) -> Fallback 1) Qwen Image 2.1 Turbo -> Fallback 2) Cloudflare FLUX.2-dev -> NVIDIA NIM -> Imagen 3 / Gemini Image -> FLUX.1-dev (lowered, anti-plastic defaults)
    if (hasAnyRef) {
      addCf();
      addGeminiSafety();
      if (hfReady) addQwenEdit();
      if (hasMultiRef && hfReady) addQwen(DEFAULT_QWEN_IMAGE_SPACES);
      if (hasMultiRef && hfReady) addHfFlux(["black-forest-labs/FLUX.1-dev"]);
    } else {
      if (hfReady) addKolors();
      if (hfReady) addQwen(DEFAULT_QWEN_IMAGE_SPACES);
      addCfFlux2();
      addNvidia();
      addImagen3();
      addGeminiSafety();
      if (hfReady) addHfFlux(["black-forest-labs/FLUX.1-dev"]);
    }
  }

  const errors: string[] = [];
  for (let i = 0; i < runners.length; i += 1) {
    const [label, run] = runners[i];
    try {
      const res = await run(i > 0);
      let rawB64 = String(res.image_data || "").trim();
      let mime = String(res.mime_type || "image/png").trim();
      const dataUrlPrefix = rawB64.match(/^data:([^;]+);base64,(.+)$/i);
      if (dataUrlPrefix) {
        mime = dataUrlPrefix[1].trim();
        rawB64 = dataUrlPrefix[2].trim();
      }
      if (rawB64.length < 128) {
        throw new Error(`${label}: returned empty or truncated image payload`);
      }
      const decodedBytes = base64ToUint8Array(rawB64);
      const magicMime = detectImageMime(decodedBytes, "");
      if (!magicMime) {
        throw new Error(`${label}: returned non-image binary payload`);
      }
      if (!mime.startsWith("image/")) {
        mime = magicMime;
      }
      return {
        ...res,
        mime_type: mime,
        image_data: rawB64,
        style_preset: stylePreset,
        seed,
        model_choice: choice,
        reference_images_dropped: hasAnyRef && !Boolean(res.reference_images_used),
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
  const mode = String(body.mode || "image").trim().toLowerCase();
  const stylePreset = String(body.style_preset || "photorealistic_mythology");
  const aspectRatio = String(body.aspect_ratio || "9:16");
  const language = String(body.language || "Hindi");
  const preset = IMAGE_STYLE_PRESETS[stylePreset] || IMAGE_STYLE_PRESETS.photorealistic_mythology;
  const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);

  if (mode === "narration" || mode === "animation") {
    const defaultCamAngle = `full-body ${aspectRatio} eye-level wide`;
    if (keys.length) {
      const sysPrompt = mode === "narration"
        ? `Polish this devotional story narration/dialogue line in ${language} (keep the exact same language and script, e.g. Devanagari Hindi) so it sounds deeply expressive, natural, crisp, and emotionally engaging for AI voiceover without inflating word count by more than 15%. Preserve any speaker prefix like "कृष्ण:" or "सुदामा:" exactly. Return strict JSON only: {"enhanced_prompt":"polished spoken line"}.`
        : `Expand this short image-to-video motion/animation prompt into a structured spec strictly framed for ${aspectRatio}. Return strict JSON only with keys: {"enhanced_prompt":"25-60 word smooth English kinetic motion prompt", "motion_prompt":"same motion prompt", "camera_angle":"concise ${aspectRatio} shot angle e.g. full-body ${aspectRatio} low-angle wide", "subject_count":1, "negative_prompt":"${DEFAULT_VIDEO_NEGATIVE_PROMPT}"}.`;
      for (const model of DEFAULT_GEMINI_ENHANCE_MODELS) {
        for (const apiKey of keys) {
          try {
            const resp = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  contents: [{ role: "user", parts: [{ text: `${sysPrompt}\n\nINPUT: ${cleaned}` }] }],
                  generationConfig: { temperature: 0.55, responseMimeType: "application/json" },
                }),
              },
            );
            if (!resp.ok) {
              if (resp.status === 400 || resp.status === 404) break;
              continue;
            }
            const data = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
            const rawText = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
            const parsed = JSON.parse(rawText) as Record<string, unknown>;
            const enhanced = String(parsed.enhanced_prompt || parsed.motion_prompt || "").trim();
            if (enhanced) {
              if (mode === "animation") {
                const subCountRaw = Number(parsed.subject_count);
                return {
                  original_prompt: cleaned,
                  enhanced_prompt: enhanced,
                  motion_prompt: String(parsed.motion_prompt || enhanced).trim(),
                  camera_angle: String(parsed.camera_angle || defaultCamAngle).trim(),
                  subject_count: Number.isFinite(subCountRaw) && subCountRaw >= 1 ? Math.min(8, Math.round(subCountRaw)) : 1,
                  negative_prompt: String(parsed.negative_prompt || DEFAULT_VIDEO_NEGATIVE_PROMPT).trim(),
                  mode,
                  provider: "Gemini",
                  model,
                };
              }
              return {
                original_prompt: cleaned,
                enhanced_prompt: enhanced,
                mode,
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
    if (mode === "animation") {
      const motionOut = `${cleaned}. Gentle natural breathing, subtle expressive gaze, softly swaying garments and drifting ambient particles with smooth forward camera parallax.`;
      return {
        original_prompt: cleaned,
        enhanced_prompt: motionOut,
        motion_prompt: motionOut,
        camera_angle: defaultCamAngle,
        subject_count: 1,
        negative_prompt: DEFAULT_VIDEO_NEGATIVE_PROMPT,
        mode,
        provider: "Builtin Prompt Enhancer",
        model: "sanatan-template-enhancer",
      };
    }
    return {
      original_prompt: cleaned,
      enhanced_prompt: cleaned,
      mode,
      provider: "Builtin Prompt Enhancer",
      model: "sanatan-template-enhancer",
    };
  }

  const isPhotoStyle = isPhotorealisticPreset(stylePreset);
  if (keys.length) {
    const framingGuard = isPhotoStyle
      ? `Enforce ONE clear unobstructed visual moment in a single continuous undivided photograph (never split panels, top/bottom diptychs, or two sequential actions in one image; keep any active climax character's face and raised arm/hand clearly unobstructed in front of light). Include rich cinematic depth, sharp natural textures on silk vastram and filigree antique gold temple jewelry, authentic setting details, warm volumetric light, and strict anatomical precision with exactly two arms per human/deity character unless explicitly requested otherwise, plus well-formed natural hands and five-fingered mudras. `
      : `Keep ONE clear unobstructed visual moment in the exact "${preset.label}" art style (${stylePreset === "flat_2d_storybook" ? "clean flat 2D storybook/comic illustration, crisp ink outlines, warm flat cel-shading, NO photorealism" : "cohesive illustrated medium, NO live-action photorealism"}), preserving clear expressive faces, consistent character design, exactly two arms per character unless requested otherwise, and five-fingered hands. `;
    const negRule = isPhotoStyle
      ? "must exclude extra arms, four arms, malformed hands, extra fingers, distorted anatomy, cropped face/head, split panel, split screen, diptych, collage"
      : "must exclude photorealistic live-action photo, 3D CGI, extra arms, four arms, malformed hands, extra fingers, distorted anatomy, cropped face/head, text, watermark";
    const systemPrompt =
      `Expand the user's short sacred/cinematic scene idea (${language}) into a vivid English image generation prompt while STRICTLY preserving every character appearance lock, skin complexion, ash/tilak/crescent details, location/setting, and specific action pose described in the user idea (never drop or contradict CHARACTER APPEARANCE LOCK traits or location cues). ` +
      `Style: ${preset.label} (${preset.suffix}). Aspect ratio: ${aspectRatio}. ` +
      framingGuard +
      `Return strict JSON only with keys: enhanced_prompt (75-165 words), negative_prompt (${negRule}), camera_hint, lighting_notes.`;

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
  const suffix = hasAsceticOrNoCrownCue(cleaned) ? DEVOTIONAL_ASCETIC_TEXTURE_SUFFIX : DEVOTIONAL_ROYAL_JEWELRY_SUFFIX;
  return {
    original_prompt: cleaned,
    enhanced_prompt: `${cleaned}, captured in ${ratioDesc} in ${preset.label} style: ${preset.suffix}, ${suffix}.`,
    negative_prompt: `${preset.negative}, ${DEVOTIONAL_ANATOMY_NEGATIVE}`,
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
  part_label?: string;
  status: "queued" | "running" | "succeeded" | "failed";
  progress_message: string;
  error: string;
  provider: string;
  model: string;
  video_engine: string;
  space_id: string;
  candidate_spaces?: string[];
  candidate_index?: number;
  space_failed_slots?: number[];
  needs_resume?: boolean;
  stale_resumes?: number;
  full_motion?: string;
  camera_angle?: string;
  subject_count?: number;
  negative_prompt?: string;
  target_width?: number;
  target_height?: number;
  source_kv_key?: string;
  queue_mode?: "queue" | "call";
  token_index?: number;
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

const ANIM_JOB_TTL_SECONDS = 1800;
const ANIM_POLL_TIMEOUT_MS = 45_000;

function extractImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) return { width, height };
  }
  if (bytes.byteLength >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.byteLength) {
      if (bytes[i] !== 0xff) break;
      const marker = bytes[i + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        const height = (bytes[i + 5] << 8) | bytes[i + 6];
        const width = (bytes[i + 7] << 8) | bytes[i + 8];
        if (width > 0 && height > 0) return { width, height };
        break;
      }
      const segLen = (bytes[i + 2] << 8) | bytes[i + 3];
      if (segLen < 2) break;
      i += 2 + segLen;
    }
  }
  if (
    bytes.byteLength >= 30 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width > 0 && height > 0) return { width, height };
    }
    if (chunk === "VP8 ") {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    }
    if (chunk === "VP8L") {
      const b = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      const width = (b & 0x3fff) + 1;
      const height = ((b >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
    }
  }
  return null;
}

function resolveTargetVideoDimensions(bytes: Uint8Array, aspectHint?: unknown): { width: number; height: number } {
  const dims = extractImageDimensions(bytes);
  if (dims) {
    const ratio = dims.width / dims.height;
    if (ratio < 0.85) return { width: 512, height: 896 };
    if (ratio > 1.15) return { width: 896, height: 512 };
    return { width: 704, height: 704 };
  }
  const hint = String(aspectHint || "").trim();
  if (hint === "9:16" || hint === "4:5") return { width: 512, height: 896 };
  if (hint === "1:1") return { width: 704, height: 704 };
  return { width: 896, height: 512 };
}

function buildDynamicAnimationPrompt(
  motionPrompt: string,
  cameraMotion: string,
  motionStrength: number,
  cameraAngle?: string,
  subjectCount?: number,
): string {
  const baseMotion = String(motionPrompt || "gentle devotional temple lighting motion").trim();
  const camLine = CAMERA_MOTION_PROMPTS[cameraMotion] || CAMERA_MOTION_PROMPTS.dolly_push_in;
  const combinedLower = `${baseMotion} ${camLine}`.toLowerCase();
  const livingCues: string[] = [];
  if (!combinedLower.includes("breath")) livingCues.push("natural subtle breathing rhythm");
  if (!combinedLower.includes("hair") && !combinedLower.includes("cloth") && !combinedLower.includes("garment")) {
    livingCues.push("wind-blown hair locks and flowing silk garments");
  }
  if (!combinedLower.includes("eye") && !combinedLower.includes("blink") && !combinedLower.includes("gaze")) {
    livingCues.push("gentle expressive blinking and serene eye movement");
  }
  if (!combinedLower.includes("particle") && !combinedLower.includes("snow") && !combinedLower.includes("aura") && !combinedLower.includes("diya")) {
    livingCues.push("drifting atmospheric dust motes, glowing sacred aura particles, and soft volumetric light shifts");
  }
  const intensityCue = motionStrength >= 0.7
    ? "vivid natural foreground subject motion (expressive hand/arm movement, swirling smoke/flames/snow, wind-swept hair and silk garments) paired with subtle parallax without abrupt twisting or stiff freeze"
    : "smooth living subject animation (subtle breathing, blinking, gentle robe sway) with calm atmospheric depth";
  const angleCue = cameraAngle ? `camera framing: ${cameraAngle.trim()}` : "";
  const countCue = subjectCount && subjectCount >= 1
    ? `maintain exact subject count (${subjectCount} distinct character${subjectCount > 1 ? "s" : ""}, no duplicates or double figures)`
    : "";
  const qualityLock =
    "strict consistent human/deity anatomy with exactly two arms and five fingers per hand (no extra limbs, no morphing), preserve full-frame 9:16 headroom and uncropped feet/hands";
  return [baseMotion, angleCue, countCue, ...livingCues, camLine, intensityCue, qualityLock].filter(Boolean).join(". ");
}

function buildVideoSpaceArgs(
  spaceId: string,
  fileData: { path: string; url: string; mime_type: string; orig_name: string; is_stream: false; meta: { _type: "gradio.FileData" } },
  opts: { fullMotion: string; negativePrompt?: string; durationSeconds: number; seed: number; targetWidth?: number; targetHeight?: number },
): { apiName: string; data: unknown[] } {
  const sp = spaceId.toLowerCase();
  const mergedNegative = String(opts.negativePrompt || "").trim() || DEFAULT_VIDEO_NEGATIVE_PROMPT;

  // Video 4K Upscale Spaces
  if (sp.includes("kramp/video-upscaler")) {
    return {
      apiName: "process",
      data: [fileData, true, "animevideov3 (fast / animation)", "4x", false, "audiosr_basic"],
    };
  }
  if (sp.includes("mushroom2508/video_upscaler")) {
    return {
      apiName: "start_upscaler",
      data: [fileData, "R-ESRGAN AnimeVideo", false, 1, true, 192, 8, 2, 8],
    };
  }
  if (sp.includes("virwirl/ltx-2-5-pixel-video-upscaler")) {
    const targetLong = Math.max(768, Math.min(2048, Number(opts.targetWidth || 0), Number(opts.targetHeight || 0)) || 1280);
    return {
      apiName: "upscale_video",
      data: [
        fileData,
        opts.fullMotion || "High quality, crisp natural detail, temporally consistent motion.",
        String(targetLong),
        24,
        "97",
        "17",
        1,
        1,
        opts.seed || 42,
        "FP8 cast (recommended)",
        false,
        true,
      ],
    };
  }

  const clampedDur = Math.max(2, Math.min(6, Number(opts.durationSeconds) || 5));
  const targetW = Math.max(448, Math.min(1024, Math.round((opts.targetWidth || 512) / 32) * 32));
  const targetH = Math.max(448, Math.min(1024, Math.round((opts.targetHeight || 896) / 32) * 32));

  // munavirkk/ltx-2-5-video-studio (/generate_i2v, 8 params)
  if (sp.includes("ltx-2-5-video-studio")) {
    return {
      apiName: "generate_i2v",
      data: [opts.fullMotion, fileData, targetW, targetH, clampedDur, false, opts.seed, "conv"],
    };
  }

  // Lightricks/LTX-2-3 (/generate_video, 8 params)
  if (sp.includes("ltx-2-3")) {
    return {
      apiName: "generate_video",
      data: [fileData, opts.fullMotion, clampedDur, true, opts.seed, false, targetH, targetW],
    };
  }

  // Lightricks/ltx-video-distilled (/image_to_video, 13 params)
  if (sp.includes("ltx-video-distilled")) {
    return {
      apiName: "image_to_video",
      data: [
        opts.fullMotion,
        mergedNegative,
        fileData,
        null,
        targetH,
        targetW,
        "image-to-video",
        clampedDur,
        12,
        opts.seed,
        false,
        1.0,
        true,
      ],
    };
  }

  // Saravutw/WAN2.2_I2V_LIGHTNING_4-8step_custom (/generate_video, 16 params)
  if (sp.includes("saravutw/wan2.2")) {
    return {
      apiName: "generate_video",
      data: [
        fileData,
        null,
        opts.fullMotion,
        4,
        mergedNegative,
        clampedDur,
        1.0,
        1.0,
        opts.seed,
        false,
        5,
        "UniPCMultistep",
        3.0,
        16,
        false,
        true,
      ],
    };
  }

  // AST-1320/Wan-2.2-14B-Image-to-Video-Lightning (/generate_video, 18 params)
  if (sp.includes("ast-1320/wan-2.2")) {
    return {
      apiName: "generate_video",
      data: [
        fileData,
        null,
        opts.fullMotion,
        6,
        mergedNegative,
        clampedDur,
        1.0,
        1.0,
        opts.seed,
        false,
        6,
        "UniPCMultistep",
        3.0,
        16,
        true,
        true,
        true,
        true,
      ],
    };
  }

  // zerogpu-aoti/wan2-2-fp8da-aoti-faster (/generate_video, 9 params)
  return {
    apiName: "generate_video",
    data: [
      fileData,
      opts.fullMotion,
      6,
      mergedNegative,
      clampedDur,
      1.0,
      1.0,
      opts.seed,
      false,
    ],
  };
}

async function submitAnimAttempt(opts: {
  env: Env;
  job: StudioAnimJob;
  bytes: Uint8Array;
  mimeType: string;
  startCandIdx: number;
  session: HfRotationSession;
}): Promise<boolean> {
  const candidates = opts.job.candidate_spaces || DEFAULT_HF_VIDEO_SPACES;
  const isVideoInput = opts.mimeType.startsWith("video/");
  const ext = isVideoInput
    ? opts.mimeType.includes("webm")
      ? "webm"
      : opts.mimeType.includes("quicktime") || opts.mimeType.includes("mov")
        ? "mov"
        : "mp4"
    : opts.mimeType.includes("png")
      ? "png"
      : opts.mimeType.includes("webp")
        ? "webp"
        : "jpg";
  const uploadName = `${isVideoInput ? "clip" : "frame"}.${ext}`;
  let lastErr = opts.job.error || "";

  const tokenSummary = await getHfTokensStatus(opts.env);
  if (Number(tokenSummary.ready_count || 0) === 0) {
    opts.job.status = "failed";
    opts.job.error = `All ${tokenSummary.token_count || 0} Hugging Face ZeroGPU tokens are resting in 24h cooldown (0 ready). Wait for cooldown reset or compile draft with built-in motion.`;
    opts.job.progress_message = "All HF ZeroGPU tokens resting.";
    opts.job.updated_at = Date.now() / 1000;
    return false;
  }

  for (let idx = opts.startCandIdx; idx < candidates.length; idx += 1) {
    const spaceId = candidates[idx];
    const base = spaceUrl(spaceId);
    try {
      const { result, tokenIndex } = await callWithHfTokenRotation(
        opts.env,
        async (token) => {
          const uploadedPath = await uploadBytesToGradio(base, opts.bytes, opts.mimeType, uploadName, token);
          const fileData = {
            path: uploadedPath,
            url: `${base}/gradio_api/file=${uploadedPath}`,
            mime_type: opts.mimeType,
            orig_name: uploadName,
            is_stream: false as const,
            meta: { _type: "gradio.FileData" as const },
          };
          const built = buildVideoSpaceArgs(spaceId, fileData, {
            fullMotion: opts.job.full_motion || "gentle devotional motion",
            negativePrompt: opts.job.negative_prompt,
            durationSeconds: opts.job.duration_seconds,
            seed: opts.job.seed,
            targetWidth: opts.job.target_width,
            targetHeight: opts.job.target_height,
          });
          const joined = await joinGradioQueue(base, built.apiName, built.data, token);
          return { ...joined, apiName: built.apiName };
        },
        true,
        opts.session,
        2,
        46,
      );

      opts.job.space_id = spaceId;
      opts.job.model = spaceId.split("/")[1] || spaceId;
      opts.job.candidate_index = idx;
      opts.job.token_index = tokenIndex;
      opts.job.gradio_event_id = result.sessionHash;
      opts.job.gradio_api_name = result.apiName;
      opts.job.queue_mode = result.queueMode;
      opts.job.status = "running";
      opts.job.updated_at = Date.now() / 1000;
      opts.job.progress_message = `Rendering ${opts.job.model} on ${spaceId} (HF slot #${tokenIndex >= 0 ? tokenIndex + 1 : 0})...`;
      return true;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  opts.job.status = "failed";
  opts.job.error = lastErr || "ZeroGPU video generation failed across all HF tokens and fallback Spaces.";
  opts.job.progress_message = "ZeroGPU animation failed.";
  opts.job.updated_at = Date.now() / 1000;
  return false;
}

async function driveAnimJob(env: Env, _ctx: ExecutionContext, jobId: string, jobOverride?: StudioAnimJob): Promise<void> {
  const job = jobOverride ?? (await kvGetJson<StudioAnimJob | null>(env.STUDIO_KV, `job:${jobId}`, null));
  if (!job || (job.status !== "running" && job.status !== "queued")) return;

  const hfTokens = getMergedHfTokens(env);
  const hfSession = createHfRotationSession();
  const spaceFailedTokens = new Set<string>();
  for (const sIdx of job.space_failed_slots || []) {
    if (hfTokens[sIdx]) {
      spaceFailedTokens.add(hfTokens[sIdx]);
      hfSession.exhaustedInSession.add(hfTokens[sIdx]);
    }
  }

  // Cap hops per invocation cleanly under Cloudflare's 50-subrequest limit;
  // GET /api/studio/jobs/:id resumes the next batch automatically if needed.
  const MAX_HOPS_PER_RUN = 5;
  if (!job.gradio_event_id && job.needs_resume) {
    const srcObj = job.source_kv_key
      ? await kvGetJson<{ b64: string; mimeType: string } | null>(env.STUDIO_KV, job.source_kv_key, null)
      : null;
    if (!srcObj?.b64) {
      job.status = "failed";
      job.progress_message = "ZeroGPU animation source image expired.";
      job.updated_at = Date.now() / 1000;
      await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
      return;
    }
    const resumed = await submitAnimAttempt({
      env,
      job,
      bytes: base64ToUint8Array(srcObj.b64),
      mimeType: srcObj.mimeType,
      startCandIdx: job.candidate_index ?? 0,
      session: hfSession,
    });
    job.needs_resume = false;
    await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
    if (!resumed) return;
  }

  for (let hop = 0; hop < MAX_HOPS_PER_RUN; hop += 1) {
    if (!job.gradio_event_id || !job.gradio_api_name) break;
    const base = spaceUrl(job.space_id);
    const hfToken = job.token_index !== undefined && job.token_index >= 0 ? hfTokens[job.token_index] : hfTokens[0];

    try {
      job.needs_resume = false;
      job.updated_at = Date.now() / 1000;
      await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);

      const out =
        job.queue_mode === "call"
          ? await waitGradioCallResult(base, job.gradio_api_name, job.gradio_event_id, hfToken, ANIM_POLL_TIMEOUT_MS)
          : await waitGradioQueueResult(base, job.gradio_event_id, hfToken, ANIM_POLL_TIMEOUT_MS);

      const remoteUrl = extractGradioFileUrl(base, out?.[0]);
      if (!remoteUrl) {
        throw new HfCallError(`${job.space_id} returned no playable video output.`, 502, false);
      }

      job.status = "succeeded";
      job.mime_type = "video/mp4";
      job.remote_video_url = remoteUrl;
      job.video_url = `/api/studio/jobs/${jobId}/video`;
      job.progress_message = "Video ready";
      job.error = "";
      job.needs_resume = false;
      job.updated_at = Date.now() / 1000;
      await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errStatus = err instanceof HfCallError ? err.status : 0;
      if (job.token_index !== undefined && job.token_index >= 0) {
        const failedSlots = new Set<number>(job.space_failed_slots || []);
        failedSlots.add(job.token_index);
        job.space_failed_slots = Array.from(failedSlots);
      }
      if (hfToken) {
        spaceFailedTokens.add(hfToken);
        hfSession.exhaustedInSession.add(hfToken);
        await recordHfTokenFailure(
          env,
          hfToken,
          msg,
          isExplicitZeroGpuQuotaExhausted(errStatus, msg) || errStatus === 429 || errStatus === 402,
          errStatus,
        );
      }

      const srcObj = job.source_kv_key
        ? await kvGetJson<{ b64: string; mimeType: string } | null>(env.STUDIO_KV, job.source_kv_key, null)
        : null;
      if (!srcObj?.b64) {
        job.status = "failed";
        job.error = `${job.space_id}: ${msg}`;
        job.progress_message = "ZeroGPU animation failed.";
        job.needs_resume = false;
        job.updated_at = Date.now() / 1000;
        await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
        return;
      }

      const untriedTokensLeft = hfTokens.some((t) => !spaceFailedTokens.has(t));
      const nextCandIdx = untriedTokensLeft ? (job.candidate_index ?? 0) : (job.candidate_index ?? 0) + 1;
      if (!untriedTokensLeft) {
        spaceFailedTokens.clear();
        job.space_failed_slots = [];
        hfSession.exhaustedInSession.clear();
        hfSession.orderedTokens = undefined;
      }

      job.error = `${job.space_id} (slot #${(job.token_index ?? 0) + 1}): ${msg.slice(0, 160)}`;
      job.progress_message = untriedTokensLeft
        ? `Retrying ${job.space_id} on next HF token (3s cooldown)...`
        : `Switching to fallback video Space...`;

      if (hop + 1 >= MAX_HOPS_PER_RUN || hfSession.subrequestsUsed >= 36) {
        // Yield cleanly so the next poll continues in a fresh Worker invocation
        if (nextCandIdx < (job.candidate_spaces || DEFAULT_HF_VIDEO_SPACES).length) {
          job.candidate_index = nextCandIdx;
          job.needs_resume = true;
          job.gradio_event_id = undefined;
          job.updated_at = Date.now() / 1000;
          await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
          return;
        }
      }

      await sleep(3_000);
      const switched = await submitAnimAttempt({
        env,
        job,
        bytes: base64ToUint8Array(srcObj.b64),
        mimeType: srcObj.mimeType,
        startCandIdx: nextCandIdx,
        session: hfSession,
      });
      await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
      if (!switched) return;
    }
  }
  if (job.status === "running" && !job.needs_resume) {
    const candidates = job.candidate_spaces || DEFAULT_HF_VIDEO_SPACES;
    const nextCandIdx = (job.candidate_index ?? 0) + 1;
    if (nextCandIdx < candidates.length) {
      job.candidate_index = nextCandIdx;
      job.space_failed_slots = [];
      job.gradio_event_id = undefined;
      job.needs_resume = true;
      job.stale_resumes = 0;
      job.progress_message = `Switching to fallback video Space (${candidates[nextCandIdx].split("/")[1] || candidates[nextCandIdx]})...`;
      job.updated_at = Date.now() / 1000;
      await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
      return;
    }
    job.status = "failed";
    job.error = job.error || "ZeroGPU video queue did not complete within allowed hops across fallback Spaces.";
    job.progress_message = "ZeroGPU animation failed.";
    job.updated_at = Date.now() / 1000;
    await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
  }
}

const ANIMATION_MAX_IMAGE_BYTES = 7 * 1024 * 1024; // 7 MB
const LIPSYNC_MAX_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB
const DEFAULT_HF_LIPSYNC_SPACES = ["fffiloni/EchoMimic", "gyrus2/lip-sync-generator", "akin23/SadTalker-API"];

async function resolveAudioBytes(audioInput: unknown): Promise<{ bytes: Uint8Array; mimeType: string; ext: string }> {
  const raw = String(audioInput || "").trim();
  if (!raw) {
    throw new HttpError(422, "Audio payload (audio_data) is required for lip-sync.");
  }
  let bytes: Uint8Array;
  let mimeType = "audio/wav";
  if (/^https?:\/\//i.test(raw)) {
    const resp = await fetch(raw);
    if (!resp.ok) throw new HttpError(422, `Could not fetch lip-sync audio URL (HTTP ${resp.status}).`);
    bytes = new Uint8Array(await resp.arrayBuffer());
    mimeType = (resp.headers.get("content-type") || "audio/wav").split(";")[0].trim().toLowerCase();
  } else {
    if (!raw.startsWith("data:audio/") || !raw.includes(";base64,")) {
      throw new HttpError(422, "audio_data must be a valid base64 data:audio/... URI or http(s) URL.");
    }
    const [head, b64] = raw.split(";base64,", 2);
    mimeType = head.slice(5).trim().toLowerCase() || "audio/wav";
    bytes = base64ToUint8Array(b64);
  }
  if (!bytes.byteLength || bytes.byteLength > LIPSYNC_MAX_AUDIO_BYTES) {
    throw new HttpError(413, "Audio payload must be between 1 byte and 15 MB.");
  }
  const ext = mimeType.includes("mpeg") || mimeType.includes("mp3") ? "mp3" : mimeType.includes("ogg") ? "ogg" : "wav";
  return { bytes, mimeType, ext };
}

async function resolveAnimationImageBytes(imageInput: unknown): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const raw = String(imageInput || "").trim();
  if (!raw) {
    throw new HttpError(422, "Image payload must be between 1 byte and 7 MB (missing image_data).");
  }
  if (/^https?:\/\//i.test(raw)) {
    let resp: Response;
    try {
      resp = await fetch(raw);
    } catch {
      throw new HttpError(422, "Could not fetch animation source image URL.");
    }
    if (!resp.ok) {
      throw new HttpError(422, `Could not fetch animation source image URL (HTTP ${resp.status}).`);
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (bytes.byteLength < 1) {
      throw new HttpError(422, "Image payload must be between 1 byte and 7 MB (fetched 0 bytes).");
    }
    if (bytes.byteLength > ANIMATION_MAX_IMAGE_BYTES) {
      throw new HttpError(413, "Image payload must be between 1 byte and 7 MB.");
    }
    const ct = (resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const mimeType = ct.startsWith("image/") ? ct : detectImageMime(bytes, "image/png");
    return { bytes, mimeType };
  }
  const { bytes, mimeType } = decodeBase64ImageDataUrl(raw, ANIMATION_MAX_IMAGE_BYTES);
  if (bytes.byteLength < 1) {
    throw new HttpError(422, "Image payload must be between 1 byte and 7 MB.");
  }
  return { bytes, mimeType };
}

async function batchEnhanceAnimationPrompts(env: Env, body: Record<string, unknown>) {
  const rawScenes = Array.isArray(body.scenes) ? (body.scenes as Array<Record<string, unknown>>) : [];
  if (!rawScenes.length) {
    throw new HttpError(422, "scenes array is required for batch animation enhancement.");
  }
  const aspectRatio = String(body.aspect_ratio || "9:16");
  const language = String(body.language || "Hindi");
  const defaultCamAngle = `full-body ${aspectRatio} eye-level wide`;
  const keys = splitKeyList(env.GEMINI_API_KEYS, env.GEMINI_API_KEY);

  const compactInput = rawScenes.slice(0, 48).map((sc) => {
    const sn = Math.max(0, Math.round(Number(sc.scene_number) || 0));
    const rawLbl = String(sc.part_label || sn || "").trim().replace(/^0+(\d)/, "$1").replace(/([a-z])$/, (m) => m.toUpperCase());
    return {
      scene_number: sn,
      part_label: rawLbl || String(sn),
      title: String(sc.title || "").slice(0, 120),
      duration_sec: Number(sc.duration_sec || 5),
      dialogue_hindi: String(sc.dialogue_hindi || "").slice(0, 260),
      visual_prompt: String(sc.visual_prompt || "").slice(0, 320),
      animation_prompt: String(sc.animation_prompt || "").slice(0, 240),
    };
  });

  if (keys.length) {
    const sysPrompt =
      `You are a Sanatan devotional film motion director. In ONE single response, enhance ALL provided scene/part animation specs strictly framed for ${aspectRatio} (${language} narration). ` +
      `For each input item keep exact "scene_number" and "part_label", and return:\n` +
      `- "motion_prompt": vivid smooth 25-55 word English kinetic motion prompt (breathing, expressive gaze/mudra, wind-blown cloth/hair, ambient particles, steady parallax; strictly 2 arms and 5 fingers per hand; Sanatan/mythological continuity)\n` +
      `- "camera_angle": concise ${aspectRatio}-locked shot angle (e.g. "full-body ${aspectRatio} low-angle wide")\n` +
      `- "subject_count": integer >= 1 matching distinct visible characters\n` +
      `- "negative_prompt": "${DEFAULT_VIDEO_NEGATIVE_PROMPT}"\n` +
      `Return ONLY strict JSON: {"items":[{"scene_number":1,"part_label":"1","motion_prompt":"...","camera_angle":"...","subject_count":1,"negative_prompt":"..."}]}`;
    for (const model of DEFAULT_GEMINI_ENHANCE_MODELS) {
      for (const apiKey of keys) {
        try {
          const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: `${sysPrompt}\n\nSCENES:\n${JSON.stringify(compactInput)}` }] }],
                generationConfig: { temperature: 0.5, responseMimeType: "application/json", maxOutputTokens: 8192 },
              }),
            },
          );
          if (!resp.ok) {
            if (resp.status === 400 || resp.status === 404) break;
            continue;
          }
          const data = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
          const rawText = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
          const cleanedJson = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
          const parsed = JSON.parse(cleanedJson) as { items?: Array<Record<string, unknown>> };
          if (Array.isArray(parsed.items) && parsed.items.length) {
            const normItem = (it: Record<string, unknown>, fallback?: (typeof compactInput)[number]) => {
              const sn = Math.max(0, Math.round(Number(it.scene_number || fallback?.scene_number || 0)));
              const rawLbl = String(it.part_label || fallback?.part_label || sn || "")
                .trim()
                .replace(/^0+(\d)/, "$1")
                .replace(/([a-z])$/, (m) => m.toUpperCase());
              const scCount = Number(it.subject_count);
              return {
                scene_number: sn,
                part_label: rawLbl || String(sn),
                motion_prompt: String(it.motion_prompt || "").trim(),
                camera_angle: String(it.camera_angle || defaultCamAngle).trim(),
                subject_count: Number.isFinite(scCount) && scCount >= 1 ? Math.min(8, Math.round(scCount)) : 1,
                negative_prompt: String(it.negative_prompt || DEFAULT_VIDEO_NEGATIVE_PROMPT).trim(),
              };
            };
            const items = parsed.items.map((it, i) => normItem(it, compactInput[i]));
            // Fill any missing input part so no 1A/1B part drops out of the batch response
            for (const src of compactInput) {
              const exists = items.some((x) => x.scene_number === src.scene_number && x.part_label === src.part_label);
              if (!exists) {
                items.push({
                  scene_number: src.scene_number,
                  part_label: src.part_label,
                  motion_prompt: `${src.animation_prompt || "subtle devotional camera push-in"}. Gentle natural breathing, serene gaze, flowing garments, ambient aura particles, smooth parallax, strictly two arms and five fingers per hand.`,
                  camera_angle: defaultCamAngle,
                  subject_count: 1,
                  negative_prompt: DEFAULT_VIDEO_NEGATIVE_PROMPT,
                });
              }
            }
            return { items, provider: "Gemini", model, count: items.length };
          }
        } catch {
          // try next key/model
        }
      }
    }
  }

  const fallbackItems = compactInput.map((sc) => ({
    scene_number: sc.scene_number,
    part_label: sc.part_label,
    motion_prompt: `${sc.animation_prompt || "subtle devotional camera push-in"}. Gentle natural breathing, serene gaze, flowing garments, ambient aura particles, smooth parallax, strictly two arms and five fingers per hand.`,
    camera_angle: defaultCamAngle,
    subject_count: 1,
    negative_prompt: DEFAULT_VIDEO_NEGATIVE_PROMPT,
  }));
  return { items: fallbackItems, provider: "Builtin Batch Enhancer", model: "sanatan-template-batch", count: fallbackItems.length };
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
    return jsonResponse(await getHfTokensStatus(env), 200, request, env);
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
      const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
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
      const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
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

  if (path === "/api/studio/animation/batch-enhance" && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    return jsonResponse(await batchEnhanceAnimationPrompts(env, body), 200, request, env);
  }

  if (path === "/api/studio/images/enhance-prompt" && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    return jsonResponse(await enhanceVisualPrompt(env, body), 200, request, env);
  }

  if (path === "/api/studio/images/upscale" && method === "POST") {
    const body = (await request.json()) as { image_data?: string; scale?: number };
    const { bytes, mimeType } = decodeBase64ImageDataUrl(String(body.image_data || ""), 16_000_000);
    const scale = body.scale === 4 ? 4 : 2;
    const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
    const spaces = ["ai-forever/Real-ESRGAN", "doevent/Face-Real-ESRGAN"];

    for (const sp of spaces) {
      try {
        const base = spaceUrl(sp);
        const { result: outBytes } = await callWithHfTokenRotation(
          env,
          async (token) => {
            const uploadedPath = await uploadBytesToGradio(base, bytes, mimeType, `upscale.${ext}`, token);
            const eventId = await submitGradioCall(base, "predict", [{ path: uploadedPath }, scale === 4 ? "4x" : "2x"], token);
            const out = await waitGradioCallResult(base, "predict", eventId, token, 24_000);
            const outUrl = extractGradioFileUrl(base, out?.[0]);
            if (!outUrl) throw new HfCallError("Real-ESRGAN returned no output URL.", 502, false);
            const imgResp = await fetch(outUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
            if (!imgResp.ok) throw new HfCallError(`Real-ESRGAN download HTTP ${imgResp.status}`, imgResp.status, isQuotaOrRateLimitError(imgResp.status));
            return new Uint8Array(await imgResp.arrayBuffer());
          },
          true,
        );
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
      } catch {
        // try next space
      }
    }
    throw new HttpError(502, "Cloud upscaler (Hugging Face Real-ESRGAN ZeroGPU) is temporarily busy across all tokens.");
  }

  if (path === "/api/studio/videos/upscale" && method === "POST") {
    const ctHeader = (request.headers.get("content-type") || "").toLowerCase();
    let aspectRatio = "auto";
    let sourceWidth = 0;
    let sourceHeight = 0;
    let enhanceSharpness = true;
    let probeOnly = false;
    let videoUrlInput = "";
    let videoBytes: Uint8Array | null = null;
    let videoMime = "video/mp4";
    let videoFileName = "clip.mp4";

    if (ctHeader.includes("multipart/form-data")) {
      const form = await request.formData();
      aspectRatio = String(form.get("aspect_ratio") || "auto");
      sourceWidth = Number(form.get("source_width") || 0) || 0;
      sourceHeight = Number(form.get("source_height") || 0) || 0;
      enhanceSharpness = String(form.get("enhance_sharpness") || "true").toLowerCase() !== "false";
      probeOnly = String(form.get("probe_only") || "false").toLowerCase() === "true";
      const fileEntry = form.get("video") || form.get("file");
      if (fileEntry && typeof fileEntry !== "string") {
        const upFile = fileEntry as File;
        videoFileName = upFile.name || "clip.mp4";
        videoMime = upFile.type && upFile.type.startsWith("video/") ? upFile.type : "video/mp4";
        if (upFile.size > 0 && upFile.size <= 16_000_000) {
          videoBytes = new Uint8Array(await upFile.arrayBuffer());
        }
      }
    } else {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      aspectRatio = String(body.aspect_ratio || "auto");
      sourceWidth = Number(body.source_width || 0) || 0;
      sourceHeight = Number(body.source_height || 0) || 0;
      enhanceSharpness = body.enhance_sharpness !== false;
      probeOnly = body.probe_only === true;
      videoUrlInput = String(body.video_url || "").trim();
      const rawData = String(body.video_data || "").trim();
      if (rawData.startsWith("data:video/") && rawData.includes(";base64,")) {
        const [head, b64] = rawData.split(";base64,", 2);
        videoMime = head.slice(5) || "video/mp4";
        if (b64.length <= 21_500_000) {
          videoBytes = base64ToUint8Array(b64);
        }
      }
    }

    const target = resolveTarget4kVideoDimensions(aspectRatio, sourceWidth, sourceHeight);
    const tokenSummary = await getHfTokensStatus(env);
    if (Number(tokenSummary.ready_count || 0) === 0) {
      return jsonResponse(
        {
          status: "fallback",
          fallback_recommended: true,
          provider: "Local 4K Engine (FFmpeg Lanczos + Detail Boost)",
          reason: `All ${tokenSummary.token_count || 0} Hugging Face ZeroGPU tokens are resting in cooldown. Running local 4K UHD super-resolution directly.`,
          target_width: target.width,
          target_height: target.height,
          aspect_ratio: target.aspect_ratio,
          resolution_label: target.label,
        },
        200,
        request,
        env,
      );
    }

    if (probeOnly) {
      return jsonResponse(
        {
          status: "fallback",
          fallback_recommended: true,
          provider: "Local 4K Engine (FFmpeg Lanczos + Detail Boost)",
          reason: "Direct browser 4K engine handles high-bitrate uploaded videos without Worker upload size limits.",
          target_width: target.width,
          target_height: target.height,
          aspect_ratio: target.aspect_ratio,
          resolution_label: target.label,
        },
        200,
        request,
        env,
      );
    }

    if (!videoBytes && /^https?:\/\//i.test(videoUrlInput)) {
      try {
        const fetched = await fetch(videoUrlInput, { signal: AbortSignal.timeout(15_000) });
        if (fetched.ok) {
          const buf = new Uint8Array(await fetched.arrayBuffer());
          if (buf.byteLength > 0 && buf.byteLength <= 16_000_000) {
            videoBytes = buf;
            const fetchedCt = (fetched.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
            if (fetchedCt.startsWith("video/")) videoMime = fetchedCt;
          }
        }
      } catch {
        // Fall through cleanly to local fallback recommendation if remote fetch fails
      }
    }

    if (!videoBytes || videoBytes.byteLength === 0) {
      return jsonResponse(
        {
          status: "fallback",
          fallback_recommended: true,
          provider: "Local 4K Engine (FFmpeg Lanczos + Detail Boost)",
          reason: "Clip exceeds 16 MB cloud transfer cap or is browser-local; running direct 4K UHD Lanczos + Detail Boost locally.",
          target_width: target.width,
          target_height: target.height,
          aspect_ratio: target.aspect_ratio,
          resolution_label: target.label,
        },
        200,
        request,
        env,
      );
    }

    const jobId = crypto.randomUUID();
    const sourceKvKey = `anim_src:${jobId}`;
    await kvPutJson(
      env.STUDIO_KV,
      sourceKvKey,
      { b64: arrayBufferToBase64(videoBytes), mimeType: videoMime, fileName: videoFileName },
      ANIM_JOB_TTL_SECONDS,
    );

    const detailPrompt = enhanceSharpness
      ? "Crisp 4K ultra-detailed restoration, sharp silk and ornament textures, clean skin tone, temporally consistent motion."
      : "Clean high-definition video upscale preserving original textures and natural motion.";

    const job: StudioAnimJob = {
      job_id: jobId,
      kind: "animation",
      project_id: null,
      scene_number: null,
      status: "queued",
      progress_message: `Submitting 4K video upscale (${target.label}) across HF token pool...`,
      error: "",
      provider: "Hugging Face ZeroGPU 4K",
      model: DEFAULT_VIDEO_UPSCALE_SPACES[0],
      video_engine: "video_4k_upscale",
      space_id: DEFAULT_VIDEO_UPSCALE_SPACES[0],
      candidate_spaces: DEFAULT_VIDEO_UPSCALE_SPACES,
      candidate_index: 0,
      space_failed_slots: [],
      full_motion: detailPrompt,
      target_width: target.width,
      target_height: target.height,
      source_kv_key: sourceKvKey,
      camera_motion: "video_4k_upscale",
      duration_seconds: 5,
      fps: 24,
      motion_strength: 0.5,
      seed: 42,
      mime_type: null,
      video_url: null,
      remote_video_url: null,
      created_at: Date.now() / 1000,
      updated_at: Date.now() / 1000,
    };

    const hfSession = createHfRotationSession();
    const submitted = await submitAnimAttempt({
      env,
      job,
      bytes: videoBytes,
      mimeType: videoMime,
      startCandIdx: 0,
      session: hfSession,
    });
    await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);

    if (!submitted) {
      return jsonResponse(
        {
          status: "fallback",
          fallback_recommended: true,
          provider: "Local 4K Engine (FFmpeg Lanczos + Detail Boost)",
          reason: job.error || "Cloud HF ZeroGPU video upscaler is currently busy. Switching to local 4K UHD engine.",
          target_width: target.width,
          target_height: target.height,
          aspect_ratio: target.aspect_ratio,
          resolution_label: target.label,
        },
        200,
        request,
        env,
      );
    }

    if (job.queue_mode === "queue") {
      ctx.waitUntil(driveAnimJob(env, ctx, jobId, job));
    }

    return jsonResponse(
      {
        job_id: jobId,
        poll_url: `/api/studio/jobs/${jobId}`,
        status: job.status,
        provider: job.provider,
        model: job.model,
        space_id: job.space_id,
        target_width: target.width,
        target_height: target.height,
        aspect_ratio: target.aspect_ratio,
        resolution_label: target.label,
        progress_message: job.progress_message,
      },
      202,
      request,
      env,
    );
  }

  const sceneAnimMatch = path.match(/^\/api\/projects\/([^/]+)\/scenes\/(\d+)\/animate$/);
  if ((sceneAnimMatch || path === "/api/studio/animate" || path === "/api/studio/videos/animate") && method === "POST") {
    let projectId: string | null = null;
    let sceneNumber: number | null = null;
    if (sceneAnimMatch) {
      projectId = decodeURIComponent(sceneAnimMatch[1]);
      sceneNumber = Number(sceneAnimMatch[2]);
      const projects = await kvGetJson<ProjectRecord[]>(env.STUDIO_KV, "projects:index", []);
      if (!projects.some((p) => p.id === projectId)) throw new HttpError(404, "Project not found");
    }
    const body = (await request.json()) as Record<string, unknown>;
    const { bytes, mimeType } = await resolveAnimationImageBytes(body.image_data);
    const motionPrompt = String(body.motion_prompt || "gentle devotional temple lighting motion").trim();
    const cameraMotion = String(body.camera_motion || "dolly_push_in");
    const cameraAngle = String(body.camera_angle || "").trim();
    const subjectCountRaw = Number(body.subject_count);
    const subjectCount = Number.isFinite(subjectCountRaw) && subjectCountRaw >= 1 ? Math.min(8, Math.round(subjectCountRaw)) : undefined;
    const negativePrompt = String(body.negative_prompt || "").trim() || DEFAULT_VIDEO_NEGATIVE_PROMPT;
    const videoEngine = String(body.video_engine || "auto_cinematic");
    const rawPartLabel = body.part_label !== undefined ? String(body.part_label || "").trim().replace(/^0+(\d)/, "$1").replace(/([a-z])$/, (m) => m.toUpperCase()) : "";
    const partLabel = rawPartLabel || (sceneNumber !== null ? String(sceneNumber) : "");
    const durationSeconds = Number(body.duration_seconds || 5.0);
    const fps = body.fps === 24 ? 24 : 16;
    const motionStrength = Number(body.motion_strength || 0.65);
    const seed = Number(body.seed ?? 42);

    const candidateSpaces =
      videoEngine === "wan_2_2_realism"
        ? [...DEFAULT_WAN_VIDEO_SPACES, ...DEFAULT_LTX_VIDEO_SPACES]
        : [...DEFAULT_LTX_VIDEO_SPACES, ...DEFAULT_WAN_VIDEO_SPACES];
    const jobId = `anim-${crypto.randomUUID().replace(/-/g, "")}`;
    const srcKvKey = `animsrc:${jobId}`;
    await kvPutJson(env.STUDIO_KV, srcKvKey, { b64: arrayBufferToBase64(bytes), mimeType }, ANIM_JOB_TTL_SECONDS);

    const now = Date.now() / 1000;
    const { width: targetWidth, height: targetHeight } = resolveTargetVideoDimensions(bytes, body.aspect_ratio);
    const fullMotion = buildDynamicAnimationPrompt(motionPrompt, cameraMotion, motionStrength, cameraAngle, subjectCount);

    const job: StudioAnimJob = {
      job_id: jobId,
      kind: "animation",
      project_id: projectId,
      scene_number: sceneNumber,
      ...(partLabel ? { part_label: partLabel } : {}),
      status: "queued",
      progress_message: "Queued for fast LTX / ZeroGPU image-to-video animation...",
      error: "",
      provider: "Hugging Face ZeroGPU",
      model: candidateSpaces[0].split("/")[1] || candidateSpaces[0],
      video_engine: videoEngine,
      space_id: candidateSpaces[0],
      candidate_spaces: candidateSpaces,
      candidate_index: 0,
      full_motion: fullMotion,
      camera_angle: cameraAngle || undefined,
      subject_count: subjectCount,
      negative_prompt: negativePrompt,
      target_width: targetWidth,
      target_height: targetHeight,
      source_kv_key: srcKvKey,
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

    const hfSession = createHfRotationSession();
    await submitAnimAttempt({
      env,
      job,
      bytes,
      mimeType,
      startCandIdx: 0,
      session: hfSession,
    });

    await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
    if (job.status === "running") {
      ctx.waitUntil(driveAnimJob(env, ctx, jobId));
    }

    return jsonResponse(
      {
        ...(projectId ? { project_id: projectId, scene_number: sceneNumber } : {}),
        ...(partLabel ? { part_label: partLabel } : {}),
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

  if (path === "/api/studio/lipsync" && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    const projectId = body.project_id ? String(body.project_id).trim() : null;
    const sceneNumber = body.scene_number !== undefined && body.scene_number !== null ? Number(body.scene_number) : null;
    const rawPartLabel = body.part_label !== undefined ? String(body.part_label || "").trim().replace(/^0+(\d)/, "$1").replace(/([a-z])$/, (m) => m.toUpperCase()) : "";
    const partLabel = rawPartLabel || (sceneNumber !== null ? String(sceneNumber) : "");
    const { bytes: imgBytes, mimeType: imgMime } = await resolveAnimationImageBytes(body.image_data);
    const { bytes: audBytes, mimeType: audMime, ext: audExt } = await resolveAudioBytes(body.audio_data);
    const seed = Number(body.seed ?? 420);
    const imgExt = imgMime.includes("png") ? "png" : imgMime.includes("webp") ? "webp" : "jpg";
    const jobId = `lip-${crypto.randomUUID().replace(/-/g, "")}`;
    const now = Date.now() / 1000;

    const job: StudioAnimJob = {
      job_id: jobId,
      kind: "animation",
      project_id: projectId,
      scene_number: sceneNumber,
      ...(partLabel ? { part_label: partLabel } : {}),
      status: "queued",
      progress_message: "Queued for ZeroGPU AI Lip-Sync...",
      error: "",
      provider: "Hugging Face ZeroGPU Lip-Sync",
      model: DEFAULT_HF_LIPSYNC_SPACES[0],
      video_engine: "lipsync_echomimic",
      space_id: DEFAULT_HF_LIPSYNC_SPACES[0],
      camera_motion: "lipsync_talking_portrait",
      duration_seconds: 5,
      fps: 24,
      motion_strength: 0.7,
      seed,
      mime_type: null,
      video_url: null,
      created_at: now,
      updated_at: now,
    };

    let submitted = false;
    let lastErr = "";

    for (const spaceId of DEFAULT_HF_LIPSYNC_SPACES) {
      const base = spaceUrl(spaceId);
      const apiName = spaceId.includes("SadTalker") ? "predict" : "generate_video";
      try {
        const { result: eventId, tokenIndex } = await callWithHfTokenRotation(
          env,
          async (token) => {
            const upImg = await uploadBytesToGradio(base, imgBytes, imgMime, `portrait.${imgExt}`, token);
            const upAud = await uploadBytesToGradio(base, audBytes, audMime, `speech.${audExt}`, token);
            const imgFile = { path: upImg, meta: { _type: "gradio.FileData" } };
            const audFile = { path: upAud, meta: { _type: "gradio.FileData" } };
            const args = spaceId.includes("EchoMimic")
              ? [imgFile, audFile, 512, 512, 1200, seed, 0.1, 0.5, 12, 3, 2.5, 30, 16000, 24, "cuda"]
              : [imgFile, audFile];
            return await submitGradioCall(base, apiName, args, token);
          },
          true,
        );
        job.space_id = spaceId;
        job.model = spaceId.split("/")[1] || spaceId;
        job.token_index = tokenIndex;
        job.gradio_event_id = eventId;
        job.gradio_api_name = apiName;
        job.status = "running";
        job.progress_message = `Generating lip-synced video on ${spaceId} (HF slot #${tokenIndex >= 0 ? tokenIndex + 1 : 0})...`;
        submitted = true;
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    if (!submitted) {
      job.status = "failed";
      job.error = lastErr || "Lip-Sync ZeroGPU Spaces are temporarily busy across all HF tokens.";
      job.progress_message = "Lip-Sync submission failed.";
    }

    await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, 1800);
    return jsonResponse(
      {
        ...(projectId ? { project_id: projectId, scene_number: sceneNumber } : {}),
        ...(partLabel ? { part_label: partLabel } : {}),
        job_id: jobId,
        status: job.status,
        poll_url: `/api/studio/jobs/${jobId}`,
        provider: job.provider,
        model: job.model,
        space_id: job.space_id,
        has_lip_sync: true,
        ...(job.error ? { error: job.error } : {}),
      },
      202,
      request,
      env,
    );
  }

  const jobStatusMatch = path.match(/^\/api\/studio\/(?:videos\/)?jobs\/([^/]+)$/);
  if (jobStatusMatch && method === "GET") {
    const jobId = decodeURIComponent(jobStatusMatch[1]);
    const job = await kvGetJson<StudioAnimJob | null>(env.STUDIO_KV, `job:${jobId}`, null);
    if (!job) throw new HttpError(404, "Animation job not found or expired.");

    if (job.status === "running" || job.status === "queued") {
      const nowSec = Date.now() / 1000;
      const ageSec = nowSec - Number(job.updated_at || job.created_at || 0);
      const isLipSyncJob = job.video_engine === "lipsync_echomimic";
      const candidates = job.candidate_spaces || DEFAULT_HF_VIDEO_SPACES;

      if (!isLipSyncJob && (job.queue_mode === "queue" || (!job.gradio_event_id && ageSec > 40))) {
        // driveAnimJob owns the long-lived SSE queue reader via ctx.waitUntil; kick on resume or stale lock
        const staleTriggered = !job.needs_resume && ageSec > (job.gradio_event_id ? 50 : 40);
        if (job.needs_resume || staleTriggered) {
          let nextCandIdx = job.candidate_index ?? 0;
          let nextStaleCount = job.stale_resumes ?? 0;
          let resetSlots = false;
          if (staleTriggered) {
            nextStaleCount += 1;
            if (nextStaleCount >= 2) {
              nextCandIdx += 1;
              nextStaleCount = 0;
              resetSlots = true;
            }
          }
          if (nextCandIdx >= candidates.length) {
            job.status = "failed";
            job.error = job.error || "ZeroGPU video queue timed out across all fallback Spaces.";
            job.progress_message = "ZeroGPU animation timed out.";
            job.needs_resume = false;
            job.updated_at = nowSec;
            await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
          } else {
            const nextSpace = candidates[nextCandIdx];
            const resumeSnapshot: StudioAnimJob = {
              ...job,
              candidate_index: nextCandIdx,
              space_id: nextSpace,
              model: nextSpace.split("/")[1] || nextSpace,
              stale_resumes: nextStaleCount,
              ...(resetSlots ? { space_failed_slots: [] } : {}),
              needs_resume: true,
              gradio_event_id: undefined,
            };
            job.candidate_index = nextCandIdx;
            job.space_id = nextSpace;
            job.model = nextSpace.split("/")[1] || nextSpace;
            job.stale_resumes = nextStaleCount;
            if (resetSlots) {
              job.space_failed_slots = [];
              job.progress_message = `Recovering stale lock — switching to ${job.model}...`;
            }
            job.needs_resume = false;
            job.updated_at = nowSec;
            await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
            ctx.waitUntil(driveAnimJob(env, ctx, jobId, resumeSnapshot));
          }
        }
      } else if (job.gradio_event_id && job.gradio_api_name) {
        const base = spaceUrl(job.space_id);
        const hfTokens = getMergedHfTokens(env);
        const hfToken = job.token_index !== undefined && job.token_index >= 0 ? hfTokens[job.token_index] : hfTokens[0];
        try {
          const out = await waitGradioCallResult(base, job.gradio_api_name, job.gradio_event_id, hfToken, 4000);
          const remoteUrl = extractGradioFileUrl(base, out?.[0]);
          if (remoteUrl) {
            job.status = "succeeded";
            job.mime_type = "video/mp4";
            job.remote_video_url = remoteUrl;
            job.video_url = `/api/studio/jobs/${jobId}/video`;
            job.progress_message = "Video ready";
            job.updated_at = nowSec;
            await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
          } else if (ageSec > 90) {
            const nextCandIdx = (job.candidate_index ?? 0) + 1;
            if (!isLipSyncJob && nextCandIdx < candidates.length) {
              const nextSpace = candidates[nextCandIdx];
              const resumeSnapshot: StudioAnimJob = {
                ...job,
                candidate_index: nextCandIdx,
                space_id: nextSpace,
                model: nextSpace.split("/")[1] || nextSpace,
                queue_mode: "queue",
                space_failed_slots: [],
                gradio_event_id: undefined,
                needs_resume: true,
                stale_resumes: 0,
              };
              job.candidate_index = nextCandIdx;
              job.space_id = nextSpace;
              job.model = nextSpace.split("/")[1] || nextSpace;
              job.queue_mode = "queue";
              job.progress_message = `Stale call lock cleared — failing over to ${job.model}...`;
              job.updated_at = nowSec;
              await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
              ctx.waitUntil(driveAnimJob(env, ctx, jobId, resumeSnapshot));
            } else {
              job.status = "failed";
              job.error = job.error || "ZeroGPU video job stalled across all fallback Spaces.";
              job.progress_message = "ZeroGPU animation failed.";
              job.updated_at = nowSec;
              await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isTimeout = err instanceof DOMException && err.name === "AbortError";
          if (!isTimeout && (err instanceof HfCallError || msg.toLowerCase().includes("error"))) {
            if (hfToken) {
              await recordHfTokenFailure(env, hfToken, msg, isExplicitZeroGpuQuotaExhausted(msg));
            }
            const nextCandIdx = (job.candidate_index ?? 0) + 1;
            if (!isLipSyncJob && nextCandIdx < candidates.length) {
              const nextSpace = candidates[nextCandIdx];
              const resumeSnapshot: StudioAnimJob = {
                ...job,
                candidate_index: nextCandIdx,
                space_id: nextSpace,
                model: nextSpace.split("/")[1] || nextSpace,
                queue_mode: "queue",
                space_failed_slots: [],
                gradio_event_id: undefined,
                needs_resume: true,
                stale_resumes: 0,
                error: msg,
              };
              job.candidate_index = nextCandIdx;
              job.space_id = nextSpace;
              job.model = nextSpace.split("/")[1] || nextSpace;
              job.queue_mode = "queue";
              job.error = msg;
              job.progress_message = `Switching to fallback video Space (${job.model})...`;
              job.updated_at = nowSec;
              await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
              ctx.waitUntil(driveAnimJob(env, ctx, jobId, resumeSnapshot));
            } else {
              job.status = "failed";
              job.error = msg;
              job.updated_at = nowSec;
              await kvPutJson(env.STUDIO_KV, `job:${jobId}`, job, ANIM_JOB_TTL_SECONDS);
            }
          }
        }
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
    const hfTokens = getMergedHfTokens(env);
    const hfToken = job.token_index !== undefined && job.token_index >= 0 ? hfTokens[job.token_index] : hfTokens[0];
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

  const DL_CHUNK_SIZE_BYTES = 8 * 1024 * 1024;
  const DL_CHUNK_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
  const DL_TEMP_TTL_SECONDS = 300;

  if (path === "/api/media/download-temp/init" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const rawName = String(body.filename || "sanatan-media.mp4");
    const cleanName = rawName.split(/[\\/]/).pop()?.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 180) || "sanatan-media.mp4";
    const mime = String(body.mime || "application/octet-stream").trim() || "application/octet-stream";
    const totalBytes = Math.max(0, Number(body.total_bytes || 0));
    if (totalBytes <= 0 || totalBytes > DL_CHUNK_MAX_TOTAL_BYTES) {
      throw new HttpError(413, `Chunked export supports files up to ${DL_CHUNK_MAX_TOTAL_BYTES / (1024 * 1024)} MB.`);
    }
    const token = crypto.randomUUID().replace(/-/g, "");
    const meta = {
      filename: cleanName,
      mime,
      total_bytes: totalBytes,
      chunk_count: 0,
      chunk_sizes: [] as number[],
      ready: false,
      created_at: Date.now(),
    };
    await env.STUDIO_KV.put(`dlmeta:${token}`, JSON.stringify(meta), { expirationTtl: DL_TEMP_TTL_SECONDS });
    return jsonResponse({ token, chunk_size_bytes: DL_CHUNK_SIZE_BYTES, filename: cleanName, total_bytes: totalBytes }, 200, request, env);
  }

  const dlChunkMatch = path.match(/^\/api\/media\/download-temp\/chunk\/([^/]+)\/(\d+)$/);
  if (dlChunkMatch && method === "PUT") {
    const token = decodeURIComponent(dlChunkMatch[1] || "").trim();
    const index = Number(dlChunkMatch[2]);
    if (!token || !Number.isInteger(index) || index < 0 || index > 64) {
      throw new HttpError(400, "Invalid chunk upload target.");
    }
    const rawMeta = await env.STUDIO_KV.get(`dlmeta:${token}`, "text");
    if (!rawMeta) throw new HttpError(404, "Chunked upload session expired. Tap Download again.");
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength <= 0 || bytes.byteLength > 24 * 1024 * 1024) {
      throw new HttpError(413, "Chunk size out of allowed bounds (max 24 MB per chunk).");
    }
    await env.STUDIO_KV.put(`dlchunk:${token}:${index}`, bytes, { expirationTtl: DL_TEMP_TTL_SECONDS });
    return jsonResponse({ ok: true, token, index, size_bytes: bytes.byteLength }, 200, request, env);
  }

  if (path === "/api/media/download-temp/complete" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const token = String(body.token || "").trim();
    const chunkSizes = Array.isArray(body.chunk_sizes) ? body.chunk_sizes.map((n) => Math.max(0, Number(n) || 0)) : [];
    const chunkCount = Number(body.chunk_count || chunkSizes.length || 0);
    if (!token || chunkCount <= 0 || chunkCount > 64) {
      throw new HttpError(400, "Invalid chunked upload completion payload.");
    }
    const rawMeta = await env.STUDIO_KV.get(`dlmeta:${token}`, "text");
    if (!rawMeta) throw new HttpError(404, "Chunked upload session expired.");
    const meta = JSON.parse(rawMeta) as {
      filename: string;
      mime: string;
      total_bytes: number;
      chunk_count: number;
      chunk_sizes: number[];
      ready: boolean;
    };
    meta.chunk_count = chunkCount;
    meta.chunk_sizes = chunkSizes;
    const sumBytes = chunkSizes.reduce((a, b) => a + b, 0);
    if (sumBytes > 0) meta.total_bytes = sumBytes;
    meta.ready = true;
    await env.STUDIO_KV.put(`dlmeta:${token}`, JSON.stringify(meta), { expirationTtl: DL_TEMP_TTL_SECONDS });
    return jsonResponse(
      {
        download_path: `/api/media/download-temp/${encodeURIComponent(token)}/${encodeURIComponent(meta.filename)}`,
        filename: meta.filename,
        size_bytes: meta.total_bytes,
        chunked: true,
      },
      200,
      request,
      env,
    );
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
      throw new HttpError(413, "Export file exceeds 24 MB single-request KV limit. Use chunked /api/media/download-temp/init.");
    }
    const token = crypto.randomUUID().replace(/-/g, "");
    const meta = { filename: cleanName, mime: file.type || "application/octet-stream" };
    await env.STUDIO_KV.put(`dl:${token}`, bytes, { expirationTtl: DL_TEMP_TTL_SECONDS, metadata: meta });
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

    // Check chunked large-file manifest first (used for >24 MB 4K MP4 exports)
    const rawChunkMeta = await env.STUDIO_KV.get(`dlmeta:${token}`, "text");
    if (rawChunkMeta) {
      const meta = JSON.parse(rawChunkMeta) as {
        filename?: string;
        mime?: string;
        total_bytes?: number;
        chunk_count?: number;
        ready?: boolean;
      };
      if (!meta.ready || !meta.chunk_count) {
        throw new HttpError(404, "Chunked download is not ready or expired. Tap Download again.");
      }
      const targetName = fnameParam || meta.filename || "sanatan-media.mp4";
      const totalChunks = meta.chunk_count;
      const kv = env.STUDIO_KV;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            for (let i = 0; i < totalChunks; i += 1) {
              const part = await kv.get(`dlchunk:${token}:${i}`, "arrayBuffer");
              if (!part) {
                throw new Error(`Missing chunk ${i + 1}/${totalChunks}`);
              }
              controller.enqueue(new Uint8Array(part));
            }
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
      });
      const headers: Record<string, string> = {
        ...corsHeaders(request, env),
        "Content-Type": meta.mime || "video/mp4",
        "Content-Disposition": contentDispositionHeader(targetName, false),
        "Cache-Control": "no-store",
      };
      if (meta.total_bytes && meta.total_bytes > 0) {
        headers["Content-Length"] = String(meta.total_bytes);
      }
      return new Response(stream, { status: 200, headers });
    }

    const res = await env.STUDIO_KV.getWithMetadata<{ filename?: string; mime?: string }>(`dl:${token}`, "arrayBuffer");
    if (!res.value) {
      throw new HttpError(404, "Temporary download link expired. Tap Download again.");
    }
    // Leave dl:<token> to expire via TTL (300s) so mobile DownloadManager retries/HEAD requests succeed.
    const targetName = fnameParam || res.metadata?.filename || "sanatan-media.bin";
    return new Response(res.value, {
      status: 200,
      headers: {
        ...corsHeaders(request, env),
        "Content-Type": res.metadata?.mime || "application/octet-stream",
        "Content-Disposition": contentDispositionHeader(targetName, false),
        "Content-Length": String(res.value.byteLength),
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
