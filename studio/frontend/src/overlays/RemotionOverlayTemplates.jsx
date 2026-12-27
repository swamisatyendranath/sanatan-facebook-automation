import React, { useEffect, useRef } from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import gsap from "gsap";

/** Word/phrase caption overlay with frame-deterministic Remotion opacity. */
export function CaptionOverlay({ text, startFrame = 0, durationFrames = 36, accent = "#e8c477" }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const local = frame - startFrame;
  const opacity = interpolate(local, [0, Math.max(1, fps * 0.18), durationFrames], [0, 1, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const y = interpolate(local, [0, Math.max(1, fps * 0.18)], [22, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  if (local < 0 || local > durationFrames) return null;
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", padding: "0 7% 13%", pointerEvents: "none" }}>
      <div style={{ opacity, transform: `translateY(${y}px)`, color: "#fff8e8", fontSize: "clamp(24px, 4.2vw, 64px)", fontWeight: 800, lineHeight: 1.18, textAlign: "center", textShadow: "0 3px 16px #000, 0 0 2px #000", background: "rgba(12,10,8,.52)", border: `1px solid ${accent}`, borderRadius: 18, padding: "12px 22px", maxWidth: "92%" }}>
        {text}
      </div>
    </AbsoluteFill>
  );
}

/** Active-word caption driven by Faster-Whisper word timestamps (seconds). */
export function WordCaptionOverlay({ words = [], offsetSeconds = 0, accent = "#e8c477" }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const time = frame / fps + offsetSeconds;
  const active = words.find((word) => Number(word.start) <= time && Number(word.end) >= time);
  if (!active?.text) return null;
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", padding: "0 7% 13%", pointerEvents: "none" }}>
      <div style={{ color: "#fff8e8", fontSize: "clamp(24px, 4.2vw, 64px)", fontWeight: 800, lineHeight: 1.18, textAlign: "center", textShadow: "0 3px 16px #000, 0 0 2px #000", background: "rgba(12,10,8,.52)", border: `1px solid ${accent}`, borderRadius: 18, padding: "12px 22px", maxWidth: "92%" }}>
        {active.text}
      </div>
    </AbsoluteFill>
  );
}

/** Cinematic title card. Timing is controlled by the Remotion frame clock. */
export function TitleOverlay({ title, subtitle = "", startFrame = 0, durationFrames = 90 }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const local = frame - startFrame;
  const opacity = interpolate(local, [0, fps * 0.35, durationFrames - fps * 0.2, durationFrames], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  if (local < 0 || local > durationFrames) return null;
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", opacity, padding: "8%", pointerEvents: "none" }}>
      <div style={{ color: "#f4d79b", fontSize: "clamp(38px, 7vw, 104px)", fontWeight: 900, textAlign: "center", lineHeight: 1.04, textShadow: "0 4px 24px #000" }}>{title}</div>
      {subtitle ? <div style={{ color: "#fff4dc", fontSize: "clamp(18px, 2.7vw, 38px)", marginTop: 18, textAlign: "center", textShadow: "0 2px 12px #000" }}>{subtitle}</div> : null}
    </AbsoluteFill>
  );
}

/** Soft golden aura layer; frame-derived pulse remains deterministic in renders. */
export function AuraGlowOverlay({ startFrame = 0, color = "#f2c66d", intensity = 0.24 }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pulse = 0.82 + 0.18 * Math.sin(((frame - startFrame) / Math.max(1, fps)) * Math.PI * 0.8);
  if (frame < startFrame) return null;
  return (
    <AbsoluteFill style={{ pointerEvents: "none", opacity: intensity * pulse, background: `radial-gradient(ellipse at 50% 48%, ${color} 0%, transparent 58%)`, mixBlendMode: "screen" }} />
  );
}

/** Optional GSAP micro-entrance for DOM overlays outside frame-rendered compositions. */
export function GsapCaptionEntrance({ children, className = "" }) {
  const node = useRef(null);
  useEffect(() => {
    if (!node.current) return undefined;
    const tween = gsap.fromTo(node.current, { autoAlpha: 0, y: 18 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: "power3.out" });
    return () => tween.kill();
  }, []);
  return <div ref={node} className={className}>{children}</div>;
}
