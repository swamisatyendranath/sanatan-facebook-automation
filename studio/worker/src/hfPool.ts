import { Env, kvGetJson, kvPutJson, splitKeyList } from "./types.js";

interface TokenHealth {
  cooldownUntil: number;
  lastError: string;
  uses: number;
}

const TOKEN_HEALTH = new Map<string, TokenHealth>();
const KV_HF_COOLDOWN_KEY = "hf:tokens:resting:v1";
const KV_HF_RR_INDEX_KEY = "hf_rr_index";
const RESTING_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours persistent resting cooldown
const TOKEN_SWITCH_SPACING_MS = 3_000; // 3 seconds spacing between HF token switches

let roundRobinCursor = 0;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tokenKeyId(token: string): string {
  return token.length > 6 ? token.slice(-6) : token;
}

export function spaceUrl(spaceId: string): string {
  const [owner, name] = spaceId.split("/", 2);
  const host = `${owner}-${name}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `https://${host}.hf.space`;
}

export function maskToken(token: string): string {
  if (token.length <= 10) return "***";
  return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

export function isExplicitZeroGpuQuotaExhausted(statusOrMsg: number | string, bodyText = ""): boolean {
  const combined = `${statusOrMsg} ${bodyText}`.toLowerCase();
  if (!combined.includes("exceeded your free zerogpu quota")) return false;
  const remMatch = combined.match(/vs\.\s*(\d+)s\s*left/);
  if (remMatch && Number(remMatch[1]) > 10) {
    return false;
  }
  return true;
}

export function isQuotaOrRateLimitError(statusOrMsg: number | string, bodyText = ""): boolean {
  if (typeof statusOrMsg === "number") {
    if (statusOrMsg === 429 || statusOrMsg === 402 || statusOrMsg === 503) return true;
  }
  const combined = `${statusOrMsg} ${bodyText}`.toLowerCase();
  return (
    combined.includes("429") ||
    combined.includes("503") ||
    combined.includes("quota") ||
    combined.includes("zerogpu") ||
    combined.includes("rate limit") ||
    combined.includes("too many requests") ||
    combined.includes("exceeded") ||
    combined.includes("gpu duration") ||
    combined.includes("service unavailable") ||
    combined.includes("temporarily unavailable")
  );
}

async function readKvRrIndex(env: Env, tokenCount: number): Promise<number> {
  if (tokenCount <= 0) return 0;
  try {
    const raw = await env.STUDIO_KV?.get(KV_HF_RR_INDEX_KEY);
    if (raw !== null && raw !== undefined) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        roundRobinCursor = parsed % tokenCount;
        return roundRobinCursor;
      }
    }
  } catch {
    // fall back to in-memory cursor
  }
  return roundRobinCursor % tokenCount;
}

async function loadMergedHealth(env: Env): Promise<Record<string, TokenHealth>> {
  const now = Date.now();
  const persisted = await kvGetJson<Record<string, TokenHealth>>(env.STUDIO_KV, KV_HF_COOLDOWN_KEY, {});
  const merged: Record<string, TokenHealth> = {};

  for (const [id, st] of Object.entries(persisted || {})) {
    if (st && Number(st.cooldownUntil || 0) > now && isExplicitZeroGpuQuotaExhausted(st.lastError || "")) {
      merged[id] = st;
    }
  }
  for (const [tok, st] of TOKEN_HEALTH.entries()) {
    const id = tokenKeyId(tok);
    if (st.cooldownUntil > (merged[id]?.cooldownUntil || 0) && isExplicitZeroGpuQuotaExhausted(st.lastError || "")) {
      merged[id] = st;
    }
  }
  return merged;
}

async function persistHealth(env: Env, healthMap: Record<string, TokenHealth>): Promise<void> {
  const now = Date.now();
  const pruned: Record<string, TokenHealth> = {};
  for (const [id, st] of Object.entries(healthMap)) {
    if (st && st.cooldownUntil > now && isExplicitZeroGpuQuotaExhausted(st.lastError || "")) {
      pruned[id] = st;
    }
  }
  await kvPutJson(env.STUDIO_KV, KV_HF_COOLDOWN_KEY, pruned, 86400);
}

