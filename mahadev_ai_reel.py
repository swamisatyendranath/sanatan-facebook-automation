import os, json, base64, subprocess, textwrap
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
import requests
from PIL import Image

ACCOUNT = os.environ["CLOUDFLARE_ACCOUNT_ID"]
TOKEN = os.environ["CLOUDFLARE_API_TOKEN"]
BASE = f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT}/ai/run"
HEADERS = {"Authorization": f"Bearer {TOKEN}"}
OUT = Path("generated/mahadev")
OUT.mkdir(parents=True, exist_ok=True)
DATE = datetime.now(ZoneInfo("Asia/Kolkata")).strftime("%Y-%m-%d")

def run_model(model, payload, timeout=180):
    r = requests.post(f"{BASE}/{model}", headers=HEADERS, json=payload, timeout=timeout)
    if r.status_code != 200:
        raise RuntimeError(f"Cloudflare {model} failed ({r.status_code}): {r.text[:500]}")
    return r

def make_story():
    prompt = """Write an original Hindi devotional micro-story for a 60-second Mahadev vertical reel.
Return ONLY valid JSON with keys title, narration, scenes. title is short Hindi.
narration: 105-125 Hindi words, emotionally moving, dignified, devotional, suitable for a warm mature male spoken narrator (not singing).
scenes: exactly 6 short English image prompts, each a distinct cinematic shot in the SAME visual universe.
Shiva must look identical in every scene: serene divine adult male, ash-blue skin, long matted dark hair with crescent moon, subtle Ganga stream, rudraksha beads, tiger-skin waist cloth, trident nearby, calm compassionate eyes. Respectful Hindu devotional iconography, photorealistic epic cinema, rich atmospheric lighting, intricate details.
Build a coherent story arc: Himalayan dawn, devotee's struggle, Shiva's compassionate presence, blessing, transformation, peaceful final darshan.
No text, letters, watermark, logos, modern objects, gore, or distorted anatomy. Compose for a vertical 9:16 crop with subject centered."""
    data = run_model("@cf/meta/llama-3.2-3b-instruct", {
        "messages":[{"role":"system","content":"You create respectful, high-quality Hindi devotional video scripts."},
                    {"role":"user","content":prompt}],
        "max_tokens":1800, "temperature":0.75
    }).json()
    result = data.get("result", {})
    raw = result.get("response") or result.get("output") or ""
    if not raw:
        raise RuntimeError(f"Text model returned no response: {str(data)[:500]}")
    raw = raw.strip().replace("```json","").replace("```","").strip()
    start, end = raw.find("{"), raw.rfind("}")
    obj = json.loads(raw[start:end+1])
    if len(obj.get("scenes", [])) != 6 or not obj.get("narration"):
        raise RuntimeError("Story response did not contain exactly six scenes and narration")
    return obj

def make_image(prompt, index):
    full_prompt = ("Vertical cinematic devotional frame, 9:16 composition. " + prompt +
      " Keep Shiva's facial features, ash-blue skin, hair, crescent moon, rudraksha and clothing consistent. "
      "No text, no typography, no watermark. Respectful sacred atmosphere.")
    r = run_model("@cf/black-forest-labs/flux-1-schnell", {"prompt":full_prompt, "steps":4}, timeout=240)
    content_type = r.headers.get("content-type","")
    if "json" in content_type:
        data = r.json().get("result", {})
        b64 = data.get("image") or data.get("image_b64")
        if not b64:
            raise RuntimeError(f"Image model returned unexpected JSON: {str(data)[:300]}")
        raw = base64.b64decode(b64)
    else:
        raw = r.content
    p = OUT / f"scene-{index:02d}.png"
    p.write_bytes(raw)
    with Image.open(p) as im:
        im.verify()
    # Standardize to portrait canvas using a center crop; source stays as generated.
    with Image.open(p) as im:
        im = im.convert("RGB")
        w,h = im.size
        target_ratio = 9/16
        if w/h > target_ratio:
            nw = int(h*target_ratio); x=(w-nw)//2; im=im.crop((x,0,x+nw,h))
        else:
            nh = int(w/target_ratio); y=max(0,(h-nh)//2); im=im.crop((0,y,w,y+nh))
        im = im.resize((720,1280), Image.Resampling.LANCZOS)
        im.save(OUT / f"scene-{index:02d}.jpg", quality=94)
    p.unlink(missing_ok=True)
    print(f"Scene {index}/6 generated and verified")

def main():
    story = make_story()
    (OUT/"story.json").write_text(json.dumps(story,ensure_ascii=False,indent=2),encoding="utf-8")
    for i, scene in enumerate(story["scenes"],1):
        make_image(scene,i)
    narration = story["narration"].strip()
    env = os.environ.copy()
    env.update({"NARRATION_TEXT":narration, "NARRATION_TITLE":story.get("title","महादेव"),
                "PUBLISH_DATE":DATE, "PUBLISH_SLOT":"mahadev"})
    subprocess.run(["python","generate_audio.py"],check=True,env=env)
    voice = Path(f"generated/{DATE}-mahadev-voice.wav")
    if not voice.exists():
        raise RuntimeError("Hindi voice track was not created")
    # Render six distinct scenes with slow cinematic motion, then concatenate.
    parts=[]
    for i in range(1,7):
        src=OUT/f"scene-{i:02d}.jpg"
        dst=OUT/f"part-{i:02d}.mp4"
        vf=("scale=900:1600:force_original_aspect_ratio=increase,"
            "crop=720:1280,zoompan=z='min(zoom+0.0007,1.08)':d=250:"
            "x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=720x1280:fps=25,"
            "fade=t=in:st=0:d=0.6,fade=t=out:st=9.4:d=0.6,format=yuv420p")
        subprocess.run(["ffmpeg","-y","-loop","1","-i",str(src),"-t","10","-vf",vf,
                        "-an","-c:v","libx264","-preset","veryfast","-crf","21",str(dst)],
                       check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        parts.append(dst)
    concat=OUT/"concat.txt"
    concat.write_text("".join(f"file '{p.resolve()}'\n" for p in parts),encoding="utf-8")
    silent=OUT/"visual-60s.mp4"
    subprocess.run(["ffmpeg","-y","-f","concat","-safe","0","-i",str(concat),
                    "-c","copy",str(silent)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    final=OUT/"mahadev-test-reel.mp4"
    subprocess.run(["ffmpeg","-y","-i",str(silent),"-i",str(voice),"-map","0:v:0","-map","1:a:0",
                    "-t","60","-c:v","copy","-c:a","aac","-b:a","192k","-shortest",
                    "-movflags","+faststart",str(final)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    meta={"title":story.get("title","महादेव"),"date":DATE,"scenes":6,
          "video":str(final),"narration":narration,
          "note":"Spoken Hindi narration, not sung vocals. No Facebook publishing was performed."}
    (OUT/"qa.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf-8")
    print("TEST REEL READY:",final)

if __name__=="__main__":
    main()
