
import os
import glob
import math
import shutil
import subprocess
from PIL import Image, ImageDraw, ImageFilter

# ==========================================
# SANATAN KA RAHASYA - CINEMATIC REEL ENGINE
# ==========================================

WIDTH = 1080
HEIGHT = 1920
FPS = 30
DURATION = 30
TOTAL_FRAMES = FPS * DURATION

GOLD = (255, 204, 105, 190)


def run(command):
    print("RUNNING:", " ".join(command))
    subprocess.run(command, check=True)


def find_latest_panchang():
    images = sorted(
        glob.glob("generated/*-panchang.jpg")
    )

    if not images:
        raise FileNotFoundError(
            "No Panchang poster found in generated/"
        )

    return images[-1]


# ==========================================
# CREATE ANIMATED GOLDEN PARTICLES
# ==========================================

def create_particles(path):

    frames = []

    particles = []

    for i in range(65):
        particles.append({
            "x": (i * 173) % WIDTH,
            "y": (i * 293) % HEIGHT,
            "speed": 1.5 + (i % 5) * 0.65,
            "size": 1 + (i % 4),
            "phase": i * 0.37
        })

    for frame_no in range(30):

        layer = Image.new(
            "RGBA",
            (WIDTH, HEIGHT),
            (0, 0, 0, 0)
        )

        draw = ImageDraw.Draw(layer)

        for particle in particles:

            x = particle["x"] + math.sin(
                frame_no * 0.12 + particle["phase"]
            ) * 15

            y = (
                particle["y"]
                - frame_no * particle["speed"] * 3
            ) % HEIGHT

            radius = particle["size"]

            alpha = int(
                110 + 70 * (
                    0.5 + 0.5 * math.sin(
                        frame_no * 0.2 + particle["phase"]
                    )
                )
            )

            draw.ellipse(
                (
                    int(x - radius),
                    int(y - radius),
                    int(x + radius),
                    int(y + radius)
                ),
                fill=(255, 204, 105, alpha)
            )

            # Small glow around selected particles
            if particle["size"] >= 3:

                glow_radius = radius * 3

                draw.ellipse(
                    (
                        int(x - glow_radius),
                        int(y - glow_radius),
                        int(x + glow_radius),
                        int(y + glow_radius)
                    ),
                    fill=(255, 170, 60, 35)
                )

        layer = layer.filter(
            ImageFilter.GaussianBlur(1.2)
        )

        frames.append(layer)

    frames[0].save(
        path,
        save_all=True,
        append_images=frames[1:],
        duration=100,
        loop=0,
        disposal=2
    )

    print("GOLD PARTICLES CREATED:", path)


# ==========================================
# VERIFY VIDEO USING FFPROBE
# ==========================================

def verify_video(path):

    probe = shutil.which("ffprobe")

    if not probe:
        raise RuntimeError("FFprobe is not installed")

    result = subprocess.run(
        [
            probe,
            "-v", "error",
            "-select_streams", "v:0",
            "-show_entries",
            "stream=width,height,r_frame_rate,duration",
            "-show_entries",
            "format=duration",
            "-of", "json",
            path
        ],
        capture_output=True,
        text=True,
        check=True
    )

    import json

    data = json.loads(result.stdout)

    streams = data.get("streams", [])

    if not streams:
        raise RuntimeError("Video stream not found")

    video = streams[0]

    width = int(video.get("width", 0))
    height = int(video.get("height", 0))

    duration = float(
        data.get("format", {}).get("duration", 0)
    )

    print("VIDEO WIDTH:", width)
    print("VIDEO HEIGHT:", height)
    print("VIDEO DURATION:", duration)

    if width != WIDTH or height != HEIGHT:
        raise RuntimeError(
            "Incorrect video dimensions"
        )

    if duration < 29 or duration > 31:
        raise RuntimeError(
            "Video duration is not approximately 30 seconds"
        )

    if video.get("r_frame_rate") != "30/1":
        raise RuntimeError(
            "Video frame rate is not 30 FPS"
        )

    print("VIDEO VALIDATION PASSED")


# ==========================================
# MAIN VIDEO RENDERING
# ==========================================

def main():

    if not shutil.which("ffmpeg"):
        raise RuntimeError("FFmpeg is not installed")

    os.makedirs("generated", exist_ok=True)

    poster = find_latest_panchang()

    output = poster.replace(
        "-panchang.jpg",
        "-reel.mp4"
    )

    particle_file = (
        "generated/golden-particles.gif"
    )

    print("--------------------------------")
    print("SANATAN CINEMATIC REEL ENGINE")
    print("--------------------------------")

    print("POSTER:", poster)

    # Validate poster
    with Image.open(poster) as image:
        image.verify()

    with Image.open(poster) as image:
        print("POSTER SIZE:", image.size)

        if image.width < 500 or image.height < 500:
            raise ValueError(
                "Panchang poster dimensions are too small"
            )

    # Create animated particles
    create_particles(particle_file)

    # --------------------------------------
    # CINEMATIC FILTER GRAPH
    # --------------------------------------

    filters = (

        # Split poster into background and foreground
        "[0:v]split=2[bg0][fg0];"

        # Create blurred cinematic background
        "[bg0]"
        "scale=1080:1920:"
        "force_original_aspect_ratio=increase,"
        "crop=1080:1920,"
        "gblur=sigma=28,"
        "eq=brightness=-0.20:"
        "saturation=1.30:"
        "contrast=1.12"
        "[bg];"

        # Resize original Panchang poster
        "[fg0]"
        "scale=960:1200:"
        "force_original_aspect_ratio=decrease"
        "[fg];"

        # Center poster over blurred background
        "[bg][fg]"
        "overlay=(W-w)/2:(H-h)/2"
        "[base];"

        # Slow cinematic zoom
        "[base]"
        "zoompan="
        "z='min(1+on*0.00008,1.07)':"
        "x='iw/2-(iw/zoom/2)':"
        "y='ih/2-(ih/zoom/2)':"
        "d=1:"
        "s=1080x1920:"
        "fps=30"
        "[zoom];"

        # Prepare golden particle animation
        "[1:v]"
        "scale=1080:1920,"
        "format=rgba"
        "[particles];"

        # Add particles, vignette and final output
        "[zoom][particles]"
        "overlay=shortest=1,"
        "vignette=PI/5,"
        "eq=gamma=1.03:"
        "saturation=1.12,"
        "format=yuv420p"
        "[out]"
    )

    print("STARTING CINEMATIC RENDER...")

    command = [
        "ffmpeg",
        "-y",

        # Static poster input
        "-loop", "1",
        "-framerate", str(FPS),
        "-i", poster,

        # Loop particle animation
        "-stream_loop", "-1",
        "-i", particle_file,

        # Video filters
        "-filter_complex", filters,

        "-map", "[out]",

        # Exact duration
        "-frames:v", str(TOTAL_FRAMES),

        "-r", str(FPS),

        # Encoding
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", "20",
        "-pix_fmt", "yuv420p",

        # Web optimized MP4
        "-movflags", "+faststart",

        # No audio track
        "-an",

        output
    ]

    run(command)

    if not os.path.isfile(output):
        raise FileNotFoundError(
            "FFmpeg did not create the Reel"
        )

    size = os.path.getsize(output)

    if size < 100000:
        raise RuntimeError(
            "Generated Reel is unexpectedly small"
        )

    print("REEL FILE CREATED:", output)
    print("FILE SIZE:", size)

    # Verify final MP4
    verify_video(output)

    print("--------------------------------")
    print("CINEMATIC REEL READY")
    print("--------------------------------")


if __name__ == "__main__":
    main()
