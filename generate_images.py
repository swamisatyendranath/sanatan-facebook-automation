import os
import json

os.makedirs("images", exist_ok=True)

with open("generated/daily-posts.json", "r", encoding="utf-8") as f:
    data = json.load(f)

for i, post in enumerate(data["posts"], 1):
    prompt = f"""
    Create a premium cinematic devotional image for:
    {post['title']}

    Theme: Sanatan Dharma, Indian spiritual heritage.
    High quality, realistic lighting, detailed composition.
    No text, no watermark.
    Vertical 4:5 Facebook post format.
    """

    print(f"Image {i}: {post['title']}")
    print("Prompt prepared successfully.")

print("All five image prompts prepared!")
