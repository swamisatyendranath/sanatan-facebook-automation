/**
 * Clean single-line full-sentence caption splitter and canvas overlay renderer.
 * Displays one readable sentence/phrase at a time (never word-by-word).
 */

export function normalizeCaptionText(rawText) {
  return String(rawText || "")
    .replace(/\r\n/g, "\n")
    .replace(/\t+/g, " ")
    .replace(/[ ]{2,}/g, " ")
    .trim();
}

function splitLongSentenceAtNaturalPause(sentence, maxChars = 66) {
  const clean = normalizeCaptionText(sentence).replace(/\n+/g, " ");
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const results = [];
  let remaining = clean;
  while (remaining.length > maxChars) {
    const windowStr = remaining.slice(0, maxChars + 8);
    let splitIdx = -1;
    // Prefer natural pause punctuation between 35% and 95% of maxChars.
    for (let i = Math.min(maxChars, remaining.length - 1); i >= Math.floor(maxChars * 0.42); i -= 1) {
      if (",;:\u2014-".includes(windowStr[i])) {
        splitIdx = i + 1;
        break;
      }
    }
    if (splitIdx === -1) {
      for (let i = Math.min(maxChars, remaining.length - 1); i >= Math.floor(maxChars * 0.45); i -= 1) {
        if (windowStr[i] === " ") {
          splitIdx = i;
          break;
        }
      }
    }
    if (splitIdx === -1) {
      const nextSpace = remaining.indexOf(" ", Math.floor(maxChars * 0.65));
      splitIdx = nextSpace > 0 ? nextSpace : maxChars;
    }
    const piece = remaining.slice(0, splitIdx).trim();
    if (piece) results.push(piece);
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) results.push(remaining);
  return results;
}

export function splitTextIntoSentenceCaptions(rawText, maxCharsPerLine = 66) {
  const normalized = normalizeCaptionText(rawText);
  if (!normalized) return [];

  // Split first on explicit line breaks, then on sentence endings (। ॥ . ! ?) keeping punctuation.
  const rawParagraphs = normalized.split(/\n+/);
  const sentences = [];
  for (const para of rawParagraphs) {
    const parts = para
      .split(/(?<=[।॥.!?])\s+/)
      .map(part => part.trim())
      .filter(Boolean);
    for (const part of parts) {
      sentences.push(...splitLongSentenceAtNaturalPause(part, maxCharsPerLine));
    }
  }
  return sentences.filter(Boolean);
}

export function buildTimedSentenceCues(rawText, totalDurationSec, maxCharsPerLine = 66) {
  const lines = splitTextIntoSentenceCaptions(rawText, maxCharsPerLine);
  const totalSec = Math.max(0.5, Number(totalDurationSec) || 5);
  if (!lines.length) return [];

  const weights = lines.map(line => Math.max(8, line.length));
  const weightSum = weights.reduce((sum, w) => sum + w, 0) || lines.length;
  let cursor = 0;

  return lines.map((text, idx) => {
    const span = idx === lines.length - 1 ? totalSec - cursor : (totalSec * weights[idx]) / weightSum;
    const startSec = Number(cursor.toFixed(2));
    const endSec = Number(Math.min(totalSec, cursor + Math.max(0.4, span)).toFixed(2));
    cursor += span;
    return {
      id: `cue-${idx + 1}`,
      start_sec: startSec,
      end_sec: Math.max(startSec + 0.3, endSec),
      text,
    };
  });
}

export function findActiveCaptionCue(cues, currentSec) {
  if (!Array.isArray(cues) || !cues.length) return null;
  const t = Number(currentSec) || 0;
  for (const cue of cues) {
    if (t >= Number(cue.start_sec) - 0.04 && t <= Number(cue.end_sec) + 0.04) {
      return cue;
    }
  }
  return null;
}

export function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function drawSingleLineCaption(ctx, rawLine, { width, height, captionStyle = "narration" }) {
  const text = normalizeCaptionText(rawLine).replace(/\n+/g, " ");
  if (!text || !width || !height) return;

  const isPortrait = height > width;
  const isDialogue = String(captionStyle || "").toLowerCase().includes("dial");
  const maxBoxWidth = Math.round(width * (isPortrait ? 0.90 : 0.86));
  const horizontalPad = Math.max(18, Math.round(width * 0.022));
  const maxTextWidth = maxBoxWidth - horizontalPad * 2;

  let fontSize = isPortrait ? Math.round(width * 0.043) : Math.round(width * 0.029);
  const minFontSize = isPortrait ? 18 : 19;
  const fontFamily = "'Noto Sans Devanagari', 'DM Sans', system-ui, sans-serif";

  ctx.save();
  while (fontSize > minFontSize) {
    ctx.font = `600 ${fontSize}px ${fontFamily}`;
    if (ctx.measureText(text).width <= maxTextWidth) break;
    fontSize -= 1;
  }
  ctx.font = `600 ${fontSize}px ${fontFamily}`;

  const measuredWidth = Math.min(maxTextWidth, ctx.measureText(text).width);
  const boxWidth = Math.min(maxBoxWidth, Math.ceil(measuredWidth + horizontalPad * 2));
  const boxHeight = Math.round(fontSize * 1.95);
  const centerY = isPortrait ? Math.round(height * 0.86) : Math.round(height * 0.895);
  const boxX = Math.round((width - boxWidth) / 2);
  const boxY = Math.round(centerY - boxHeight / 2);

  // Subtle bottom readability gradient behind caption pill
  const gradHeight = Math.round(height * 0.24);
  const shade = ctx.createLinearGradient(0, height - gradHeight, 0, height);
  shade.addColorStop(0, "rgba(0,0,0,0)");
  shade.addColorStop(1, "rgba(0,0,0,0.48)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, height - gradHeight, width, gradHeight);

  // Clean frosted dark pill backdrop
  drawRoundedRectPath(ctx, boxX, boxY, boxWidth, boxHeight, Math.round(boxHeight / 2));
  ctx.fillStyle = isDialogue ? "rgba(18, 14, 10, 0.80)" : "rgba(10, 10, 14, 0.76)";
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = isDialogue ? "rgba(216, 182, 111, 0.72)" : "rgba(255, 255, 255, 0.24)";
  ctx.stroke();

  // Single centered full sentence line
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = isDialogue ? "#fff5dd" : "#faf7f0";
  ctx.fillText(text, width / 2, centerY + 1, maxTextWidth);
  ctx.restore();
}
