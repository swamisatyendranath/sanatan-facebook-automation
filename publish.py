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
SLOTS={"30 1 * * *":"panchang"}
TOPICS={"panchang":"दैनिक पंचांग"}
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

def create_poster(today,display,slot,post,pd,panchang_text,panchang_display=None):
    """Render one complete 1080x1920 devotional image in the approved reference style."""
    W,H=1080,1920
    use_brand_photo=(slot=="panchang")
    photo_hash=None
    if use_brand_photo:
        if not os.path.isfile(BRAND_PHOTO) or os.path.getsize(BRAND_PHOTO)<1000:
            raise FileNotFoundError("Original brand photo missing: "+BRAND_PHOTO)
        photo_hash=hashlib.sha256(Path(BRAND_PHOTO).read_bytes()).hexdigest()

    if slot=="panchang":
        # Premium maroon/gold/parchment renderer. All values come from panchang.display;
        # a missing field stops the run instead of printing a placeholder.
        from poster_panchang import render_panchang_poster
        if not panchang_display:
            raise RuntimeError("Panchang poster needs computed Panchang data")
        art_path=Path(f"generated/{today}-{slot}-art.png")
        if not art_path.is_file():
            raise FileNotFoundError("Devotional artwork missing: "+str(art_path))
        path=f"generated/{today}-{slot}.jpg"
        render_panchang_poster(today,panchang_display,BRAND_PHOTO,art_path,path)
        with Image.open(path) as check:
            check.verify()
        with Image.open(path) as check:
            if check.size!=(W,H): raise RuntimeError("Poster dimensions failed: "+str(check.size))
        if hashlib.sha256(Path(BRAND_PHOTO).read_bytes()).hexdigest()!=photo_hash:
            raise RuntimeError("Original brand photo changed during poster generation")
        print("POSTER VERIFIED:",path,"1080x1920","original photo source SHA256 unchanged")
        return path

    font_candidates=glob.glob("/usr/share/fonts/**/*NotoSansDevanagari*Regular.ttf",recursive=True)
    if not font_candidates:
        font_candidates=glob.glob("/usr/share/fonts/**/*Devanagari*.ttf",recursive=True)
    if not font_candidates:
        raise FileNotFoundError("Hindi-compatible Devanagari font not found")
    font_path=font_candidates[0]
    def ft(size):
        try:
            return ImageFont.truetype(font_path,size,layout_engine=ImageFont.Layout.RAQM)
        except Exception:
            return ImageFont.truetype(font_path,size)
    GOLD=(255,205,112,255); GOLD_LIGHT=(255,226,160,255)
    GOLD_DARK=(151,83,26,255); CREAM=(255,239,207,255)
    MAROON=(64,4,19,245); DARK=(18,5,12,225)
    INK=(47,23,12,255); WHITE=(255,248,232,255)
    def nested(obj,*keys):
        """Find a non-empty field at the current level, then in common nested containers."""
        if not isinstance(obj,dict): return None
        for key in keys:
            val=obj.get(key)
            if val not in (None,"",[],{}): return val
        for container in ("data","panchang","hindu_calendar","calendar","timings","day_timings","muhurta"):
            child=obj.get(container)
            if isinstance(child,dict):
                for key in keys:
                    val=child.get(key)
                    if val not in (None,"",[],{}): return val
        return None
    def text_value(value):
        if isinstance(value,dict):
            for k in ("name_local","full_name_local","name","value","text","label","formatted"):
                if value.get(k) not in (None,"",[],{}):
                    return str(value[k])
            return ""
        return "" if value in (None,"",[],{}) else str(value)
    def field(obj,*keys):
        return text_value(nested(obj,*keys))
    def clock_value(value):
        if isinstance(value,dict):
            value=value.get("local") or value.get("formatted") or value.get("time") or value.get("value") or value.get("start_time") or value.get("start")
        if value in (None,"",[],{}): return ""
        s=str(value)
        try:
            from datetime import datetime as _dt
            for fmt in ("%Y-%m-%dT%H:%M:%S","%Y-%m-%dT%H:%M","%Y-%m-%d %H:%M:%S","%Y-%m-%d %H:%M","%H:%M:%S","%H:%M"):
                try: return _dt.strptime(s[:len(fmt)],fmt).strftime("%I:%M %p")
                except ValueError: pass
        except Exception: pass
        return s
    def timing(*keys):
        return clock_value(nested(pd,*keys))
    def panel(draw,box,fill=MAROON,outline=GOLD,width=4,radius=28):
        draw.rounded_rectangle(box,radius=radius,fill=fill,outline=outline,width=width)
        x1,y1,x2,y2=box
        draw.rounded_rectangle((x1+8,y1+8,x2-8,y2-8),radius=max(8,radius-8),
                               outline=(255,220,145,135),width=2)
    def centered(draw,xy,text,size,fill=GOLD,max_width=900,min_size=16,anchor="mm",stroke=0):
        value=str(text or "")
        for sz in range(size,min_size-1,-1):
            font=ft(sz)
            if draw.textbbox((0,0),value,font=font,stroke_width=stroke)[2] <= max_width:
                draw.text(xy,value,font=font,fill=fill,anchor=anchor,
                          stroke_width=stroke,stroke_fill=(30,3,10,255))
                return
        draw.text(xy,value,font=ft(min_size),fill=fill,anchor=anchor,
                  stroke_width=stroke,stroke_fill=(30,3,10,255))
    def wrap_lines(draw,value,font,max_width,max_lines=3):
        words=str(value or "").replace("\n"," ").split()
        lines=[]; line=""
        for word in words:
            candidate=(line+" "+word).strip()
            if draw.textbbox((0,0),candidate,font=font)[2] <= max_width:
                line=candidate
            else:
                if line: lines.append(line)
                line=word
        if line: lines.append(line)
        if len(lines)>max_lines:
            lines=lines[:max_lines]
            last=lines[-1]
            while last and draw.textbbox((0,0),last+"…",font=font)[2]>max_width:
                last=last[:-1]
            lines[-1]=last.rstrip()+"…"
        return lines

    art_path=Path(f"generated/{today}-{slot}-art.png")
    if not art_path.is_file():
        raise FileNotFoundError("Devotional artwork missing: "+str(art_path))
    with Image.open(art_path) as src:
        bg=ImageOps.fit(src.convert("RGB"),(W,H),method=Image.Resampling.LANCZOS)
    im=Image.alpha_composite(bg.convert("RGBA"),Image.new("RGBA",(W,H),(8,2,8,72)))
    d=ImageDraw.Draw(im)

    # Ornate master frame and header.
    panel(d,(14,14,1066,1906),(0,0,0,0),GOLD,5,36)
    d.rounded_rectangle((29,29,1051,1891),radius=30,outline=(255,226,158,170),width=2)
    centered(d,(540,55),"ॐ  सनातन: सनातन का रहस्य  ॐ",40,GOLD_LIGHT,940,25,stroke=1)
    d.line((92,112,988,112),fill=GOLD_DARK,width=3)
    for bx in (65,1015):
        d.ellipse((bx-21,79,bx+21,121),outline=GOLD,width=4)
        d.rectangle((bx-12,104,bx+12,151),fill=GOLD_DARK,outline=GOLD,width=3)
        d.arc((bx-28,137,bx+28,168),0,180,fill=GOLD,width=4)
    panel(d,(225,133,855,268),MAROON,GOLD,6,44)
    centered(d,(540,200),"दैनिक पंचांग",76,GOLD_LIGHT,580,48,stroke=2)
    try:
        dt=datetime.strptime(today,"%Y-%m-%d")
        weekdays=["सोमवार","मंगलवार","बुधवार","गुरुवार","शुक्रवार","शनिवार","रविवार"]
        months=["जनवरी","फरवरी","मार्च","अप्रैल","मई","जून","जुलाई","अगस्त","सितम्बर","अक्टूबर","नवम्बर","दिसम्बर"]
        date_line=f"{weekdays[dt.weekday()]}, {dt.day} {months[dt.month-1]} {dt.year}"
    except Exception:
        date_line=display
    panel(d,(270,280,810,350),MAROON,GOLD_DARK,3,28)
    centered(d,(540,315),date_line,38,WHITE,500,24)

    if slot=="panchang":
        # Left portrait column and right Vedic parchment panel, as in the reference.
        panel(d,(438,375,1040,1035),(229,195,133,250),GOLD,7,32)
        panel(d,(458,394,1020,486),MAROON,GOLD,4,24)
        centered(d,(739,440),"आज का शुभ वैदिक पंचांग",37,GOLD_LIGHT,520,24)
        samvat=field(pd,"vikram_samvat","samvat","vikrama_samvat")
        masa=field(pd,"masa","month","hindu_month","lunar_month")
        paksha=field(pd,"paksha")
        if not samvat: samvat="उपलब्ध नहीं"
        if not any(ch.isdigit() for ch in samvat): samvat="उपलब्ध नहीं"
        if not masa: masa="मास उपलब्ध नहीं"
        if not paksha: paksha="पक्ष उपलब्ध नहीं"
        rows=[
            ("विक्रम संवत",samvat),
            ("मास / पक्ष"," • ".join([x for x in (masa,paksha) if x])),
            ("तिथि",field(pd,"tithi") or "उपलब्ध नहीं"),
            ("नक्षत्र",field(pd,"nakshatra") or "उपलब्ध नहीं"),
            ("योग",field(pd,"yoga") or "उपलब्ध नहीं"),
            ("करण",field(pd,"karana") or "उपलब्ध नहीं"),
        ]
        row_y=496; row_h=86
        for idx,(lab,val) in enumerate(rows):
            y=row_y+idx*row_h
            if idx%2==0:
                d.rounded_rectangle((458,y,1020,y+row_h-4),radius=12,fill=(255,247,224,145))
            cx,cy=493,y+40
            d.ellipse((cx-25,cy-25,cx+25,cy+25),fill=MAROON,outline=GOLD_DARK,width=3)
            # Small gold mandala-style marker.
            for a in range(8):
                import math
                ang=math.pi*a/4
                ex=cx+int(13*math.cos(ang)); ey=cy+int(13*math.sin(ang))
                d.ellipse((ex-4,ey-4,ex+4,ey+4),fill=GOLD)
            d.rounded_rectangle((528,y+13,714,y+65),radius=21,fill=MAROON,outline=GOLD_DARK,width=2)
            centered(d,(621,y+39),lab,25,GOLD_LIGHT,170,18)
            val_lines=wrap_lines(d,val,ft(25),284,2)
            for li,line in enumerate(val_lines):
                d.text((997,y+25+li*29),line,font=ft(25 if li==0 else 22),fill=INK,anchor="rm")
            d.line((470,y+row_h-3,1007,y+row_h-3),fill=(132,76,35,170),width=2)

        # Original user photo is placed as a separate foreground layer, never AI-edited.
        with Image.open(BRAND_PHOTO) as src:
            portrait=ImageOps.exif_transpose(src).convert("RGB")
            portrait=ImageOps.fit(portrait,(390,485),method=Image.Resampling.LANCZOS,centering=(0.5,0.34))
        panel(d,(18,710,430,1218),DARK,GOLD,6,28)
        im.paste(portrait,(28,720))
        d=ImageDraw.Draw(im)
        panel(d,(18,1200,430,1325),MAROON,GOLD,4,24)
        centered(d,(224,1240),"स्वामी सत्येन्द्र नाथ जी",32,GOLD_LIGHT,370,21)
        centered(d,(224,1284),"भक्ति  •  ज्ञान  •  साधना",24,CREAM,365,18)

        # Sun and moon timing panel.
        sunrise=timing("sunrise","sun_rise")
        sunset=timing("sunset","sun_set")
        moonrise=timing("moonrise","moon_rise")
        moonset=timing("moonset","moon_set")
        rahu=timing("rahukaal","rahu_kaal","rahu_kalam")
        yama=timing("yamaganda","yama_ganda")
        gulika=timing("gulika","gulika_kaal","gulika_kalam")
        abhijit=timing("abhijit_muhurta","abhijit")
        panel(d,(438,1060,1040,1215),MAROON,GOLD,4,25)
        centered(d,(739,1088),"सूर्योदय  •  सूर्यास्त",30,GOLD_LIGHT,540,20)
        d.line((739,1110,739,1197),fill=GOLD_DARK,width=2)
        centered(d,(590,1145),"सूर्योदय",23,CREAM,250,18)
        centered(d,(590,1182),sunrise or "उपलब्ध नहीं",28,GOLD_LIGHT,260,18)
        centered(d,(890,1145),"सूर्यास्त",23,CREAM,250,18)
        centered(d,(890,1182),sunset or "उपलब्ध नहीं",28,GOLD_LIGHT,260,18)

        panel(d,(438,1230,1040,1430),MAROON,GOLD,4,25)
        centered(d,(739,1260),"चन्द्रमा एवं शुभ-अशुभ काल",29,GOLD_LIGHT,550,19)
        # Compact two-column timing list; missing values are explicit, never invented.
        time_rows=[
            ("राहुकाल",rahu),("अभिजीत मुहूर्त",abhijit),
            ("यमगण्ड",yama),("गुलिक काल",gulika),
            ("चंद्रोदय",moonrise),("चंद्रास्त",moonset),
        ]
        for i,(lab,val) in enumerate(time_rows):
            col=i%2; row=i//2; x=590+300*col; yy=1300+row*39
            d.text((x,yy),lab,font=ft(20),fill=CREAM,anchor="mm")
            d.text((x,yy+22),val or "उपलब्ध नहीं",font=ft(20),fill=GOLD_LIGHT,anchor="mm")

        # Bottom-left Shiva lingam motif.
        d.ellipse((70,1510,370,1605),fill=(22,8,12,255),outline=GOLD,width=4)
        d.rounded_rectangle((135,1395,305,1570),radius=75,fill=(8,12,18,255),outline=GOLD,width=4)
        d.ellipse((135,1380,305,1450),fill=(20,23,29,255),outline=GOLD,width=3)
        for yy in (1430,1452,1474):
            d.rounded_rectangle((164,yy,276,yy+9),radius=5,fill=WHITE)
        d.ellipse((207,1448,233,1474),fill=(210,35,28,255),outline=GOLD,width=2)
        d.ellipse((196,1362,244,1403),fill=(73,132,48,255),outline=(198,216,120,255),width=2)

        panel(d,(390,1470,1040,1740),MAROON,GOLD,5,30)
        centered(d,(715,1515),"आज का विशेष",39,GOLD_LIGHT,570,25)
        special=(post.get("special") or post.get("daily_message") or
                 "आज के दिन ईश्वर-स्मरण, सद्कर्म और सेवा का संकल्प लें।")
        lines=wrap_lines(d,str(special),ft(27),570,4)
        for i,line in enumerate(lines):
            centered(d,(715,1580+i*48),line,27,CREAM,570,18)
        panel(d,(430,1770,980,1870),MAROON,GOLD,4,34)
        centered(d,(705,1820),"हर हर महादेव",42,GOLD_LIGHT,500,25,stroke=1)
    else:
        panel(d,(70,1450,1010,1740),DARK,GOLD,4,30)
        title=post.get("title",TOPICS[slot]).strip()[:48]
        centered(d,(540,1530),title,48,GOLD_LIGHT,850,25)
        centered(d,(540,1630),"भक्ति  •  ज्ञान  •  सनातन संस्कृति",30,CREAM,800,20)
        footer=("हर हर महादेव" if slot=="mahadev" else "जय बजरंगबली" if slot=="hanuman" else
                "जय माता दी" if slot=="durga" else "ॐ सनातनाय नमः")
        centered(d,(540,1690),footer,38,GOLD_LIGHT,750,24)

    path=f"generated/{today}-{slot}.jpg"
    im.convert("RGB").save(path,"JPEG",quality=97,subsampling=0,optimize=True)
    with Image.open(path) as check:
        check.verify()
        if check.size!=(W,H):
            raise RuntimeError("Poster dimensions failed: "+str(check.size))
    if use_brand_photo and hashlib.sha256(Path(BRAND_PHOTO).read_bytes()).hexdigest()!=photo_hash:
        raise RuntimeError("Original brand photo changed during poster generation")
    print("POSTER VERIFIED:",path,"1080x1920",("original photo source SHA256 unchanged" if use_brand_photo else "creator portrait omitted"))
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
                for field in ("title","text","description","hashtags","pinned_comment"):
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
    if slot != "panchang": raise ValueError("Only the approved premium Panchang design is enabled; other post types are paused.")
    now=datetime.now(IST); today=now.strftime("%Y-%m-%d"); display=now.strftime("%d-%m-%Y")
    os.makedirs("generated",exist_ok=True); ptext=""; pd={}; panchang_display=None
    panchang_display=None
    if slot=="panchang":
        from panchang.display import build_display
        api=None
        if pkey:                                   # optional cross-check only; the engine does not depend on it
            try:
                raw=j(req("GET","https://api.tathaastuapi.com/v1/panchang","PANCHANG API",
                    headers={"X-API-Key":pkey},params={"date":today,"lat":28.6139,"lon":77.2090,"tz":"Asia/Kolkata","lang":"hi"},
                    timeout=(30,90)),"PANCHANG API")
                os.makedirs("generated/raw",exist_ok=True)
                Path(f"generated/raw/{today}-tathaastu.json").write_text(json.dumps(raw,ensure_ascii=False,indent=2),encoding="utf-8")
                pd=raw.get("data") if isinstance(raw.get("data"),dict) else raw
                api=pd
            except Exception as exc:
                print("PANCHANG API cross-check skipped:",exc)
        panchang_display,warns,missing=build_display(now.date(),api=api)
        if missing: raise RuntimeError("Panchang incomplete, stopping before poster: "+", ".join(missing))
        for w in warns: print("PANCHANG MISMATCH (engine value used):",w)
        Path(f"generated/{today}-panchang-check.json").write_text(json.dumps(
            {"date":today,"engine":panchang_display.get("_backend"),"mismatches":warns,"display":panchang_display},
            ensure_ascii=False,indent=2),encoding="utf-8")
        D=panchang_display
        ptext=(f"दैनिक पंचांग - दिल्ली\nतारीख: {D['date_line']}\nस्थान: दिल्ली, भारत\n\n"
               f"विक्रम संवत: {D['samvat']}\nमास / पक्ष: {D['masa_paksha']}\n"
               f"तिथि: {D['tithi']} ({D.get('tithi_sub','').replace(chr(10),', ')})\n"
               f"नक्षत्र: {D['nakshatra']} ({D.get('nakshatra_sub','').replace(chr(10),', ')})\n"
               f"योग: {D['yoga']}\nकरण: {D['karana']}\n"
               f"सूर्योदय: {D['sunrise']} | सूर्यास्त: {D['sunset']}\n"
               f"चन्द्रोदय: {D['moonrise']} | चन्द्रास्त: {D['moonset']}\n"
               f"राहुकाल: {D['rahukaal'][0]} - {D['rahukaal'][1]}\n"
               f"यमगण्ड: {D['yamaganda'][0]} - {D['yamaganda'][1]}\n"
               f"गुलिक काल: {D['gulika'][0]} - {D['gulika'][1]}\n"
               f"अभिजीत मुहूर्त: {D['abhijit'][0]} - {D['abhijit'][1]}\n"
               f"गणना: दिल्ली, लाहिड़ी अयनांश, पूर्णिमांत मास")
    instruction=("दिए गए पंचांग तथ्यों को बिल्कुल न बदलते हुए भक्तिपूर्ण संक्षिप्त परिचय लिखो।" if slot=="panchang"
                 else f"विषय {TOPICS[slot]} पर मौलिक, तथ्य-सम्मत और भावपूर्ण हिंदी narration लिखो।")
    prompt=f"""तुम Sanatan Ka Rahasya के हिंदी सोशल मीडिया लेखक और आध्यात्मिक कथावाचक हो। तारीख {display}।
{instruction}
पंचांग के सत्यापित तथ्य: {ptext or 'यह पंचांग स्लॉट नहीं है'}।
मुख्य narration "text" लगभग 80 से 130 हिंदी शब्दों का हो, गंभीर और मधुर पुरुष आवाज के लिए।
" description " अलग Facebook Reel caption हो: आकर्षक पहली पंक्ति, आज की तिथि/पंचांग का संक्षिप्त सार, उपयोगी संदर्भ, अंत में स्वाभाविक CTA (भक्तों से अपनी राय/जयकारा कमेंट करने और पोस्ट साझा करने का अनुरोध)। विवरण 100-160 हिंदी शब्दों में हो।
"hashtags" में केवल 10-14 प्रासंगिक और खोज-अनुकूल hashtags हों: हिंदी + कुछ अंग्रेज़ी, Panchang/सनातन/भक्ति/हिंदू कैलेंडर से संबंधित; दोहराव, भ्रामक trending tags या असंबंधित tags नहीं।
किसी व्यक्ति या Page को जबरन टैग करने का दावा न करें। कोई झूठा चमत्कार, मनगढ़ंत शास्त्रीय उद्धरण या अप्रमाणित दावा नहीं।
केवल वैध JSON दो, Markdown नहीं:
{{"title":"शीर्षक","text":"केवल narration","description":"Facebook Reel caption","hashtags":"#दैनिकपंचांग #सनातनधर्म","pinned_comment":"भक्तिपूर्ण प्रश्न वाला पिन कमेंट"}}"""
    post,model=gemini_post(key,prompt)
    subprocess.run(["python","generate_visual.py"],check=True,timeout=900,env={**os.environ,"PUBLISH_SLOT":slot,"PUBLISH_DATE":today})
    poster=create_poster(today,display,slot,post,pd,ptext,panchang_display)
    message=post["title"]+"\n\n"+post["description"]+"\n\n"+(ptext+"\n\n" if ptext else "")+post["hashtags"]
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
