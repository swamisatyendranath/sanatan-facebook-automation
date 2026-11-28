
import os
import glob
import math
import shutil
import subprocess
from PIL import Image, ImageDraw, ImageFilter

WIDTH = 1080
HEIGHT = 1920
FPS = 30
DURATION = 30

def run(command):
    subprocess.run(command, check=True)

def create_particles(path):
    frames = []
    count = 30

    particles = []
    for i in range(45):
        particles.append({
            "x": (i * 137) % WIDTH,
            "y": (i * 263) % HEIGHT,
            "speed": 2 + (i % 4),
            "size": 2 + (i % 4)
        })

    for frame_no in range(count):
        layer = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
        draw = ImageDraw.Draw(layer)

        for p in particles:
            x = p["x"]
            y = (p["y"] - frame_no * p["speed"] * 3) % HEIGHT
            r = p["size"]

            draw.ellipse(
                (x-r, y-r, x+r, y+r),
                fill=(255, 204, 105, 170)
            )

        layer = layer.filter(ImageFilter.GaussianBlur(1))
        frames.append(layer)

    frames[0].save(
        path,
        save_all=True,
        append_images=frames[1:],
        duration=100,
        loop=0,
        disposal=2
    )

def main():
    if not shutil.which("ffmpeg"):
        raise RuntimeError("FFmpeg is not installed")

    images = sorted(
        glob.glob("generated/*-panchang.jpg")
    )

    if not images:
        raise FileNotFoundError(
            "Panchang poster not found in generated folder"
        )

    poster = images[-1]
    output = poster.replace(
        "-panchang.jpg",
        "-reel.mp4"
    )

    particle_file = "generated/golden-particles.gif"
    create_particles(particle_file)

    print("Poster:", poster)
    print("Creating cinematic reel...")

    filters = (
        "[0:v]split=2[bg0][fg0];"
        "[bg0]scale=1080:1920:force_original_aspect_ratio=increase,"
        "crop=1080:1920,boxblur=30:10,"
        "eq=brightness=-0.22:saturation=1.25[bg];"
        "[fg0]scale=1000:1250:force_original_aspect_ratio=decrease,"
        "pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black,"
        "format=yuv420p[fg];"
        "[bg][fg]overlay=0:0[base];"
        "[1:v]scale=1080:1920,format=rgba[particles];"
        "[base][particles]overlay=shortest=1,"
        "vignette=PI/5,format=yuv420p[out]"
    )

    run([
        "ffmpeg", "-y",
        "-loop", "1",
        "-framerate", str(FPS),
        "-i", poster,
        "-stream_loop", "-1",
        "-i", particle_file,
        "-filter_complex", filters,
        "-map", "[out]",
        "-t", str(DURATION),
        "-r", str(FPS),
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "20",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        output
    ])

    print("REEL CREATED:", output)

if __name__ == "__main__":
    main()