export async function getOrderedHfTokens(
  env: Env,
): Promise<Array<{ token: string; index: number; coolingDown: boolean; health?: TokenHealth }>> {
  const tokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
  if (!tokens.length) return [];

  const now = Date.now();
  const healthMap = await loadMergedHealth(env);
  const start = await readKvRrIndex(env, tokens.length);
  const nextIdx = (start + 1) % tokens.length;
  roundRobinCursor = nextIdx;
  try {
    await env.STUDIO_KV?.put(KV_HF_RR_INDEX_KEY, String(nextIdx));
  } catch {
    // ignore non-critical KV pointer write error
  }

  const ready: Array<{ token: string; index: number; coolingDown: boolean; health?: TokenHealth }> = [];
  const cooling: Array<{ token: string; index: number; coolingDown: boolean; health?: TokenHealth }> = [];

  for (let offset = 0; offset < tokens.length; offset += 1) {
    const idx = (start + offset) % tokens.length;
    const tok = tokens[idx];
    const st = healthMap[tokenKeyId(tok)] || TOKEN_HEALTH.get(tok);
    const isCooling = Boolean(st && st.cooldownUntil > now);
    const entry = { token: tok, index: idx, coolingDown: isCooling, health: st };
    if (isCooling) cooling.push(entry);
    else ready.push(entry);
  }
  return [...ready, ...cooling];
}

export async function recordHfTokenSuccess(env: Env, token: string): Promise<void> {
  const id = tokenKeyId(token);
  const prev = TOKEN_HEALTH.get(token);
  TOKEN_HEALTH.set(token, {
    cooldownUntil: 0,
    lastError: "",
    uses: (prev?.uses || 0) + 1,
  });
  const healthMap = await loadMergedHealth(env);
  if (healthMap[id]) {
    delete healthMap[id];
    await persistHealth(env, healthMap);
  }
}

export async function recordHfTokenFailure(env: Env, token: string, errorMsg: string, _isQuota = false): Promise<void> {
  const id = tokenKeyId(token);
  const prev = TOKEN_HEALTH.get(token);
  const explicitQuotaExhausted = isExplicitZeroGpuQuotaExhausted(errorMsg);
  const cooldownUntil = explicitQuotaExhausted ? Date.now() + RESTING_COOLDOWN_MS : 0;
  const record: TokenHealth = {
    cooldownUntil,
    lastError: errorMsg.slice(0, 180),
    uses: (prev?.uses || 0) + 1,
  };
  TOKEN_HEALTH.set(token, record);
  if (explicitQuotaExhausted) {
    const healthMap = await loadMergedHealth(env);
    healthMap[id] = record;
    await persistHealth(env, healthMap);
  }
}

export async function getHfTokensStatus(env: Env): Promise<Record<string, unknown>> {
  const tokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
  const now = Date.now();
  const healthMap = await loadMergedHealth(env);
  const nextSlot = tokens.length ? (await readKvRrIndex(env, tokens.length)) + 1 : 0;
  let restingCount = 0;

  const items = tokens.map((tok, i) => {
    const st = healthMap[tokenKeyId(tok)] || TOKEN_HEALTH.get(tok);
    const resting = Boolean(st && st.cooldownUntil > now);
    if (resting) restingCount += 1;
    const remainingSec = resting ? Math.max(0, Math.ceil((st!.cooldownUntil - now) / 1000)) : 0;
    return {
      slot: i + 1,
      index: i + 1,
      masked: maskToken(tok),
      cooling_down: resting,
      resting,
      status: resting ? "resting" : "ready",
      cooldown_remaining_seconds: remainingSec,
      resting_hours_remaining: resting ? Number((remainingSec / 3600).toFixed(1)) : 0,
      uses: st?.uses || 0,
      ...(resting && st?.lastError ? { last_error: st.lastError } : {}),
    };
  });

  return {
    configured: tokens.length > 0,
    token_count: tokens.length,
    ready_count: tokens.length - restingCount,
    resting_count: restingCount,
    next_rotation_slot: nextSlot,
    cooldown_policy: "24h KV resting only on explicit 'exceeded your free ZeroGPU quota' with 3s token spacing & persistent hf_rr_index",
    tokens: items,
  };
}

