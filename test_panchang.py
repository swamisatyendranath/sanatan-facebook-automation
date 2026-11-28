
import os
import json
import requests
from datetime import datetime
from zoneinfo import ZoneInfo

# --------------------------------
# 1. दिल्ली की आज की तारीख
# --------------------------------

timezone = ZoneInfo("Asia/Kolkata")
today = datetime.now(timezone).strftime("%Y-%m-%d")

LATITUDE = 28.6139
LONGITUDE = 77.2090

# --------------------------------
# 2. TathaAstu Panchang API
# --------------------------------

api_key = os.environ.get("SANATAN_PANCHANG_API_KEY")

if not api_key:
    raise ValueError("Panchang API key GitHub Secret में नहीं मिली।")

panchang_url = "https://api.tathaastuapi.com/v1/panchang"

panchang_headers = {
    "X-API-Key": api_key
}

panchang_params = {
    "date": today,
    "lat": LATITUDE,
    "lon": LONGITUDE,
    "tz": "Asia/Kolkata",
    "lang": "hi"
}

print("दिल्ली का पंचांग प्राप्त हो रहा है...")

panchang_response = requests.get(
    panchang_url,
    headers=panchang_headers,
    params=panchang_params,
    timeout=30
)

panchang_response.raise_for_status()
panchang = panchang_response.json()

# --------------------------------
# 3. Sunrise-Sunset API
# --------------------------------

sun_url = "https://api.sunrise-sunset.org/v2"

sun_params = {
    "lat": LATITUDE,
    "lng": LONGITUDE,
    "date": today,
    "tz": "Asia/Kolkata"
}

print("सूर्योदय और सूर्यास्त प्राप्त हो रहे हैं...")

sun_response = requests.get(
    sun_url,
    params=sun_params,
    timeout=30
)

sun_response.raise_for_status()
sun_data = sun_response.json()

# --------------------------------
# 4. समय को हिंदी रिपोर्ट के लिए तैयार करें
# --------------------------------

def format_time(value):
    if not value:
        return "उपलब्ध नहीं"

    try:
        dt = datetime.fromisoformat(value)
        return dt.strftime("%I:%M %p")
    except (ValueError, TypeError):
        return str(value)

sunrise = format_time(sun_data.get("sunrise"))
sunset = format_time(sun_data.get("sunset"))

# --------------------------------
# 5. पंचांग के नाम निकालें
# --------------------------------

def get_name(section):
    if not isinstance(section, dict):
        return "उपलब्ध नहीं"

    return (
        section.get("name_local")
        or section.get("full_name_local")
        or section.get("name")
        or "उपलब्ध नहीं"
    )

tithi = get_name(panchang.get("tithi"))
nakshatra = get_name(panchang.get("nakshatra"))
yoga = get_name(panchang.get("yoga"))
karana = get_name(panchang.get("karana"))
vara = get_name(panchang.get("vara"))

# --------------------------------
# 6. अंतिम पंचांग रिपोर्ट
# --------------------------------

print("\n================================")
print("       दिल्ली का दैनिक पंचांग")
print("================================")

print("तारीख:", panchang.get("date", today))
print("वार:", vara)
print("तिथि:", tithi)
print("नक्षत्र:", nakshatra)
print("योग:", yoga)
print("करण:", karana)

print("--------------------------------")
print("सूर्योदय:", sunrise)
print("सूर्यास्त:", sunset)
print("--------------------------------")

print("सूर्य समय स्रोत: Sunrise-Sunset.org")
print("पंचांग स्रोत: TathaAstu Panchang")

print("================================")
print("पंचांग API टेस्ट पूरा हुआ।")
print("================================")
