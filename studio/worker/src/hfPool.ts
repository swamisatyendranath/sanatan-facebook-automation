import { Env, splitKeyList } from "./types.js";

interface TokenHealth {
  cooldownUntil: number;
  lastError: string;
  uses: number;
}

const TOKEN_HEALTH = new Map<string, TokenHealth>();
let roundRobinCursor = 0;

export function spaceUrl(spaceId: string): string {
  const [owner, name] = spaceId.split("/", 2);
  const host = `${owner}-${name}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `https://${host}.hf.space`;
}

export function maskToken(token: string): string {
  if (token.length <= 10) return "***";
  return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

export function isQuotaOrRateLimitError(statusOrMsg: number | string, bodyText = ""): boolean {
  if (typeof statusOrMsg === "number") {
    if (statusOrMsg === 429 || statusOrMsg === 402) return true;
  }
  const combined = `${statusOrMsg} ${bodyText}`.toLowerCase();
  return (
    combined.includes("429") ||
    combined.includes("quota") ||
    combined.includes("zerogpu") ||
    combined.includes("rate limit") ||
    combined.includes("too many requests") ||
    combined.includes("exceeded") ||
    combined.includes("gpu duration")
  );
}

export function getOrderedHfTokens(env: Env): Array<{ token: string; index: number; coolingDown: boolean }> {
  const tokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
  if (!tokens.length) return [];

  const now = Date.now();
  const start = roundRobinCursor % tokens.length;
  roundRobinCursor = (roundRobinCursor + 1) % tokens.length;

  const ready: Array<{ token: string; index: number; coolingDown: boolean }> = [];
  const cooling: Array<{ token: string; index: number; coolingDown: boolean }> = [];

  for (let offset = 0; offset < tokens.length; offset += 1) {
    const idx = (start + offset) % tokens.length;
    const tok = tokens[idx];
    const st = TOKEN_HEALTH.get(tok);
    const isCooling = Boolean(st && st.cooldownUntil > now);
    const entry = { token: tok, index: idx, coolingDown: isCooling };
    if (isCooling) cooling.push(entry);
    else ready.push(entry);
  }
  return [...ready, ...cooling];
}

export function recordHfTokenSuccess(token: string): void {
  const prev = TOKEN_HEALTH.get(token);
  TOKEN_HEALTH.set(token, {
    cooldownUntil: 0,
    lastError: "",
    uses: (prev?.uses || 0) + 1,
  });
}

export function recordHfTokenFailure(token: string, errorMsg: string, isQuota: boolean): void {
  const prev = TOKEN_HEALTH.get(token);
  TOKEN_HEALTH.set(token, {
    cooldownUntil: isQuota ? Date.now() + 90_000 : 0,
    lastError: errorMsg.slice(0, 180),
    uses: (prev?.uses || 0) + 1,
  });
}

export function getHfTokensStatus(env: Env): Record<string, unknown> {
  const tokens = splitKeyList(env.HF_TOKENS, env.HF_TOKEN);
  const now = Date.now();
  return {
    configured: tokens.length > 0,
    token_count: tokens.length,
    tokens: tokens.map((tok, i) => {
      const st = TOKEN_HEALTH.get(tok);
      const cooling = Boolean(st && st.cooldownUntil > now);
      return {
        slot: i + 1,
        masked: maskToken(tok),
        cooling_down: cooling,
        status: cooling ? "cooldown" : "ready",
        uses: st?.uses || 0,
        ...(cooling && st?.lastError ? { last_error: st.lastError } : {}),
      };
    }),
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

export async function callWithHfTokenRotation<T>(
  env: Env,
  fn: (token: string | undefined, tokenIndex: number) => Promise<T>,
  allowAnonymousFallback = false,
): Promise<{ result: T; tokenIndex: number }> {
  const ordered = getOrderedHfTokens(env);
  if (!ordered.length) {
    if (allowAnonymousFallback) {
      return { result: await fn(undefined, -1), tokenIndex: -1 };
    }
    throw new Error("HF_TOKENS / HF_TOKEN is not configured.");
  }

  const errors: string[] = [];
  for (const item of ordered) {
    try {
      const result = await fn(item.token, item.index);
      recordHfTokenSuccess(item.token);
      return { result, tokenIndex: item.index };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = err instanceof HfCallError ? err.status : 0;
      const quota = (err instanceof HfCallError && err.quota) || isQuotaOrRateLimitError(status, msg);
      recordHfTokenFailure(item.token, msg, quota);
      errors.push(`slot#${item.index + 1}(...${item.token.slice(-4)}): ${msg.slice(0, 140)}`);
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
      throw new HfCallError(errMsg, 429, isQuotaOrRateLimitError(429, errMsg));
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
