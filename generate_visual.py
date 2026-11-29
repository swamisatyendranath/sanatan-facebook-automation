import os, time, base64, json
from pathlib import Path
import requests

KEY=os.getenv("GEMINI_API_KEY")
DATE=os.getenv("PUBLISH_DATE","")
SLOT=os.getenv("PUBLISH_SLOT","panchang")
MODEL=os.getenv("GEMINI_IMAGE_MODEL","gemini-2.5-flash-image")
PROMPTS={
 "panchang":"Create a breathtaking photorealistic devotional cinematic background for a premium Indian Hindu Panchang poster. Lord Shiva serene monumental face in upper left, ancient North Indian temple and distant Himalayan mountains, glowing sunrise, sacred bells, trishul, subtle incense smoke, rich deep maroon and black shadows with antique gold highlights. Keep the RIGHT HALF relatively dark and uncluttered for a detailed information panel. Keep the LOWER LEFT dark and uncluttered so a real portrait can be composited there. No people other than the divine depiction of Shiva, absolutely no text, no letters, no watermark, vertical 9:16 composition.",
 "mahadev":"Create a cinematic photorealistic devotional film frame of Lord Shiva meditating on Mount Kailash, flowing Ganga, crescent moon, subtle blue divine aura, Himalayan storm clouds and golden dawn, epic Indian devotional cinema production design, no text, no watermark, vertical 9:16.",
 "hanuman":"Create a cinematic photorealistic devotional film frame of Lord Hanuman flying above the Himalayas carrying the Sanjeevani mountain, radiant sunrise, dramatic clouds, detailed traditional iconography, respectful devotional atmosphere, no text, no watermark, vertical 9:16.",
 "durga":"Create a cinematic photorealistic devotional film frame of Maa Durga seated on a majestic lion before an ancient temple, radiant golden aura, dramatic crimson and gold lighting, detailed traditional iconography, respectful devotional atmosphere, no text, no watermark, vertical 9:16.",
 "sanatan":"Create a cinematic photorealistic frame of an ancient Indian temple at dawn, sacred river ghats, diyas, incense, carved stone pillars, warm golden rays and deep maroon shadows, premium Indian spiritual documentary style, no text, no watermark, vertical 9:16."
}
def main():
    if not KEY: raise RuntimeError("GEMINI_API_KEY missing")
    if SLOT not in PROMPTS: raise RuntimeError("Unknown visual slot "+SLOT)
    url=f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent"
    payload={"contents":[{"parts":[{"text":PROMPTS[SLOT]}]}],
      "generationConfig":{"responseModalities":["TEXT","IMAGE"]}}
    errors=[]
    for attempt in range(1,4):
        try:
            r=requests.post(url,headers={"x-goog-api-key":KEY,"Content-Type":"application/json"},
                json=payload,timeout=(30,240))
            if r.status_code in (429,500,502,503,504):
                raise RuntimeError(f"Gemini image HTTP {r.status_code}: {r.text[:1000]}")
            r.raise_for_status()
            data=r.json()
            for candidate in data.get("candidates",[]):
                for part in candidate.get("content",{}).get("parts",[]):
                    inline=part.get("inlineData") or part.get("inline_data") or {}
                    encoded=inline.get("data")
                    mime=inline.get("mimeType") or inline.get("mime_type","")
                    if encoded and mime.startswith("image/"):
                        raw=base64.b64decode(encoded)
                        if len(raw)<20000: raise RuntimeError("Generated artwork is unexpectedly small")
                        out=Path("generated"); out.mkdir(exist_ok=True)
                        target=out/f"{DATE}-{SLOT}-art.png"
                        target.write_bytes(raw)
                        print("AI DEVOTIONAL ART GENERATED:",target,len(raw),"bytes",mime)
                        return
            raise RuntimeError("Gemini returned no image part. Check image model access and quota.")
        except Exception as exc:
            errors.append(str(exc)); print("IMAGE GENERATION ATTEMPT",attempt,errors[-1])
            if attempt<3: time.sleep(8*attempt)
    raise RuntimeError("AI image generation failed: "+" | ".join(errors))
if __name__=="__main__": main()
