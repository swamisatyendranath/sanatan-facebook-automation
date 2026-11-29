import os, re, json, glob, time, random, subprocess, hashlib, traceback
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
import requests
from PIL import Image, ImageDraw, ImageFont, ImageOps

IST=ZoneInfo("Asia/Kolkata")
PAGE_ID="1528457077014340"
GRAPH="https://graph.facebook.com/v27.0"
MODELS=os.getenv("GEMINI_TEXT_MODELS","gemini-3.8-flash,gemini-3.7-flash,gemini-3.5-flash-lite").split(",")
SLOTS={"30 1 * * *":"panchang","30 4 * * *":"mahadev","30 7 * * *":"hanuman","30 11 * * *":"durga","30 14 * * *":"sanatan"}
TOPICS={"panchang":"दैनिक पंचांग","mahadev":"महादेव और महाकाल भक्ति","hanuman":"हनुमान भक्ति","durga":"माँ दुर्गा और शक्ति","sanatan":"सनातन ज्ञान और आध्यात्मिक प्रेरणा"}
BRAND_PHOTO=os.getenv("SANATAN_BRAND_PHOTO","assets/file_000000007b188211aa5f9196c1a4b353.webp")

def req(method,url,label,attempts=5,**kw):
    for n in range(1,attempts+1):
        try:
            r=requests.request(method,url,**kw)
            if r.status_code not in {408,429,500,502,503,504}: return r
            if n==attempts: r.raise_for_status()
            wait=min(60,5*2**(n-1))+random.uniform(1,3)
            print(f"{label}: HTTP {r.status_code}; retry {n}/{attempts} in {wait:.1f}s")
            time.sleep(wait)
        except requests.RequestException:
            if n==attempts: raise
            wait=min(60,5*2**(n-1))+random.uniform(1,2)
            print(f"{label}: network retry in {wait:.1f}s")
            time.sleep(wait)
    raise RuntimeError(label+" failed")

def j(r,label):
    if not r.ok:
        print(label,"HTTP",r.status_code,r.text[:2500]); r.raise_for_status()
    return r.json()

def name(v):
    if isinstance(v,dict): return v.get("name_local") or v.get("full_name_local") or v.get("name") or "उपलब्ध नहीं"
    return str(v) if v else "उपलब्ध नहीं"

def clock(v):
    if not v: return "उपलब्ध नहीं"
    from datetime import datetime as dt
    for fmt in ("%Y-%m-%d %H:%M","%H:%M:%S"):
        try: return dt.strptime(str(v)[:len(fmt)],fmt).strftime("%I:%M %p")
        except ValueError: pass
    return str(v)

def font_file():
    candidates=glob.glob("/usr/share/fonts/**/*NotoSansDevanagari*Regular.ttf",recursive=True)
    if not candidates: candidates=glob.glob("/usr/share/fonts/**/*Devanagari*.ttf",recursive=True)
    if not candidates: raise FileNotFoundError("Hindi-compatible Noto Devanagari font not found")
    return candidates[0]

