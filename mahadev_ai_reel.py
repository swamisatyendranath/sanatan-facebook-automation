import os, json, base64, subprocess
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
import requests
from PIL import Image, ImageEnhance

ACCOUNT=os.environ["CLOUDFLARE_ACCOUNT_ID"]
TOKEN=os.environ["CLOUDFLARE_API_TOKEN"]
BASE=f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT}/ai/run"
HEADERS={"Authorization":f"Bearer {TOKEN}"}
OUT=Path("generated/mahadev"); OUT.mkdir(parents=True,exist_ok=True)
DATE=datetime.now(ZoneInfo("Asia/Kolkata")).strftime("%Y-%m-%d")

def cf(model,payload,timeout=240):
    r=requests.post(f"{BASE}/{model}",headers=HEADERS,json=payload,timeout=timeout)
    if r.status_code!=200: raise RuntimeError(f"{model} failed {r.status_code}: {r.text[:500]}")
    return r

def image_bytes(prompt):
    r=cf("@cf/black-forest-labs/flux-1-schnell",{"prompt":prompt,"steps":4})
    if "json" in r.headers.get("content-type",""):
        obj=r.json().get("result",{}); data=obj.get("image") or obj.get("image_b64")
        if not data: raise RuntimeError("Image model returned no image bytes")
        return base64.b64decode(data)
    return r.content

