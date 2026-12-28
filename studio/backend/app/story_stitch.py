"""Manifest-based FFmpeg full-story MP4 stitcher (up to 300s / 5 min).

Used by both:
  1. FastAPI endpoint: POST /api/studio/export/stitch-manifest
  2. GitHub Actions workflow: .github/workflows/story-stitch-mp4.yml

Features:
  - Normalizes ordered sub-clips (video + VO audio) to uniform WxH, fps, SAR, yuv420p, 48kHz stereo
  - Aligns audio per clip with apad/atrim (or silent fallback if no VO track)
  - Applies FFmpeg video xfade (fade / dissolve / smoothleft) and audio acrossfade between clips
  - Overlays a transparent RGBA PNG Outro CTA sticker ("Like • Comment • Subscribe • Follow")
    with fade-in during the last 4-5 seconds within safe 9:16 and 16:9 margins
  - Encodes H.264/AAC MP4 with -pix_fmt yuv420p -movflags +faststart
"""
from __future__ import annotations

import argparse
import base64
import html
import ipaddress
import json
import os
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

MAX_STORY_SECONDS = 300.0
ALLOWED_TRANSITIONS = {"fade", "dissolve", "smoothleft", "none"}


def _find_ffmpeg() -> str:
    exe = shutil.which("ffmpeg")
    if not exe:
        raise RuntimeError("FFmpeg is required on PATH for manifest stitching.")
    return exe


