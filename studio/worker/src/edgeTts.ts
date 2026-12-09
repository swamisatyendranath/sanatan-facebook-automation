const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const SEC_MS_GEC_VERSION = "2-143.0.3650.75";
const WIN_EPOCH = 11644473600;

const SHA256_INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const SHA256_STATE = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2];
const SHA256_SCHED = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0,
  0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
];
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const ADJ = 0xc9dc06a7;
const K_BLK = [...K.slice(0, 14), ADJ, ...K.slice(15)];
const CS_COEFF = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c], [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167],
];

const rotr = (v: number, n: number) => ((v >>> n) | (v << (32 - n))) >>> 0;
const rol16 = (v: number) => ((v << 16) | (v >>> 16)) >>> 0;
const s0 = (v: number) => (rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3)) >>> 0;
const s1 = (v: number) => (rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10)) >>> 0;

function rounds(st: number[], w: number[], first = 0): number[] {
  let [a, b, c, d, e, f, g, h] = st;
  const cnst = first === 14 ? K_BLK : K;
  for (let i = first; i < 64; i += 1) {
    const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
    const ch = ((e & f) ^ (~e & g)) >>> 0;
    const t1 = (h + S1 + ch + cnst[i] + w[i]) >>> 0;
    const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
    const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
    const t2 = (S0 + maj) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function expand(w: number[], first = 16): void {
  for (let i = first; i < 64; i += 1) {
    w.push((s1(w[i - 2]) + w[i - 7] + s0(w[i - 15]) + w[i - 16]) >>> 0);
  }
}

function customSha256(data: Uint8Array): Uint8Array {
  const w = Array<number>(14).fill(0);
  w.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0);
  w.push(((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0);
  for (let i = 16; i < 30; i += 1) {
    let v = SHA256_SCHED[i - 16];
    if (i - 2 >= 14) v = (v + (i === 16 ? (s1(w[i - 2]) ^ 0x000b92c0) >>> 0 : s1(w[i - 2]))) >>> 0;
    if (i - 7 >= 14) v = (v + w[i - 7]) >>> 0;
    if (i - 15 >= 14) v = (v + (i === 29 ? (s0(w[i - 15]) ^ 0x059c0b80) >>> 0 : s0(w[i - 15]))) >>> 0;
    w.push(v);
  }
  w.push((s1(w[28]) + w[23] + s0(w[15]) + w[14] + ADJ - K[14]) >>> 0);
  expand(w, 31);
  const wk = rounds(SHA256_STATE, w, 14);
  let st = SHA256_INIT.map((x, i) => (x + wk[i]) >>> 0);

  const len = 57 + data.length;
  const rem = data.slice(7);
  const padRem = ((55 - len) % 64 + 64) % 64;
  const padArr = new Uint8Array(rem.length + 1 + padRem + 8);
  padArr.set(rem, 0);
  padArr[rem.length] = 0x80;
  const dv = new DataView(padArr.buffer);
  dv.setBigUint64(padArr.length - 8, BigInt(len * 8), false);

  for (let off = 0; off < padArr.length; off += 64) {
    const bw: number[] = [];
    for (let j = 0; j < 16; j += 1) bw.push(dv.getUint32(off + j * 4, false));
    expand(bw, 16);
    const bwk = rounds(st, bw, 0);
    st = st.map((x, i) => (x + bwk[i]) >>> 0);
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  st.forEach((v, i) => odv.setUint32(i * 4, v, false));
  return out;
}

function cs64DigestHex(data: Uint8Array, digest: Uint8Array): string {
  const dv = new DataView(digest.buffer);
  const ka = (dv.getUint32(0, true) | 1) >>> 0;
  const kb = (dv.getUint32(4, true) | 1) >>> 0;
  const fa = Math.imul(ka, 0x82893933) >>> 0;
  const fb = Math.imul(kb, 0x82893933) >>> 0;
  const terms = CS_COEFF.map(([c], i) => Math.imul(c, i % 2 === 0 ? fa : fb) >>> 0);
  const offs = CS_COEFF.map(([, o]) => o);

  const inp = new Uint8Array(1 + data.length);
  inp.set(data, 1);
  const padN = (4 - (inp.length % 4)) % 4;
  const p = new Uint8Array(inp.length + padN);
  p.set(inp);
  const pdv = new DataView(p.buffer);
  const words: number[] = [];
  for (let i = 0; i < p.length; i += 4) words.push(pdv.getUint32(i, true));
  if (words.length % 2) words.push(0);

  words.forEach((w, idx) => {
    let term = Math.imul(w, idx % 2 === 0 ? ka : kb) >>> 0;
    let off = Math.imul(rol16(w), idx % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (idx === 0) {
      term = (term + Math.imul(0xf2f90b1a, fa)) >>> 0;
      off = (off + 0x0b1a0000) >>> 0;
    }
    terms.push(term);
    offs.push(off);
  });

  let swAcc = 0, swLast = 0, st = 0, acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1];
    let t = rol16((offs[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swAcc = (swAcc + Math.imul(rol16(q), 0xc3efea97) + q) >>> 0;
    t = rol16((offs[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swAcc = (swAcc + swLast) >>> 0;

    st = (Math.imul(st, ka) + x) >>> 0;
    st = Math.imul(rol16(st), 0xcf98b111) >>> 0;
    st = Math.imul(rol16(st), 0x87085b9f) >>> 0;
    st = Math.imul(rol16(st), 0x12ceb96d) >>> 0;
    st = Math.imul(rol16(st), 0x257e1d83) >>> 0;
    acc = (acc + st) >>> 0;

    t = (Math.imul(st, kb) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    st = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + st) >>> 0;
  }

  const out = new Uint8Array(8);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, (swLast ^ st) >>> 0, true);
  odv.setUint32(4, (swAcc ^ acc) >>> 0, true);
  return Array.from(out).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function generateSecMsGecV2(): string {
  let ticks = BigInt(Math.floor(Date.now() / 1000) + WIN_EPOCH);
  ticks -= ticks % 300n;
  ticks *= 10000000n;
  const raw = new TextEncoder().encode(`${ticks}${TRUSTED_CLIENT_TOKEN}`);
  const dig = customSha256(raw);
  const shaHex = Array.from(dig).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `${cs64DigestHex(raw, dig)}-${shaHex}`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function synthesizeEdgeNeuralTts(opts: {
  text: string;
  voice?: string;
  rate?: string;
  pitch?: string;
}): Promise<Uint8Array> {
  const voice = opts.voice || "hi-IN-MadhurNeural";
  const rate = opts.rate || "+0%";
  const pitch = opts.pitch || "+0Hz";
  const connId = crypto.randomUUID().replace(/-/g, "");
  const muidBytes = crypto.getRandomValues(new Uint8Array(16));
  const muid = Array.from(muidBytes).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  const gec = generateSecMsGecV2();

  const endpoint =
    `https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` +
    `?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&ConnectionId=${connId}` +
    `&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;

  const resp = await fetch(endpoint, {
    headers: {
      Upgrade: "websocket",
      Pragma: "no-cache",
      "Cache-Control": "no-cache",
      Cookie: `muid=${muid};`,
      Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
    },
  });

  const ws = resp.webSocket;
  if (!ws) {
    throw new Error(`Edge TTS WebSocket upgrade failed (HTTP ${resp.status}).`);
  }
  ws.accept();

  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error("Edge TTS timed out waiting for audio stream."));
      }
    }, 22_000);

    ws.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        if (event.data.includes("Path:turn.end")) {
          clearTimeout(timer);
          settled = true;
          try { ws.close(); } catch { /* ignore */ }
          const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
          if (!totalLen) {
            reject(new Error("Edge TTS returned empty audio stream."));
            return;
          }
          const out = new Uint8Array(totalLen);
          let off = 0;
          for (const c of chunks) {
            out.set(c, off);
            off += c.byteLength;
          }
          resolve(out);
        }
      } else if (event.data instanceof ArrayBuffer) {
        const buf = new Uint8Array(event.data);
        if (buf.byteLength > 2) {
          const hdrLen = (buf[0] << 8) | buf[1];
          const audioStart = 2 + hdrLen;
          if (audioStart < buf.byteLength) {
            const headerStr = new TextDecoder().decode(buf.subarray(2, audioStart));
            if (headerStr.includes("Path:audio")) {
              chunks.push(buf.slice(audioStart));
            }
          }
        }
      }
    });

    ws.addEventListener("error", () => {
      if (!settled) {
        clearTimeout(timer);
        settled = true;
        reject(new Error("Edge TTS WebSocket error."));
      }
    });

    const ts = new Date().toISOString();
    ws.send(
      `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`,
    );
    const reqId = crypto.randomUUID().replace(/-/g, "");
    const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='hi-IN'><voice name='${escapeXml(voice)}'><prosody pitch='${escapeXml(pitch)}' rate='${escapeXml(rate)}'>${escapeXml(opts.text)}</prosody></voice></speak>`;
    ws.send(`X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`);
  });
}
