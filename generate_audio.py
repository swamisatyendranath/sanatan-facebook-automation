import os, json, time, base64, wave
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from google import genai

MODELS=[os.getenv("GEMINI_TTS_MODEL","gemini-2.5-flash-preview-tts"),
        "gemini-2.5-pro-preview-tts"]
VOICE=os.getenv("GEMINI_TTS_VOICE","Charon")
STYLE=("Natural, clear Hindi. Mature warm male devotional narrator, calm and dignified, "
       "emotionally resonant, moderate-slow pace, accurate Devanagari pronunciation. "
       "Speak only the supplied text. Do not add or omit words.")

def main():
    key=os.getenv("GEMINI_API_KEY")
    text=os.getenv("NARRATION_TEXT","").strip()
    if not key: raise RuntimeError("GEMINI_API_KEY missing")
    if not text: raise RuntimeError("NARRATION_TEXT missing")
    date=os.getenv("PUBLISH_DATE") or datetime.now(ZoneInfo("Asia/Kolkata")).strftime("%Y-%m-%d")
    slot=os.getenv("PUBLISH_SLOT","panchang")
    out=Path("generated"); out.mkdir(exist_ok=True)
    target=out/f"{date}-{slot}-voice.wav"
    client=genai.Client(api_key=key,http_options={"api_version":"v1beta"})
    errors=[]
    for model in dict.fromkeys(MODELS):
        for attempt in range(1,4):
            try:
                print("Gemini TTS:",model,"attempt",attempt)
                result=client.interactions.create(
                    model=model,
                    input=[{"type":"user_input","content":[{"type":"text","text":text,
                        "annotations":[{"type":"speech_metadata","style":STYLE}]}]}],
                    response_format={"type":"audio"},
                    generation_config={"speech_config":[{"voice":VOICE}]},
                    store=False)
                payload=getattr(getattr(result,"output_audio",None),"data",None)
                if not payload: raise RuntimeError("No output_audio returned")
                if isinstance(payload,str): payload=base64.b64decode(payload)
                if not isinstance(payload,bytes): raise TypeError("Unsupported audio payload")
                tmp=target.with_suffix(".tmp")
                if payload.startswith(b"RIFF"):
                    tmp.write_bytes(payload)
                else:
                    if len(payload)<4000 or len(payload)%2: raise RuntimeError("Invalid PCM payload")
                    with wave.open(str(tmp),"wb") as wf:
                        wf.setnchannels(1); wf.setsampwidth(2); wf.setframerate(24000)
                        wf.writeframes(payload)
                with wave.open(str(tmp),"rb") as wf:
                    frames=wf.getnframes(); rate=wf.getframerate()
                    if frames<rate*3 or wf.getsampwidth()!=2: raise RuntimeError("Audio validation failed")
                    seconds=round(frames/rate,2)
                tmp.replace(target)
                meta={"date":date,"slot":slot,"title":os.getenv("NARRATION_TITLE",""),
                      "model":model,"voice":VOICE,"audio":str(target),"duration_seconds":seconds}
                (out/f"{date}-{slot}-audio.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf-8")
                print("HINDI AUDIO VERIFIED:",target,seconds,"seconds")
                return
            except Exception as exc:
                errors.append(f"{model} attempt {attempt}: {type(exc).__name__}: {exc}")
                print(errors[-1])
                if attempt<3: time.sleep(8*attempt)
                else: break
    raise RuntimeError("All Gemini TTS attempts failed: "+" | ".join(errors))

if __name__=="__main__": main()
