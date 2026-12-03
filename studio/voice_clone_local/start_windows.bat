@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Please run setup_windows.bat first.
  pause
  exit /b 1
)
start "Sanatan Voice Clone API" cmd /k ".venv\Scripts\python.exe -m uvicorn server:app --host 127.0.0.1 --port 8765"
timeout /t 3 >nul
start "" "https://swamisatyendranath.github.io/sanatan-facebook-automation/"
echo Local voice engine is starting at http://127.0.0.1:8765