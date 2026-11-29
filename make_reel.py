
import os, json, shutil, subprocess, wave
from datetime import datetime
from zoneinfo import ZoneInfo
import numpy as np
from PIL import Image, ImageFilter, ImageDraw, ImageOps

W, H, FPS, DURATION, RATE = 1080, 1920, 30, 30, 48000
TODAY = datetime.now(ZoneInfo("Asia/Kolkata")).strftime("%Y-%m-%d")
ROOT = "generated"
POSTER = f"{ROOT}/{TODAY}-panchang.jpg"
VOICE = f"{ROOT}/mantra.wav"
AMBIENT = f"{ROOT}/ambient-bed.wav"
FRAME = f"{ROOT}/reel-frame.jpg"
OUTPUT = f"{ROOT}/{TODAY}-reel.mp4"

def check():
    os.makedirs(ROOT, exist_ok=True)
    for p in (POSTER, VOICE):
        if not os.path.isfile(p) or os.path.getsize(p) < 1000:
            raise FileNotFoundError(f"Required file missing/empty: {p}")
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise RuntimeError("FFmpeg/FFprobe not installed")

def create_frame():
    with Image.open(POSTER) as im:
        poster = im.convert("RGB")
    bg = ImageOps.fit(poster, (W,H), method=Image.Resampling.LANCZOS)
    bg = bg.filter(ImageFilter.GaussianBlur(35))
    bg = Image.blend(bg, Image.new("RGB",(W,H),(8,5,20)), 0.48)
    fg = poster.copy()
    fg.thumbnail((1000,1450), Image.Resampling.LANCZOS)
    x, y = (W-fg.width)//2, (H-fg.height)//2
    d = ImageDraw.Draw(bg)
    d.rounded_rectangle((x-8,y-8,x+fg.width+8,y+fg.height+8),
                        radius=22, outline=(225,184,100), width=5)
    bg.paste(fg,(x,y))
    d = ImageDraw.Draw(bg)
    d.line((120,130,W-120,130),fill=(150,110,50),width=2)
    d.line((120,H-130,W-120,H-130),fill=(150,110,50),width=2)
    bg.save(FRAME,"JPEG",quality=95,subsampling=0)

def create_ambient():
    n = RATE*DURATION
    t = np.arange(n,dtype=np.float64)/RATE
    drone = np.zeros(n,dtype=np.float64)
    for f,a in ((110,.16),(164.81,.08),(220,.16/3),(329.63,.04)):
        drone += a*np.sin(2*np.pi*f*t)
    bells = np.zeros(n,dtype=np.float64)
    for start,f in ((2,659.25),(8.5,783.99),(15,659.25),(22,880),(27,783.99)):
        e = t-start
        m = (e>=0)&(e<=3.5)
        z=e[m]
        bells[m] += .12*(np.sin(2*np.pi*f*z)+.35*np.sin(2*np.pi*f*2.01*z))*np.exp(-1.7*z)
    env=np.clip(np.minimum(np.minimum(1,t/2.5),(DURATION-t)/3),0,1)
    mono=np.clip((drone+bells)*env,-.95,.95)
    stereo=np.column_stack((mono*.55,mono*.52))
    pcm=np.round(stereo*32767).astype("<i2")
    with wave.open(AMBIENT,"wb") as wf:
        wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(RATE)
        wf.writeframes(pcm.tobytes())

def render():
    vf=("[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,"
        "zoompan=z='min(zoom+0.00012,1.04)':x='iw/2-(iw/zoom/2)':"
        "y='ih/2-(ih/zoom/2)':d=900:s=1080x1920:fps=30,"
        "eq=contrast=1.06:saturation=1.08:brightness=-0.02,vignette=PI/5,"
        "format=yuv420p[vout]")
    af=("[1:a]aresample=48000,volume=1.25,apad,atrim=0:30,asetpts=PTS-STARTPTS[voice];"
        "[2:a]aresample=48000,volume=0.30,atrim=0:30,asetpts=PTS-STARTPTS[bed];"
        "[voice][bed]amix=inputs=2:duration=longest:dropout_transition=2,"
        "loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:st=0:d=1.5,"
        "afade=t=out:st=27:d=3,atrim=0:30[aout]")
    cmd=["ffmpeg","-y","-hide_banner","-loop","1","-framerate",str(FPS),"-i",FRAME,
         "-i",VOICE,"-i",AMBIENT,"-filter_complex",vf+";"+af,
         "-map","[vout]","-map","[aout]","-t",str(DURATION),
         "-c:v","libx264","-preset","faster","-crf","19","-pix_fmt","yuv420p",
         "-r",str(FPS),"-c:a","aac","-b:a","192k","-ar",str(RATE),
         "-movflags","+faststart",OUTPUT]
    subprocess.run(cmd,check=True)

def verify():
    r=subprocess.run(["ffprobe","-v","error","-show_entries",
        "stream=codec_type,width,height,r_frame_rate","-show_entries",
        "format=duration","-of","json",OUTPUT],capture_output=True,text=True,check=True)
    info=json.loads(r.stdout); streams=info["streams"]
    v=next((x for x in streams if x.get("codec_type")=="video"),None)
    a=next((x for x in streams if x.get("codec_type")=="audio"),None)
    if not v or not a or v.get("width")!=W or v.get("height")!=H or v.get("r_frame_rate")!="30/1":
        raise RuntimeError("Reel stream/dimension/FPS verification failed")
    dur=float(info["format"]["duration"])
    if not 29<=dur<=31: raise RuntimeError(f"Unexpected duration: {dur}")
    print("REEL VERIFIED:",v,a,"duration",dur)

def main():
    check(); create_frame(); create_ambient(); render(); verify()
    print("SANATAN AI REEL GENERATION COMPLETED")

if __name__ == "__main__":
    main()
