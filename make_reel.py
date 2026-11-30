import os, json, shutil, subprocess, wave
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
import numpy as np
from PIL import Image, ImageOps, ImageFilter, ImageEnhance

W,H,FPS,RATE=1080,1920,30,48000
DATE=os.getenv("PUBLISH_DATE") or datetime.now(ZoneInfo("Asia/Kolkata")).strftime("%Y-%m-%d")
SLOT=os.getenv("PUBLISH_SLOT","panchang")
ROOT=Path("generated")
POSTER=ROOT/f"{DATE}-{SLOT}.jpg"
VOICE=ROOT/f"{DATE}-{SLOT}-voice.wav"
AMBIENT=ROOT/f"{DATE}-{SLOT}-ambient.wav"
OUTPUT=ROOT/f"{DATE}-{SLOT}-reel.mp4"
COVER=ROOT/f"{DATE}-{SLOT}-cover.jpg"

def main():
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"): raise RuntimeError("FFmpeg/FFprobe missing")
    for p in (POSTER,VOICE):
        if not p.is_file() or p.stat().st_size<4000: raise FileNotFoundError(str(p))
    with Image.open(POSTER) as im:
        im.verify()
        if im.size!=(1080,1920): raise RuntimeError("Poster dimensions invalid; expected 1080x1920")
    with wave.open(str(VOICE),"rb") as wf:
        voice_duration=wf.getnframes()/wf.getframerate()
        if voice_duration<3 or wf.getsampwidth()!=2: raise RuntimeError("Narration WAV invalid")
    duration=min(max(voice_duration+3,8),75)
    n=int(RATE*duration); t=np.arange(n,dtype=np.float64)/RATE
    drone=sum(a*np.sin(2*np.pi*f*t) for f,a in ((110,.11),(164.81,.05),(220,.03),(329.63,.015)))
    bell=np.zeros(n,dtype=np.float64)
    for start,f in ((2,659.25),(8,783.99),(15,659.25),(22,880),(30,783.99),(38,659.25),(48,880),(58,783.99),(68,659.25)):
        e=t-start; m=(e>=0)&(e<=3.5); z=e[m]
        bell[m]+=.07*(np.sin(2*np.pi*f*z)+.25*np.sin(2*np.pi*f*2*z))*np.exp(-1.4*z)
    fade=min(3,duration/5)
    env=np.clip(np.minimum(np.minimum(1,t/fade),(duration-t)/fade),0,1)
    mono=np.clip((drone+bell)*env,-.8,.8)
    pcm=np.round(np.column_stack((mono*.5,mono*.48))*32767).astype("<i2")
    with wave.open(str(AMBIENT),"wb") as wf:
        wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(RATE); wf.writeframes(pcm.tobytes())

    # Create a dedicated safe-area cover from the approved poster (never regenerate the portrait).
    with Image.open(POSTER) as src:
        poster = src.convert("RGB")
        bg = ImageOps.fit(poster, (W,H), method=Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(28))
        bg = ImageEnhance.Brightness(ImageEnhance.Color(bg).enhance(0.72)).enhance(0.72)
        fg = ImageOps.contain(poster, (850,1510), method=Image.Resampling.LANCZOS)
        cover = bg.copy()
        x = (W-fg.width)//2
        y = 90 + (1510-fg.height)//2
        cover.paste(fg, (x,y))
        cover.save(COVER, "JPEG", quality=96, optimize=True)
    with Image.open(COVER) as check:
        check.verify()
        if check.size != (W,H): raise RuntimeError("Cover dimensions invalid")
    print("REEL COVER VERIFIED:", COVER, "1080x1920")

    # A slowly moving poster, golden particles, warm glow, vignette and fade transitions.
    particle_src="nullsrc=s=1080x1920:r=30,format=rgba,geq=r='255':g='194':b='100':a='if(lt(random(1),0.0007),130,0)'"
    vf=("[0:v]split=2[bgsrc][fgsrc];"
        "[bgsrc]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,"
        "gblur=sigma=28,eq=brightness=-0.28:saturation=0.72[bg];"
        "[fgsrc]scale=850:1510:force_original_aspect_ratio=decrease:force_divisible_by=2,"
        "pad=850:1510:(ow-iw)/2:(oh-ih)/2:color=black,"
        "zoompan=z='if(lte(on,45),1,min(zoom+0.00002,1.015))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':"
        "d=2250:s=850x1510:fps=30,eq=contrast=1.07:saturation=1.08:brightness=-0.02[fg];"
        "[bg][fg]overlay=(W-w)/2:90, vignette=PI/5,format=rgba[base];"
        "[1:v]format=rgba[particles];[base][particles]overlay=shortest=1:format=auto,format=yuv420p[v];"
        "[2:a]aresample=48000,volume=1.15,apad,atrim=0:"+str(duration)+",asetpts=PTS-STARTPTS[voice];"
        "[3:a]aresample=48000,volume=0.18,apad,atrim=0:"+str(duration)+",asetpts=PTS-STARTPTS[bed];"
        "[voice][bed]amix=inputs=2:duration=longest:dropout_transition=2,"
        "loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:st=0:d=1.2,"
        "afade=t=out:st="+str(max(0,duration-2.5))+":d=2.5,atrim=0:"+str(duration)+"[a]")
    cmd=["ffmpeg","-y","-hide_banner","-loop","1","-framerate","30","-i",str(POSTER),
         "-f","lavfi","-i",particle_src,"-i",str(VOICE),"-i",str(AMBIENT),
         "-filter_complex",vf,"-map","[v]","-map","[a]","-t",str(duration),
         "-c:v","libx264","-preset","faster","-crf","19","-pix_fmt","yuv420p","-r","30",
         "-c:a","aac","-b:a","192k","-ar","48000","-movflags","+faststart",str(OUTPUT)]
    subprocess.run(cmd,check=True,timeout=1800)
    result=subprocess.run(["ffprobe","-v","error","-show_entries",
        "stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate",
        "-show_entries","format=duration,size","-of","json",str(OUTPUT)],
        capture_output=True,text=True,check=True)
    info=json.loads(result.stdout); streams=info.get("streams",[])
    video=next((s for s in streams if s.get("codec_type")=="video"),None)
    audio=next((s for s in streams if s.get("codec_type")=="audio"),None)
    actual=float(info.get("format",{}).get("duration",0))
    if not video or not audio: raise RuntimeError("Missing video/audio stream")
    if (video.get("width"),video.get("height"),video.get("r_frame_rate"))!=(W,H,"30/1"):
        raise RuntimeError("Video dimensions/FPS check failed")
    if audio.get("codec_name")!="aac" or actual<duration-1.5 or actual>duration+1.5:
        raise RuntimeError("Audio codec/duration verification failed")
    if int(info.get("format",{}).get("size",0))<50000: raise RuntimeError("Output video too small")
    subprocess.run(["ffmpeg","-v","error","-i",str(OUTPUT),"-f","null","-"],check=True,timeout=600)
    qa={"date":DATE,"slot":SLOT,"poster":str(POSTER),"cover":str(COVER),"voice":str(VOICE),"video":str(OUTPUT),
        "width":W,"height":H,"fps":FPS,"duration_seconds":round(actual,2),
        "bytes":OUTPUT.stat().st_size,"verified":True}
    (ROOT/f"{DATE}-{SLOT}-media-qa.json").write_text(json.dumps(qa,ensure_ascii=False,indent=2),encoding="utf-8")
    print("MEDIA QA PASSED:",json.dumps(qa,ensure_ascii=False))

if __name__=="__main__": main()
