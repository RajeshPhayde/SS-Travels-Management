@echo off
title TravellerLedger — Fleet Business Tracker (Node.js)
echo Starting TravellerLedger...
echo.
start "" http://localhost:8080
node "%~dp0server.js"
pause