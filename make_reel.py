
import os
import math
import glob
import wave
import struct
import subprocess
from datetime import datetime
from zoneinfo import ZoneInfo

from PIL import Image, ImageFilter, ImageDraw


# =====================================================
# SANATAN AI REEL GENERATOR
# =====================================================

WIDTH = 1080
HEIGHT = 1920
FPS = 30
DURATION = 30
SAMPLE_RATE = 48000

IST = ZoneInfo("Asia/Kolkata")
TODAY = datetime.now(IST).strftime("%Y-%m-%d")

GENERATED_DIR = "generated"
POSTER_PATH = os.path.join(
    GENERATED_DIR,
    f"{TODAY}-panchang.jpg"
)
MANTRA_PATH = os.path.join(
    GENERATED_DIR,
    "mantra.wav"
)
AMBIENT_PATH = os.path.join(
    GENERATED_DIR,
    "ambient-bed.wav"
)
FRAME_PATH = os.path.join(
    GENERATED_DIR,
    "reel-frame.jpg"
)
OUTPUT_PATH = os.path.join(
    GENERATED_DIR,
    f"{TODAY}-reel.mp4"
)


def run_command(command):
    print("RUNNING:", " ".join(command))
    subprocess.run(command, check=True)


def check_required_files():
    os.makedirs(GENERATED_DIR, exist_ok=True)

    if not os.path.isfile(POSTER_PATH):
        raise FileNotFoundError(
            f"Panchang poster not found: {POSTER_PATH}"
        )

    if not os.path.isfile(MANTRA_PATH):
        raise FileNotFoundError(
            f"Mantra audio not found: {MANTRA_PATH}"
        )

    if os.path.getsize(MANTRA_PATH) < 1000:
        raise ValueError("Mantra audio file is empty or too small")

    if not shutil_which("ffmpeg"):
        raise RuntimeError("FFmpeg is not installed")

    if not shutil_which("ffprobe"):
        raise RuntimeError("FFprobe is not installed")


def shutil_which(program):
    import shutil
    return shutil.which(program)


# =====================================================
# 1. CREATE CINEMATIC 9:16 IMAGE FRAME
# =====================================================

def create_reel_frame():
    print("CREATING CINEMATIC REEL FRAME")

    poster = Image.open(POSTER_PATH).convert("RGB")

    # Fill the vertical canvas with a blurred poster background.
    background = ImageOps_fit(poster, (WIDTH, HEIGHT))
    background = background.filter(
        ImageFilter.GaussianBlur(radius=35)
    )

    # Darken background for a premium cinematic appearance.
    overlay = Image.new("RGB", (WIDTH, HEIGHT), (8, 5, 20))
    background = Image.blend(background, overlay, 0.48)

    # Keep the original poster intact and proportional.
    foreground = poster.copy()
    foreground.thumbnail((1000, 1450), Image.Resampling.LANCZOS)

    x = (WIDTH - foreground.width) // 2
    y = (HEIGHT - foreground.height) // 2

    # Gold border around the original poster.
    draw = ImageDraw.Draw(background)

    border_padding = 8
    draw.rounded_rectangle(
        (
            x - border_padding,
            y - border_padding,
            x + foreground.width + border_padding,
            y + foreground.height + border_padding
        ),
        radius=22,
        outline=(225, 184, 100),
        width=5
    )

    background.paste(foreground, (x, y))

    # Subtle gold light near the top and bottom.
    draw = ImageDraw.Draw(background)
    draw.line(
        (120, 130, WIDTH - 120, 130),
        fill=(150, 110, 50),
        width=2
    )
    draw.line(
        (120, HEIGHT - 130, WIDTH - 120, HEIGHT - 130),
        fill=(150, 110, 50),
        width=2
    )

    background.save(
        FRAME_PATH,
        "JPEG",
        quality=95
    )

    print("REEL FRAME CREATED:", FRAME_PATH)


def ImageOps_fit(image, size):
    from PIL import ImageOps
    return ImageOps.fit(
        image,
        size,
        method=Image.Resampling.LANCZOS,
        centering=(0.5, 0.5)
    )


# =====================================================
# 2. GENERATE ORIGINAL SYNTHESIZED DEVOTIONAL AMBIENCE
# =====================================================

