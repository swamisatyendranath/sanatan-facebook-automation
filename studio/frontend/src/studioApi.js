import { Capacitor } from "@capacitor/core";
import { SecureStorage } from "@aparajita/capacitor-secure-storage";

const TOKEN_KEY = "sanatan_voice_access_token";

async function readToken() {
  try {
    return Capacitor.isNativePlatform()
      ? (await SecureStorage.getItem(TOKEN_KEY)) || ""
      : localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

async function saveToken(token) {
  if (Capacitor.isNativePlatform()) await SecureStorage.setItem(TOKEN_KEY, token);
  else localStorage.setItem(TOKEN_KEY, token);
}

export async function studioFetch(input, options = {}) {
  let token = await readToken();
  if (!token && typeof window !== "undefined") {
    token = (window.prompt("Enter your Sanatan Studio access key (STUDIO_ACCESS_TOKEN):") || "").trim();
    if (token) {
      try { await saveToken(token); }
      catch { throw new Error("Could not securely save the Studio access key. Please check app storage."); }
    }
  }
  const headers = new Headers(options.headers || {});
  if (token) headers.set("X-Studio-Access-Token", token);
  return fetch(input, { ...options, headers });
}