def _is_public_http_url(raw_url: str) -> bool:
    try:
        parsed = urlparse(raw_url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return False
        host = parsed.hostname.lower()
        if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0"):
            return False
        try:
            addrs = socket.getaddrinfo(host, None)
        except socket.gaierror:
            return False
        for info in addrs:
            ip_str = info[4][0]
            ip = ipaddress.ip_address(ip_str)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
                return False
        return True
    except Exception:
        return False


def _decode_data_url(data_url: str) -> bytes:
    raw = (data_url or "").strip()
    if ";base64," in raw:
        raw = raw.split(";base64,", 1)[1]
    return base64.b64decode(raw)


def _materialize_media(
    *,
    data_val: str | None,
    url_val: str | None,
    dest_path: Path,
    allow_local_files: bool = False,
) -> bool:
    """Write base64 data URL, remote HTTP(S) URL, or (CLI-only) local file to dest_path."""
    if data_val:
        raw_bytes = _decode_data_url(data_val)
        if raw_bytes:
            dest_path.write_bytes(raw_bytes)
            return True
    if url_val:
        clean_url = str(url_val).strip()
        if clean_url.startswith("data:"):
            raw_bytes = _decode_data_url(clean_url)
            if raw_bytes:
                dest_path.write_bytes(raw_bytes)
                return True
        if allow_local_files and os.path.isfile(clean_url):
            shutil.copyfile(clean_url, dest_path)
            return True
        if not _is_public_http_url(clean_url):
            raise ValueError(f"Refusing unsafe or non-public media URL: {clean_url[:80]}")
        with httpx.Client(timeout=60.0, follow_redirects=True) as client:
            resp = client.get(clean_url)
            resp.raise_for_status()
            dest_path.write_bytes(resp.content)
            return dest_path.stat().st_size > 0
    return False


def _generate_outro_cta_png(
    dest_path: Path,
    width: int,
    height: int,
    cta_text: str = "Like • Comment • Subscribe • Follow",
) -> Path:
    """Render a clean transparent RGBA PNG CTA sticker within safe 9:16 / 16:9 margins."""
    from PIL import Image, ImageDraw, ImageFont

    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    is_vertical = height > width
    safe_margin_x = int(width * (0.08 if is_vertical else 0.12))
    bar_w = max(240, width - safe_margin_x * 2)
    bar_h = int(height * (0.075 if is_vertical else 0.115))
    bar_h = max(64, min(bar_h, 130))
    x0 = (width - bar_w) // 2
    bottom_safe = int(height * (0.11 if is_vertical else 0.08))
    y0 = height - bottom_safe - bar_h
    x1 = x0 + bar_w
    y1 = y0 + bar_h
    radius = bar_h // 2

    # Dark translucent pill with warm Sanatan gold border
    draw.rounded_rectangle(
        [x0, y0, x1, y1],
        radius=radius,
        fill=(14, 12, 10, 218),
        outline=(216, 180, 110, 245),
        width=max(2, int(bar_h * 0.038)),
    )

    label = (cta_text or "Like • Comment • Subscribe • Follow").strip()[:64]
    font_size = max(18, int(bar_h * (0.30 if is_vertical else 0.36)))
    font_candidates = [
        "/usr/share/fonts/truetype/noto/NotoSans-SemiBold.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/system/fonts/NotoSansDevanagari-VF.ttf",
        "/system/fonts/NotoSansDevanagariUI-VF.ttf",
    ]
    font = None
    for fpath in font_candidates:
        if os.path.isfile(fpath):
            try:
                font = ImageFont.truetype(fpath, font_size)
                break
            except Exception:
                pass
    if font is None:
        font = ImageFont.load_default()

    # Shrink font slightly if text overflows pill width
    while font_size > 14 and hasattr(draw, "textbbox"):
        bbox = draw.textbbox((0, 0), label, font=font)
        tw = bbox[2] - bbox[0]
        if tw <= bar_w - 40:
            break
        font_size -= 2
        for fpath in font_candidates:
            if os.path.isfile(fpath):
                try:
                    font = ImageFont.truetype(fpath, font_size)
                    break
                except Exception:
                    pass

    if hasattr(draw, "textbbox"):
        bbox = draw.textbbox((0, 0), label, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    else:
        tw, th = draw.textsize(label, font=font)  # type: ignore[attr-defined]
    tx = x0 + (bar_w - tw) // 2
    ty = y0 + (bar_h - th) // 2 - int(bar_h * 0.04)
    draw.text((tx, ty), label, font=font, fill=(246, 224, 168, 255))

    img.save(dest_path, "PNG")
    return dest_path


def _normalize_segment(
    ffmpeg: str,
    idx: int,
    work_dir: Path,
    video_in: Path | None,
    image_in: Path | None,
    audio_in: Path | None,
    duration_sec: float,
    width: int,
    height: int,
    fps: int,
    audio_offset_sec: float = 0.0,
) -> Path:
    """Produce a uniform normalized MP4 segment with exact duration and sliced 48kHz stereo VO audio."""
    out_seg = work_dir / f"seg_{idx:03d}.mp4"
    dur = max(0.5, min(MAX_STORY_SECONDS, float(duration_sec)))
    aud_off = max(0.0, float(audio_offset_sec or 0.0))

    vf = (
        f"scale={width}:{height}:force_original_aspect_ratio=increase,"
        f"crop={width}:{height},setsar=1,fps={fps},format=yuv420p"
    )
    af = (
        f"aresample=48000,aformat=channel_layouts=stereo,"
        f"atrim=start={aud_off:.3f},asetpts=PTS-STARTPTS,"
        f"apad,atrim=0:{dur:.3f},asetpts=PTS-STARTPTS"
    )

    cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error"]
    if video_in and video_in.is_file():
        cmd += ["-stream_loop", "-1", "-i", str(video_in)]
    elif image_in and image_in.is_file():
        cmd += ["-loop", "1", "-framerate", str(fps), "-i", str(image_in)]
    else:
        raise ValueError(f"Clip {idx + 1} has neither video nor image input.")

    if audio_in and audio_in.is_file():
        cmd += ["-i", str(audio_in)]
    else:
        cmd += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000"]

    cmd += [
        "-t", f"{dur:.3f}",
        "-vf", vf,
        "-af", af,
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "22",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "192k",
        str(out_seg),
    ]
    subprocess.run(cmd, check=True, timeout=180)
    return out_seg


def _synthesize_sfx_wav(ffmpeg: str, sfx_type: str, dest_path: Path) -> bool:
    """Synthesize lightweight clean procedural SFX via FFmpeg lavfi (zero external URL failures)."""
    sfx = (sfx_type or "").strip().lower()
    if sfx == "lightning":
        src = "anoisesrc=color=pink:duration=1.4:amplitude=0.7"
        af = "lowpass=f=420,afade=t=in:st=0:d=0.04,afade=t=out:st=0.25:d=1.15,aresample=48000,aformat=channel_layouts=stereo"
    elif sfx == "impact":
        src = "anoisesrc=color=brown:duration=0.75:amplitude=0.85"
        af = "bandpass=f=190:w=260,afade=t=in:st=0:d=0.01,afade=t=out:st=0.08:d=0.67,aresample=48000,aformat=channel_layouts=stereo"
    elif sfx == "whoosh":
        src = "anoisesrc=color=white:duration=0.9:amplitude=0.5"
        af = "bandpass=f=650:w=500,afade=t=in:st=0:d=0.35,afade=t=out:st=0.45:d=0.45,aresample=48000,aformat=channel_layouts=stereo"
    elif sfx == "divine_chime":
        src = "sine=frequency=528:duration=2.2"
        af = "volume=0.35,aecho=0.8:0.85:180:0.45,afade=t=in:st=0:d=0.03,afade=t=out:st=0.5:d=1.7,aresample=48000,aformat=channel_layouts=stereo"
    else:
        return False

    cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", src, "-af", af, str(dest_path)]
    try:
        subprocess.run(cmd, check=True, timeout=30)
        return dest_path.is_file() and dest_path.stat().st_size > 100
    except Exception:
        return False


def _resolve_hyperframes_targets(manifest: dict[str, Any]) -> tuple[bool, set[str]]:
    """Return (enabled, target_clip_keys) for strictly opt-in selective HyperFrames rendering."""
    cfg = manifest.get("hyperframes") if isinstance(manifest.get("hyperframes"), dict) else {}
    env_enabled = os.getenv("HYPERFRAMES_ENABLED", "").strip().lower() in {"1", "true", "yes", "on"}
    enabled = bool(cfg.get("enabled", False)) or env_enabled

    raw_clips = cfg.get("clips")
    tokens: list[str] = []
    if isinstance(raw_clips, list):
        tokens.extend(str(item).strip() for item in raw_clips)
    elif isinstance(raw_clips, str):
        tokens.extend(raw_clips.replace(";", ",").split(","))

    env_clips = os.getenv("HYPERFRAMES_CLIPS", "").strip()
    if env_clips:
        tokens.extend(env_clips.replace(";", ",").split(","))

    target_keys = {tok.strip().upper() for tok in tokens if tok.strip()}
    # Never implicitly enable all clips when enabled=True with an empty list.
    if not target_keys:
        return False, set()
    return enabled, target_keys


def _should_use_hyperframes(clip: dict[str, Any], idx: int, enabled: bool, target_keys: set[str]) -> bool:
    if clip.get("use_hyperframes") is True:
        return True
    if not enabled or not target_keys:
        return False
    candidates = {
        str(clip.get("part_label") or "").strip().upper(),
        str(clip.get("scene_number") or "").strip().upper(),
        str(clip.get("clip_index") or "").strip().upper(),
        str(idx + 1),
    }
    return bool(target_keys.intersection(c for c in candidates if c))


def _render_clip_with_hyperframes(
    idx: int,
    work_dir: Path,
    clip: dict[str, Any],
    video_in: Path | None,
    image_in: Path | None,
    duration_sec: float,
    width: int,
    height: int,
) -> Path | None:
    """Best-effort opt-in HyperFrames render (`hyperframes render --output ...`) for one clip.

    Returns the rendered MP4 path on success, or None to fall back cleanly to FFmpeg.
    """
    hf_bin = shutil.which("hyperframes")
    npx_bin = shutil.which("npx")
    if hf_bin:
        cmd_prefix = [hf_bin]
    elif npx_bin:
        cmd_prefix = [npx_bin, "--no-install", "hyperframes"]
    else:
        return None

    comp_dir = work_dir / f"hf_clip_{idx:03d}"
    comp_dir.mkdir(parents=True, exist_ok=True)
    dur = max(0.5, min(MAX_STORY_SECONDS, float(duration_sec)))
    media_tag = ""
    if video_in and video_in.is_file():
        asset = comp_dir / f"source{video_in.suffix or '.mp4'}"
        shutil.copyfile(video_in, asset)
        media_tag = f'<video src="./{asset.name}" data-start="0" data-duration="{dur:.3f}" muted playsinline style="width:100%;height:100%;object-fit:cover;"></video>'
    elif image_in and image_in.is_file():
        asset = comp_dir / f"source{image_in.suffix or '.png'}"
        shutil.copyfile(image_in, asset)
        media_tag = f'<img src="./{asset.name}" alt="" style="width:100%;height:100%;object-fit:cover;" />'
    else:
        return None

    caption_raw = str(clip.get("on_screen_text") or clip.get("narration_beat") or "").strip()
    caption_html = (
        f'<div class="caption">{html.escape(caption_raw[:120])}</div>' if caption_raw else ""
    )
    index_html = f"""<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    html, body {{ width: {width}px; height: {height}px; overflow: hidden; background: #000; font-family: sans-serif; }}
    .stage {{ position: relative; width: {width}px; height: {height}px; }}
    .caption {{
      position: absolute; left: 7%; right: 7%; bottom: 13%;
      color: #fff8e8; font-weight: 800; font-size: {max(24, int(width * 0.042))}px;
      text-align: center; text-shadow: 0 3px 16px #000;
      background: rgba(12,10,8,0.52); border: 1px solid #e8c477;
      border-radius: 18px; padding: 14px 24px;
    }}
  </style>
</head>
<body>
  <div class="stage" data-start="0" data-duration="{dur:.3f}">
    {media_tag}
    {caption_html}
  </div>
</body>
</html>
"""
    (comp_dir / "index.html").write_text(index_html, encoding="utf-8")
    out_mp4 = work_dir / f"hf_out_{idx:03d}.mp4"
    try:
        subprocess.run(
            [*cmd_prefix, "render", "--output", str(out_mp4)],
            cwd=str(comp_dir),
            check=True,
            timeout=240,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        return out_mp4 if out_mp4.is_file() and out_mp4.stat().st_size > 256 else None
    except (subprocess.SubprocessError, OSError):
        return None


def stitch_story_manifest(
    manifest: dict[str, Any],
    output_path: Path,
    *,
    allow_local_files: bool = False,
) -> dict[str, Any]:
    """Execute manifest-based FFmpeg stitch pipeline and write consolidated H.264/AAC MP4."""
    ffmpeg = _find_ffmpeg()
    raw_clips = manifest.get("clips") or []
    if not isinstance(raw_clips, list) or not raw_clips:
        raise ValueError("Manifest must contain a non-empty 'clips' array.")

    # Strict numeric clip ordering: scene_number ascending, then sub_clip_index ascending, then part_label
    clips = sorted(
        raw_clips,
        key=lambda c: (
            int(c.get("scene_number") or c.get("clip_index") or 0),
            int(c.get("sub_clip_index") or 0),
            str(c.get("part_label") or ""),
        ),
    )

    width = max(256, min(1920, int(manifest.get("width") or 1080)))
    height = max(256, min(1920, int(manifest.get("height") or 1920)))
    width -= width % 2
    height -= height % 2
    fps = max(16, min(30, int(manifest.get("fps") or 24)))

    trans_cfg = manifest.get("transition") or {}
    trans_type = str(trans_cfg.get("type") or "fade").strip().lower()
    if trans_type not in ALLOWED_TRANSITIONS:
        trans_type = "fade"
    trans_dur = float(trans_cfg.get("duration_sec") or 0.4) if trans_type != "none" else 0.0
    trans_dur = max(0.0, min(1.0, trans_dur))

    cta_flags = manifest.get("cta_flags") or {}
    inc_lcs = cta_flags.get("include_like_comment_subscribe")
    inc_follow = cta_flags.get("include_follow")
    outro_cfg = manifest.get("outro_cta") or {}
    if inc_lcs is not None or inc_follow is not None:
        parts = []
        if inc_lcs:
            parts.append("Like • Comment • Subscribe")
        if inc_follow:
            parts.append("Follow")
        outro_enabled = bool(parts)
        outro_text = " • ".join(parts) if parts else ""
    else:
        outro_enabled = bool(outro_cfg.get("enabled", True))
        outro_text = str(outro_cfg.get("text") or "Like • Comment • Subscribe • Follow").strip()
    outro_dur = max(2.0, min(6.0, float(outro_cfg.get("duration_sec") or 4.5)))

    sfx_enabled = bool(manifest.get("sfx_enabled", False))
    sfx_tracks = manifest.get("sfx_tracks") if isinstance(manifest.get("sfx_tracks"), list) else []
    hf_enabled, hf_target_keys = _resolve_hyperframes_targets(manifest)
    hf_requested: list[str] = []
    hf_rendered: list[str] = []
    hf_fallback: list[str] = []

    with tempfile.TemporaryDirectory(prefix="sanatan_stitch_") as tmp_str:
        work_dir = Path(tmp_str)
        seg_paths: list[Path] = []
        seg_durs: list[float] = []
        total_raw_dur = 0.0

        for idx, clip in enumerate(clips):
            dur = max(0.5, float(clip.get("duration_sec") or clip.get("duration_seconds") or 5.0))
            if total_raw_dur + dur > MAX_STORY_SECONDS:
                remaining = MAX_STORY_SECONDS - total_raw_dur
                if remaining < 0.5:
                    break
                dur = remaining
            total_raw_dur += dur

            v_path = work_dir / f"in_v_{idx:03d}.mp4"
            i_path = work_dir / f"in_i_{idx:03d}.png"
            a_path = work_dir / f"in_a_{idx:03d}.wav"

            has_v = _materialize_media(
                data_val=clip.get("video_data"),
                url_val=clip.get("video_url"),
                dest_path=v_path,
                allow_local_files=allow_local_files,
            )
            has_i = False if has_v else _materialize_media(
                data_val=clip.get("image_data"),
                url_val=clip.get("image_url"),
                dest_path=i_path,
                allow_local_files=allow_local_files,
            )
            has_a = _materialize_media(
                data_val=clip.get("audio_data"),
                url_val=clip.get("audio_url"),
                dest_path=a_path,
                allow_local_files=allow_local_files,
            )

            label = str(clip.get("part_label") or clip.get("scene_number") or idx + 1)
            chosen_video = v_path if has_v else None
            chosen_image = i_path if has_i else None
            if _should_use_hyperframes(clip, idx, hf_enabled, hf_target_keys):
                hf_requested.append(label)
                hf_mp4 = _render_clip_with_hyperframes(
                    idx,
                    work_dir,
                    clip,
                    chosen_video,
                    chosen_image,
                    dur,
                    width,
                    height,
                )
                if hf_mp4 is not None:
                    chosen_video = hf_mp4
                    chosen_image = None
                    hf_rendered.append(label)
                else:
                    hf_fallback.append(label)

            seg = _normalize_segment(
                ffmpeg,
                idx,
                work_dir,
                chosen_video,
                chosen_image,
                a_path if has_a else None,
                dur,
                width,
                height,
                fps,
                audio_offset_sec=float(clip.get("audio_offset_sec") or 0.0),
            )
            seg_paths.append(seg)
            seg_durs.append(dur)

        if not seg_paths:
            raise ValueError("No valid clip segments could be prepared from manifest.")

        # Clamp transition duration safely below half the shortest segment
        if len(seg_paths) > 1 and trans_dur > 0:
            min_seg = min(seg_durs)
            trans_dur = min(trans_dur, max(0.0, (min_seg / 2.0) - 0.05))
        else:
            trans_dur = 0.0

        # Prepare Outro CTA PNG sticker if enabled
        sticker_path: Path | None = None
        if outro_enabled:
            sticker_path = work_dir / "outro_cta.png"
            raw_sticker = outro_cfg.get("sticker_png_base64")
            if raw_sticker:
                sticker_path.write_bytes(_decode_data_url(raw_sticker))
            else:
                _generate_outro_cta_png(sticker_path, width, height, outro_text)

        # Prepare procedural SFX tracks if enabled
        sfx_inputs: list[tuple[Path, float]] = []
        if sfx_enabled and sfx_tracks:
            # Map scene_number -> cumulative start time in stitched timeline
            scene_start_sec: dict[int, float] = {}
            running_t = 0.0
            for idx, clip in enumerate(clips[: len(seg_durs)]):
                sc_num = int(clip.get("scene_number") or clip.get("clip_index") or idx + 1)
                if sc_num not in scene_start_sec:
                    scene_start_sec[sc_num] = running_t
                running_t = max(0.0, running_t + seg_durs[idx] - (trans_dur if idx < len(seg_durs) - 1 else 0.0))

            for s_idx, trk in enumerate(sfx_tracks[:16]):
                stype = str(trk.get("type") or "").strip().lower()
                sc_num = int(trk.get("scene_number") or 0)
                start_s = float(trk.get("start_sec") if trk.get("start_sec") is not None else scene_start_sec.get(sc_num, 0.0))
                sfx_wav = work_dir / f"sfx_{s_idx:02d}_{stype}.wav"
                if _synthesize_sfx_wav(ffmpeg, stype, sfx_wav):
                    sfx_inputs.append((sfx_wav, max(0.0, start_s)))

        cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error"]
        for sp in seg_paths:
            cmd += ["-i", str(sp)]
        if sticker_path:
            cmd += ["-loop", "1", "-i", str(sticker_path)]
        for sfx_wav, _ in sfx_inputs:
            cmd += ["-i", str(sfx_wav)]

        filter_parts: list[str] = []
        if len(seg_paths) == 1:
            filter_parts.append("[0:v]null[vcat]")
            filter_parts.append("[0:a]anull[acat]")
            final_dur = seg_durs[0]
        elif trans_dur > 0 and trans_type != "none":
            prev_v = "0:v"
            prev_a = "0:a"
            cum_offset = seg_durs[0]
            for i in range(1, len(seg_paths)):
                offset = max(0.05, cum_offset - trans_dur)
                out_v = f"vx{i}" if i < len(seg_paths) - 1 else "vcat"
                out_a = f"ax{i}" if i < len(seg_paths) - 1 else "acat"
                filter_parts.append(
                    f"[{prev_v}][{i}:v]xfade=transition={trans_type}:duration={trans_dur:.3f}:offset={offset:.3f}[{out_v}]"
                )
                filter_parts.append(
                    f"[{prev_a}][{i}:a]acrossfade=d={trans_dur:.3f}:c1=tri:c2=tri[{out_a}]"
                )
                prev_v = out_v
                prev_a = out_a
                cum_offset = offset + seg_durs[i]
            final_dur = cum_offset
        else:
            concat_inputs = "".join(f"[{i}:v][{i}:a]" for i in range(len(seg_paths)))
            filter_parts.append(f"{concat_inputs}concat=n={len(seg_paths)}:v=1:a=1[vcat][acat]")
            final_dur = sum(seg_durs)

        final_a_label = "acat"
        if sfx_inputs:
            sfx_base_idx = len(seg_paths) + (1 if sticker_path else 0)
            mix_labels = ["[acat]"]
            for s_idx, (_, start_s) in enumerate(sfx_inputs):
                delay_ms = int(round(start_s * 1000))
                lbl = f"sfx{s_idx}"
                filter_parts.append(
                    f"[{sfx_base_idx + s_idx}:a]adelay={delay_ms}|{delay_ms},volume=0.22[{lbl}]"
                )
                mix_labels.append(f"[{lbl}]")
            filter_parts.append(
                f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:dropout_transition=2,alimiter=limit=0.95[amixout]"
            )
            final_a_label = "amixout"

        filter_parts.append(f"[{final_a_label}]loudnorm=I=-16:TP=-1.5:LRA=11[anorm]")
        final_a_label = "anorm"

        final_v_label = "vcat"
        if sticker_path:
            sticker_idx = len(seg_paths)
            cta_start = max(0.0, final_dur - min(outro_dur, final_dur))
            filter_parts.append(
                f"[{sticker_idx}:v]format=rgba,fade=t=in:st={cta_start:.3f}:d=0.6:alpha=1[cta]"
            )
            filter_parts.append(
                f"[vcat][cta]overlay=0:0:enable='between(t,{cta_start:.3f},{final_dur:.3f})':shortest=1[vout]"
            )
            final_v_label = "vout"

        output_path.parent.mkdir(parents=True, exist_ok=True)
        cmd += [
            "-filter_complex", ";".join(filter_parts),
            "-map", f"[{final_v_label}]",
            "-map", f"[{final_a_label}]",
            "-t", f"{final_dur:.3f}",
            "-c:v", "libx264",
            "-preset", "medium",
            "-crf", "22",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            "-b:a", "192k",
            "-ar", "48000",
            "-movflags", "+faststart",
            str(output_path),
        ]
        subprocess.run(cmd, check=True, timeout=600)

    qa = _validate_stitched_mp4(output_path)

    return {
        "output_path": str(output_path),
        "clip_count": len(seg_paths),
        "part_labels": [str(c.get("part_label") or c.get("scene_number") or i + 1) for i, c in enumerate(clips[: len(seg_paths)])],
        "duration_seconds": round(qa["duration_seconds"], 2),
        "width": width,
        "height": height,
        "transition": trans_type if trans_dur > 0 else "none",
        "outro_cta_enabled": outro_enabled,
        "hyperframes_clips_requested": hf_requested,
        "hyperframes_clips_rendered": hf_rendered,
        "hyperframes_clips_fallback": hf_fallback,
        "size_bytes": qa["size_bytes"],
        "qa_verified": True,
        "video_codec": qa["video_codec"],
        "audio_codec": qa["audio_codec"],
    }


def _validate_stitched_mp4(output_path: Path) -> dict[str, Any]:
    """Verify stitched MP4 has non-zero size, valid duration, and both video & audio streams."""
    if not output_path.is_file():
        raise RuntimeError(f"Stitched MP4 missing: {output_path}")
    size_bytes = output_path.stat().st_size
    if size_bytes <= 1024:
        raise RuntimeError(f"Stitched MP4 is too small ({size_bytes} bytes).")

    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        raise RuntimeError("ffprobe is required on PATH to validate stitched MP4.")

    proc = subprocess.run(
        [
            ffprobe,
            "-v", "error",
            "-show_entries", "stream=codec_type,codec_name,width,height",
            "-show_entries", "format=duration,size",
            "-of", "json",
            str(output_path),
        ],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )
    info = json.loads(proc.stdout or "{}")
    streams = info.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    duration_sec = float((info.get("format") or {}).get("duration") or 0.0)
    if not video or not audio:
        raise RuntimeError("Stitched MP4 validation failed: missing video or audio stream.")
    if duration_sec <= 0.1:
        raise RuntimeError(f"Stitched MP4 validation failed: invalid duration {duration_sec:.3f}s.")
    return {
        "size_bytes": size_bytes,
        "duration_seconds": duration_sec,
        "video_codec": str(video.get("codec_name") or ""),
        "audio_codec": str(audio.get("codec_name") or ""),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Stitch a Sanatan Studio JSON manifest into one MP4.")
    parser.add_argument("--manifest", required=True, help="Path to manifest JSON file.")
    parser.add_argument("--output", required=True, help="Destination MP4 file path.")
    parser.add_argument("--allow-local", action="store_true", help="Allow local file paths inside manifest.")
    args = parser.parse_args()

    manifest_path = Path(args.manifest)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    summary = stitch_story_manifest(
        manifest,
        Path(args.output),
        allow_local_files=args.allow_local,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
