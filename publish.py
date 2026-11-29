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
    """Master Panchang design: cinematic Shiva/Kedarnath backdrop, original portrait, ornate data panels."""
    use_brand_photo = (slot == "panchang")
    photo_hash = None
    if use_brand_photo:
        if not os.path.isfile(BRAND_PHOTO) or os.path.getsize(BRAND_PHOTO)<1000:
            raise FileNotFoundError("Original brand photo missing: "+BRAND_PHOTO)
        photo_hash=hashlib.sha256(Path(BRAND_PHOTO).read_bytes()).hexdigest()

    fp=font_file()
    def ft(sz): return ImageFont.truetype(fp,sz)
    def fit_text(draw,text,max_width,size,min_size=18):
        text=str(text or "")
        for s in range(size,min_size-1,-1):
            f=ft(s)
            if draw.textbbox((0,0),text,font=f)[2] <= max_width: return f
        return ft(min_size)
    def val(obj,*keys):
        for key in keys:
            item=obj.get(key) if isinstance(obj,dict) else None
            if item not in (None,"",[],{}):
                return name(item) if isinstance(item,dict) else str(item)
        return ""
    def timeval(obj,*keys):
        for key in keys:
            item=obj.get(key) if isinstance(obj,dict) else None
            if item not in (None,"",[],{}):
                return clock(item)
        return ""

    W,H=1080,1920
    art_path=Path(f"generated/{today}-{slot}-art.png")
    if not art_path.is_file():
        raise FileNotFoundError("Devotional artwork missing: "+str(art_path))
    with Image.open(art_path) as src:
        bg=ImageOps.fit(src.convert("RGB"),(W,H),method=Image.Resampling.LANCZOS)
    # Keep the uploaded Mahadev/Kedarnath artwork as the actual visual hero.
    im=Image.alpha_composite(bg.convert("RGBA"),Image.new("RGBA",(W,H),(4,2,12,82)))
    d=ImageDraw.Draw(im)
    GOLD=(255,203,105,255); GOLD2=(211,151,57,255); CREAM=(255,243,215,255)
    INK=(37,17,10,255); MAROON=(68,5,20,248); DEEP=(20,4,18,235)
    # Fine double frame and premium masthead.
    d.rounded_rectangle((20,20,1060,1900),radius=34,outline=GOLD,width=5)
    d.rounded_rectangle((34,34,1046,1886),radius=29,outline=(255,225,155,150),width=2)
    d.text((540,66),"ॐ  सनातन: सनातन का रहस्य  ॐ",font=ft(39),fill=GOLD,anchor="mm",
           stroke_width=2,stroke_fill=(20,4,10,255))
    # Ornate title plaque.
    d.rounded_rectangle((250,105,830,235),radius=42,fill=(43,3,15,245),outline=GOLD,width=5)
    d.rounded_rectangle((265,119,815,221),radius=34,outline=GOLD2,width=2)
    d.text((540,171),"दैनिक पंचांग",font=ft(73),fill=GOLD,anchor="mm",
           stroke_width=2,stroke_fill=(30,3,10,255))
    try:
        dt=datetime.strptime(today,"%Y-%m-%d")
        weekday=["सोमवार","मंगलवार","बुधवार","गुरुवार","शुक्रवार","शनिवार","रविवार"][dt.weekday()]
        month=["जनवरी","फरवरी","मार्च","अप्रैल","मई","जून","जुलाई","अगस्त","सितम्बर","अक्टूबर","नवम्बर","दिसम्बर"][dt.month-1]
        date_line=f"{weekday}, {dt.day} {month} {dt.year}"
    except Exception:
        date_line=display
    d.rounded_rectangle((300,250,780,315),radius=28,fill=(44,5,19,235),outline=GOLD2,width=2)
    d.text((540,282),date_line,font=fit_text(d,date_line,440,36),fill=CREAM,anchor="mm")

    if slot=="panchang":
        # Main right-hand parchment panel with six verified Panchang fields.
        px1,py1,px2,py2=448,340,1035,1055
        d.rounded_rectangle((px1,py1,px2,py2),radius=30,fill=(236,211,164,250),outline=GOLD,width=6)
        d.rounded_rectangle((px1+12,py1+12,px2-12,py2-12),radius=23,outline=(116,62,22,220),width=2)
        d.rounded_rectangle((px1+24,py1+24,px2-24,py1+110),radius=24,fill=MAROON,outline=GOLD,width=3)
        d.text(((px1+px2)//2,py1+67),"आज का शुभ वैदिक पंचांग",font=ft(37),fill=GOLD,anchor="mm")
        timings=pd.get("timings") if isinstance(pd.get("timings"),dict) else {}
        month_name=val(pd,"masa","month","hindu_month")
        paksha=val(pd,"paksha")
        month_paksha=" • ".join(x for x in (month_name,paksha) if x)
        fields=[
            ("विक्रम संवत",val(pd,"vikram_samvat","samvat")),
            ("मास / पक्ष",month_paksha),
            ("तिथि",val(pd,"tithi")),
            ("नक्षत्र",val(pd,"nakshatra")),
            ("योग",val(pd,"yoga")),
            ("करण",val(pd,"karana")),
        ]
        fields=[(a,b) for a,b in fields if b]
        y=py1+132
        row_h=84
        for idx,(label,value) in enumerate(fields[:6]):
            if idx%2==0:
                d.rounded_rectangle((px1+28,y,px2-28,y+row_h-7),radius=14,fill=(255,246,222,150))
            d.text((px1+48,y+36),label,font=ft(27),fill=(112,55,18,255),anchor="lm")
            d.text((px2-48,y+36),value,font=fit_text(d,value,285,29,18),fill=INK,anchor="rm")
            d.line((px1+45,y+row_h-8,px2-45,y+row_h-8),fill=(143,91,40,150),width=2)
            y+=row_h

        # Creator's actual uploaded photograph: no AI generation, retouching or face replacement.
        with Image.open(BRAND_PHOTO) as src:
            photo=ImageOps.exif_transpose(src).convert("RGB")
            photo=ImageOps.fit(photo,(365,510),method=Image.Resampling.LANCZOS,
                               centering=(0.5,0.38))
        photo_box=(34,850,414,1378)
        d.rounded_rectangle(photo_box,radius=28,fill=DEEP,outline=GOLD,width=6)
        im.paste(photo,(42,858))
        d=ImageDraw.Draw(im)
        d.rounded_rectangle((38,1370,410,1495),radius=24,fill=(65,5,19,245),outline=GOLD,width=4)
        d.text((224,1412),"स्वामी सत्येन्द्र नाथ जी",font=fit_text(d,"स्वामी सत्येन्द्र नाथ जी",340,32),fill=GOLD,anchor="mm")
        d.text((224,1460),"भक्ति  •  ज्ञान  •  साधना",font=ft(25),fill=CREAM,anchor="mm")

        # Timings only appear when the API actually returns them; no fabricated clock values.
        sunrise=timeval(timings,"sunrise") or timeval(pd,"sunrise")
        sunset=timeval(timings,"sunset") or timeval(pd,"sunset")
        moonrise=timeval(timings,"moonrise") or timeval(pd,"moonrise")
        rahu=timeval(timings,"rahukaal","rahu_kaal","rahu_kalam") or timeval(pd,"rahukaal","rahu_kaal")
        abhijit=timeval(timings,"abhijit_muhurta","abhijit") or timeval(pd,"abhijit_muhurta")
        yama=timeval(timings,"yamaganda","yama_ganda") or timeval(pd,"yamaganda")
        # Compact, legible timing cards along the lower right.
        if sunrise or sunset:
            d.rounded_rectangle((448,1080,1035,1228),radius=27,fill=(48,4,18,245),outline=GOLD,width=4)
            d.text((741,1108),"सूर्योदय  •  सूर्यास्त",font=ft(29),fill=GOLD,anchor="mm")
            d.line((741,1130,741,1210),fill=GOLD2,width=2)
            d.text((590,1162),"सूर्योदय",font=ft(24),fill=CREAM,anchor="mm")
            d.text((590,1198),sunrise or "—",font=ft(30),fill=GOLD,anchor="mm")
            d.text((888,1162),"सूर्यास्त",font=ft(24),fill=CREAM,anchor="mm")
            d.text((888,1198),sunset or "—",font=ft(30),fill=GOLD,anchor="mm")
        timing_items=[("राहुकाल",rahu),("यमगण्ड",yama),("अभिजीत मुहूर्त",abhijit),("चंद्रोदय",moonrise)]
        timing_items=[(a,b) for a,b in timing_items if b]
        if timing_items:
            d.rounded_rectangle((448,1248,1035,1510),radius=27,fill=(45,4,17,245),outline=GOLD,width=4)
            d.text((741,1280),"शुभ-अशुभ समय",font=ft(31),fill=GOLD,anchor="mm")
            for i,(label,value) in enumerate(timing_items[:4]):
                col=i%2; row=i//2
                x=590+col*300; yy=1340+row*78
                d.text((x,yy),label,font=ft(23),fill=CREAM,anchor="mm")
                d.text((x,yy+34),value,font=fit_text(d,value,260,26,18),fill=GOLD,anchor="mm")
        # A restrained devotional message plaque; no invented Panchang claims.
        d.rounded_rectangle((35,1530,1035,1745),radius=28,fill=(49,4,18,242),outline=GOLD,width=4)
        d.text((535,1574),"आज का आध्यात्मिक संकल्प",font=ft(35),fill=GOLD,anchor="mm")
        message="ईश्वर-स्मरण, सद्कर्म और सेवा से अपने दिन को मंगलमय बनाएँ।"
        d.text((535,1640),message,font=fit_text(d,message,900,31,22),fill=CREAM,anchor="mm")
        d.text((535,1700),"हर हर महादेव",font=ft(43),fill=GOLD,anchor="mm")
    else:
        d.rounded_rectangle((78,1450,1002,1735),radius=34,fill=(25,4,13,210),outline=GOLD,width=3)
        title=post.get("title",TOPICS[slot]).strip()[:48]
        d.text((540,1535),title,font=fit_text(d,title,850,52),fill=GOLD,anchor="mm",
               stroke_width=2,stroke_fill=(25,4,10))
        d.text((540,1630),"भक्ति  •  ज्ञान  •  सनातन संस्कृति",font=ft(30),fill=CREAM,anchor="mm")
        footer=("हर हर महादेव" if slot=="mahadev" else
                "जय बजरंगबली" if slot=="hanuman" else
                "जय माता दी" if slot=="durga" else "ॐ सनातनाय नमः")
        d.text((540,1690),footer,font=ft(36),fill=GOLD,anchor="mm")
    path=f"generated/{today}-{slot}.jpg"
    im.convert("RGB").save(path,"JPEG",quality=97,subsampling=0,optimize=True)
    with Image.open(path) as check:
        check.verify()
        if check.size!=(W,H): raise RuntimeError("Poster dimensions failed")
    if use_brand_photo and hashlib.sha256(Path(BRAND_PHOTO).read_bytes()).hexdigest()!=photo_hash:
        raise RuntimeError("Original brand photo changed during poster generation")
    print("POSTER VERIFIED:",path,"1080x1920",("original photo SHA256 unchanged" if use_brand_photo else "creator portrait omitted"))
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
    subprocess.run(["python","generate_visual.py"],check=True,timeout=900,env={**os.environ,"PUBLISH_SLOT":slot,"PUBLISH_DATE":today})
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