def create_ambient_audio():
    print("CREATING SYNTHESIZED DEVOTIONAL BACKGROUND AUDIO")

    total_samples = SAMPLE_RATE * DURATION

    # Soft drone frequencies.
    drone_frequencies = [
        110.00,
        164.81,
        220.00,
        329.63
    ]

    # Soft bell-like synthesized tones.
    bell_events = [
        (2.0, 659.25),
        (8.5, 783.99),
        (15.0, 659.25),
        (22.0, 880.00),
        (27.0, 783.99)
    ]

    with wave.open(AMBIENT_PATH, "wb") as audio:
        audio.setnchannels(2)
        audio.setsampwidth(2)
        audio.setframerate(SAMPLE_RATE)

        frames = bytearray()

        for i in range(total_samples):
            t = i / SAMPLE_RATE

            fade_in = min(1.0, t / 2.5)
            fade_out = min(
                1.0,
                (DURATION - t) / 3.0
            )
            envelope = max(0.0, min(fade_in, fade_out))

            drone = 0.0

            for index, frequency in enumerate(drone_frequencies):
                drone += (
                    math.sin(2 * math.pi * frequency * t)
                    * (0.16 / (index + 1))
                )

            bells = 0.0

            for start, frequency in bell_events:
                elapsed = t - start

                if 0 <= elapsed <= 3.5:
                    bell_envelope = math.exp(-elapsed * 1.7)

                    bell = (
                        math.sin(2 * math.pi * frequency * elapsed)
                        + 0.35 * math.sin(
                            2 * math.pi * frequency * 2.01 * elapsed
                        )
                    )

                    bells += 0.12 * bell * bell_envelope

            sample = (drone + bells) * envelope
            sample = max(-0.95, min(0.95, sample))

            # Slight stereo width.
            left = int(sample * 32767 * 0.55)
            right = int(sample * 32767 * 0.52)

            frames.extend(
                struct.pack("<hh", left, right)
            )

        audio.writeframes(frames)

    print("AMBIENT AUDIO CREATED:", AMBIENT_PATH)


# =====================================================
# 3. RENDER VIDEO AND MIX AUDIO
# =====================================================

def render_reel():
    print("RENDERING FINAL REEL")

    video_filter = (
        "[0:v]"
        "scale=1080:1920:force_original_aspect_ratio=increase,"
        "crop=1080:1920,"
        "zoompan="
        "z='min(zoom+0.00012,1.04)':"
        "x='iw/2-(iw/zoom/2)':"
        "y='ih/2-(ih/zoom/2)':"
        "d=900:"
        "s=1080x1920:"
        "fps=30,"
        "eq=contrast=1.06:saturation=1.08:brightness=-0.02,"
        "vignette=PI/5,"
        "format=yuv420p"
        "[vout]"
    )

    audio_filter = (
        "[1:a]"
        "aresample=48000,"
        "volume=1.25,"
        "apad,"
        "atrim=0:30,"
        "asetpts=PTS-STARTPTS"
        "[voice];"

        "[2:a]"
        "aresample=48000,"
        "volume=0.30,"
        "atrim=0:30,"
        "asetpts=PTS-STARTPTS"
        "[bed];"

        "[voice][bed]"
        "amix=inputs=2:"
        "duration=longest:"
        "dropout_transition=2,"
        "loudnorm=I=-16:TP=-1.5:LRA=11,"
        "afade=t=in:st=0:d=1.5,"
        "afade=t=out:st=27:d=3,"
        "atrim=0:30"
        "[aout]"
    )

    filter_complex = video_filter + ";" + audio_filter

    command = [
        "ffmpeg",
        "-y",

        "-loop", "1",
        "-framerate", str(FPS),
        "-i", FRAME_PATH,

        "-i", MANTRA_PATH,
        "-i", AMBIENT_PATH,

        "-filter_complex", filter_complex,

        "-map", "[vout]",
        "-map", "[aout]",

        "-t", str(DURATION),

        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", "19",
        "-pix_fmt", "yuv420p",
        "-r", str(FPS),

        "-c:a", "aac",
        "-b:a", "192k",
        "-ar", "48000",

        "-movflags", "+faststart",

        OUTPUT_PATH
    ]

    run_command(command)

    print("FINAL REEL CREATED:", OUTPUT_PATH)


# =====================================================
# 4. VERIFY OUTPUT
# =====================================================

def verify_reel():
    print("VERIFYING FINAL REEL")

    result = subprocess.run(
        [
            "ffprobe",
            "-v", "error",
            "-show_entries",
            "stream=codec_type,width,height,r_frame_rate",
            "-show_entries",
            "format=duration",
            "-of", "json",
            OUTPUT_PATH
        ],
        check=True,
        capture_output=True,
        text=True
    )

    import json
    info = json.loads(result.stdout)

    streams = info.get("streams", [])
    video_stream = next(
        (s for s in streams if s.get("codec_type") == "video"),
        None
    )
    audio_stream = next(
        (s for s in streams if s.get("codec_type") == "audio"),
        None
    )

    if not video_stream:
        raise RuntimeError("Final Reel has no video stream")

    if not audio_stream:
        raise RuntimeError("Final Reel has no audio stream")

    if (
        video_stream.get("width") != WIDTH
        or video_stream.get("height") != HEIGHT
    ):
        raise RuntimeError("Incorrect Reel dimensions")

    duration = float(info["format"]["duration"])

    if duration < 29 or duration > 31:
        raise RuntimeError(
            f"Unexpected Reel duration: {duration}"
        )

    print("VIDEO:", video_stream)
    print("AUDIO:", audio_stream)
    print("DURATION:", duration)
    print("REEL VALIDATION SUCCESSFUL")


# =====================================================
# MAIN
# =====================================================

def main():
    check_required_files()
    create_reel_frame()
    create_ambient_audio()
    render_reel()
    verify_reel()

    print("SANATAN AI REEL GENERATION COMPLETED")


if __name__ == "__main__":
    main()
        
