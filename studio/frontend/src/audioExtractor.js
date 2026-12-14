const FFMPEG_CORE_BASE_URL = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";

export function sanitizeMediaBaseName(fileName) {
  const stem = String(fileName || "extracted_audio").replace(/\.[^/.]+$/, "").trim();
  const cleaned = stem
    .replace(/[^a-zA-Z0-9\u0900-\u097f_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned || "extracted_audio";
}

export function formatLocalDateTimeStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

export function buildExtractedFileNames(originalFileName, date = new Date()) {
  const baseName = sanitizeMediaBaseName(originalFileName);
  const stamp = formatLocalDateTimeStamp(date);
  return {
    baseName,
    stamp,
    mp3FileName: `${baseName}_${stamp}.mp3`,
    wavFileName: `${baseName}_${stamp}.wav`,
  };
}

export function encodeAudioBufferToWavBlob(audioBuffer) {
  const numChannels = Math.min(2, Math.max(1, audioBuffer.numberOfChannels || 1));
  const sampleRate = audioBuffer.sampleRate || 44100;
  const length = audioBuffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let ch = 0; ch < numChannels; ch += 1) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < length; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i] || 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function createAudioCtx() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) throw new Error("Web Audio API is not available in this browser.");
  return new Ctx();
}

async function decodeViaVideoElementFallback(file, onStatus) {
  onStatus?.("Using tablet media fallback decoder…");
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = objectUrl;

  const ctx = createAudioCtx();
  let sourceNode = null;
  let processor = null;
  let zeroGain = null;

  try {
    await new Promise((resolve, reject) => {
      const onMeta = () => resolve();
      const onErr = () => reject(new Error("Browser could not open this video/audio codec."));
      video.addEventListener("loadedmetadata", onMeta, { once: true });
      video.addEventListener("error", onErr, { once: true });
    });

    const sampleRate = ctx.sampleRate || 44100;
    const leftChunks = [];
    const rightChunks = [];

    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }

    const captureFn = video.captureStream || video.mozCaptureStream;
    if (typeof captureFn === "function") {
      const stream = captureFn.call(video);
      sourceNode = stream.getAudioTracks().length
        ? ctx.createMediaStreamSource(stream)
        : ctx.createMediaElementSource(video);
    } else {
      video.muted = false;
      video.volume = 1;
      sourceNode = ctx.createMediaElementSource(video);
    }

    processor = ctx.createScriptProcessor(4096, 2, 2);
    zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;

    processor.onaudioprocess = (ev) => {
      const inBuf = ev.inputBuffer;
      const ch0 = inBuf.getChannelData(0);
      leftChunks.push(new Float32Array(ch0));
      const ch1 = inBuf.numberOfChannels > 1 ? inBuf.getChannelData(1) : ch0;
      rightChunks.push(new Float32Array(ch1));
    };

    sourceNode.connect(processor);
    processor.connect(zeroGain);
    zeroGain.connect(ctx.destination);

    await new Promise((resolve, reject) => {
      const finish = () => resolve();
      const onFail = () => reject(new Error("Playback capture failed while reading audio track."));
      video.addEventListener("ended", finish, { once: true });
      video.addEventListener("error", onFail, { once: true });
      video.play().catch((playErr) => {
        if (!video.muted) {
          video.muted = true;
          video.play().catch(reject);
        } else {
          reject(playErr);
        }
      });
    });

    const totalLen = leftChunks.reduce((sum, arr) => sum + arr.length, 0);
    if (!totalLen) throw new Error("No audible audio track detected in file.");

    const outBuf = ctx.createBuffer(2, totalLen, sampleRate);
    const out0 = outBuf.getChannelData(0);
    const out1 = outBuf.getChannelData(1);
    let offset = 0;
    for (let i = 0; i < leftChunks.length; i += 1) {
      out0.set(leftChunks[i], offset);
      out1.set(rightChunks[i], offset);
      offset += leftChunks[i].length;
    }
    return outBuf;
  } finally {
    try { video.pause(); } catch {}
    try { sourceNode?.disconnect(); } catch {}
    try { processor?.disconnect(); } catch {}
    try { zeroGain?.disconnect(); } catch {}
    try { await ctx.close(); } catch {}
    URL.revokeObjectURL(objectUrl);
  }
}

