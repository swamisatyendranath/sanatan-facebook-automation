
import os
import json
import requests
from datetime import datetime
from zoneinfo import ZoneInfo


# --------------------------------
# 1. दिल्ली की आज की तारीख
# --------------------------------

today = datetime.now(
    ZoneInfo("Asia/Kolkata")
).strftime("%Y-%m-%d")


# --------------------------------
# 2. API सेटिंग
# --------------------------------

api_key = os.environ.get("SANATAN_PANCHANG_API_KEY")

if not api_key:
    raise ValueError(
        "SANATAN_PANCHANG_API_KEY GitHub Secret नहीं मिला।"
    )

url = "https://api.tathaastuapi.com/v1/panchang"

headers = {
    "X-API-Key": api_key
}

params = {
    "date": today,
    "lat": 28.6139,
    "lon": 77.2090,
    "tz": "Asia/Kolkata",
    "lang": "hi"
}


# --------------------------------
# 3. API से पंचांग प्राप्त करें
# --------------------------------

print("दिल्ली का पंचांग प्राप्त किया जा रहा है...")
print("तारीख:", today)

response = requests.get(
    url,
    headers=headers,
    params=params,
    timeout=30
)

if not response.ok:
    print("\nAPI ERROR:", response.status_code)
    print("API DETAILS:", response.text)
    response.raise_for_status()

try:
    data = response.json()
except ValueError:
    raise ValueError("API ने वैध JSON जवाब नहीं दिया।")


# --------------------------------
# 4. पूरा API जवाब सुरक्षित रूप से दिखाएँ
# --------------------------------

print("\n========== पूरा API जवाब ==========\n")

print(
    json.dumps(
        data,
        ensure_ascii=False,
        indent=2
    )
)


# --------------------------------
# 5. पंचांग की जानकारी निकालें
# --------------------------------

def get_name(section):
    if not isinstance(section, dict):
        return "उपलब्ध नहीं"

    return (
        section.get("name_local")
        or section.get("name")
        or "उपलब्ध नहीं"
    )


timings = data.get("timings") or {}

if not isinstance(timings, dict):
    timings = {}

tithi = get_name(data.get("tithi"))
nakshatra = get_name(data.get("nakshatra"))
yoga = get_name(data.get("yoga"))

sunrise = timings.get("sunrise") or "उपलब्ध नहीं"
sunset = timings.get("sunset") or "उपलब्ध नहीं"


# --------------------------------
# 6. अंतिम पंचांग रिपोर्ट
# --------------------------------

print("\n================================")
print("       दिल्ली का दैनिक पंचांग")
print("================================")

print("तारीख:", data.get("date") or today)
print("तिथि:", tithi)
print("नक्षत्र:", nakshatra)
print("योग:", yoga)
print("सूर्योदय:", sunrise)
print("सूर्यास्त:", sunset)

print("================================")
print("पंचांग API टेस्ट पूरा हुआ।")
print("================================")
