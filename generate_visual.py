import os, time, base64
from pathlib import Path
import requests

KEY=os.getenv("OPENAI_API_KEY")
DATE=os.getenv("PUBLISH_DATE","")
SLOT=os.getenv("PUBLISH_SLOT","panchang")
MODEL=os.getenv("OPENAI_IMAGE_MODEL","gpt-image-2.6-sunburst")
PROMPTS={
 "panchang":"Create a premium photorealistic devotional cinematic BACKGROUND ONLY for a luxury Indian Hindu daily Panchang poster. Vertical portrait 2:3 composition, designed to be cropped to 9:16. Lord Shiva's serene monumental blue face in the upper-left, ancient North Indian temple and Himalayan mountains at dawn, sacred bells, trishul, subtle incense smoke, rich deep maroon and near-black shadows, antique gold light, extremely refined Indian devotional television art direction, realistic details and dramatic cinematic lighting. Keep the RIGHT HALF dark, quiet and uncluttered for a separate detailed information panel. Keep the LOWER LEFT dark and uncluttered for a real portrait to be composited later. No text, no letters, no numbers, no watermark, no human portrait.",
 "mahadev":"A premium photorealistic cinematic devotional film frame of Lord Shiva meditating on Mount Kailash, flowing Ganga, crescent moon, subtle blue divine aura, Himalayan storm clouds and golden dawn, epic Indian devotional cinema production design, realistic materials, dramatic light, reverent expression, vertical portrait composition, no text, no watermark.",
 "hanuman":"A premium photorealistic cinematic devotional film frame of Lord Hanuman flying above the Himalayas carrying the Sanjeevani mountain, radiant sunrise, dramatic clouds, detailed traditional iconography, epic Indian devotional film production design, reverent atmosphere, vertical portrait composition, no text, no watermark.",
 "durga":"A premium photorealistic cinematic devotional film frame of Maa Durga seated on a majestic lion before an ancient temple, radiant golden aura, dramatic crimson and gold lighting, detailed traditional iconography, respectful divine expression, epic Indian devotional film production design, vertical portrait composition, no text, no watermark.",
 "sanatan":"A premium photorealistic cinematic frame of an ancient Indian temple at dawn, sacred river ghats, glowing diyas, incense, carved stone pillars, warm golden rays and deep maroon shadows, high-end Indian spiritual documentary cinematography, vertical portrait composition, no text, no watermark."
}
def main():
    if not KEY:
        raise RuntimeError("OPENAI_API_KEY missing. Add it in GitHub Settings > Secrets and variables > Actions. ChatGPT subscription does not provide API access.")
    if SLOT not in PROMPTS: raise RuntimeError("Unknown visual slot "+SLOT)
    payload={"model":MODEL,"prompt":PROMPTS[SLOT],"size":"1024x1536","quality":"high","output_format":"png","n":1}
    errors=[]
    for attempt in range(1,4):
        try:
            r=requests.post("https://api.openai.com/v1/images/generations",
                headers={"Authorization":"Bearer "+KEY,"Content-Type":"application/json"},
                json=payload,timeout=(30,300))
            if r.status_code in (429,500,502,503,504):
                raise RuntimeError(f"OpenAI image API HTTP {r.status_code}: {r.text[:1200]}")
            r.raise_for_status()
            data=r.json().get("data",[])
            if not data or not data[0].get("b64_json"):
                raise RuntimeError("OpenAI Image API returned no b64_json image")
            raw=base64.b64decode(data[0]["b64_json"])
            if len(raw)<20000: raise RuntimeError("Generated artwork is unexpectedly small")
            out=Path("generated"); out.mkdir(exist_ok=True)
            target=out/f"{DATE}-{SLOT}-art.png"
            target.write_bytes(raw)
            print("OPENAI GPT IMAGE GENERATED:",target,len(raw),"bytes","model",MODEL)
            return
        except Exception as exc:
            errors.append(str(exc)); print("OPENAI IMAGE ATTEMPT",attempt,errors[-1])
            if attempt<3: time.sleep(10*attempt)
    raise RuntimeError("OpenAI image generation failed: "+" | ".join(errors))
if __name__=="__main__": main()
