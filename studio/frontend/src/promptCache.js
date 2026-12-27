// Local prompt enhancement cache to avoid redundant API calls
const PROMPT_CACHE_KEY = "sanatan-prompt-cache-v1";
const MAX_CACHE_ENTRIES = 100;

function getCacheKey(prompt, stylePreset, aspectRatio, language, modelVersion = "gemini-prompt-enhancer-v2") {
  const normalized = String(prompt || "").trim().toLowerCase().slice(0, 500);
  return `${normalized}::${stylePreset}::${aspectRatio}::${language}::${modelVersion}`;
}

export function getEnhancedPromptFromCache(prompt, stylePreset, aspectRatio, language, modelVersion = "gemini-prompt-enhancer-v2") {
  try {
    const raw = localStorage.getItem(PROMPT_CACHE_KEY);
    if (!raw) return null;
    const cache = JSON.parse(raw);
    const key = getCacheKey(prompt, stylePreset, aspectRatio, language, modelVersion);
    const entry = cache[key];
    if (entry && entry.enhanced && Date.now() - entry.timestamp < 7 * 24 * 60 * 60 * 1000) {
      return entry.enhanced;
    }
  } catch {
    return null;
  }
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
