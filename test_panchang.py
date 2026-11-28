
import os
import json
import requests
from datetime import datetime
from zoneinfo import ZoneInfo

today = datetime.now(
    ZoneInfo("Asia/Kolkata")
).strftime("%Y-%m-%d")

url = "https://api.tathaastuapi.com/v1/panchang"

headers = {
    "X-API-Key": os.environ["SANATAN_PANCHANG_API_KEY"]
}

params = {
    "date": today,
    "lat": 28.6139,
    "lon": 77.2090,
    "tz": "Asia/Kolkata",
    "lang": "hi"
}

response = requests.get(
    url,
    headers=headers,
    params=params,
    timeout=30
)

if not response.ok:
    print("API ERROR:", response.status_code)
    print("DETAIL:", response.text)
    response.raise_for_status()

data = response.json()

print("\n========== पूरा API जवाब ==========\n")

print(json.dumps(
    data,
    ensure_ascii=False,
    indent=2
))

print("\n========== पंचांग जानकारी ==========\n")

print("तारीख:", data.get("date"))

print(
    "तिथि:",
    data.get("tithi", {}).get("name_local")
    or data.get("tithi", {}).get("name")
)

print(
    "नक्षत्र:",
    data.get("nakshatra", {}).get("name_local")
    or data.get("nakshatra", {}).get("name")
)

print(
    "योग:",
    data.get("yoga", {}).get("name_local")
    or data.get("yoga", {}).get("name")
)

print("टाइमिंग डेटा:", data.get("timings"))

print(
    "सूर्योदय:",
    data.get("timings", {}).get("sunrise")
)

print(
    "सूर्यास्त:",
    data.get("timings", {}).get("sunset")
)