def save_image(raw,path):
    path.write_bytes(raw)
    with Image.open(path) as im: im.verify()
    with Image.open(path) as im:
        im=im.convert("RGB"); w,h=im.size; ratio=9/16
        if w/h>ratio:
            nw=int(h*ratio); x=(w-nw)//2; im=im.crop((x,0,x+nw,h))
        else:
            nh=int(w/ratio); y=max(0,(h-nh)//2); im=im.crop((0,y,w,y+nh))
        im=im.resize((1080,1920),Image.Resampling.LANCZOS)
        im=ImageEnhance.Contrast(im).enhance(1.07)
        im=ImageEnhance.Color(im).enhance(1.08)
        im.save(path.with_suffix(".jpg"),quality=95)
    path.unlink(missing_ok=True)

def make_story():
    prompt="""Write an original Hindi Mahadev devotional message for a 60-second vertical reel.
Return exactly two labelled lines: TITLE: (Hindi hook) and MESSAGE: (140-160 Hindi words).
Make it highly engaging and energetic from the first 2 seconds, like a powerful devotional speech, not a lecture.
Theme: a defeated person finds courage through devotion to Mahadev and rises again.
Use short rhythmic spoken Hindi sentences, emotional escalation, vivid imagery, memorable ending.
Keep it respectful and grounded. No fake miracle claims, no emojis, no stage directions, no hashtags."""
    data=cf("@cf/meta/llama-3.2-3b-instruct",{"messages":[
      {"role":"system","content":"Create original compelling Hindi devotional scripts. Return the requested labelled lines."},
      {"role":"user","content":prompt}],"max_tokens":1000,"temperature":0.85}).json()
    result=data.get("result",{})
    raw=(result.get("response") or result.get("output") or result.get("generated_text") or "").strip()
    if not raw: raise RuntimeError("Story model returned empty output")
    title="हार मत मान, महादेव साथ हैं"; lines=[]
    for line in raw.replace("```","").splitlines():
        line=line.strip().lstrip("*-• ").strip()
        if line.upper().startswith("TITLE:"): title=line.split(":",1)[1].strip()
        elif line.upper().startswith("MESSAGE:"): lines.append(line.split(":",1)[1].strip())
        elif line: lines.append(line)
    narration=" ".join(lines).strip()
    if len(narration.split())<65:
        raise RuntimeError("Story was too short; refusing to create a weak reel: "+raw[:350])
    return {"title":title,"narration":narration}

def render_scene(src,dst,index):
    # Alternate slow push-in and lateral drift. Each scene uses its own unique source image.
    if index%2:
        zoom="min(zoom+0.00055,1.045)"; x="iw/2-(iw/zoom/2)"
    else:
        zoom="min(zoom+0.00035,1.035)"; x="iw/2-(iw/zoom/2)+10*sin(on/22)"
    vf=(f"scale=1200:2134:force_original_aspect_ratio=increase,crop=1080:1920,"
        f"zoompan=z='{zoom}':d=315:x='{x}':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30,"
        "eq=contrast=1.07:saturation=1.10,fade=t=in:st=0:d=0.45,fade=t=out:st=10.05:d=0.45,format=yuv420p")
    subprocess.run(["ffmpeg","-y","-loop","1","-i",str(src),"-t","10.5","-vf",vf,
      "-an","-c:v","libx264","-preset","veryfast","-crf","19","-r","30",str(dst)],
      check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)

def main():
    story=make_story()
    (OUT/"story.json").write_text(json.dumps(story,ensure_ascii=False,indent=2),encoding="utf-8")
    # One single Shiva portrait only. Do not reuse it as four fake scenes.
    prompts=[
      ("scene-01-shiva","Lord Shiva respectful divine portrait, ash-blue skin, serene compassionate face, long dark jata with crescent moon, subtle Ganga, tripundra, rudraksha, trident, dramatic Himalayan dawn, photorealistic Indian epic cinema, vertical 9:16, one deity, no text."),
      ("scene-02-kailash","Vast majestic Mount Kailash at blue-hour dawn, snow peaks, glowing golden horizon, dramatic clouds, sacred Himalayan atmosphere, cinematic photorealism, vertical 9:16, no people, no deity, no text."),
      ("scene-03-devotee","A humble Indian adult male devotee in simple saffron shawl seen from behind on a rocky Himalayan path, hands joined, strong wind moving cloth, immense mountains, cinematic wide shot, photorealistic, vertical 9:16, no deity, no text."),
      ("scene-04-trident","A sacred trident and rudraksha mala beside a small Himalayan shrine, flowing river and prayer flags in the background, dawn rays through mist, detailed cinematic devotional still life, vertical 9:16, no people, no deity, no text."),
      ("scene-05-prayer","Close cinematic portrait of an Indian male devotee in saffron shawl, eyes closed and hands joined in prayer, emotional but hopeful expression, warm sunrise rim light, realistic face, vertical 9:16, no deity, no text."),
      ("scene-06-sunrise","Golden sun rising over Himalayan peaks above a sea of clouds, radiant beams, birds in distant sky, powerful hopeful cinematic finale, photorealistic, vertical 9:16, no people, no deity, no text.")
    ]
    for idx,(name,prompt) in enumerate(prompts,1):
        print(f"Generating distinct scene {idx}/6: {name}")
        save_image(image_bytes(prompt),OUT/f"{name}.png")
    sources=[OUT/f"{name}.jpg" for name,_ in prompts]
    parts=[]
    for i,src in enumerate(sources,1):
        dst=OUT/f"part-{i:02d}.mp4"; render_scene(src,dst,i); parts.append(dst)
    # Crossfade creates a smooth 57.5-second visual timeline.
    current=parts[0]
    for i,nxt in enumerate(parts[1:],1):
        out=OUT/f"xfade-{i}.mp4"; offset=10.0*i
        subprocess.run(["ffmpeg","-y","-i",str(current),"-i",str(nxt),"-filter_complex",
          f"[0:v][1:v]xfade=transition=fade:duration=0.5:offset={offset},format=yuv420p[v]",
          "-map","[v]","-an","-c:v","libx264","-preset","veryfast","-crf","19","-r","30",str(out)],
          check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        current=out
    env=os.environ.copy()
    env.update({"NARRATION_TEXT":story["narration"],"NARRATION_TITLE":story["title"],
      "PUBLISH_DATE":DATE,"PUBLISH_SLOT":"mahadev"})
    subprocess.run(["python","generate_audio.py"],check=True,env=env)
    voice=Path(f"generated/{DATE}-mahadev-voice.wav")
    if not voice.exists(): raise RuntimeError("Hindi voice track missing")
    # Slow narration modestly, then keep the entire visual timeline; no -shortest truncation.
    final=OUT/"mahadev-test-reel-v3.mp4"
    subprocess.run(["ffmpeg","-y","-i",str(current),"-i",str(voice),"-filter_complex",
      "[1:a]atempo=0.80,apad=pad_dur=60,atrim=0:60,volume=1.0[voice];"
      "sine=frequency=110:sample_rate=48000:duration=60,lowpass=f=180,volume=0.025[drone];"
      "[drone][voice]amix=inputs=2:duration=longest:normalize=0[a]",
      "-map","0:v:0","-map","[a]","-t","60","-c:v","copy","-c:a","aac","-b:a","192k",
      "-movflags","+faststart",str(final)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    # Validate audio and video lengths before reporting success.
    probe=subprocess.check_output(["ffprobe","-v","error","-show_entries","stream=codec_type,duration,width,height,r_frame_rate","-of","json",str(final)],text=True)
    info=json.loads(probe)
    v=next(x for x in info["streams"] if x["codec_type"]=="video")
    a=next(x for x in info["streams"] if x["codec_type"]=="audio")
    if int(v["width"])!=1080 or int(v["height"])!=1920 or float(v["duration"])<59 or float(a["duration"])<59:
        raise RuntimeError(f"Final media validation failed: {probe}")
    meta={"title":story["title"],"date":DATE,"scenes":6,"all_scenes_distinct":True,
      "shiva_identity_method":"one single Shiva portrait scene; other five are distinct devotional environments/devotee scenes",
      "resolution":"1080x1920","fps":30,"video":str(final),"video_seconds":v["duration"],
      "audio_seconds":a["duration"],"narration":story["narration"],
      "note":"Spoken Hindi narration plus subtle generated ambient drone; no singing or Facebook publishing."}
    (OUT/"qa-v3.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf-8")
    print("V3 TEST REEL READY:",final)
if __name__=="__main__": main()
