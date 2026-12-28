import { Env, kvGetJson, kvPutJson, splitKeyList } from "./types.js";

export type HfTokenSource = "HF_TOKENS" | "CF_HF_TOKEN" | "HF_TOKEN";

export interface HfTokenPoolEntry {
  token: string;
  source: HfTokenSource;
}

interface TokenHealth {
  cooldownUntil: number;
  invalidUntil?: number;
  status?: "ready" | "resting" | "invalid";
  lastError: string;
  uses: number;
}

interface TokenUsageStats {
  dayKey: string;
  requests_today: number;
  generations_count: number;
  total_requests: number;
  last_used_at: string | null;
  masked?: string;
  source?: HfTokenSource;
}

const TOKEN_HEALTH = new Map<string, TokenHealth>();
const TOKEN_USAGE = new Map<string, TokenUsageStats>();
const KV_HF_COOLDOWN_KEY = "hf:tokens:resting:v1";
const KV_HF_USAGE_KEY = "hf:tokens:usage:v1";
const KV_HF_RR_INDEX_KEY = "hf_rr_index";
const RESTING_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours persistent resting cooldown
const TOKEN_SWITCH_SPACING_MS = 1_500; // Fix 4: Reduced to 1.5s for faster failover
const FAST_FAILOVER_SPACING_MS = 300; // Fix 4: 300ms spacing for rate-limit/auth errors

let roundRobinCursor = 0;

function todayUtcKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getMergedHfTokenEntries(env: Env): HfTokenPoolEntry[] {
  const seen = new Set<string>();
  const entries: HfTokenPoolEntry[] = [];
  const bindings: Array<[HfTokenSource, string | undefined]> = [
    ["HF_TOKENS", env.HF_TOKENS],
    ["CF_HF_TOKEN", env.CF_HF_TOKEN],
    ["HF_TOKEN", env.HF_TOKEN],
  ];

  for (const [source, rawVal] of bindings) {
    for (const token of splitKeyList(rawVal)) {
      if (!seen.has(token)) {
        seen.add(token);
        entries.push({ token, source });
      }
    }
  }
  return entries;
}

export function getMergedHfTokens(env: Env): string[] {
  return getMergedHfTokenEntries(env).map((entry) => entry.token);
}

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

export function isUnauthorizedTokenError(statusOrMsg: number | string, bodyText = ""): boolean {
  if (typeof statusOrMsg === "number" && statusOrMsg === 401) return true;
  const combined = `${statusOrMsg} ${bodyText}`.toLowerCase();
  return (
    /\bhttp\s*401\b/.test(combined) ||
    combined.includes("invalid user token") ||
    combined.includes("invalid username or password") ||
    combined.includes("invalid credentials in explicit header") ||
    combined.includes("token seems invalid") ||
    combined.includes("unauthorized")
  );
}

export function isExplicitZeroGpuQuotaExhausted(statusOrMsg: number | string, bodyText = ""): boolean {
  const combined = `${statusOrMsg} ${bodyText}`.toLowerCase();
  if (
    !combined.includes("exceeded your free zerogpu quota") &&
    !combined.includes("exceeded your zerogpu runs limit")
  ) {
    return false;
  }
  const remMatch = combined.match(/vs\.\s*(\d+)s\s*left/);
  if (remMatch && Number(remMatch[1]) > 10) {
    return false;
  }
  return true;
}

