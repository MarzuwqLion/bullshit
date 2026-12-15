@echo off
setlocal

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"

if not exist "%ROOT_DIR%\backend\.venv\Scripts\uvicorn.exe" (
    echo [ERROR] Backend virtualenv not found at "%ROOT_DIR%\backend\.venv".
    echo Run: cd backend ^&^& python -m venv .venv ^&^& .venv\Scripts\pip install -r requirements.txt
    exit /b 1
)

if not exist "%ROOT_DIR%\frontend\node_modules" (
    echo [ERROR] Frontend dependencies not found at "%ROOT_DIR%\frontend\node_modules".
    echo Run: cd frontend ^&^& npm install
    exit /b 1
)

echo Starting Bullshit Backend (http://127.0.0.1:8000)...
start "Bullshit Backend" /D "%ROOT_DIR%\backend" cmd /k ".venv\Scripts\uvicorn.exe app.main:app --reload --port 8000"

echo Starting Bullshit Frontend (http://localhost:5173)...
start "Bullshit Frontend" /D "%ROOT_DIR%\frontend" cmd /k "npm run dev"

echo.
echo Both dev servers are launching:
echo   Backend API: http://127.0.0.1:8000/api/health
echo   Frontend UI: http://localhost:5173
endlocal