async function fetchBlobAsset(url, mimeType) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download encoder asset (HTTP ${res.status}).`);
  const buf = await res.arrayBuffer();
  return URL.createObjectURL(new Blob([buf], { type: mimeType }));
}

async function runFfmpegAudioJob({ inputName, inputBytes, args, outputName, outputMime, onStatus }) {
  onStatus?.("Loading MP3 encoder (FFmpeg WASM)…");
  const [{ FFmpeg }, { fetchFile }] = await Promise.all([
    import("@ffmpeg/ffmpeg"),
    import("@ffmpeg/util"),
  ]);
  const ffmpeg = new FFmpeg();
  const engineUrls = [];
  try {
    const coreURL = await fetchBlobAsset(`${FFMPEG_CORE_BASE_URL}/ffmpeg-core.js`, "text/javascript");
    engineUrls.push(coreURL);
    const wasmURL = await fetchBlobAsset(`${FFMPEG_CORE_BASE_URL}/ffmpeg-core.wasm`, "application/wasm");
    engineUrls.push(wasmURL);
    await ffmpeg.load({ coreURL, wasmURL });
    const fileData = inputBytes instanceof Blob ? await fetchFile(inputBytes) : inputBytes;
    await ffmpeg.writeFile(inputName, fileData);
    onStatus?.(`Encoding ${outputMime.includes("mpeg") ? "192 kbps MP3" : "WAV"}…`);
    await ffmpeg.exec(args);
    const output = await ffmpeg.readFile(outputName);
    return new Blob([output.buffer], { type: outputMime });
  } finally {
    try { ffmpeg.terminate(); } catch {}
    engineUrls.forEach((u) => URL.revokeObjectURL(u));
  }
}

export async function encodeWavBlobToMp3(wavBlob, onStatus) {
  return runFfmpegAudioJob({
    inputName: "extract_in.wav",
    inputBytes: wavBlob,
    args: ["-i", "extract_in.wav", "-codec:a", "libmp3lame", "-b:a", "192k", "extract_out.mp3"],
    outputName: "extract_out.mp3",
    outputMime: "audio/mpeg",
    onStatus,
  });
}

function computeAudioBufferPeak(audioBuffer) {
  if (!audioBuffer || !audioBuffer.numberOfChannels || !audioBuffer.length) return 0;
  let peak = 0;
  const step = Math.max(1, Math.floor(audioBuffer.length / 20000));
  for (let ch = 0; ch < audioBuffer.numberOfChannels; ch += 1) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < data.length; i += step) {
      const v = Math.abs(data[i] || 0);
      if (v > peak) peak = v;
    }
  }
  return peak;
}

async function computeWavBlobPeak(wavBlob) {
  try {
    const buf = await wavBlob.arrayBuffer();
    if (buf.byteLength <= 44) return 0;
    const view = new DataView(buf, 44);
    const totalSamples = Math.floor(view.byteLength / 2);
    const step = Math.max(1, Math.floor(totalSamples / 20000));
    let peak = 0;
    for (let i = 0; i < totalSamples; i += step) {
      const sample = Math.abs(view.getInt16(i * 2, true) / 32768);
      if (sample > peak) peak = sample;
    }
    return peak;
  } catch {
    return 0;
  }
}

export async function extractAudioBlobsFromFile(file, onStatus) {
  if (!file) throw new Error("Please select a video or audio file first.");
  const { mp3FileName, wavFileName } = buildExtractedFileNames(file.name);

  let audioBuffer = null;
  let wavBlob = null;
  let mp3Blob = null;
  let durationSec = 0;
  let peakAmplitude = 0;

  // 1) Primary fast decode: Web Audio decodeAudioData
  onStatus?.("Decoding audio track…");
  let decodeCtx;
  try {
    decodeCtx = createAudioCtx();
    const rawBuf = await file.arrayBuffer();
    audioBuffer = await decodeCtx.decodeAudioData(rawBuf.slice(0));
  } catch {
    audioBuffer = null;
  } finally {
    if (decodeCtx) {
      await decodeCtx.close().catch(() => {});
    }
  }

  // 2) Fallback: <video muted playsInline> + MediaElementAudioSourceNode capture
  if (!audioBuffer) {
    try {
      audioBuffer = await decodeViaVideoElementFallback(file, onStatus);
    } catch {
      audioBuffer = null;
    }
  }

  if (audioBuffer) {
    durationSec = Math.round(audioBuffer.duration || 0);
    peakAmplitude = computeAudioBufferPeak(audioBuffer);
    onStatus?.("Building 16-bit PCM WAV…");
    wavBlob = encodeAudioBufferToWavBlob(audioBuffer);
  } else {
    // 3) Final FFmpeg WASM decode + dual encode for exotic containers (MKV/AVI/etc.)
    const ext = (file.name.split(".").pop() || "mp4").replace(/[^a-z0-9]/gi, "") || "mp4";
    const inName = `extract_src.${ext}`;
    wavBlob = await runFfmpegAudioJob({
      inputName: inName,
      inputBytes: file,
      args: ["-i", inName, "-vn", "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2", "extract_out.wav"],
      outputName: "extract_out.wav",
      outputMime: "audio/wav",
      onStatus,
    });
    peakAmplitude = await computeWavBlobPeak(wavBlob);
  }

  let mp3Error = "";
  try {
    mp3Blob = await encodeWavBlobToMp3(wavBlob, onStatus);
  } catch (err) {
    mp3Error = err?.message || "MP3 encoder unavailable offline; WAV download is ready.";
  }

  return {
    wavBlob,
    mp3Blob,
    wavFileName,
    mp3FileName,
    durationSec,
    mp3Error,
    peakAmplitude,
    hasAudibleSound: peakAmplitude >= 0.004,
  };
}
