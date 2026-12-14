#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.join(WORKER_DIR, "dist");
const DEFAULT_ENV_PATH = path.resolve(WORKER_DIR, "../backend/.env");

const SECRET_KEYS = [
  "STUDIO_ACCESS_TOKEN",
  "GEMINI_API_KEY",
  "GEMINI_API_KEYS",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "GOOGLE_DRIVE_TOKEN_SECRET",
  "CANVA_CLIENT_ID",
  "CANVA_CLIENT_SECRET",
  "CANVA_REDIRECT_URI",
  "HF_TOKEN",
  "HF_TOKENS",
  "CF_HF_TOKEN",
  "NVIDIA_API_KEY",
  "NVIDIA_API_KEYS",
  "SONEX_API_KEY",
  "POLLINATIONS_API_KEY",
  "VOICE_CLONE_API_URL",
  "VOICE_CLONE_SPACE_ID",
  "ACESTEP_API_BASE_URL",
  "ACESTEP_API_KEY",
];

function loadEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eq = line.indexOf("=");
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (k && v) out[k] = v;
  }
  return out;
}

function parseWranglerToml(filePath) {
  const txt = fs.readFileSync(filePath, "utf8");
  const nameMatch = txt.match(/^name\s*=\s*"([^"]+)"/m);
  const compatMatch = txt.match(/^compatibility_date\s*=\s*"([^"]+)"/m);
  const kvIdMatch = txt.match(/binding\s*=\s*"STUDIO_KV"[\s\S]*?id\s*=\s*"([^"]+)"/m);
  const vars = {};
  const varsSection = txt.match(/\[vars\]([\s\S]*)$/);
  if (varsSection) {
    for (const line of varsSection[1].split(/\r?\n/)) {
      const m = line.trim().match(/^([A-Z0-9_]+)\s*=\s*"([^"]*)"$/);
      if (m) vars[m[1]] = m[2];
    }
  }
  return {
    name: nameMatch ? nameMatch[1] : "sanatan-studio-backend",
    compatibilityDate: compatMatch ? compatMatch[1] : "2025-03-01",
    kvId: kvIdMatch ? kvIdMatch[1] : "",
    hasAi: /\[ai\]/.test(txt),
    vars,
  };
}

async function cfApi(token, apiPath, options = {}) {
  const resp = await fetch(`https://api.cloudflare.com/client/v4${apiPath}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const data = await resp.json();
  if (!resp.ok || !data.success) {
    throw new Error(`Cloudflare API ${apiPath} failed (${resp.status}): ${JSON.stringify(data.errors || data)}`);
  }
  return data.result;
}

async function main() {
  const cfToken = (process.env.CLOUDFLARE_API_TOKEN || "").trim();
  if (!cfToken) {
    console.error("ERROR: CLOUDFLARE_API_TOKEN environment variable is required.");
    process.exit(1);
  }
  if (!fs.existsSync(path.join(DIST_DIR, "index.js"))) {
    console.error("ERROR: dist/index.js not found. Run `pnpm run build` first.");
    process.exit(1);
  }

  const cfg = parseWranglerToml(path.join(WORKER_DIR, "wrangler.toml"));
  const accounts = await cfApi(cfToken, "/accounts");
  if (!Array.isArray(accounts) || !accounts.length) {
    throw new Error("No Cloudflare account found for this token.");
  }
  const accountId = accounts[0].id;
  const subInfo = await cfApi(cfToken, `/accounts/${accountId}/workers/subdomain`);
  const subdomain = subInfo.subdomain;
  const workerUrl = `https://${cfg.name}.${subdomain}.workers.dev`;

  console.log(`Deploying Worker '${cfg.name}' to ${workerUrl} (account ${accountId})...`);

  const bindings = [];
  if (cfg.kvId) {
    bindings.push({ type: "kv_namespace", name: "STUDIO_KV", namespace_id: cfg.kvId });
  }
  if (cfg.hasAi) {
    bindings.push({ type: "ai", name: "AI" });
  }
  for (const [k, v] of Object.entries(cfg.vars)) {
    bindings.push({ type: "plain_text", name: k, text: v });
  }

  const metadata = {
    main_module: "index.js",
    compatibility_date: cfg.compatibilityDate,
    bindings,
  };

  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }), "metadata.json");

  const jsFiles = fs.readdirSync(DIST_DIR).filter((f) => f.endsWith(".js"));
  for (const fileName of jsFiles) {
    const content = fs.readFileSync(path.join(DIST_DIR, fileName), "utf8");
    form.append(fileName, new Blob([content], { type: "application/javascript+module" }), fileName);
  }

  await cfApi(cfToken, `/accounts/${accountId}/workers/scripts/${cfg.name}`, {
    method: "PUT",
    body: form,
  });

  await cfApi(cfToken, `/accounts/${accountId}/workers/scripts/${cfg.name}/subdomain`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });

  const envMap = { ...loadEnvFile(DEFAULT_ENV_PATH) };
  for (const [k, v] of Object.entries(process.env)) {
    if (v && k !== "CLOUDFLARE_API_TOKEN") envMap[k] = v;
  }
  if (!envMap.GOOGLE_REDIRECT_URI) {
    envMap.GOOGLE_REDIRECT_URI = `${workerUrl}/api/drive/auth/callback`;
  }

  const synced = [];
  for (const key of SECRET_KEYS) {
    const val = String(envMap[key] || "").replace(/[\r\n]+/g, "").trim();
    if (!val) continue;
    await cfApi(cfToken, `/accounts/${accountId}/workers/scripts/${cfg.name}/secrets`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: key, text: val, type: "secret_text" }),
    });
    synced.push(key);
  }
  console.log(`Synced ${synced.length} secrets: ${synced.join(", ")}`);

  const healthUrl = `${workerUrl}/health`;
  for (let i = 0; i < 6; i += 1) {
    try {
      const hResp = await fetch(healthUrl);
      if (hResp.ok) {
        const hJson = await hResp.json();
        console.log(`LIVE: ${healthUrl} -> ${JSON.stringify(hJson)}`);
        console.log(`WORKER_URL=${workerUrl}`);
        return;
      }
    } catch {
      // retry briefly for DNS propagation
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.log(`DEPLOYED: ${workerUrl} (health endpoint still propagating)`);
}

main().catch((err) => {
  console.error("DEPLOY FAILED:", err);
  process.exit(1);
});