def create_poster(today,display,slot,post,pd,panchang_text):
    if not os.path.isfile(BRAND_PHOTO) or os.path.getsize(BRAND_PHOTO)<1000:
        raise FileNotFoundError("Original brand photo missing: "+BRAND_PHOTO)
    photo_hash=hashlib.sha256(Path(BRAND_PHOTO).read_bytes()).hexdigest()
    fp=font_file()
    def ft(sz): return ImageFont.truetype(fp,sz)
    W,H=1080,1350
    im=Image.new("RGB",(W,H),(12,9,29)); d=ImageDraw.Draw(im)
    for radius in range(880,0,-8):
        g=1-radius/880
        d.ellipse((540-radius,370-radius,540+radius,370+radius),
            fill=(int(10+22*g),int(8+13*g),int(28+34*g)))
    gold=(238,195,105); cream=(255,245,220); muted=(218,207,185)
    d.rounded_rectangle((24,24,1056,1326),radius=30,outline=gold,width=4)
    d.text((540,72),"सनातन का रहस्य",font=ft(40),fill=cream,anchor="mm")
    d.text((540,145),TOPICS[slot],font=ft(64 if slot=="panchang" else 54),fill=gold,anchor="mm")
    d.text((540,215),f"दिल्ली | {display}",font=ft(30),fill=muted,anchor="mm")
    with Image.open(BRAND_PHOTO) as src:
        source=ImageOps.exif_transpose(src).convert("RGB")
        photo=ImageOps.contain(source,(760,610),method=Image.Resampling.LANCZOS)
    x=(W-photo.width)//2; y=260
    d.rounded_rectangle((x-9,y-9,x+photo.width+9,y+photo.height+9),radius=22,outline=gold,width=5)
    im.paste(photo,(x,y)); d=ImageDraw.Draw(im)
    if slot=="panchang":
        fields=[f"वार: {name(pd.get('vara'))}   तिथि: {name(pd.get('tithi'))}",
            f"नक्षत्र: {name(pd.get('nakshatra'))}",
            f"योग: {name(pd.get('yoga'))}   करण: {name(pd.get('karana'))}"]
        yy=905
        for line in fields:
            d.text((540,yy),line,font=ft(32),fill=cream,anchor="mm"); yy+=58
        timings=pd.get("timings") or {}
        if isinstance(timings,dict):
            d.text((540,1090),f"सूर्योदय: {clock(timings.get('sunrise'))}   सूर्यास्त: {clock(timings.get('sunset'))}",
                font=ft(27),fill=gold,anchor="mm")
    else:
        title=post.get("title","").strip()
        if len(title)>52: title=title[:51]+"…"
        d.text((540,940),title,font=ft(35),fill=cream,anchor="mm")
        d.text((540,1010),"भक्ति • ज्ञान • सनातन संस्कृति",font=ft(28),fill=muted,anchor="mm")
    d.rounded_rectangle((65,1150,1015,1265),radius=24,fill=(35,27,51),outline=gold,width=2)
    d.text((540,1208),"हर हर महादेव  🔱",font=ft(43),fill=gold,anchor="mm")
    path=f"generated/{today}-{slot}.jpg"
    im.save(path,"JPEG",quality=96,subsampling=0,optimize=True)
    with Image.open(path) as check: check.verify()
    if hashlib.sha256(Path(BRAND_PHOTO).read_bytes()).hexdigest()!=photo_hash:
        raise RuntimeError("Original brand photo changed during poster generation")
    with Image.open(path) as check:
        if check.size!=(W,H): raise RuntimeError("Poster dimensions failed")
    print("POSTER VERIFIED:",path,"1080x1350","original photo SHA256 unchanged")
    return path

def gemini_post(key,prompt):
    errors=[]
    for model in [m.strip() for m in MODELS if m.strip()]:
        print("TRYING GEMINI TEXT MODEL:",model)
        for attempt in range(1,4):
            try:
                r=req("POST","https://generativelanguage.googleapis.com/v1beta/interactions",
                    "GEMINI "+model,attempts=2,
                    headers={"x-goog-api-key":key,"Content-Type":"application/json"},
                    json={"model":model,"input":prompt,"store":False},timeout=(30,150))
                data=j(r,"GEMINI "+model)
                if data.get("status")!="completed": raise RuntimeError("Interaction status "+str(data.get("status")))
                out=""
                for step in data.get("steps",[]):
                    if step.get("type")=="model_output":
                        for part in step.get("content",[]):
                            if part.get("type")=="text": out+=part.get("text","")
                out=out.strip()
                if out.startswith("```"): out=out.split("\n",1)[1].rsplit("```",1)[0].strip()
                if not out.startswith("{"):
                    match=re.search(r"\{.*\}",out,re.S)
                    if match: out=match.group(0)
                post=json.loads(out)
                for field in ("title","text","hashtags","pinned_comment"):
                    if not isinstance(post.get(field),str) or not post[field].strip():
                        raise ValueError("Missing or empty "+field)
                print("GEMINI TEXT SUCCESS:",model)
                return post,model
            except Exception as exc:
                errors.append(f"{model} attempt {attempt}: {type(exc).__name__}: {exc}")
                print(errors[-1])
                if attempt<3: time.sleep(min(30,4*attempt+random.uniform(1,3)))
        print("Moving to next Gemini fallback model.")
    raise RuntimeError("All Gemini text models failed: "+" | ".join(errors))