export class HfCallError extends Error {
  status: number;
  quota: boolean;
  constructor(message: string, status = 502, quota = false) {
    super(message);
    this.status = status;
    this.quota = quota;
  }
}

export interface HfRotationSession {
  orderedTokens?: Array<{ token: string; index: number; coolingDown: boolean; health?: TokenHealth }>;
  exhaustedInSession: Set<string>;
  subrequestsUsed: number;
}

export function createHfRotationSession(): HfRotationSession {
  return { exhaustedInSession: new Set<string>(), subrequestsUsed: 0 };
}

export async function callWithHfTokenRotation<T>(
  env: Env,
  fn: (token: string | undefined, tokenIndex: number) => Promise<T>,
  allowAnonymousFallback = false,
  session?: HfRotationSession,
  costPerAttempt = 2,
  maxSubrequestsBudget = 42,
): Promise<{ result: T; tokenIndex: number }> {
  const ordered = session?.orderedTokens ?? (await getOrderedHfTokens(env));
  if (session && !session.orderedTokens) {
    session.orderedTokens = ordered;
    session.subrequestsUsed += 3;
  }
  if (!ordered.length) {
    if (allowAnonymousFallback) {
      return { result: await fn(undefined, -1), tokenIndex: -1 };
    }
    throw new Error("HF_TOKENS / HF_TOKEN is not configured.");
  }

  const readyOnly = ordered.filter((item) => !item.coolingDown && !session?.exhaustedInSession.has(item.token));
  if (!readyOnly.length) {
    throw new Error(
      `All ${ordered.length} HF_TOKENS are currently in 24h ZeroGPU resting cooldown; switching to next studio provider.`,
    );
  }

  const errors: string[] = [];
  for (let attemptIdx = 0; attemptIdx < readyOnly.length; attemptIdx += 1) {
    if (session && session.subrequestsUsed + costPerAttempt > maxSubrequestsBudget) {
      errors.push("Subrequest budget reserved for backup providers");
      break;
    }
    if (attemptIdx > 0) {
      await sleep(TOKEN_SWITCH_SPACING_MS);
    }
    const item = readyOnly[attemptIdx];
    if (session) {
      session.subrequestsUsed += costPerAttempt;
    }
    try {
      const result = await fn(item.token, item.index);
      await recordHfTokenSuccess(env, item.token);
      return { result, tokenIndex: item.index };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const explicitQuota = isExplicitZeroGpuQuotaExhausted(msg);
      if (explicitQuota) {
        item.coolingDown = true;
        session?.exhaustedInSession.add(item.token);
        if (session) session.subrequestsUsed += 2;
      }
      await recordHfTokenFailure(env, item.token, msg, explicitQuota);
      errors.push(
        `slot#${item.index + 1}(...${item.token.slice(-4)})${explicitQuota ? "[24h-resting]" : ""}: ${msg.slice(0, 140)}`,
      );
    }
  }
  throw new Error(errors.join(" | "));
}

export async function uploadBytesToGradio(
  baseUrl: string,
  bytes: Uint8Array,
  mimeType: string,
  fileName: string,
  hfToken?: string,
): Promise<string> {
  const form = new FormData();
  form.append("files", new Blob([bytes], { type: mimeType }), fileName);
  const headers: Record<string, string> = {};
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;
  const resp = await fetch(`${baseUrl}/gradio_api/upload`, { method: "POST", headers, body: form });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new HfCallError(`Gradio upload HTTP ${resp.status}: ${txt.slice(0, 120)}`, resp.status, isQuotaOrRateLimitError(resp.status, txt));
  }
  const paths = (await resp.json()) as string[];
  if (!Array.isArray(paths) || !paths[0]) {
    throw new HfCallError("Gradio upload returned no file path.", 502, false);
  }
  return paths[0];
}

