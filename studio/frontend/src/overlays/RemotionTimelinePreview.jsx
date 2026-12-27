import React, { useMemo } from "react";
import { AbsoluteFill, Video, useVideoConfig } from "remotion";
import { Player } from "@remotion/player";
import {
  AuraGlowOverlay,
  CaptionOverlay,
  GsapCaptionEntrance,
  TitleOverlay,
  WordCaptionOverlay,
} from "./RemotionOverlayTemplates.jsx";

/**
 * Frame-deterministic Remotion composition consuming Faster-Whisper word-level
 * timestamps alongside the rendered story MP4. Strictly avoids timers, random
 * values, wall-clock lookups, and data fetching inside the render tree.
 */
export function RemotionStoryComposition({
  videoUrl = "",
  title = "",
  subtitle = "",
  words = [],
  outroText = "",
  accent = "#e8c477",
  showAura = true,
  showTitle = true,
}) {
  const { fps, durationInFrames } = useVideoConfig();
  const titleDurationFrames = Math.max(1, Math.round(fps * 2.5));
  const outroDurationFrames = Math.min(durationInFrames, Math.max(1, Math.round(fps * 4.5)));
  const outroStartFrame = Math.max(0, durationInFrames - outroDurationFrames);

  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {videoUrl ? (
        <Video
          src={videoUrl}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : null}
      {showAura ? <AuraGlowOverlay startFrame={0} color="#f2c66d" intensity={0.2} /> : null}
      {showTitle && title ? (
        <TitleOverlay
          title={title}
          subtitle={subtitle}
          startFrame={0}
          durationFrames={Math.min(durationInFrames, titleDurationFrames)}
        />
      ) : null}
      {Array.isArray(words) && words.length > 0 ? (
        <WordCaptionOverlay words={words} offsetSeconds={0} accent={accent} />
      ) : null}
      {outroText ? (
        <CaptionOverlay
          text={outroText}
          startFrame={outroStartFrame}
          durationFrames={outroDurationFrames}
          accent={accent}
        />
      ) : null}
    </AbsoluteFill>
  );
}

/**
 * Lazy-loaded timeline preview wrapper for the export section in App.jsx.
 * GSAP is confined to the outer DOM entrance helper per REMOTION_SKILLS.md.
 */
export function RemotionTimelinePreview({
  videoUrl = "",
  durationSeconds = 10,
  width = 1080,
  height = 1920,
  fps = 24,
  title = "",
  subtitle = "",
  words = [],
  outroText = "",
  accent = "#e8c477",
  showAura = true,
  showTitle = true,
}) {
  const safeFps = Math.max(16, Math.min(60, Math.round(Number(fps) || 24)));
  const safeWidth = Math.max(256, Math.round(Number(width) || 1080));
  const safeHeight = Math.max(256, Math.round(Number(height) || 1920));
  const lastWordEnd = useMemo(() => {
    if (!Array.isArray(words) || !words.length) return 0;
    return words.reduce((max, w) => Math.max(max, Number(w?.end) || 0), 0);
  }, [words]);
  const durationInFrames = Math.max(
    1,
    Math.round(Math.max(1, Number(durationSeconds) || 0, lastWordEnd) * safeFps),
  );

  const inputProps = useMemo(
    () => ({ videoUrl, title, subtitle, words, outroText, accent, showAura, showTitle }),
    [videoUrl, title, subtitle, words, outroText, accent, showAura, showTitle],
  );

  return (
    <GsapCaptionEntrance className="remotion-timeline-preview-shell">
      <Player
        component={RemotionStoryComposition}
        inputProps={inputProps}
        durationInFrames={durationInFrames}
        compositionWidth={safeWidth}
        compositionHeight={safeHeight}
        fps={safeFps}
        controls
        style={{
          width: "100%",
          maxHeight: "460px",
          borderRadius: "8px",
          background: "#000",
        }}
      />
    </GsapCaptionEntrance>
  );
}

export default RemotionTimelinePreview;