def publish_reel(token,video,message,title):
    size=os.path.getsize(video)
    if size<50000: raise RuntimeError("Video file too small to publish")
    start=j(req("POST",f"{GRAPH}/{PAGE_ID}/video_reels","REEL START",
        data={"upload_phase":"start","access_token":token},timeout=(30,90)),"REEL START")
    video_id=start.get("video_id"); upload_url=start.get("upload_url")
    if not video_id or not upload_url: raise RuntimeError("Meta did not return video_id/upload_url")
    with open(video,"rb") as fh:
        upload=requests.post(upload_url,headers={"Authorization":"OAuth "+token,"offset":"0",
            "file_size":str(size),"Content-Type":"application/octet-stream"},
            data=fh,timeout=(60,1200))
    if not upload.ok:
        print("REEL BINARY UPLOAD ERROR:",upload.text[:2500]); upload.raise_for_status()
    finish=j(req("POST",f"{GRAPH}/{PAGE_ID}/video_reels","REEL FINISH",
        data={"upload_phase":"finish","video_id":video_id,"video_state":"PUBLISHED",
              "description":message[:2000],"title":title[:100],"access_token":token},
        timeout=(30,180)),"REEL FINISH")
    if finish.get("success") is False: raise RuntimeError("Meta rejected Reel publish: "+json.dumps(finish))
    print("REEL PUBLISH ACCEPTED:",video_id)
    return video_id,finish

