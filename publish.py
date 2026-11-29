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
    """Render the approved ornate Panchang reference layout; preserve creator photo pixels."""
    use_brand_photo=(slot=="panchang")
    photo_hash=None
    if use_brand_photo:
        if not os.path.isfile(BRAND_PHOTO) or os.path.getsize(BRAND_PHOTO)<1000:
            raise FileNotFoundError("Original brand photo missing: "+BRAND_PHOTO)
        photo_hash=hashlib.sha256(Path(BRAND_PHOTO).read_bytes()).hexdigest()

    fp=font_file()
    def ft(sz): return ImageFont.truetype(fp,sz)
    def fit(draw,text,max_width,size,min_size=17):
        text=str(text or "")
        for s in range(size,min_size-1,-1):
            f=ft(s)
            if draw.textbbox((0,0),text,font=f)[2] <= max_width: return f
        return ft(min_size)
    def raw(obj,*keys):
        for key in keys:
            v=obj.get(key) if isinstance(obj,dict) else None
            if v not in (None,"",[],{}): return v
        return None
    def label(v):
        if isinstance(v,dict):
            return (v.get("name_local") or v.get("full_name_local") or v.get("name") or
                    v.get("value") or v.get("text") or "")
        return str(v) if v not in (None,"",[],{}) else ""
    def field(obj,*keys): return label(raw(obj,*keys))
    def time_value(obj,*keys):
        v=raw(obj,*keys)
        if isinstance(v,dict):
            v=raw(v,"time","value","start","start_time","local","formatted","name_local")
        if v in (None,"",[],{}): return ""
        return clock(v) if isinstance(v,str) and ("T" in v or ":" in v) else str(v)
    GOLD=(255,204,104,255); GOLD2=(177,104,30,255); CREAM=(255,239,204,255)
    MAROON=(57,3,18,248); DEEP=(22,3,12,242); PARCH=(229,195,133,250)
    INK=(47,22,10,255); WHITE=(255,247,226,255)

    def add_panel(draw,box,fill,outline=GOLD,width=4,radius=26):
        draw.rounded_rectangle(box,radius=radius,fill=fill,outline=outline,width=width)
        x1,y1,x2,y2=box
        if x2-x1>35 and y2-y1>35:
            draw.rounded_rectangle((x1+9,y1+9,x2-9,y2-9),radius=max(8,radius-8),
                                   outline=(255,220,145,145),width=2)
    W,H=1080,1920
    art_path=Path(f"generated/{today}-{slot}-art.png")
    if not art_path.is_file(): raise FileNotFoundError("Devotional artwork missing: "+str(art_path))
    with Image.open(art_path) as src:
        bg=ImageOps.fit(src.convert("RGB"),(W,H),method=Image.Resampling.LANCZOS)
    im=Image.alpha_composite(bg.convert("RGBA"),Image.new("RGBA",(W,H),(5,1,8,55)))
    d=ImageDraw.Draw(im)

    # Full premium frame with corner ornaments.
    add_panel(d,(17,17,1063,1903),(0,0,0,0),GOLD,5,34)
    d.rounded_rectangle((30,30,1050,1890),radius=29,outline=(255,226,158,180),width=2)
    # Header, temple-bell silhouettes and small ornamental divider.
    d.text((540,57),"ॐ  सनातन: सनातन का रहस्य  ॐ",font=fit(d,"ॐ  सनातन: सनातन का रहस्य  ॐ",900,42),fill=GOLD,anchor="mm",
           stroke_width=2,stroke_fill=(35,5,8,255))
    for bx in (70,1010):
        d.ellipse((bx-20,92,bx+20,132),outline=GOLD,width=4)
        d.rectangle((bx-12,110,bx+12,150),fill=GOLD2,outline=GOLD,width=2)
        d.arc((bx-26,135,bx+26,165),0,180,fill=GOLD,width=4)
        d.line((bx,165,bx,177),fill=GOLD,width=3)
    d.line((105,130,975,130),fill=GOLD2,width=3)
    # Main title plaque with layered gold filigree.
    add_panel(d,(220,150,860,285),MAROON,GOLD,6,46)
    d.text((540,217),"दैनिक पंचांग",font=fit(d,"दैनिक पंचांग",590,78,58),fill=GOLD,anchor="mm",
           stroke_width=2,stroke_fill=(31,2,9,255))
    try:
        dt=datetime.strptime(today,"%Y-%m-%d")
        weekdays=["सोमवार","मंगलवार","बुधवार","गुरुवार","शुक्रवार","शनिवार","रविवार"]
        months=["जनवरी","फरवरी","मार्च","अप्रैल","मई","जून","जुलाई","अगस्त","सितम्बर","अक्टूबर","नवम्बर","दिसम्बर"]
        date_line=f"{weekdays[dt.weekday()]}, {dt.day} {months[dt.month-1]} {dt.year}"
    except Exception: date_line=display
    add_panel(d,(270,300,810,370),MAROON,GOLD2,3,30)
    d.text((540,335),date_line,font=fit(d,date_line,500,39,25),fill=WHITE,anchor="mm")

    if slot=="panchang":
        # Main parchment table, matching the supplied reference: left artwork/portrait,
        # right-side ornate Vedic data board.
        panel=(445,400,1035,1050)
        add_panel(d,panel,PARCH,GOLD,7,34)
        d.rounded_rectangle((465,420,1015,510),radius=25,fill=MAROON,outline=GOLD,width=4)
        d.text((740,465),"आज का शुभ वैदिक पंचांग",font=fit(d,"आज का शुभ वैदिक पंचांग",500,39,27),fill=GOLD,anchor="mm")
        timings=raw(pd,"timings","day_timings","muhurta") or {}
        if not isinstance(timings,dict): timings={}
        masa=field(pd,"masa","month","hindu_month")
        paksha=field(pd,"paksha")
        samvat=field(pd,"vikram_samvat","samvat","vikrama_samvat")
        if samvat and not any(ch.isdigit() for ch in samvat): samvat=""
        rows=[
            ("विक्रम संवत",samvat),
            ("मास / पक्ष"," • ".join(x for x in (masa,paksha) if x)),
            ("तिथि",field(pd,"tithi")),
            ("नक्षत्र",field(pd,"nakshatra")),
            ("योग",field(pd,"yoga")),
            ("करण",field(pd,"karana")),
        ]
        rows=[(a,b) for a,b in rows if b]
        # Keep row heights even; long tithi/nakshatra names wrap to a second line.
        y=530
        usable=max(1,6)
        row_h=78
        for idx,(lab,v) in enumerate(rows[:6]):
            if idx%2==0:
                d.rounded_rectangle((468,y,1012,y+row_h-5),radius=13,fill=(255,246,221,125))
            # Decorative icon medallion and label plaque.
            cx=505; cy=y+35
            d.ellipse((cx-25,cy-25,cx+25,cy+25),fill=MAROON,outline=GOLD,width=3)
            d.ellipse((cx-8,cy-8,cx+8,cy+8),fill=GOLD)
            d.ellipse((cx-15,cy-15,cx+15,cy+15),outline=(255,225,155,220),width=2)
            d.rounded_rectangle((540,y+8,730,y+62),radius=22,fill=MAROON,outline=GOLD2,width=2)
            d.text((635,y+35),lab,font=fit(d,lab,175,27,19),fill=GOLD,anchor="mm")
            # Value area: wrap into at most two readable lines.
            words=str(v).split()
            lines=[]; line=""
            for word in words:
                trial=(line+" "+word).strip()
                if d.textbbox((0,0),trial,font=ft(25))[2] <= 260: line=trial
                else:
                    if line: lines.append(line)
                    line=word
            if line: lines.append(line)
            if len(lines)<=1:
                d.text((985,cy),lines[0] if lines else "",font=fit(d,v,250,27,18),fill=INK,anchor="rm")
            else:
                d.text((985,y+25),lines[0],font=fit(d,lines[0],250,23,17),fill=INK,anchor="rm")
                d.text((985,y+52),lines[1],font=fit(d,lines[1],250,21,16),fill=INK,anchor="rm")
            d.line((480,y+row_h-4,1000,y+row_h-4),fill=(135,79,33,160),width=2)
            y+=row_h
        # Original creator photo on left, never generated or retouched.
        with Image.open(BRAND_PHOTO) as src:
            photo=ImageOps.exif_transpose(src).convert("RGB")
            photo=ImageOps.fit(photo,(390,485),method=Image.Resampling.LANCZOS,centering=(0.5,0.34))
        d.rounded_rectangle((24,785,430,1285),radius=30,fill=DEEP,outline=GOLD,width=6)
        im.paste(photo,(32,793))
        d=ImageDraw.Draw(im)
        # Gold identity ribbon.
        d.rounded_rectangle((24,1270,430,1400),radius=25,fill=MAROON,outline=GOLD,width=4)
        d.text((227,1314),"स्वामी सत्येन्द्र नाथ जी",font=fit(d,"स्वामी सत्येन्द्र नाथ जी",365,34,23),fill=GOLD,anchor="mm")
        d.text((227,1362),"भक्ति  •  ज्ञान  •  साधना",font=ft(25),fill=CREAM,anchor="mm")

        # Sunrise / sunset data, from actual API only.
        sunrise=time_value(timings,"sunrise","sun_rise") or time_value(pd,"sunrise","sun_rise")
        sunset=time_value(timings,"sunset","sun_set") or time_value(pd,"sunset","sun_set")
        moonrise=time_value(timings,"moonrise","moon_rise") or time_value(pd,"moonrise","moon_rise")
        rahu=time_value(timings,"rahukaal","rahu_kaal","rahu_kalam") or time_value(pd,"rahukaal","rahu_kaal","rahu_kalam")
        abhijit=time_value(timings,"abhijit_muhurta","abhijit") or time_value(pd,"abhijit_muhurta","abhijit")
        yama=time_value(timings,"yamaganda","yama_ganda") or time_value(pd,"yamaganda","yama_ganda")
        if sunrise or sunset:
            add_panel(d,(445,1080,1035,1225),MAROON,GOLD,4,25)
            d.text((740,1107),"सूर्योदय  •  सूर्यास्त",font=ft(30),fill=GOLD,anchor="mm")
            d.line((740,1130,740,1208),fill=GOLD2,width=2)
            d.text((590,1160),"सूर्योदय",font=ft(23),fill=CREAM,anchor="mm")
            d.text((590,1196),sunrise or "—",font=ft(30),fill=GOLD,anchor="mm")
            d.text((890,1160),"सूर्यास्त",font=ft(23),fill=CREAM,anchor="mm")
            d.text((890,1196),sunset or "—",font=ft(30),fill=GOLD,anchor="mm")
        if rahu or abhijit or yama or moonrise:
            add_panel(d,(445,1245,1035,1450),MAROON,GOLD,4,25)
            d.text((740,1274),"मुहूर्त एवं काल",font=ft(31),fill=GOLD,anchor="mm")
            items=[("राहुकाल",rahu),("अभिजीत मुहूर्त",abhijit),("यमगण्ड",yama),("चंद्रोदय",moonrise)]
            items=[(a,b) for a,b in items if b]
            for i,(lab,v) in enumerate(items[:4]):
                col=i%2; row=i//2; x=590+300*col; yy=1330+row*67
                d.text((x,yy),lab,font=fit(d,lab,270,23,17),fill=CREAM,anchor="mm")
                d.text((x,yy+29),v,font=fit(d,v,270,24,17),fill=GOLD,anchor="mm")

        # Left-bottom symbolic Shiva lingam illustration drawn as a decorative motif.
        d.ellipse((100,1530,340,1615),fill=(20,8,10,255),outline=GOLD,width=4)
        d.rounded_rectangle((145,1438,295,1580),radius=66,fill=(9,12,17,255),outline=GOLD,width=4)
        d.ellipse((145,1425,295,1488),fill=(20,22,27,255),outline=GOLD,width=3)
        for yy in (1460,1480,1500):
            d.rounded_rectangle((174,yy,266,yy+8),radius=4,fill=WHITE)
        d.ellipse((207,1482,233,1508),fill=(210,34,28,255),outline=GOLD,width=1)
        d.ellipse((205,1410,235,1440),fill=(80,145,53,255),outline=(180,210,120,255),width=2)
        # Special message board to balance the bottom half.
        add_panel(d,(365,1510,1035,1765),MAROON,GOLD,5,30)
        d.text((700,1555),"आज का विशेष",font=ft(40),fill=GOLD,anchor="mm")
        special=(post.get("special") or post.get("daily_message") or
                 "ईश्वर-स्मरण, सद्कर्म और सेवा से अपने दिन को मंगलमय बनाएँ।")
        special=str(special).replace("\n"," ").strip()[:125]
        # Simple centered two-line wrapping.
        words=special.split(); lines=[]; line=""
        for word in words:
            trial=(line+" "+word).strip()
            if d.textbbox((0,0),trial,font=ft(27))[2] <= 590: line=trial
            else:
                if line: lines.append(line)
                line=word
        if line: lines.append(line)
        for i,ln in enumerate(lines[:3]):
            d.text((700,1620+i*43),ln,font=fit(d,ln,600,27,19),fill=CREAM,anchor="mm")
        # Devotional footer.
        add_panel(d,(430,1790,970,1870),MAROON,GOLD,3,32)
        d.text((700,1830),"हर हर महादेव",font=fit(d,"हर हर महादेव",480,39,27),fill=GOLD,anchor="mm")
    else:
        add_panel(d,(78,1450,1002,1735),DEEP,GOLD,3,34)
        title=post.get("title",TOPICS[slot]).strip()[:48]
        d.text((540,1535),title,font=fit(d,title,850,52),fill=GOLD,anchor="mm")
        d.text((540,1630),"भक्ति  •  ज्ञान  •  सनातन संस्कृति",font=ft(30),fill=CREAM,anchor="mm")
        footer=("हर हर महादेव" if slot=="mahadev" else "जय बजरंगबली" if slot=="hanuman" else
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
    dry_run=os.getenv("DRY_RUN","true").strip().lower() in ("1","true","yes","on")
    allow_publish=os.getenv("ALLOW_FACEBOOK_PUBLISH","false").strip().lower() in ("1","true","yes","on")
    if not key: raise RuntimeError("Missing GEMINI_API_KEY")
    # Publishing is opt-in twice: DRY_RUN must be false and the explicit approval
    # flag must be true. This prevents scheduled jobs from publishing by accident.
    if not dry_run and not allow_publish:
        raise RuntimeError("Facebook publishing blocked: set ALLOW_FACEBOOK_PUBLISH=true only after explicit owner approval")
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
