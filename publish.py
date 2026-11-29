
import os, re, json, glob, time, random, subprocess
from datetime import datetime
from zoneinfo import ZoneInfo
import requests
from PIL import Image, ImageDraw, ImageFont, ImageOps

IST=ZoneInfo("Asia/Kolkata")
PAGE_ID="1528457077014340"
GRAPH="https://graph.facebook.com/v27.0"
MODELS=["gemini-3.8-flash","gemini-3.7-flash","gemini-3.5-flash-lite"]
SLOTS={"30 1 * * *":"panchang","30 4 * * *":"mahadev","30 7 * * *":"hanuman","30 11 * * *":"durga","30 14 * * *":"sanatan"}
TOPICS={"panchang":"दैनिक पंचांग","mahadev":"महादेव और महाकाल भक्ति","hanuman":"हनुमान भक्ति","durga":"माँ दुर्गा और शक्ति","sanatan":"सनातन ज्ञान और आध्यात्मिक प्रेरणा"}

def req(method,url,label,attempts=4,**kw):
    for n in range(1,attempts+1):
        try:
            r=requests.request(method,url,**kw)
            if r.status_code not in {408,429,500,502,503,504}: return r
            if n==attempts: r.raise_for_status()
            wait=min(45,5*2**(n-1))+random.uniform(1,3)
            print(f"{label}: HTTP {r.status_code}; retry in {wait:.1f}s")
            time.sleep(wait)
        except requests.RequestException:
            if n==attempts: raise
            time.sleep(min(45,5*2**(n-1)))
    raise RuntimeError(label+" failed")

def j(r,label):
    if not r.ok:
        print(label,r.text[:3000]); r.raise_for_status()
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

def create_poster(today,display,pd,panchang_text):
    photos=sorted(p for p in glob.glob("assets/*") if os.path.isfile(p) and os.path.getsize(p)>1000 and p.lower().endswith((".webp",".jpg",".jpeg",".png")))
    if not photos: raise FileNotFoundError("No valid photo in assets/")
    fonts=glob.glob("/usr/share/fonts/**/*NotoSansDevanagari*Regular.ttf",recursive=True)
    if not fonts: fonts=glob.glob("/usr/share/fonts/**/*DejaVuSans.ttf",recursive=True)
    if not fonts: raise FileNotFoundError("Hindi-compatible font not found")
    fp=fonts[0]
    def ft(sz): return ImageFont.truetype(fp,sz)
    W,H=1080,1350
    im=Image.new("RGB",(W,H),(12,10,35)); d=ImageDraw.Draw(im)
    for radius in range(900,0,-6):
        g=1-radius/900
        d.ellipse((540-radius,390-radius,540+radius,390+radius),
                  fill=(int(12+20*g),int(10+12*g),int(35+28*g)))
    gold=(238,195,105); cream=(255,245,220); muted=(210,205,190)
    d.rounded_rectangle((25,25,1055,1325),radius=30,outline=gold,width=5)
    d.text((540,75),"दैनिक पंचांग",font=ft(68),fill=gold,anchor="mm")
    d.text((540,155),"सनातन का रहस्य",font=ft(37),fill=cream,anchor="mm")
    d.text((540,215),f"दिल्ली | {display}",font=ft(34),fill=muted,anchor="mm")
    with Image.open(photos[0]) as src: photo=ImageOps.contain(src.convert("RGB"),(760,570))
    x=(W-photo.width)//2; y=270
    d.rounded_rectangle((x-8,y-8,x+photo.width+8,y+photo.height+8),radius=20,outline=gold,width=5)
    im.paste(photo,(x,y)); d=ImageDraw.Draw(im)
    fields=[f"वार: {name(pd.get('vara'))}    तिथि: {name(pd.get('tithi'))}",
            f"नक्षत्र: {name(pd.get('nakshatra'))}",
            f"योग: {name(pd.get('yoga'))}    करण: {name(pd.get('karana'))}"]
    for yy,txt,sz in ((880,fields[0],34),(945,fields[1],34),(1005,fields[2],31)):
        d.text((540,yy),txt,font=ft(sz),fill=cream,anchor="mm")
    timings=pd.get("timings") or {}
    sunrise=clock(timings.get("sunrise")) if isinstance(timings,dict) else "उपलब्ध नहीं"
    sunset=clock(timings.get("sunset")) if isinstance(timings,dict) else "उपलब्ध नहीं"
    d.rounded_rectangle((65,1055,1015,1190),radius=22,fill=(35,30,55),outline=gold,width=3)
    d.text((540,1095),f"सूर्योदय: {sunrise}",font=ft(42),fill=gold,anchor="mm")
    d.text((540,1150),f"सूर्यास्त: {sunset}",font=ft(42),fill=gold,anchor="mm")
    d.text((540,1255),"हर हर महादेव",font=ft(42),fill=gold,anchor="mm")
    path=f"generated/{today}-panchang.jpg"; im.save(path,"JPEG",quality=95,subsampling=0)
    return path

