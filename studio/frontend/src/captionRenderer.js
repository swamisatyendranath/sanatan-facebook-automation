/**
 * Clean single-line sentence caption splitter and pure-text word-by-word canvas renderer.
 * Builds each sentence progressively word-by-word in sync with audio/timing without any box backdrop.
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

export function getProgressiveCueWords(cueOrText, currentSec = null) {
  const isCueObj = cueOrText && typeof cueOrText === "object";
  const rawText = isCueObj ? cueOrText.text : cueOrText;
  const fullText = normalizeCaptionText(rawText).replace(/\n+/g, " ");
  if (!fullText) {
    return { fullText: "", words: [], activeIndex: -1, visibleCount: 0, totalWords: 0 };
  }

  const allWords = fullText.split(/\s+/).filter(Boolean);
  if (!allWords.length) {
    return { fullText: "", words: [], activeIndex: -1, visibleCount: 0, totalWords: 0 };
  }

  if (
    isCueObj
    && currentSec !== null
    && currentSec !== undefined
    && Number.isFinite(Number(currentSec))
    && Number.isFinite(Number(cueOrText.start_sec))
    && Number.isFinite(Number(cueOrText.end_sec))
  ) {
    const start = Number(cueOrText.start_sec);
    const end = Number(cueOrText.end_sec);
    const duration = Math.max(0.15, end - start);
    const progress = Math.max(0, Math.min(1, (Number(currentSec) - start) / duration));
    const visibleCount = Math.max(1, Math.min(allWords.length, Math.floor(progress * allWords.length) + 1));
    return {
      fullText,
      words: allWords.slice(0, visibleCount),
      activeIndex: visibleCount - 1,
      visibleCount,
      totalWords: allWords.length,
    };
  }

  return {
    fullText,
    words: allWords,
    activeIndex: -1,
    visibleCount: allWords.length,
    totalWords: allWords.length,
  };
}

export function drawSingleLineCaption(
  ctx,
  rawLine,
  { width, height, captionStyle = "narration", cue = null, currentSec = null }
) {
  const progressive = getProgressiveCueWords(cue || rawLine, currentSec);
  const fullText = progressive.fullText;
  const visibleWords = progressive.words;
  if (!fullText || !visibleWords.length || !width || !height) return;

  const isPortrait = height > width;
  const isDialogue = String(captionStyle || "").toLowerCase().includes("dial");
  const maxTextWidth = Math.round(width * (isPortrait ? 0.88 : 0.84));

  // Size font against full sentence so words never jump or resize mid-sentence.
  let fontSize = isPortrait ? Math.round(width * 0.045) : Math.round(width * 0.031);
  const minFontSize = isPortrait ? 18 : 20;
  const fontFamily = "'Noto Sans Devanagari', 'DM Sans', system-ui, sans-serif";

  ctx.save();
  while (fontSize > minFontSize) {
    ctx.font = `700 ${fontSize}px ${fontFamily}`;
    if (ctx.measureText(fullText).width <= maxTextWidth * 0.94) break;
    fontSize -= 1;
  }

  const activeScale = 1.07;
  const activeFontSize = Math.round(fontSize * activeScale);
  const baseFont = `700 ${fontSize}px ${fontFamily}`;
  const activeFont = `800 ${activeFontSize}px ${fontFamily}`;

  ctx.font = baseFont;
  const spaceWidth = Math.max(4, ctx.measureText(" ").width * 1.05);
  const wordLayouts = visibleWords.map((word, idx) => {
    const isActive = idx === progressive.activeIndex;
    ctx.font = isActive ? activeFont : baseFont;
    return {
      word,
      isActive,
      font: isActive ? activeFont : baseFont,
      fontSize: isActive ? activeFontSize : fontSize,
      width: ctx.measureText(word).width,
    };
  });

  const totalLineWidth = wordLayouts.reduce((sum, item, idx) => (
    sum + item.width + (idx > 0 ? spaceWidth : 0)
  ), 0);
  const fitScale = totalLineWidth > maxTextWidth ? maxTextWidth / totalLineWidth : 1;
  const centerY = isPortrait ? Math.round(height * 0.87) : Math.round(height * 0.90);

  let cursorX = (width - totalLineWidth * fitScale) / 2;

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;

  for (const item of wordLayouts) {
    const scaledWidth = item.width * fitScale;
    const wordCenterX = cursorX + scaledWidth / 2;
    const renderFontSize = Math.max(14, Math.round(item.fontSize * fitScale));
    ctx.font = `${item.isActive ? 800 : 700} ${renderFontSize}px ${fontFamily}`;

    // Pure text only (no background pill/box): thick dark outline + deep shadow for crisp readability.
    ctx.shadowColor = "rgba(0, 0, 0, 0.94)";
    ctx.shadowBlur = Math.max(6, Math.round(renderFontSize * 0.26));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 2;
    ctx.lineWidth = Math.max(3.5, Math.round(renderFontSize * 0.22));
    ctx.strokeStyle = "rgba(0, 0, 0, 0.94)";
    ctx.strokeText(item.word, wordCenterX, centerY);

    ctx.shadowBlur = 2;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = item.isActive
      ? "#ffd97d"
      : (isDialogue ? "#fff8e8" : "#ffffff");
    ctx.fillText(item.word, wordCenterX, centerY);

    cursorX += scaledWidth + spaceWidth * fitScale;
  }

  ctx.restore();
}
