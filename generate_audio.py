
import os
import json
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo

from google import genai

MANTRAS = {
    0: {
        "deity": "भगवान शिव",
        "mantra": "ॐ नमः शिवाय। ॐ नमः शिवाय। ॐ नमः शिवाय।"
    },
    1: {
        "deity": "श्री हनुमान",
        "mantra": "ॐ हं हनुमते नमः। ॐ हं हनुमते नमः। ॐ हं हनुमते नमः।"
    },
    2: {
        "deity": "श्री गणेश",
        "mantra": "ॐ गं गणपतये नमः। ॐ गं गणपतये नमः। ॐ गं गणपतये नमः।"
    },
    3: {
        "deity": "देवगुरु बृहस्पति",
        "mantra": "ॐ बृं बृहस्पतये नमः। ॐ बृं बृहस्पतये नमः।"
    },
    4: {
        "deity": "माँ दुर्गा",
        "mantra": "ॐ दुं दुर्गायै नमः। ॐ दुं दुर्गायै नमः। ॐ दुं दुर्गायै नमः।"
    },
    5: {
        "deity": "भगवान शनिदेव",
        "mantra": "ॐ शं शनैश्चराय नमः। ॐ शं शनैश्चराय नमः।"
    },
    6: {
        "deity": "भगवान सूर्य",
        "mantra": "ॐ घृणिः सूर्याय नमः। ॐ घृणिः सूर्याय नमः।"
    }
}


def main():
    api_key = os.environ.get("GEMINI_API_KEY")

    if not api_key:
        raise RuntimeError("GEMINI_API_KEY secret is missing.")

    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    selected = MANTRAS[today.weekday()]

    print("Date:", today)
    print("Deity:", selected["deity"])
    print("Mantra:", selected["mantra"])

    client = genai.Client(api_key=api_key)

    response = client.models.generate_content(
        model="gemini-3.8-flash-tts",
        contents=[{
            "role": "user",
            "parts": [{
                "text": selected["mantra"],
                "speech_metadata": {
                    "style": (
                        "Deep, calm, mature male Sanskrit devotional chanting. "
                        "Traditional Indian temple atmosphere. "
                        "Slow, clear and accurate Sanskrit pronunciation. "
                        "Reverent tone with gentle pauses. "
                        "Speak only the exact Sanskrit mantra provided. "
                        "Do not add, translate or change any words."
                    )
                }
            }]
        }],
        config={
            "response_modalities": ["AUDIO"],
            "speech_config": {
                "voice_config": {
                    "voice": "Charon"
                }
            }
        }
    )

    audio_data = None

    for candidate in response.candidates or []:
        if not candidate.content:
            continue

        for part in candidate.content.parts or []:
            if part.inline_data and part.inline_data.data:
                audio_data = part.inline_data.data
                break

        if audio_data:
            break

    if not audio_data:
        raise RuntimeError("Gemini did not return audio data.")

    output_dir = Path("generated")
    output_dir.mkdir(exist_ok=True)

    audio_file = output_dir / "mantra.wav"
    audio_file.write_bytes(audio_data)

    record = {
        "date": today.isoformat(),
        "deity": selected["deity"],
        "mantra": selected["mantra"],
        "audio": str(audio_file)
    }

    (output_dir / "mantra.json").write_text(
        json.dumps(record, ensure_ascii=False, indent=2),
        encoding="utf-8"
    )

    print("MANTRA AUDIO CREATED:", audio_file)


if __name__ == "__main__":
    main()
