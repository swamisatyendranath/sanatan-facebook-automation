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

def save_portrait(raw,path):
    path.write_bytes(raw)
    with Image.open(path) as im: im.verify()
    with Image.open(path) as im:
        im=im.convert("RGB"); w,h=im.size; ratio=9/16
        if w/h>ratio:
            nw=int(h*ratio); x=(w-nw)//2; im=im.crop((x,0,x+nw,h))
        else:
            nh=int(w/ratio); y=max(0,(h-nh)//2); im=im.crop((0,y,w,y+nh))
        im=im.resize((1080,1920),Image.Resampling.LANCZOS)
        im=ImageEnhance.Contrast(im).enhance(1.08)
        im=ImageEnhance.Color(im).enhance(1.08)
        im.save(path.with_suffix(".jpg"),quality=95)
    path.unlink(missing_ok=True)

def make_story():
    prompt="""Write an original, energetic Hindi devotional message for a 60-second Mahadev Reel.
Return exactly TWO plain-text lines, with no markdown and no JSON:
TITLE: [a memorable 3-6 word Hindi hook]
MESSAGE: [95-110 Hindi words]
The first sentence must grab attention immediately with powerful bhakti energy. Use punchy spoken Hindi, rhythmic short lines, emotional build-up, strong memorable ending. Theme: when a person feels defeated, Mahadev inspires courage to rise and face life. Respectful devotional dignity; no generic filler, no miracle claims, no stage directions, emojis, hashtags or quotes."""
    data=cf("@cf/meta/llama-3.2-3b-instruct",{"messages":[
      {"role":"system","content":"You write original Hindi devotional short-form scripts. Follow the requested two-line format exactly."},
      {"role":"user","content":prompt}],"max_tokens":700,"temperature":0.8}).json()
    result=data.get("result",{})
    raw=(result.get("response") or result.get("output") or result.get("generated_text") or "").strip()
    if not raw:
        raise RuntimeError("Story model returned an empty response: "+json.dumps(data,ensure_ascii=False)[:500])
    # Accept valid JSON if the model returns it despite the plain-text instruction.
    cleaned=raw.replace("```json","").replace("```","").strip()
    obj=None
    a,b=cleaned.find("{"),cleaned.rfind("}")
    if a>=0 and b>a:
        try: obj=json.loads(cleaned[a:b+1])
        except Exception: obj=None
    if not obj:
        title=""
        lines=[]
        for line in cleaned.splitlines():
            line=line.strip().lstrip("*-• ").strip()
            if line.upper().startswith("TITLE:"):
                title=line.split(":",1)[1].strip()
            elif line.upper().startswith("MESSAGE:"):
                lines.append(line.split(":",1)[1].strip())
            elif line:
                lines.append(line)
        narration=" ".join(lines).strip()
        if not title:
            title="हार मत मान, महादेव साथ हैं"
        if len(narration.split())<35:
            raise RuntimeError("Story model response was too short or malformed: "+raw[:400])
        obj={"title":title,"narration":narration}
    obj["title"]=str(obj.get("title","महादेव का संदेश")).strip()
    obj["narration"]=str(obj.get("narration","")).strip()
    if not obj["narration"]:
        raise RuntimeError("Story missing narration: "+raw[:400])
    return obj

def main():
    story=make_story()
    (OUT/"story.json").write_text(json.dumps(story,ensure_ascii=False,indent=2),encoding="utf-8")
    # Generate ONE canonical Shiva portrait. Reuse its exact pixels for all Shiva shots:
    # this guarantees facial identity consistency instead of asking text-to-image to recreate him.
    shiva_prompt=("Master character portrait for a premium Hindu devotional film, vertical 9:16. "
      "Lord Shiva shown respectfully as a serene divine adult male with ash-blue skin, same clear symmetrical face, "
      "calm compassionate deep eyes, long dark matted jata with small crescent moon and subtle Ganga stream, "
      "tripundra and small red tilak, rudraksha malas, tiger-skin cloth, trident visible beside him. "
      "Full head and shoulders visible, centered composition, photorealistic epic Indian cinema, "
      "deep indigo Himalayan night turning to golden dawn, dramatic volumetric light, crisp facial detail, "
      "premium color grade. One person only. No text, no letters, no watermark, no extra faces.")
    save_portrait(image_bytes(shiva_prompt),OUT/"master-shiva.png")
    # Only devotee shots are separately generated; Shiva face never gets regenerated.
    devotee_prompts=[
      ("devotee-1.png","A humble Indian adult devotee in simple saffron shawl, seen from behind on a Himalayan mountain path before sunrise, hands joined, wind moving cloth, vast mountains and temple bells atmosphere, cinematic photorealism, vertical 9:16, no deity visible, no text."),
      ("devotee-2.png","Close cinematic portrait of the SAME ordinary Indian male devotee, exhausted but finding courage, eyes lifting toward warm dawn light, hands joined in prayer, natural realistic face, simple saffron shawl, Himalayan background softly blurred, photorealistic Indian cinema, vertical 9:16, no deity visible, no text.")
    ]
    for name,prompt in devotee_prompts:
        save_portrait(image_bytes(prompt),OUT/name)
    # Exact same Shiva source image used in four shots; motion/crop changes, not face generation.
    sources=["master-shiva.jpg","devotee-1.jpg","master-shiva.jpg","devotee-2.jpg","master-shiva.jpg","master-shiva.jpg"]
    parts=[]
    for i,name in enumerate(sources,1):
        src=OUT/name; dst=OUT/f"part-{i:02d}.mp4"
        # 1080x1920, 30fps; alternating push/pull and lateral camera drift.
        zoom="min(zoom+0.00065,1.055)" if i%2 else "max(zoom-0.00035,1.0)"
        x="iw/2-(iw/zoom/2)" if i%2 else "iw/2-(iw/zoom/2)+8*sin(on/24)"
        vf=(f"scale=1200:2134:force_original_aspect_ratio=increase,crop=1080:1920,"
            f"zoompan=z='{zoom}':d=300:x='{x}':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30,"
            "eq=contrast=1.06:saturation=1.08,fade=t=in:st=0:d=0.35,fade=t=out:st=9.65:d=0.35,format=yuv420p")
        subprocess.run(["ffmpeg","-y","-loop","1","-i",str(src),"-t","10","-vf",vf,
          "-an","-c:v","libx264","-preset","veryfast","-crf","20","-r","30",str(dst)],
          check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        parts.append(dst)
    # Crossfade scenes instead of hard cuts.
    current=parts[0]
    for i,nxt in enumerate(parts[1:],1):
        out=OUT/f"xfade-{i}.mp4"
        offset=9.5*i
        subprocess.run(["ffmpeg","-y","-i",str(current),"-i",str(nxt),"-filter_complex",
          f"[0:v][1:v]xfade=transition=fade:duration=0.5:offset={offset},format=yuv420p[v]",
          "-map","[v]","-an","-c:v","libx264","-preset","veryfast","-crf","20","-r","30",str(out)],
          check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        current=out
    env=os.environ.copy()
    env.update({"NARRATION_TEXT":story["narration"],"NARRATION_TITLE":story["title"],
      "PUBLISH_DATE":DATE,"PUBLISH_SLOT":"mahadev"})
    subprocess.run(["python","generate_audio.py"],check=True,env=env)
    voice=Path(f"generated/{DATE}-mahadev-voice.wav")
    if not voice.exists(): raise RuntimeError("Hindi voice track missing")
    final=OUT/"mahadev-test-reel-v2.mp4"
    subprocess.run(["ffmpeg","-y","-i",str(current),"-i",str(voice),"-map","0:v:0","-map","1:a:0",
      "-t","60","-c:v","copy","-c:a","aac","-b:a","192k","-shortest","-movflags","+faststart",str(final)],
      check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    meta={"title":story["title"],"date":DATE,"scenes":6,"shiva_identity_method":"one identical master Shiva image reused across all four Shiva shots",
      "resolution":"1080x1920","fps":30,"video":str(final),"narration":story["narration"],
      "note":"Energetic spoken Hindi narration; no generated singing/music; no Facebook publishing."}
    (OUT/"qa-v2.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf-8")
    print("V2 TEST REEL READY:",final)

if __name__=="__main__": main()
