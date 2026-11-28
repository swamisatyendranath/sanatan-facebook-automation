
import os
import json
import base64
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

def main():
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY missing")

    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    deity, mantra = MANTRAS[today.weekday()]

    client = genai.Client(
        http_options={"api_version": "v1beta"}
    )

    result = client.interactions.create(
        model="gemini-3.8-flash-tts",
        input=[{
            "type": "user_input",
            "content": [{
                "type": "text",
                "text": mantra,
                "annotations": [{
                    "type": "speech_metadata",
                    "style": (
                        "Deep, calm, mature male devotional Sanskrit chanting. "
                        "Traditional Indian temple atmosphere. "
                        "Slow, clear Sanskrit pronunciation. "
                        "Reverent tone with gentle pauses. "
                        "Recite only the exact mantra."
                    )
                }]
            }]
        }],
        response_format={"type": "audio"},
        generation_config={
            "speech_config": [{"voice": "Charon"}]
        }
    )

    if not result.output_audio or not result.output_audio.data:
        raise RuntimeError("Gemini returned no audio")

    audio = base64.b64decode(result.output_audio.data)

    folder = Path("generated")
    folder.mkdir(exist_ok=True)

    audio_path = folder / "mantra.wav"
    audio_path.write_bytes(audio)

    record = {
        "date": today.isoformat(),
        "deity": deity,
        "mantra": mantra,
        "audio": str(audio_path)
    }

    (folder / "mantra.json").write_text(
        json.dumps(record, ensure_ascii=False, indent=2),
        encoding="utf-8"
    )

    print("MANTRA AUDIO CREATED:", audio_path)
    print("DEITY:", deity)
    print("MANTRA:", mantra)

if __name__ == "__main__":
    main()
    