export function isZeroGpuOr429Cooldown(statusOrMsg: number | string, bodyText = ""): boolean {
  if (typeof statusOrMsg === "number" && (statusOrMsg === 429 || statusOrMsg === 402)) return true;
  if (isExplicitZeroGpuQuotaExhausted(statusOrMsg, bodyText)) return true;
  const combined = `${statusOrMsg} ${bodyText}`.toLowerCase();
  return (
    /\bhttp\s*429\b/.test(combined) ||
    /\b429\s*:/.test(combined) ||
    /\bhttp\s*402\b/.test(combined) ||
    /\b402\s*:/.test(combined) ||
    combined.includes("too many requests") ||
    combined.includes("rate limit exceeded") ||
    combined.includes("insufficient credits") ||
    combined.includes("out of credits") ||
    combined.includes("monthly included credits") ||
    combined.includes("payment required")
  );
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

function isPersistedHealthActive(st: TokenHealth | undefined, now: number): boolean {
  if (!st) return false;
  const restingActive =
    Number(st.cooldownUntil || 0) > now &&
    (st.status === "resting" || isZeroGpuOr429Cooldown(st.lastError || ""));
  const invalidActive =
    Number(st.invalidUntil || 0) > now &&
    (st.status === "invalid" || isUnauthorizedTokenError(st.lastError || ""));
  return restingActive || invalidActive;
}

async function loadMergedHealth(env: Env): Promise<Record<string, TokenHealth>> {
  const now = Date.now();
  const persisted = await kvGetJson<Record<string, TokenHealth>>(env.STUDIO_KV, KV_HF_COOLDOWN_KEY, {});
  const merged: Record<string, TokenHealth> = {};

  for (const [id, st] of Object.entries(persisted || {})) {
    if (isPersistedHealthActive(st, now)) {
      merged[id] = st;
    }
  }
  for (const [tok, st] of TOKEN_HEALTH.entries()) {
    const id = tokenKeyId(tok);
    const prevExpiry = Math.max(merged[id]?.cooldownUntil || 0, merged[id]?.invalidUntil || 0);
    const curExpiry = Math.max(st.cooldownUntil || 0, st.invalidUntil || 0);
    if (curExpiry > prevExpiry && isPersistedHealthActive(st, now)) {
      merged[id] = st;
    }
  }
  return merged;
}

async function persistHealth(env: Env, healthMap: Record<string, TokenHealth>): Promise<void> {
  const now = Date.now();
  const pruned: Record<string, TokenHealth> = {};
  for (const [id, st] of Object.entries(healthMap)) {
    if (isPersistedHealthActive(st, now)) {
      pruned[id] = st;
    }
  }
  await kvPutJson(env.STUDIO_KV, KV_HF_COOLDOWN_KEY, pruned, 86400);
}

export interface OrderedHfToken {
  token: string;
  source: HfTokenSource;
  index: number;
  coolingDown: boolean;
  invalid: boolean;
  health?: TokenHealth;
}

export async function getOrderedHfTokens(env: Env): Promise<OrderedHfToken[]> {
  const entries = getMergedHfTokenEntries(env);
  if (!entries.length) return [];

  const now = Date.now();
  const healthMap = await loadMergedHealth(env);
  const start = await readKvRrIndex(env, entries.length);
  const nextIdx = (start + 1) % entries.length;
  roundRobinCursor = nextIdx;
  try {
    await env.STUDIO_KV?.put(KV_HF_RR_INDEX_KEY, String(nextIdx));
  } catch {
    // ignore non-critical KV pointer write error
  }

  const ready: OrderedHfToken[] = [];
  const cooling: OrderedHfToken[] = [];
  const invalid: OrderedHfToken[] = [];

  for (let offset = 0; offset < entries.length; offset += 1) {
    const idx = (start + offset) % entries.length;
    const { token: tok, source } = entries[idx];
    const st = healthMap[tokenKeyId(tok)] || TOKEN_HEALTH.get(tok);
    const isInvalid = Boolean(st && Number(st.invalidUntil || 0) > now && st.status === "invalid");
    const isCooling = !isInvalid && Boolean(st && Number(st.cooldownUntil || 0) > now);
    const orderedEntry: OrderedHfToken = { token: tok, source, index: idx, coolingDown: isCooling, invalid: isInvalid, health: st };
    if (isInvalid) invalid.push(orderedEntry);
    else if (isCooling) cooling.push(orderedEntry);
    else ready.push(orderedEntry);
  }
  return [...ready, ...cooling, ...invalid];
}

function resolveTokenSource(env: Env, token: string): HfTokenSource {
  const found = getMergedHfTokenEntries(env).find((entry) => entry.token === token);
  return found?.source || "HF_TOKENS";
}

async function loadMergedUsage(env: Env): Promise<Record<string, TokenUsageStats>> {
  const persisted = await kvGetJson<Record<string, TokenUsageStats>>(env.STUDIO_KV, KV_HF_USAGE_KEY, {}).catch(() => ({}));
  const merged: Record<string, TokenUsageStats> = { ...(persisted || {}) };
  for (const [id, st] of TOKEN_USAGE.entries()) {
    const prev = merged[id];
    const prevTotal = Number(prev?.total_requests || 0);
    const curTotal = Number(st.total_requests || 0);
    const prevTime = prev?.last_used_at ? Date.parse(prev.last_used_at) : 0;
    const curTime = st.last_used_at ? Date.parse(st.last_used_at) : 0;
    if (!prev || curTotal > prevTotal || curTime > prevTime) {
      merged[id] = st;
    }
  }
  return merged;
}

async function recordHfTokenUsage(env: Env, token: string, succeeded: boolean): Promise<void> {
  const id = tokenKeyId(token);
  const today = todayUtcKey();
  const nowIso = new Date().toISOString();
  const source = resolveTokenSource(env, token);
  const masked = maskToken(token);

  try {
    const usageMap = await loadMergedUsage(env);
    const prev = usageMap[id];
    const sameDay = prev?.dayKey === today;
    const next: TokenUsageStats = {
      dayKey: today,
      requests_today: (sameDay ? Number(prev?.requests_today || 0) : 0) + 1,
      generations_count: (sameDay ? Number(prev?.generations_count || 0) : 0) + (succeeded ? 1 : 0),
      total_requests: Number(prev?.total_requests || 0) + 1,
      last_used_at: nowIso,
      masked,
      source,
    };
    TOKEN_USAGE.set(id, next);
    usageMap[id] = next;
    await kvPutJson(env.STUDIO_KV, KV_HF_USAGE_KEY, usageMap);
  } catch {
    const prevMem = TOKEN_USAGE.get(id);
    const sameDay = prevMem?.dayKey === today;
    TOKEN_USAGE.set(id, {
      dayKey: today,
      requests_today: (sameDay ? prevMem.requests_today : 0) + 1,
      generations_count: (sameDay ? prevMem.generations_count : 0) + (succeeded ? 1 : 0),
      total_requests: (prevMem?.total_requests || 0) + 1,
      last_used_at: nowIso,
      masked,
      source,
    });
  }
}

export async function recordHfTokenSuccess(env: Env, token: string): Promise<void> {
  const id = tokenKeyId(token);
  const prev = TOKEN_HEALTH.get(token);
  TOKEN_HEALTH.set(token, {
    cooldownUntil: 0,
    invalidUntil: 0,
    status: "ready",
    lastError: "",
    uses: (prev?.uses || 0) + 1,
  });
  const healthMap = await loadMergedHealth(env);
  if (healthMap[id]) {
    delete healthMap[id];
    await persistHealth(env, healthMap);
  }
  await recordHfTokenUsage(env, token, true);
}

export async function recordHfTokenFailure(
  env: Env,
  token: string,
  errorMsg: string,
  explicitQuotaOrInvalid = false,
  statusCode = 0,
): Promise<void> {
  const id = tokenKeyId(token);
  const prev = TOKEN_HEALTH.get(token);
  const unauthorized = isUnauthorizedTokenError(statusCode || errorMsg, errorMsg);
  const explicitCooldown =
    !unauthorized &&
    (explicitQuotaOrInvalid || isZeroGpuOr429Cooldown(statusCode || errorMsg, errorMsg));
  const now = Date.now();
  const record: TokenHealth = {
    cooldownUntil: explicitCooldown ? now + RESTING_COOLDOWN_MS : 0,
    invalidUntil: unauthorized ? now + RESTING_COOLDOWN_MS : 0,
    status: unauthorized ? "invalid" : explicitCooldown ? "resting" : "ready",
    lastError: errorMsg.slice(0, 180),
    uses: (prev?.uses || 0) + 1,
  };
  TOKEN_HEALTH.set(token, record);
  if (explicitCooldown || unauthorized) {
    const healthMap = await loadMergedHealth(env);
    healthMap[id] = record;
    await persistHealth(env, healthMap);
  }
  await recordHfTokenUsage(env, token, false);
}

export async function getHfTokensStatus(env: Env): Promise<Record<string, unknown>> {
  const entries = getMergedHfTokenEntries(env);
  const now = Date.now();
  const today = todayUtcKey();
  const [healthMap, usageMap] = await Promise.all([loadMergedHealth(env), loadMergedUsage(env)]);
  const nextSlot = entries.length ? (await readKvRrIndex(env, entries.length)) + 1 : 0;
  let restingCount = 0;
  let invalidCount = 0;
  const sourceCounts: Record<HfTokenSource, number> = { HF_TOKENS: 0, CF_HF_TOKEN: 0, HF_TOKEN: 0 };

  const items = entries.map(({ token: tok, source }, i) => {
    sourceCounts[source] += 1;
    const id = tokenKeyId(tok);
    const st = healthMap[id] || TOKEN_HEALTH.get(tok);
    const usage = usageMap[id];
    const invalid = Boolean(st && Number(st.invalidUntil || 0) > now && st.status === "invalid");
    const resting = !invalid && Boolean(st && Number(st.cooldownUntil || 0) > now);
    if (invalid) invalidCount += 1;
    else if (resting) restingCount += 1;
    const expiry = invalid ? Number(st?.invalidUntil || 0) : resting ? Number(st?.cooldownUntil || 0) : 0;
    const remainingSec = expiry > now ? Math.max(0, Math.ceil((expiry - now) / 1000)) : 0;
    const statusLabel = invalid ? "invalid" : resting ? "resting" : "ready";
    const sameDay = usage?.dayKey === today;
    const requestsToday = sameDay ? Number(usage?.requests_today || 0) : 0;
    const generationsCount = sameDay ? Number(usage?.generations_count || 0) : 0;
    const totalRequests = Number(usage?.total_requests || st?.uses || 0);
    return {
      slot: i + 1,
      index: i + 1,
      source,
      masked: maskToken(tok),
      cooling_down: resting,
      resting,
      invalid,
      status: statusLabel,
      resting_until: resting && st?.cooldownUntil ? new Date(st.cooldownUntil).toISOString() : null,
      remaining_cooldown_sec: resting ? remainingSec : 0,
      cooldown_remaining_seconds: remainingSec,
      resting_hours_remaining: resting ? Number((remainingSec / 3600).toFixed(1)) : 0,
      requests_today: requestsToday,
      generations_count: generationsCount,
      total_requests: totalRequests,
      uses: totalRequests,
      last_used_at: usage?.last_used_at || null,
      ...((resting || invalid) && st?.lastError ? { last_error: st.lastError } : {}),
    };
  });

  const readyCount = Math.max(0, entries.length - restingCount - invalidCount);

  return {
    configured: entries.length > 0,
    token_count: entries.length,
    ready_count: readyCount,
    resting_count: restingCount,
    invalid_count: invalidCount,
    sources: sourceCounts,
    next_rotation_slot: nextSlot,
    cooldown_policy:
      "Merged HF_TOKENS + CF_HF_TOKEN + HF_TOKEN pool with 1.5s switch pacing, 24h KV cooldown on ZeroGPU quota/429, and automatic 401 skip",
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
  orderedTokens?: OrderedHfToken[];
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
    throw new Error("HF_TOKENS / CF_HF_TOKEN / HF_TOKEN is not configured.");
  }

  const readyOnly = ordered.filter(
    (item) => !item.coolingDown && !item.invalid && !session?.exhaustedInSession.has(item.token),
  );
  if (!readyOnly.length) {
    throw new Error(
      `All ${ordered.length} Hugging Face tokens across HF_TOKENS + CF_HF_TOKEN are resting or invalid; switching to next studio provider.`,
    );
  }

  const errors: string[] = [];
  let prevWasInvalid = false;
  let prevWasRateLimit = false;
  for (let attemptIdx = 0; attemptIdx < readyOnly.length; attemptIdx += 1) {
    if (session && session.subrequestsUsed + costPerAttempt > maxSubrequestsBudget) {
      errors.push("Subrequest budget reserved for backup providers");
      break;
    }
    // Fix 4: Fast cooldown spacing for rate-limit/auth errors, normal spacing otherwise
    if (attemptIdx > 0) {
      if (prevWasInvalid || prevWasRateLimit) {
        await sleep(FAST_FAILOVER_SPACING_MS);
      } else {
        await sleep(TOKEN_SWITCH_SPACING_MS);
      }
    }
    const item = readyOnly[attemptIdx];
    prevWasInvalid = false;
    prevWasRateLimit = false;
    if (session) {
      session.subrequestsUsed += costPerAttempt;
    }
    try {
      const result = await fn(item.token, item.index);
      await recordHfTokenSuccess(env, item.token);
      console.log(`[HF Pool] ok slot#${item.index + 1}/${ordered.length} source=${item.source} token=${maskToken(item.token)}`);
      return { result, tokenIndex: item.index };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errStatus = err instanceof HfCallError ? err.status : 0;
      const unauthorized = isUnauthorizedTokenError(errStatus, msg);
      const explicitCooldown = !unauthorized && isZeroGpuOr429Cooldown(errStatus, msg);
      if (unauthorized) {
        item.invalid = true;
        prevWasInvalid = true;
        session?.exhaustedInSession.add(item.token);
        if (session) session.subrequestsUsed += 1;
        console.warn(`[HF Pool] invalid(401) skipped slot#${item.index + 1}/${ordered.length} source=${item.source} token=${maskToken(item.token)}`);
      } else if (explicitCooldown) {
        item.coolingDown = true;
        prevWasRateLimit = true;
        session?.exhaustedInSession.add(item.token);
        if (session) session.subrequestsUsed += 2;
        console.warn(`[HF Pool] resting(24h) slot#${item.index + 1}/${ordered.length} source=${item.source} token=${maskToken(item.token)}`);
      }
      await recordHfTokenFailure(env, item.token, msg, explicitCooldown || unauthorized, errStatus);
      const tag = unauthorized ? "[invalid-401-skipped]" : explicitCooldown ? "[24h-resting]" : "";
      errors.push(
        `slot#${item.index + 1}[${item.source}](...${item.token.slice(-4)})${tag}: ${msg.slice(0, 140)}`,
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
  ["https://kwai-kolors-kolors.hf.space::infer", 2],
  ["https://kwai-kolors-kolors-character-with-flux.hf.space::infer", 0],
  ["https://tongyi-mai-z-image-turbo.hf.space::generate", 0],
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
