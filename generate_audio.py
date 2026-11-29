
import os, json, time, base64
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from google import genai

MANTRAS = {
  0: ("भगवान शिव", "ॐ नमः शिवाय। ॐ नमः शिवाय। ॐ नमः शिवाय।"),
  1: ("श्री हनुमान", "ॐ हं हनुमते नमः। ॐ हं हनुमते नमः।"),
  2: ("श्री गणेश", "ॐ गं गणपतये नमः। ॐ गं गणपतये नमः।"),
  3: ("देवगुरु बृहस्पति", "ॐ बृं बृहस्पतये नमः। ॐ बृं बृहस्पतये नमः।"),
  4: ("माँ दुर्गा", "ॐ दुं दुर्गायै नमः। ॐ दुं दुर्गायै नमः।"),
  5: ("भगवान शनिदेव", "ॐ शं शनैश्चराय नमः। ॐ शं शनैश्चराय नमः।"),
  6: ("भगवान सूर्य", "ॐ घृणिः सूर्याय नमः। ॐ घृणिः सूर्याय नमः।")
}
MODEL = os.getenv("GEMINI_TTS_MODEL", "gemini-3.8-flash-tts")
VOICE = os.getenv("GEMINI_TTS_VOICE", "Charon")
STYLE = ("Deep, calm, mature male devotional Sanskrit chanting. "
         "Traditional Indian temple atmosphere. Slow, clear Sanskrit "
         "pronunciation. Reverent tone with gentle pauses. Recite only the exact mantra.")

def audio_bytes(data):
    if isinstance(data, bytes):
        if data.startswith(b"RIFF"):
            return data
        try:
            decoded = base64.b64decode(data, validate=True)
            if decoded.startswith(b"RIFF"):
                return decoded
        except Exception:
            pass
        return data
    if isinstance(data, str):
        return base64.b64decode(data)
    raise TypeError("Unsupported Gemini audio payload")

def main():
    key = os.getenv("GEMINI_API_KEY")
    if not key:
        raise RuntimeError("GEMINI_API_KEY missing")
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    deity, mantra = MANTRAS[today.weekday()]
    client = genai.Client(api_key=key, http_options={"api_version": "v1beta"})
    outdir = Path("generated")
    outdir.mkdir(exist_ok=True)
    target = outdir / "mantra.wav"
    last = None
    for attempt in range(1, 4):
        try:
            result = client.interactions.create(
                model=MODEL,
                input=[{"type":"user_input","content":[{
                    "type":"text","text":mantra,
                    "annotations":[{"type":"speech_metadata","style":STYLE}]
                }]}],
                response_format={"type":"audio"},
                generation_config={"speech_config":[{"voice":VOICE}]},
                store=False
            )
            payload = getattr(getattr(result, "output_audio", None), "data", None)
            if not payload:
                raise RuntimeError("Gemini returned no audio")
            data = audio_bytes(payload)
            if not data.startswith(b"RIFF"):
                raise RuntimeError("TTS response is not WAV/RIFF audio")
            temp = target.with_suffix(".tmp")
            temp.write_bytes(data)
            temp.replace(target)
            break
        except Exception as exc:
            last = exc
            print(f"TTS attempt {attempt}/3 failed: {exc}")
            if attempt < 3:
                time.sleep(8 * attempt)
    else:
        raise RuntimeError(f"Gemini TTS failed: {last}")
    (outdir/"mantra.json").write_text(json.dumps({
        "date":today.isoformat(),"deity":deity,"mantra":mantra,
        "model":MODEL,"voice":VOICE,"audio":str(target)
    },ensure_ascii=False,indent=2),encoding="utf-8")
    print("MANTRA AUDIO CREATED:", target, "| DEITY:", deity)

if __name__ == "__main__":
    main()
