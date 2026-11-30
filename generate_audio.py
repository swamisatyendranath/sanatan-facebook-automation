import os, json, time, base64, wave
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from google import genai
from google.genai import types
import re

MODELS=[os.getenv("GEMINI_TTS_MODEL","gemini-2.5-flash-preview-tts"),
        "gemini-2.5-pro-preview-tts"]
VOICE=os.getenv("GEMINI_TTS_VOICE","Charon")
STYLE=("Powerful, energetic Hindi devotional storyteller. Mature warm male voice, confident and resonant, "
       "strong clear projection, lively rhythmic delivery, expressive emotional rises and falls, "
       "crisp consonants, natural pauses, uplifting bhakti energy, never shouting or sounding angry. "
       "Accurate Devanagari pronunciation. Speak only the supplied text; do not add or omit words.")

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
                prompt=f"{STYLE}\nSpeak only this Hindi narration exactly as written, with natural pauses:\n{text}"
                result=client.models.generate_content(
                    model=model,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        response_modalities=["AUDIO"],
                        speech_config=types.SpeechConfig(
                            voice_config=types.VoiceConfig(
                                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=VOICE)
                            )
                        )
                    )
                )
                audio_parts=[]
                mime_type=""
                for candidate in (getattr(result,"candidates",None) or []):
                    content=getattr(candidate,"content",None)
                    for part in (getattr(content,"parts",None) or []):
                        inline=getattr(part,"inline_data",None)
                        data=getattr(inline,"data",None) if inline else None
                        if data:
                            audio_parts.append(data if isinstance(data,bytes) else base64.b64decode(data))
                            mime_type=getattr(inline,"mime_type","") or mime_type
                if not audio_parts: raise RuntimeError("Gemini returned no audio data")
                payload=b"".join(audio_parts)
                tmp=target.with_suffix(".tmp")
                if payload.startswith(b"RIFF"):
                    tmp.write_bytes(payload)
                else:
                    if len(payload)<4000 or len(payload)%2: raise RuntimeError("Invalid PCM payload")
                    rate_match=re.search(r"rate=(\d+)",mime_type)
                    sample_rate=int(rate_match.group(1)) if rate_match else 24000
                    with wave.open(str(tmp),"wb") as wf:
                        wf.setnchannels(1); wf.setsampwidth(2); wf.setframerate(sample_rate)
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
