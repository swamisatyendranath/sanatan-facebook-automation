// Local prompt enhancement cache to avoid redundant API calls
const PROMPT_CACHE_KEY = "sanatan-prompt-cache-v1";
const MAX_CACHE_ENTRIES = 100;

function getCacheKey(prompt, stylePreset, aspectRatio, language, modelVersion = "gemini-prompt-enhancer-v2") {
  const normalized = String(prompt || "").trim().toLowerCase().slice(0, 500);
  return `${normalized}::${stylePreset}::${aspectRatio}::${language}::${modelVersion}`;
}

export function getEnhancedPromptFromCache(prompt, stylePreset, aspectRatio, language, modelVersion = "gemini-prompt-enhancer-v2") {
  const key = getCacheKey(prompt, stylePreset, aspectRatio, language, modelVersion);
  try {
    const raw = localStorage.getItem(PROMPT_CACHE_KEY);
    if (!raw) {
      console.log(`[PromptCache] MISS model=${modelVersion} ratio=${aspectRatio}`);
      return null;
    }
    const cache = JSON.parse(raw);
    const entry = cache[key];
    if (entry && entry.enhanced && Date.now() - entry.timestamp < 7 * 24 * 60 * 60 * 1000) {
      console.log(`[PromptCache] HIT model=${modelVersion} ratio=${aspectRatio}`);
      return entry.enhanced;
    }
  } catch {
    console.log(`[PromptCache] MISS model=${modelVersion} ratio=${aspectRatio} (storage error)`);
    return null;
  }
  console.log(`[PromptCache] MISS model=${modelVersion} ratio=${aspectRatio}`);
  return null;
}

export function saveEnhancedPromptToCache(prompt, stylePreset, aspectRatio, language, enhanced, modelVersion = "gemini-prompt-enhancer-v2") {
  try {
    const raw = localStorage.getItem(PROMPT_CACHE_KEY);
    const cache = raw ? JSON.parse(raw) : {};
    const key = getCacheKey(prompt, stylePreset, aspectRatio, language, modelVersion);
    cache[key] = { enhanced, timestamp: Date.now() };
    
    // Prune old entries if cache grows too large
    const entries = Object.entries(cache);
    if (entries.length > MAX_CACHE_ENTRIES) {
      const sorted = entries.sort((a, b) => b[1].timestamp - a[1].timestamp);
      const pruned = Object.fromEntries(sorted.slice(0, MAX_CACHE_ENTRIES));
      localStorage.setItem(PROMPT_CACHE_KEY, JSON.stringify(pruned));
    } else {
      localStorage.setItem(PROMPT_CACHE_KEY, JSON.stringify(cache));
    }
  } catch {
    // Ignore cache write failures
  }
}

export function clearPromptCache() {
  try {
    localStorage.removeItem(PROMPT_CACHE_KEY);
  } catch {
    // Ignore
  }
}

// Model-specific cache key suffixes (keeps Kolors, Z-Image-Turbo, Qwen distinct)
export const MODEL_CACHE_VERSIONS = {
  "kolors-character-with-flux": "kolors-character-v1",
  "z-image-turbo": "z-image-turbo-v1",
  "qwen-image-2-1-turbo": "qwen-image-2-1-turbo-v1",
  "qwen-image": "qwen-image-v1",
  "qwen-image-2512": "qwen-image-2512-v1",
  "qwen-image-edit-2511": "qwen-image-edit-2511-v1",
  "flux-2-dev": "flux-2-dev-v1",
  "default": "gemini-prompt-enhancer-v2"
};

export function resolveModelCacheVersion(modelKey, fallback = MODEL_CACHE_VERSIONS.default) {
  const norm = String(modelKey || "").trim().toLowerCase().replace(/_/g, "-");
  return MODEL_CACHE_VERSIONS[norm] || fallback || MODEL_CACHE_VERSIONS.default;
}