def gemini_post(key,prompt):
    errors=[]
    for model in MODELS:
        print("TRYING GEMINI MODEL:",model)
        for attempt in range(1,3):
            try:
                r=req("POST","https://generativelanguage.googleapis.com/v1beta/interactions",
                    "GEMINI "+model,attempts=2,
                    headers={"x-goog-api-key":key,"Content-Type":"application/json"},
                    json={"model":model,"input":prompt,"store":False},
                    timeout=(30,120))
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
                    m=re.search(r"\{.*\}",out,re.S)
                    if m: out=m.group(0)
                post=json.loads(out)
                for field in ("title","text","hashtags","pinned_comment"):
                    if not isinstance(post.get(field),str) or not post[field].strip(): raise ValueError("Missing "+field)
                print("GEMINI SUCCESS:",model); return post
            except Exception as e:
                errors.append(f"{model} attempt {attempt}: {e}")
                print(errors[-1])
                if attempt==1: time.sleep(5)
    raise RuntimeError("All Gemini text models failed: "+" | ".join(errors))

def main():
    key=os.getenv("GEMINI_API_KEY"); token=os.getenv("PAGE_ACCESS_TOKEN"); pkey=os.getenv("SANATAN_PANCHANG_API_KEY")
    if not key or not token: raise RuntimeError("Missing GEMINI_API_KEY or FACEBOOK_PAGE_ACCESS_TOKEN")
    slot=os.getenv("MANUAL_SLOT") or SLOTS.get(os.getenv("EVENT_SCHEDULE",""))
    if slot not in TOPICS: raise ValueError("Invalid slot: "+str(slot))
    now=datetime.now(IST); today=now.strftime("%Y-%m-%d"); display=now.strftime("%d-%m-%Y")
    os.makedirs("generated",exist_ok=True); ptext=""; poster=None; pd={}
    if slot=="panchang":
        if not pkey: raise RuntimeError("Missing SANATAN_PANCHANG_API_KEY")
        raw=j(req("GET","https://api.tathaastuapi.com/v1/panchang","PANCHANG API",
            headers={"X-API-Key":pkey},params={"date":today,"lat":28.6139,"lon":77.2090,"tz":"Asia/Kolkata","lang":"hi"},
            timeout=(30,90)),"PANCHANG API")
        print("RAW PANCHANG RESPONSE:",json.dumps(raw,ensure_ascii=False))
        pd=raw.get("data") if isinstance(raw.get("data"),dict) else raw
        ptext=(f"दैनिक पंचांग - दिल्ली\nतारीख: {display}\nस्थान: दिल्ली, भारत\n\n"
               f"वार: {name(pd.get('vara'))}\nतिथि: {name(pd.get('tithi'))}\n"
               f"नक्षत्र: {name(pd.get('nakshatra'))}\nयोग: {name(pd.get('yoga'))}\n"
               f"करण: {name(pd.get('karana'))}\nस्रोत: TathaAstu Panchang")
        poster=create_poster(today,display,pd,ptext)
    instruction=("दिए गए पंचांग तथ्यों को न बदलते हुए छोटा भक्तिपूर्ण परिचय लिखो।" if slot=="panchang"
                 else f"विषय {TOPICS[slot]} पर मौलिक, तथ्य-सम्मत भक्तिपूर्ण हिंदी पोस्ट लिखो।")
    prompt=f"""तुम Sanatan Ka Rahasya के हिंदी सोशल मीडिया लेखक हो। तारीख {display}।
{instruction}
पंचांग: {ptext or 'पंचांग पोस्ट नहीं'}।
केवल JSON दो, Markdown नहीं:
{{"title":"शीर्षक","text":"मुख्य विवरण","hashtags":"#सनातन #भक्ति","pinned_comment":"पिन कमेंट"}}
झूठे चमत्कार या मनगढ़ंत शास्त्रीय उद्धरण मत देना."""
    post=gemini_post(key,prompt)
    message=post["title"]+"\n\n"+post["text"]+"\n\n"+(ptext+"\n\n" if ptext else "")+post["hashtags"]
    post_id=None; reel_id=None
    if slot!="panchang":
        data=j(req("POST",f"{GRAPH}/{PAGE_ID}/feed","FACEBOOK FEED",
            data={"message":message,"access_token":token},timeout=(30,90)),"FACEBOOK FEED")
        post_id=data.get("id")
        if not post_id: raise RuntimeError("Facebook did not return post id")
        print("FACEBOOK POST:",post_id)
    else:
        subprocess.run(["python","generate_audio.py"],check=True,timeout=900)
        subprocess.run(["python","make_reel.py"],check=True,timeout=1200)
        video=f"generated/{today}-reel.mp4"; size=os.path.getsize(video)
        start=j(req("POST",f"{GRAPH}/{PAGE_ID}/video_reels","REEL START",
            data={"upload_phase":"start","access_token":token},timeout=(30,90)),"REEL START")
        reel_id=start.get("video_id"); upload_url=start.get("upload_url")
        if not reel_id or not upload_url: raise RuntimeError("Meta did not return Reel upload session")
        with open(video,"rb") as fh:
            up=requests.post(upload_url,headers={"Authorization":"OAuth "+token,"offset":"0",
                "file_size":str(size),"Content-Type":"application/octet-stream"},data=fh,timeout=(60,1200))
        if not up.ok: print(up.text[:3000]); up.raise_for_status()
        finish=j(req("POST",f"{GRAPH}/{PAGE_ID}/video_reels","REEL FINISH",
            data={"upload_phase":"finish","video_id":reel_id,"video_state":"PUBLISHED",
                  "description":message[:2000],"title":post["title"][:100],"access_token":token},
            timeout=(30,180)),"REEL FINISH")
        if finish.get("success") is False: raise RuntimeError("Meta rejected Reel publish")
        print("REEL PUBLISH ACCEPTED:",reel_id)
        for p in (video,"generated/mantra.wav","generated/ambient-bed.wav","generated/reel-frame.jpg"):
            if os.path.exists(p): os.remove(p)
    record={"date":today,"slot":slot,"post":post,"panchang":ptext or None,"image":poster,
            "facebook_post_id":post_id,"facebook_reel_video_id":reel_id,
            "pinned_comment":post["pinned_comment"],
            "note":"Pinned comment is recorded as text; this workflow does not automatically pin it."}
    Path="generated/"+today+"-"+slot+".json"
    with open(Path,"w",encoding="utf-8") as f: json.dump(record,f,ensure_ascii=False,indent=2)
    print("WORKFLOW COMPLETED:",slot)

if __name__=="__main__": main()