export async function submitGradioCall(
  baseUrl: string,
  apiName: string,
  data: unknown[],
  hfToken?: string,
): Promise<string> {
  const cleanName = apiName.replace(/^\/+/, "");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;
  const resp = await fetch(`${baseUrl}/gradio_api/call/${cleanName}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ data }),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new HfCallError(`Gradio /call/${cleanName} HTTP ${resp.status}: ${txt.slice(0, 140)}`, resp.status, isQuotaOrRateLimitError(resp.status, txt));
  }
  const out = (await resp.json()) as { event_id?: string };
  if (!out.event_id) throw new HfCallError("Gradio call did not return event_id.", 502, false);
  return out.event_id;
}

export async function waitGradioCallResult(
  baseUrl: string,
  apiName: string,
  eventId: string,
  hfToken?: string,
  timeoutMs = 22_000,
): Promise<unknown[]> {
  const cleanName = apiName.replace(/^\/+/, "");
  const headers: Record<string, string> = {};
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${baseUrl}/gradio_api/call/${cleanName}/${eventId}`, {
      headers,
      signal: controller.signal,
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      throw new HfCallError(`Gradio SSE HTTP ${resp.status}: ${txt.slice(0, 140)}`, resp.status, isQuotaOrRateLimitError(resp.status, txt));
    }
    const text = await resp.text();
    const errMatch = text.match(/event:\s*error\s*\ndata:\s*(.+)/);
    if (errMatch) {
      const errMsg = errMatch[1].slice(0, 260);
      const isQuota = isQuotaOrRateLimitError(502, errMsg);
      throw new HfCallError(errMsg, isQuota ? 429 : 502, isQuota);
    }
    const okMatch = text.match(/event:\s*complete\s*\ndata:\s*(.+)/);
    if (!okMatch) {
      throw new HfCallError("Gradio stream ended without complete event.", 504, false);
    }
    return JSON.parse(okMatch[1]) as unknown[];
  } finally {
    clearTimeout(timer);
  }
}

const FN_INDEX_CACHE = new Map<string, number>([
  ["https://hugging-apps-qwen-qwen-image-2-1-turbo.hf.space::generate", 5],
  ["https://qwen-qwen-image.hf.space::infer", 1],
  ["https://qwen-qwen-image-2512.hf.space::infer", 1],
  ["https://multimodalart-qwen-image-fast.hf.space::infer", 1],
  ["https://qwen-qwen-image-edit.hf.space::infer", 2],
  ["https://black-forest-labs-flux-1-dev.hf.space::infer", 2],
  ["https://munavirkk-ltx-2-5-video-studio.hf.space::generate_i2v", 12],
  ["https://lightricks-ltx-2-3.hf.space::generate_video", 2],
  ["https://lightricks-ltx-video-distilled.hf.space::image_to_video", 5],
  ["https://zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space::generate_video", 0],
  ["https://saravutw-wan2-2-i2v-lightning-4-8step-custom.hf.space::generate_video", 0],
  ["https://ast-1320-wan-2-2-14b-image-to-video-lightning.hf.space::generate_video", 1],
]);

async function resolveGradioFnIndex(baseUrl: string, apiName: string, hfToken?: string): Promise<number | null> {
  const cleanName = apiName.replace(/^\/+/, "");
  const cacheKey = `${baseUrl}::${cleanName}`;
  if (FN_INDEX_CACHE.has(cacheKey)) {
    return FN_INDEX_CACHE.get(cacheKey)!;
  }
  const headers: Record<string, string> = {};
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;
  const resp = await fetch(`${baseUrl}/config`, { headers }).catch(() => null);
  if (!resp?.ok) return null;
  const cfg = (await resp.json().catch(() => null)) as { dependencies?: Array<{ id?: number; api_name?: string }> } | null;
  const dep = cfg?.dependencies?.find((d) => String(d.api_name || "").replace(/^\/+/, "") === cleanName);
  if (typeof dep?.id !== "number") return null;
  FN_INDEX_CACHE.set(cacheKey, dep.id);
  return dep.id;
}

