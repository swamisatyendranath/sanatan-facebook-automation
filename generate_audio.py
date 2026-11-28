
import os
import json
from pathlib import Path
from datetime import date

from google import genai

# Daily Sanskrit mantra schedule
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

    today = date.today()
    selected = MANTRAS[today.weekday()]

    print("Today's deity:", selected["deity"])
    print("Today's Sanskrit mantra:", selected["mantra"])

    client = genai.Client(api_key=api_key)

    response = client.models.generate_content(
        model="gemini-3.8-flash-tts",
        contents=[{
            "role": "user",
            "parts": [{
                "text": selected["mantra"],
                "speech_metadata": {
                    "style": (
                        "Deep, calm, mature male devotional Sanskrit chanting. "
                        "Traditional Indian spiritual atmosphere, slow and clear "
                        "pronunciation, reverent tone, gentle pauses. "
                        "Do not add or change any words."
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

    audio_data = response.candidates[0].content.parts[0].inline_data.data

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
