@echo off
REM Double-click to start the 3D Tileset Server, then open the control panel.
REM Optional: set a custom port, e.g.  start.bat 9000
setlocal
set PORT=%1
if "%PORT%"=="" set PORT=8088
echo Starting 3D Tileset Server on port %PORT% ...
echo Control panel: http://localhost:%PORT%/
start "" "http://localhost:%PORT%/"
node "%~dp0server.mjs" --port %PORT%
pause