export async function joinGradioQueue(
  baseUrl: string,
  apiName: string,
  data: unknown[],
  hfToken?: string,
): Promise<{ sessionHash: string; queueMode: "queue" | "call" }> {
  const fnIndex = await resolveGradioFnIndex(baseUrl, apiName, hfToken);
  if (fnIndex === null) {
    const eid = await submitGradioCall(baseUrl, apiName, data, hfToken);
    return { sessionHash: eid, queueMode: "call" };
  }

  const sessionHash = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;

  const joinResp = await fetch(`${baseUrl}/gradio_api/queue/join`, {
    method: "POST",
    headers,
    body: JSON.stringify({ data, event_data: null, fn_index: fnIndex, session_hash: sessionHash }),
  });
  if (!joinResp.ok) {
    const txt = await joinResp.text().catch(() => "");
    throw new HfCallError(
      `Gradio queue/join HTTP ${joinResp.status}: ${txt.slice(0, 140)}`,
      joinResp.status,
      isQuotaOrRateLimitError(joinResp.status, txt),
    );
  }
  return { sessionHash, queueMode: "queue" };
}

export async function waitGradioQueueResult(
  baseUrl: string,
  sessionHash: string,
  hfToken?: string,
  timeoutMs = 35_000,
): Promise<unknown[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const sseResp = await fetch(`${baseUrl}/gradio_api/queue/data?session_hash=${encodeURIComponent(sessionHash)}`, {
      headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {},
      signal: controller.signal,
    });
    if (!sseResp.ok || !sseResp.body) {
      const txt = await sseResp.text().catch(() => "");
      throw new HfCallError(
        `Gradio queue/data HTTP ${sseResp.status}: ${txt.slice(0, 140)}`,
        sseResp.status,
        isQuotaOrRateLimitError(sseResp.status, txt),
      );
    }

    const reader = sseResp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = done ? "" : (lines.pop() || "");
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const jsonPart = line.slice(5).trim();
        if (!jsonPart || jsonPart === "null") continue;
        let evt: { msg?: string; output?: { error?: string | null; data?: unknown[] } } | null = null;
        try {
          evt = JSON.parse(jsonPart);
        } catch {
          continue;
        }
        if (evt?.msg === "process_completed") {
          const outErr = evt.output?.error;
          if (outErr) {
            const errStr = String(outErr).slice(0, 260);
            const isQuota = isQuotaOrRateLimitError(502, errStr);
            throw new HfCallError(errStr, isQuota ? 429 : 502, isQuota);
          }
          if (Array.isArray(evt.output?.data)) {
            return evt.output.data;
          }
          throw new HfCallError("Gradio queue completed with empty output.", 502, false);
        }
      }
      if (done) break;
    }
    throw new HfCallError("Gradio queue stream ended before completion.", 504, false);
  } finally {
    clearTimeout(timer);
  }
}

export async function runGradioQueueCall(
  baseUrl: string,
  apiName: string,
  data: unknown[],
  hfToken?: string,
  timeoutMs = 35_000,
): Promise<unknown[]> {
  const { sessionHash, queueMode } = await joinGradioQueue(baseUrl, apiName, data, hfToken);
  if (queueMode === "call") {
    return await waitGradioCallResult(baseUrl, apiName, sessionHash, hfToken, timeoutMs);
  }
  return await waitGradioQueueResult(baseUrl, sessionHash, hfToken, timeoutMs);
}

export function extractGradioFileUrl(baseUrl: string, item: unknown): string {
  if (!item) return "";
  if (typeof item === "string") {
    if (item.startsWith("http://") || item.startsWith("https://")) return item;
    if (item.startsWith("/")) return `${baseUrl}${item}`;
    return `${baseUrl}/gradio_api/file=${item}`;
  }
  if (typeof item === "object") {
    const obj = item as Record<string, unknown>;
    if (typeof obj.url === "string" && obj.url) return obj.url;
    if (typeof obj.path === "string" && obj.path) return `${baseUrl}/gradio_api/file=${obj.path}`;
    if (obj.video) return extractGradioFileUrl(baseUrl, obj.video);
    if (obj.audio) return extractGradioFileUrl(baseUrl, obj.audio);
  }
  return "";
}
