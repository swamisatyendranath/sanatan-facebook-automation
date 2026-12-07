@echo off
setlocal
cd /d "%~dp0"
echo Installing Sanatan Local Voice Clone...
where git >nul 2>nul
if errorlevel 1 (
  echo Git for Windows is required. Install it from https://git-scm.com/download/win and run this file again.
  pause
  exit /b 1
)
where py >nul 2>nul
if errorlevel 1 (
  echo Python 3.11 is required. Install it from https://www.python.org/downloads/ and select Add Python to PATH.
  pause
  exit /b 1
)
where uv >nul 2>nul
if errorlevel 1 powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
if not exist "indic-voice-cloning\pyproject.toml" git clone https://github.com/hrshx3o5o6/indic-voice-cloning.git indic-voice-cloning
py -3.11 -m venv .venv
call .venv\Scripts\python.exe -m pip install --upgrade pip
call .venv\Scripts\python.exe -m pip install fastapi uvicorn python-multipart
echo.
echo SETUP READY. Before first use, open https://huggingface.co/ai4bharat/IndicF5,
echo sign in and accept the model terms if access is gated.
echo The first generation downloads about 1.4 GB of model weights.
pause