def main():
    key=os.getenv("GEMINI_API_KEY"); token=os.getenv("PAGE_ACCESS_TOKEN"); pkey=os.getenv("SANATAN_PANCHANG_API_KEY")
    dry_run=os.getenv("DRY_RUN","false").strip().lower() in ("1","true","yes","on")
    if not key: raise RuntimeError("Missing GEMINI_API_KEY")
    if not dry_run and not token: raise RuntimeError("Missing FACEBOOK_PAGE_ACCESS_TOKEN")
    slot=os.getenv("MANUAL_SLOT") or SLOTS.get(os.getenv("EVENT_SCHEDULE",""))
    if slot not in TOPICS: raise ValueError("Invalid slot: "+str(slot))
    now=datetime.now(IST); today=now.strftime("%Y-%m-%d"); display=now.strftime("%d-%m-%Y")
    os.makedirs("generated",exist_ok=True); ptext=""; pd={}
    if slot=="panchang":
        if not pkey: raise RuntimeError("Missing SANATAN_PANCHANG_API_KEY")
        raw=j(req("GET","https://api.tathaastuapi.com/v1/panchang","PANCHANG API",
            headers={"X-API-Key":pkey},params={"date":today,"lat":28.6139,"lon":77.2090,"tz":"Asia/Kolkata","lang":"hi"},
            timeout=(30,90)),"PANCHANG API")
        pd=raw.get("data") if isinstance(raw.get("data"),dict) else raw
        ptext=(f"दैनिक पंचांग - दिल्ली\nतारीख: {display}\nस्थान: दिल्ली, भारत\n\n"
               f"वार: {name(pd.get('vara'))}\nतिथि: {name(pd.get('tithi'))}\n"
               f"नक्षत्र: {name(pd.get('nakshatra'))}\nयोग: {name(pd.get('yoga'))}\n"
               f"करण: {name(pd.get('karana'))}\nस्रोत: TathaAstu Panchang")
    instruction=("दिए गए पंचांग तथ्यों को बिल्कुल न बदलते हुए भक्तिपूर्ण संक्षिप्त परिचय लिखो।" if slot=="panchang"
                 else f"विषय {TOPICS[slot]} पर मौलिक, तथ्य-सम्मत और भावपूर्ण हिंदी narration लिखो।")
    prompt=f"""तुम Sanatan Ka Rahasya के हिंदी सोशल मीडिया लेखक और आध्यात्मिक कथावाचक हो। तारीख {display}।
{instruction}
पंचांग के सत्यापित तथ्य: {ptext or 'यह पंचांग स्लॉट नहीं है'}।
मुख्य text लगभग 80 से 130 हिंदी शब्दों का हो, जिसे गंभीर, मधुर पुरुष आवाज में बोला जा सके।
कोई झूठा चमत्कार, मनगढ़ंत शास्त्रीय उद्धरण या अप्रमाणित दावा नहीं।
केवल वैध JSON दो, Markdown नहीं:
{{"title":"शीर्षक","text":"मुख्य narration और पोस्ट विवरण","hashtags":"#सनातन #भक्ति","pinned_comment":"पिन कमेंट"}}"""
    post,model=gemini_post(key,prompt)
    poster=create_poster(today,display,slot,post,pd,ptext)
    message=post["title"]+"\n\n"+post["text"]+"\n\n"+(ptext+"\n\n" if ptext else "")+post["hashtags"]
    os.environ["NARRATION_TEXT"]=post["text"]
    os.environ["NARRATION_TITLE"]=post["title"]
    os.environ["PUBLISH_SLOT"]=slot
    os.environ["PUBLISH_DATE"]=today
    subprocess.run(["python","generate_audio.py"],check=True,timeout=1200,env=os.environ.copy())
    subprocess.run(["python","make_reel.py"],check=True,timeout=1800,env=os.environ.copy())
    video=f"generated/{today}-{slot}-reel.mp4"
    if not os.path.isfile(video): raise FileNotFoundError("Verified Reel not found: "+video)
    video_id=None; finish={}
    if dry_run:
        print("DRY RUN: media generated and verified; Facebook publishing was skipped.")
    else:
        video_id,finish=publish_reel(token,video,message,post["title"])
    record={"date":today,"slot":slot,"dry_run":dry_run,
        "status":"dry_run" if dry_run else "published",
        "post":post,"panchang":ptext or None,
        "image":poster,"video":video,"gemini_text_model":model,
        "facebook_post_id":finish.get("post_id"),"facebook_reel_video_id":video_id,
        "pinned_comment":post["pinned_comment"],
        "note":"Dry run: nothing was sent to Facebook." if dry_run else "Pinned comment is saved in this record; automatic pinning is not enabled."}
    path=f"generated/{today}-{slot}.json"
    Path(path).write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding="utf-8")
    with open("generated/publishing-history.jsonl","a",encoding="utf-8") as f:
        f.write(json.dumps({"timestamp":datetime.now(IST).isoformat(),"status":"success",**record},ensure_ascii=False)+"\n")
    print(("DRY RUN COMPLETE:" if dry_run else "PUBLISHING COMPLETE:"),slot,"| POSTER:",poster,"| VIDEO:",video,"| META VIDEO ID:",video_id)

def run():
    try:
        main()
    except Exception as exc:
        os.makedirs("generated",exist_ok=True)
        failure={"timestamp":datetime.now(IST).isoformat(),"status":"failed",
            "slot":os.getenv("MANUAL_SLOT") or SLOTS.get(os.getenv("EVENT_SCHEDULE","")),
            "error_type":type(exc).__name__,"error":str(exc)[:2500],
            "traceback":traceback.format_exc()[-5000:]}
        with open("generated/publishing-errors.jsonl","a",encoding="utf-8") as f:
            f.write(json.dumps(failure,ensure_ascii=False)+"\n")
        print("PUBLISHING FAILED:",json.dumps(failure,ensure_ascii=False))
        raise

if __name__=="__main__": run()
