@echo off
setlocal

set "APP_DIR=%~dp0app"

if not exist "%APP_DIR%\node_modules" (
    echo [ERROR] Dependencies not found. Run: cd app ^&^& npm install
    exit /b 1
)
if not exist "%APP_DIR%\.dev.vars" (
    echo [WARN] app\.dev.vars is missing. Copy .dev.vars.example and add provider keys to run real checks.
)

pushd "%APP_DIR%"
call npm run build || (popd & exit /b 1)
call npm run library:local || (popd & exit /b 1)
popd

echo Starting Pages Functions (http://127.0.0.1:8788)...
start "Bullshit Pages" /D "%APP_DIR%" cmd /k "npm run dev:pages"

echo Starting the UI with hot reload (http://localhost:5173)...
start "Bullshit UI" /D "%APP_DIR%" cmd /k "npm run dev"

endlocal
