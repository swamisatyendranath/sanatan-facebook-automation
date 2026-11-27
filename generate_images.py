
import json
import os

with open("generated/daily-posts.json", "r", encoding="utf-8") as f:
    data = json.load(f)

os.makedirs("generated", exist_ok=True)

with open("generated/image-prompts.txt", "w", encoding="utf-8") as f:

    for i, post in enumerate(data["posts"], 1):

        prompt = f"""
Create a premium cinematic devotional image.

Subject: {post['title']}

Description: {post['text']}

Style: Photorealistic Indian spiritual documentary,
cinematic lighting, divine atmosphere,
beautiful detailed composition.

No text, no watermark, no logo.
Vertical 4:5 Facebook image format.
"""

        f.write(f"\nIMAGE {i}\n")
        f.write(prompt)
        f.write("\n" + "=" * 50 + "\n")

print("Five image prompts created successfully!")
