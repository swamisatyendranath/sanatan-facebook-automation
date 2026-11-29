"""Zero-cost devotional artwork generator.
Uses a locally supplied background when available; otherwise builds a refined
cinematic dark-maroon/gold background with Pillow. No image API is called.
"""
import os, math, shutil
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

DATE=os.getenv("PUBLISH_DATE","")
SLOT=os.getenv("PUBLISH_SLOT","panchang")
W,H=1080,1920
ASSET_DIR=Path("assets/devotional-backgrounds")
SLOT_FILES={
    "panchang": ["panchang.png","panchang.jpg","panchang.webp","1795955034249.jpg"],
    "mahadev": ["mahadev.png","mahadev.jpg","mahadev.webp","1795955034249.jpg"],
    "hanuman": ["hanuman.png","hanuman.jpg","hanuman.webp"],
    "durga": ["durga.png","durga.jpg","durga.webp"],
    "sanatan": ["sanatan.png","sanatan.jpg","sanatan.webp"],
}

def local_background():
    # Elegant cinematic atmosphere: deep plum-to-black gradient, warm radial
    # illumination, subtle rays, temple-inspired silhouette and fine gold frame.
    im=Image.new("RGB",(W,H))
    px=im.load()
    for y in range(H):
        for x in range(W):
            nx=(x-W*.42)/(W*.78); ny=(y-H*.35)/(H*.78)
            glow=max(0,1-math.sqrt(nx*nx+ny*ny))
            vign=max(0,1-((x-W/2)**2/(W*.78)**2+(y-H/2)**2/(H*.8)**2))
            px[x,y]=(int(5+22*glow+5*vign),int(3+5*glow),int(14+18*glow))
    # soft golden light behind the sacred focal point
    glow=Image.new("RGBA",(W,H),(0,0,0,0))
    gd=ImageDraw.Draw(glow)
    gd.ellipse((90,170,930,1050),fill=(255,165,45,65))
    glow=glow.filter(ImageFilter.GaussianBlur(150))
    im=Image.alpha_composite(im.convert("RGBA"),glow)
    d=ImageDraw.Draw(im)
    # restrained rays, not a cartoon illustration
    cx,cy=520,560
    for i in range(36):
        a=2*math.pi*i/36
        ex=cx+int(670*math.cos(a)); ey=cy+int(670*math.sin(a))
        d.line((cx,cy,ex,ey),fill=(238,174,75,18),width=3)
    # distant temple skyline as a dark silhouette
    base=1500
    d.polygon([(0,base+70),(160,base-40),(250,base+20),(360,base-120),
               (460,base-30),(560,base-180),(650,base-40),(780,base-130),
               (900,base-15),(1080,base-75),(1080,H),(0,H)],
              fill=(13,5,18,235))
    d.polygon([(410,base-70),(560,base-360),(710,base-70)],fill=(18,7,20,245))
    d.rectangle((470,base-70,650,base+100),fill=(18,7,20,245))
    # tiny temple lights
    for x,y in [(145,1450),(360,1390),(745,1420),(925,1470),(555,1240)]:
        d.ellipse((x-5,y-5,x+5,y+5),fill=(255,192,90,190))
    # fine double gold border
    d.rounded_rectangle((24,24,W-24,H-24),radius=34,outline=(210,158,76,180),width=3)
    d.rounded_rectangle((38,38,W-38,H-38),radius=30,outline=(255,219,145,70),width=1)
    return im.convert("RGB")

def main():
    if SLOT not in SLOT_FILES: raise RuntimeError("Unknown visual slot: "+SLOT)
    out=Path("generated"); out.mkdir(exist_ok=True)
    target=out/f"{DATE}-{SLOT}-art.png"
    chosen=next((candidate for name in SLOT_FILES[SLOT] for candidate in (ASSET_DIR/name, Path("assets")/name) if candidate.is_file()),None)
    if chosen:
        with Image.open(chosen) as src:
            art=src.convert("RGB")
            art.save(target,"PNG",optimize=True)
        print("USING USER-SUPPLIED DEVOTIONAL ART:",chosen)
    else:
        local_background().save(target,"PNG",optimize=True)
        print("USING ZERO-COST CINEMATIC FALLBACK BACKGROUND; no external image API called.")
    with Image.open(target) as check:
        check.verify()
    print("ARTWORK READY:",target,target.stat().st_size,"bytes")

if __name__=="__main__": main()
